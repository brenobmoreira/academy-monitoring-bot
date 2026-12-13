"""Telegram Mini App (treino and refeição forms) without the model.

Two directions, see docs/specs/2026-11-09-miniapp-design.md:

* bot → page: `keyboard_markup` turns the sheet's catalog into a reply keyboard whose two web_app
  buttons carry the catalog in the URL fragment (raw deflate + base64url).
* page → bot: `handle` validates the `web_app_data` payload with strict pydantic models that
  mirror apps/sheet4/src/api_validator.js (workoutUpsert / foodAdd), calls the sheet and builds the
  confirmation from the sheet's response only.

Where this file and api_validator.js disagree, the validator wins (the sheet is the last gate).
"""

from __future__ import annotations

import asyncio
import base64
import copy
import hashlib
import json
import logging
import math
import re
import secrets
import threading
import time
import unicodedata
import zlib
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date
from importlib.resources import files
from typing import Annotated, Any, ClassVar, Literal, Protocol

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Discriminator,
    Field,
    Tag,
    TypeAdapter,
    ValidationError,
    ValidationInfo,
    field_validator,
    model_validator,
)

from agent import buttons
from agent.bot import WRITE_UNCERTAIN
from agent.commands import Reply
from agent.json_text import has_lone_surrogate
from agent.logs import describe
from agent.sheet_client import request_id_scope, write_outcome
from agent.summary import confirmation
from agent.tools import OUTAGE_CODES
from agent.workout_limits import MAX_EXERCISES, MAX_WORK_SETS

log = logging.getLogger(__name__)

MAX_PAYLOAD_BYTES = 4096
MINIAPP_URL_MAX = 4096
VOICE_TEXT_MAX = 2000
MIN_DATE = "2000-01-01"  # Dates.MIN_KEY
MEASUREMENTS = ("Pesada", "Rótulo", "Estimada")
WORKOUT_BUTTON = "🏋️ Treino"
FOOD_BUTTON = "🍽️ Refeição"
NOTHING_SAVED = "⚠ Não gravei nada:"
DROPPED_LABELS = {
    "fv": "valores dos alimentos próprios",
    "wk": "mapa da semana",
    "day": "saldo do dia",
    "l": "últimas cargas",
    "p": "prescrições",
    "foods": "lista de alimentos",
    "voice": "voz",
}

_STRICT = ConfigDict(extra="forbid", strict=True)
_DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")


# ---- field types (the checks of ApiChecker_.value) ----------------------------------------------


FORMULA_FREE = "=+-@"  # a cell starting with one of these may be run as a formula by the sheet
FORMULA_NAME = "=+@"  # catalogue names: the sheet matches them, so only the sure formulas are refused


def _text(max_length: int, *, name: bool = False) -> Callable[[str], str]:
    """Check for non-empty text of at most `max_length` characters that cannot be read as a formula.
    `name`: a catalogue name or session (the sheet also matches it); a leading "-" is left to it."""
    bad = FORMULA_NAME if name else FORMULA_FREE

    def check(value: str) -> str:
        if not value.strip():
            raise ValueError("texto vazio; omita o campo")
        if len(value) > max_length:
            raise ValueError(f"máximo {max_length} caracteres, recebido {len(value)}")
        if value.lstrip()[0] in bad:
            raise ValueError(f"texto não pode começar com {_listing(bad)}")
        return value

    return check


def _listing(chars: str) -> str:
    return ", ".join(chars[:-1]) + " ou " + chars[-1]


def _range(low: float, high: float):
    def check(value: int | float) -> int | float:
        if isinstance(value, float) and not math.isfinite(value):
            raise ValueError("esperado número finito")
        if not low <= value <= high:
            raise ValueError(f"deve estar entre {low:g} e {high:g}, recebido {value:g}")
        return value

    return check


def _whole(value: Any) -> Any:
    """A whole JSON number: 8.0 counts as 8 (Number.isInteger in the validator)."""
    return int(value) if isinstance(value, float) and value.is_integer() else value


# Numbers are JSON numbers (no bool, no string); ints stay ints.
Name = Annotated[str, AfterValidator(_text(10_000, name=True))]  # the sheet matches it; no length limit there
Meal = Annotated[str, AfterValidator(_text(60))]
Note = Annotated[str, AfterValidator(_text(200))]
Equipment = Annotated[str, AfterValidator(_text(100))]
Unit = Annotated[str, AfterValidator(_text(20))]
Kg = Annotated[int | float, AfterValidator(_range(0, 1000))]
Reps = Annotated[int, BeforeValidator(_whole), AfterValidator(_range(1, 100))]
Rir = Annotated[int | float, AfterValidator(_range(0, 10))]
Pain = Annotated[int, BeforeValidator(_whole), AfterValidator(_range(0, 10))]
Qty = Annotated[int | float, AfterValidator(_range(0.001, 100000))]
Portions = Annotated[int | float, AfterValidator(_range(0.01, 50))]
WaterL = Annotated[int | float, AfterValidator(_range(0.05, 20))]
WaterDeltaL = Annotated[int | float, AfterValidator(_range(0.05, 20))]


class _Model(BaseModel):
    """Strict model. A value that is present is never null (absent is not null), as in the
    validator, where only work[].rir may be null."""

    model_config = _STRICT
    NULLABLE: ClassVar[frozenset[str]] = frozenset()

    @field_validator("*", mode="before")
    @classmethod
    def _no_null(cls, value: Any, info: ValidationInfo) -> Any:
        if value is None and info.field_name not in cls.NULLABLE:
            raise ValueError("null não é aceito; omita o campo")
        return value


class WarmupSet(_Model):
    kg: Kg
    reps: Reps


class WorkSet(WarmupSet):
    # The validator checks rir as a number (0..10), not an integer; null means "not informed".
    NULLABLE: ClassVar[frozenset[str]] = frozenset({"rir"})
    rir: Rir | None = None
    type: Literal["failure", "dropset"] | None = None

    @model_validator(mode="after")
    def _technique(self, info: ValidationInfo) -> WorkSet:
        if self.type is not None and not (info.context or {}).get("sqlite_workout"):
            raise ValueError("tipo de série disponível apenas no Shape individual")
        if self.type == "failure" and self.rir != 0:
            raise ValueError("série até a falha exige RIR 0")
        return self


class Exercise(_Model):
    name: Name
    work: Annotated[list[WorkSet], Field(min_length=1, max_length=MAX_WORK_SETS)]
    warmup: WarmupSet | None = None
    feeder: WarmupSet | None = None
    pain: Pain | None = None
    note: Note | None = None
    equipment: Equipment | None = None
    supersetWith: Name | None = None

    @field_validator("work")
    @classmethod
    def _sheet_limit(cls, work: list[WorkSet], info: ValidationInfo) -> list[WorkSet]:
        # Only the SQLite handler opts in. Telegram and the sheet still have two slots.
        if len(work) > 2 and not (info.context or {}).get("sqlite_workout"):
            raise ValueError("quantidade de itens fora do permitido (1 a 2)")
        if work[0].type == "dropset":
            raise ValueError("drop set precisa de uma série anterior")
        return work


def _check_date(value: str, info: ValidationInfo) -> str:
    ok = False
    if _DATE_RE.fullmatch(value):
        try:
            ok = date.fromisoformat(value).isoformat() == value and value >= MIN_DATE
        except ValueError:
            ok = False
    if not ok:
        raise ValueError(f"data inválida {value!r}; use yyyy-MM-dd (a partir de {MIN_DATE})")
    today = (info.context or {}).get("today")
    if today is not None and value > today.isoformat():
        raise ValueError(f"data {value} é depois de hoje ({today.isoformat()})")
    return value


Day = Annotated[str, AfterValidator(_check_date)]


class WorkoutArgs(_Model):
    date: Day
    session: Name
    exercises: list[Exercise]
    complete: bool = False

    @model_validator(mode="after")
    def _count(self, info: ValidationInfo) -> WorkoutArgs:
        low = 0 if self.complete is True else 1
        high = MAX_EXERCISES if (info.context or {}).get("sqlite_workout") else 15
        if not low <= len(self.exercises) <= high:
            raise ValueError(f"exercises deve ter entre {low} e {high} itens, recebido {len(self.exercises)}")
        by_name = {ex.name: ex for ex in self.exercises}
        seen: list[str] = []
        for i, ex in enumerate(self.exercises):
            if ex.supersetWith is not None:
                partner = by_name.get(ex.supersetWith)
                if (
                    not (info.context or {}).get("sqlite_workout")
                    or not partner
                    or partner is ex
                    or partner.supersetWith != ex.name
                ):
                    raise ValueError("supersérie exige dois exercícios vinculados entre si")
            key = _normalize(ex.name)
            if key in seen:
                raise ValueError(
                    f"exercises[{i}].name: exercício repetido ({ex.name}); junte as séries num só item"
                )
            seen.append(key)
        return self


class FoodItem(_Model):
    food: Name
    qty: Qty
    unit: Unit | None = None
    measure: Literal["Pesada", "Rótulo", "Estimada"] | None = None
    note: Note | None = None


class FavoriteItem(_Model):
    favorite: Name
    portions: Portions | None = None


class DescriptionItem(_Model):
    description: Note
    qty: Qty | None = None
    unit: Unit | None = None
    note: Note | None = None


def _item_tag(value: Any) -> str | None:
    """Which form an item takes; None (error) unless exactly one of food/favorite/description."""
    if not isinstance(value, dict):
        return None
    forms = [k for k in ("food", "favorite", "description") if k in value]
    return f"item_{forms[0]}" if len(forms) == 1 else None


Item = Annotated[
    Annotated[FoodItem, Tag("item_food")]
    | Annotated[FavoriteItem, Tag("item_favorite")]
    | Annotated[DescriptionItem, Tag("item_description")],
    Discriminator(_item_tag),
]


class FoodArgs(_Model):
    date: Day
    meal: Meal
    items: Annotated[list[Item], Field(min_length=1, max_length=20)]
    # How the plate was filled; absent means typed by hand ("manual"). Optional so old clients and
    # queued submissions keep the same canonical digest.
    source: Literal["manual", "voice", "photo", "barcode"] | None = None

    @field_validator("meal")
    @classmethod
    def _trim(cls, value: str) -> str:
        return value.strip()


class _Versioned(_Model):
    @field_validator("v", mode="before", check_fields=False)
    @classmethod
    def _not_a_bool(cls, value: Any) -> Any:
        if isinstance(value, bool):  # True == 1 for a Literal[1]
            raise ValueError("versão não suportada; esperado 1")
        return value


_SUBMISSION_RE = re.compile(r"[0-9a-f]{32}")


def _check_submission(value: str) -> str:
    if not _SUBMISSION_RE.fullmatch(value):
        raise ValueError("id do envio inválido; esperado 32 caracteres hexadecimais minúsculos")
    return value


# The page's id of one draft (random, 128 bits): kept with the draft and with the "last sent"
# history, so restoring and resending reaches the sheet under the same request id.
SubmissionId = Annotated[str, AfterValidator(_check_submission)]


def _check_voice_text(value: str) -> str:
    if any(c != "\n" and unicodedata.category(c) == "Cc" for c in value):
        raise ValueError("texto contém caracteres de controle inválidos")
    trimmed = value.strip()
    if not trimmed:
        raise ValueError("texto vazio")
    if len(trimmed) > VOICE_TEXT_MAX:
        raise ValueError(f"máximo {VOICE_TEXT_MAX} caracteres, recebido {len(trimmed)}")
    return trimmed


VoiceText = Annotated[str, AfterValidator(_check_voice_text)]


class WorkoutPayload(_Versioned):
    v: Literal[1]
    t: Literal["workout"]
    id: SubmissionId
    args: WorkoutArgs


class FoodPayload(_Versioned):
    v: Literal[1]
    t: Literal["food"]
    id: SubmissionId
    args: FoodArgs


class WaterArgs(_Model):
    date: Day
    waterL: WaterL | None = None
    waterDeltaL: WaterDeltaL | None = None

    @model_validator(mode="after")
    def _exactly_one_water(self) -> WaterArgs:
        if (self.waterL is not None) == (self.waterDeltaL is not None):
            raise ValueError("informe exatamente um de: waterDeltaL ou waterL")
        return self


class WaterPayload(_Versioned):
    v: Literal[1]
    t: Literal["water"]
    id: SubmissionId
    args: WaterArgs


class TextPayload(_Versioned):
    v: Literal[1]
    t: Literal["text"]
    id: SubmissionId
    src: Literal["voice"]
    text: VoiceText


Payload = WorkoutPayload | FoodPayload | WaterPayload | TextPayload


def _payload_tag(value: Any) -> str | None:
    t = value.get("t") if isinstance(value, dict) else None
    return t if t in ("workout", "food", "water", "text") else None


# Tagged by a function, not a field: the `t` field itself takes no before-validators.
_PAYLOAD = TypeAdapter(
    Annotated[
        Annotated[WorkoutPayload, Tag("workout")]
        | Annotated[FoodPayload, Tag("food")]
        | Annotated[WaterPayload, Tag("water")]
        | Annotated[TextPayload, Tag("text")],
        Discriminator(_payload_tag),
    ]
)


# ---- parsing --------------------------------------------------------------------------------------


def _normalize(text: str) -> str:
    plain = "".join(c for c in unicodedata.normalize("NFD", text) if not unicodedata.combining(c))
    return " ".join(plain.lower().split())


def _path(loc: tuple[int | str, ...]) -> str:
    out = ""
    for i, part in enumerate(loc):
        if isinstance(part, int):
            out += f"[{part}]"
        elif (
            (i == 0 and part in ("workout", "food", "water", "text"))
            or part == "float"
            or part.startswith("item_")
        ):
            continue  # union tags, not fields
        else:
            out += f".{part}" if out else part
    return out


def _message(error: Any) -> str:
    kind = error["type"]
    ctx = error.get("ctx") or {}
    if kind == "extra_forbidden":
        return "campo desconhecido"
    if kind == "missing":
        return "campo obrigatório"
    if kind in ("int_type", "int_parsing", "int_from_float"):
        return f"esperado número inteiro (JSON, ponto decimal), recebido {_show(error.get('input'))}"
    if kind in ("float_type", "float_parsing", "finite_number"):
        return f"esperado número (JSON, ponto decimal), recebido {_show(error.get('input'))}"
    if kind == "string_type":
        return f"esperado texto, recebido {_show(error.get('input'))}"
    if kind == "bool_type":
        return f"esperado booleano true/false, recebido {_show(error.get('input'))}"
    if kind in ("greater_than_equal", "less_than_equal"):
        return f"fora do intervalo permitido, recebido {_show(error.get('input'))}"
    if kind in ("too_short", "too_long"):
        low, high = ctx.get("min_length"), ctx.get("max_length")
        return f"quantidade de itens fora do permitido ({low if low is not None else 0} a {high})"
    if kind in ("literal_error", "union_tag_invalid", "union_tag_not_found"):
        if kind != "literal_error" and ctx.get("discriminator") == "_payload_tag()":
            return "t deve ser workout, food, water ou text"
        if kind != "literal_error":
            return "cada item tem exatamente um de: food (+ qty), favorite ou description"
        return f"valor inválido {_show(error.get('input'))}; aceitos: {ctx.get('expected', '')}"
    if kind in ("model_type", "dict_type"):
        return f"esperado objeto, recebido {_show(error.get('input'))}"
    if kind in ("list_type", "tuple_type"):
        return f"esperado lista, recebido {_show(error.get('input'))}"
    if kind == "value_error":
        return str(ctx.get("error", error["msg"])).removeprefix("Value error, ")
    return error["msg"]


def _show(value: Any) -> str:
    text = json.dumps(value, ensure_ascii=False, default=str)
    return text if len(text) <= 60 else text[:57] + "..."


def parse_payload(raw: str, today: date) -> tuple[Payload | None, list[str]]:
    """(payload, []) or (None, readable PT-BR error lines). Nothing is coerced."""
    if len(raw.encode("utf-8")) > MAX_PAYLOAD_BYTES:
        return None, [f"dados passam de {MAX_PAYLOAD_BYTES} bytes"]
    try:
        data = json.loads(raw)
    except ValueError:
        return None, ["os dados do formulário não são um JSON válido"]
    if has_lone_surrogate(data):
        return None, ["os dados do formulário não são um JSON válido"]
    if not isinstance(data, dict):
        return None, ["os dados do formulário devem ser um objeto"]
    try:
        return _PAYLOAD.validate_python(data, context={"today": today}), []
    except ValidationError as err:
        lines = []
        for e in err.errors():
            if e["loc"] and e["loc"][-1] == "int":  # the `int | float` union reports the same value twice
                continue
            path = _path(e["loc"]) or "(raiz)"
            lines.append(f"{path}: {_message(e)}")
        return None, lines


def food_draft_errors(date_key: Any, meal: Any, items: Any, today: date) -> list[dict[str, str]]:
    """The errors a food form with these values would get ([] when it would be accepted), so a
    draft is refused for what confirming it would be refused for."""
    try:
        FoodArgs.model_validate({"date": date_key, "meal": meal, "items": items}, context={"today": today})
    except ValidationError as err:
        return [
            {"path": _path(e["loc"]), "message": _message(e)}
            for e in err.errors()
            if not (e["loc"] and e["loc"][-1] == "int")  # `int | float` reports the same value twice
        ]
    return []


def request_id(chat_id: int | None, submission: str, op: str) -> str | None:
    """The sheet's idempotency key: one page draft (chat, draft id) is one write however often
    it arrives (retry tap, or a restored resend after a bot restart). The args are not part of
    it on purpose: a restored draft resent with different content is refused by the sheet
    (requestId conflict) instead of becoming a second, slightly different row. A fresh draft has
    a fresh id, so the same meal logged twice on purpose is two writes."""
    if chat_id is None:
        return None
    return f"tg:{chat_id}:miniapp:{op}:{submission}"


ALREADY_SAVED = (
    "⚠ Não gravei nada: este formulário já foi enviado antes, com outro conteúdo. Confira o que está "
    "registrado com /hoje (ou /hoje e a data). Para registrar esta versão, limpe o formulário e "
    "preencha de novo. Se a versão anterior ainda estiver na planilha e for para trocar: use /desfazer "
    "antes, mas só se ela foi a última gravação; senão, corrija direto na planilha."
)


# ---- page → bot -----------------------------------------------------------------------------------


class MiniappSheet(Protocol):
    async def upsert_diary(self, date: str, fields: dict[str, Any]) -> dict[str, Any]: ...
    async def upsert_workout(
        self, date: str, session: str, exercises: list[dict[str, Any]], complete: bool | None = None
    ) -> dict[str, Any]: ...
    async def add_food(self, date: str, meal: str, items: list[dict[str, Any]]) -> dict[str, Any]: ...


RETRY_DELAYS: tuple[float, ...] = (0.5, 1.5)  # pauses between the 3 attempts at one sheet call
PENDING_MAX = 20
PENDING_TTL_S = 24 * 3600
UNAVAILABLE = "⚠ Planilha indisponível, nada confirmado."
EXPIRED = (
    "Esse botão expirou. Para conferir se entrou, abra o formulário, toque em “Restaurar último envio” "
    "e envie de novo sem mudar nada: se já tiver sido gravado, a planilha não grava duas vezes."
)


@dataclass(frozen=True)
class Pending:
    """A validated write the sheet could not take: replayed with the same request_id, so the
    sheet's requestId dedup keeps it from landing twice if the first attempt got through.
    Only the chat that sent it can replay it."""

    op: str
    args: dict[str, Any]
    request_id: str | None
    chat_id: int | None


class PendingStore:
    """Bounded, in-memory (per process) store of writes waiting for a retry tap."""

    def __init__(
        self,
        max_size: int = PENDING_MAX,
        ttl_s: float = PENDING_TTL_S,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._max = max_size
        self._ttl = ttl_s
        self._clock = clock
        self._items: OrderedDict[str, tuple[float, Pending]] = OrderedDict()
        self._lock = threading.Lock()

    def put(self, pending: Pending) -> str:
        with self._lock:
            self._purge()
            key = secrets.token_urlsafe(6)
            self._items[key] = (self._clock() + self._ttl, pending)
            while len(self._items) > self._max:
                self._items.popitem(last=False)
            return key

    def get(self, key: str, chat_id: int | None) -> Pending | None:
        """The write behind `key`, only for the chat that created it (None otherwise)."""
        with self._lock:
            self._purge()
            item = self._items.get(key)
            if item is None or chat_id is None or item[1].chat_id != chat_id:
                return None
            return item[1]

    def discard(self, key: str) -> None:
        with self._lock:
            self._items.pop(key, None)

    def __len__(self) -> int:
        with self._lock:
            self._purge()
            return len(self._items)

    def _purge(self) -> None:
        now = self._clock()
        for key in [k for k, (until, _) in self._items.items() if until <= now]:
            del self._items[key]


DRAFT_EXPIRED = "Esse rascunho expirou ou já foi usado. Envie a foto ou mensagem de novo."
DRAFT_CANCELLED = "Ok, descartei esse rascunho. Nada foi gravado."
DRAFT_KEPT = "O rascunho continua aqui: ajuste no Mini App ou cancele."
DRAFT_ADJUST_BUTTON = "🍽️ Ajustar refeição"
FOOD_DRAFT_MAX = 64
FOOD_DRAFT_TTL_S = 30 * 60.0


class FoodDraftStore:
    """Bounded, in-memory store for `propose_food` drafts awaiting confirmation or Mini App adjustment."""

    def __init__(
        self,
        max_size: int = FOOD_DRAFT_MAX,
        ttl_s: float = FOOD_DRAFT_TTL_S,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._max = max_size
        self._ttl = ttl_s
        self._clock = clock
        self._items: OrderedDict[str, tuple[float, int, dict[str, Any]]] = OrderedDict()
        self._lock = threading.Lock()

    def put(self, chat_id: int, draft: dict[str, Any]) -> str:
        with self._lock:
            self._purge()
            # 32 hex characters: the shape of a page's submission id, which it becomes when the
            # draft is adjusted in the Mini App (one request id for either way of confirming).
            key = secrets.token_hex(16)
            while key in self._items:
                key = secrets.token_hex(16)
            self._store(key, chat_id, draft)
            return key

    def restore(self, key: str, chat_id: int, draft: dict[str, Any]) -> None:
        """Puts a claimed draft back under its key, for a write the sheet refused."""
        with self._lock:
            self._purge()
            self._store(key, chat_id, draft)

    def _store(self, key: str, chat_id: int, draft: dict[str, Any]) -> None:
        self._items[key] = (self._clock() + self._ttl, chat_id, copy.deepcopy(draft))
        while len(self._items) > self._max:
            self._items.popitem(last=False)

    def peek(self, key: str, chat_id: int | None) -> dict[str, Any] | None:
        with self._lock:
            self._purge()
            entry = self._items.get(key)
            if entry is None or chat_id is None or entry[1] != chat_id:
                return None
            return copy.deepcopy(entry[2])

    def claim(self, key: str, chat_id: int | None) -> dict[str, Any] | None:
        with self._lock:
            self._purge()
            entry = self._items.get(key)
            if entry is None or chat_id is None or entry[1] != chat_id:
                return None
            del self._items[key]
            return copy.deepcopy(entry[2])

    def __len__(self) -> int:
        with self._lock:
            self._purge()
            return len(self._items)

    def _purge(self) -> None:
        now = self._clock()
        for key in [k for k, (until, _, _) in self._items.items() if until <= now]:
            del self._items[key]


def _outage(response: dict[str, Any]) -> bool:
    """The sheet was down and provably wrote nothing: the only failure that is tried again. A
    write whose outcome is uncertain may have landed, so it is never an outage."""
    if write_outcome(response) != "not_committed":
        return False
    errors = response.get("errors")
    return any(
        isinstance(e, dict) and str(e.get("code", "")) in OUTAGE_CODES
        for e in (errors if isinstance(errors, list) else [])
    )


async def _write(sheet: MiniappSheet, pending: Pending) -> dict[str, Any]:
    """The sheet call, up to 3 attempts while the sheet is unavailable (proven: nothing written),
    all with one request_id. An uncertain answer ends the attempts."""
    response: dict[str, Any] = {}
    for attempt in range(len(RETRY_DELAYS) + 1):
        if attempt:
            await asyncio.sleep(RETRY_DELAYS[attempt - 1])
        args = pending.args
        with request_id_scope(pending.request_id):
            if pending.op == "workout.upsert":
                response = await sheet.upsert_workout(
                    args["date"], args["session"], args["exercises"], args.get("complete")
                )
            elif pending.op == "diary.upsert":
                response = await sheet.upsert_diary(args["date"], args["fields"])
            else:
                response = await sheet.add_food(args["date"], args["meal"], args["items"])
        if not _outage(response):
            break
    return response


def retry_markup(key: str) -> dict[str, Any]:
    return {"inline_keyboard": [[{"text": "🔁 Tentar de novo", "callback_data": f"{buttons.RETRY}:{key}"}]]}


async def _run(sheet: MiniappSheet, pending: Pending, store: PendingStore | None) -> Reply:
    response = await _write(sheet, pending)
    if _outage(response):
        markup = retry_markup(store.put(pending)) if store is not None else None
        return Reply(
            UNAVAILABLE, reply_markup=markup, failed=True, transient=True, write_outcome="not_committed"
        )
    return reply_for(pending.op, response)


async def handle(
    sheet: MiniappSheet,
    raw: str,
    chat_id: int | None,
    today: date,
    pending: PendingStore | None = None,
) -> Reply:
    payload, problems = parse_payload(raw, today)
    if payload is None:
        return Reply("\n".join([NOTHING_SAVED, *(f"• {p}" for p in problems)]))
    if isinstance(payload, TextPayload):
        raise ValueError("text payloads must be routed to the agent, not miniapp.handle")
    if isinstance(payload, WaterPayload):
        op = "diary.upsert"
        fields: dict[str, Any] = (
            {"waterDeltaL": payload.args.waterDeltaL}
            if payload.args.waterDeltaL is not None
            else {"waterL": payload.args.waterL}
        )
        args = {"date": payload.args.date, "fields": fields}
    else:
        # What the page sent, now validated field by field (extra="forbid": nothing else is in there).
        args = json.loads(raw)["args"]
        op = "workout.upsert" if isinstance(payload, WorkoutPayload) else "food.add"
    key = request_id(chat_id, payload.id, op)
    return await _run(sheet, Pending(op, args, key, chat_id), pending)


async def commit_food_draft(
    sheet: MiniappSheet,
    draft: dict[str, Any],
    chat_id: int | None,
    draft_id: str,
    pending: PendingStore | None = None,
) -> Reply:
    """Writes a confirmed `propose_food` draft through the idempotent Mini App retry pipeline."""
    key = request_id(chat_id, draft_id, "food.add")
    return await _run(sheet, Pending("food.add", copy.deepcopy(draft), key, chat_id), pending)


async def retry(sheet: MiniappSheet, key: str, store: PendingStore, chat_id: int | None) -> Reply:
    """The 🔁 button: replays the stored write with its original request_id, in its own chat only."""
    pending = store.get(key, chat_id)
    if pending is None:
        return Reply(EXPIRED)
    reply = await _run(sheet, pending, None)
    if reply.write_outcome in ("committed", "uncertain") or not reply.transient:
        store.discard(key)
    return reply


def reply_for(op: str, response: dict[str, Any]) -> Reply:
    """The reply to a form write, carrying its outcome. `uncertain` gets WRITE_UNCERTAIN alone: no
    retry button and no transient flag, because the write may be in the sheet."""
    outcome = write_outcome(response)
    if outcome == "uncertain":
        return Reply(WRITE_UNCERTAIN, failed=True, write_outcome=outcome)
    if outcome == "not_committed":
        errors = [e for e in (response.get("errors") or []) if isinstance(e, dict)]
        if any(str(e.get("code", "")) in OUTAGE_CODES for e in errors):
            return Reply(UNAVAILABLE, failed=True, transient=True, write_outcome=outcome)
        if any(e.get("path") == "requestId" and e.get("code") == "conflict" for e in errors):
            return Reply(ALREADY_SAVED, failed=True, write_outcome=outcome)
        lines = [NOTHING_SAVED]
        for e in errors:
            line = f"• {e.get('path') or '(raiz)'}: {e.get('message', '')}"
            if e.get("suggestions"):
                line += f" Você quis dizer: {', '.join(str(s) for s in e['suggestions'])}"
            lines.append(line)
        return Reply("\n".join(lines), failed=True, write_outcome=outcome)
    result = response.get("result") or {}
    undone = result.get("undone") is True
    deduplicated = result.get("deduplicated") is True
    try:
        lines = confirmation([(op, result)])
    except (KeyError, TypeError, ValueError) as error:
        log.warning("could not build the confirmation of %s: %s", op, describe(error))
        if undone:
            return Reply(
                "↩️ Este envio já havia sido desfeito e não foi gravado de novo. Confira com /hoje.",
                write_outcome=outcome,
            )
        if deduplicated:
            return Reply(
                "✅ Já estava registrado na planilha (não gravei de novo). Confira com /hoje.",
                write_outcome=outcome,
            )
        return Reply(
            "✅ A planilha aceitou, mas não consegui montar o resumo. Confira com /hoje.",
            write_outcome=outcome,
        )
    if undone:
        detail = "\n" + "\n".join(lines) if lines else ""
        return Reply(
            f"↩️ Este envio já havia sido desfeito e não foi gravado de novo.{detail}",
            html=True,
            reply_markup=None,
            write_outcome=outcome,
        )
    if deduplicated:
        lines = [*lines, "<i>Já estava registrado — não gravei de novo.</i>"]
    text = "\n".join(lines)
    write_id = result.get("writeId")
    markup = buttons.keyboard([write_id]) if write_id else None
    return Reply(text, html=True, reply_markup=markup, write_outcome=outcome)


# ---- bot → page -----------------------------------------------------------------------------------


def _names(values: Any) -> list[str]:
    return [v for v in values if isinstance(v, str) and v] if isinstance(values, list) else []


WEEK_GROUPS_MAX = 20
TACO_NAMES: list[str] = json.loads(files("agent").joinpath("data/foods.taco.names.json").read_text("utf-8"))


def _food_key(text: str) -> str:
    """Foods.key_ / Tabs.normalize_: NFC, whitespace, case; accents are significant."""
    return " ".join(unicodedata.normalize("NFC", text).lower().split())


def _food_values(result: dict[str, Any], out: dict[str, Any], *, inline_foods: bool = False) -> None:
    names = _names(result.get("foods"))
    keys = [_food_key(n) for n in names]
    shared_keys = [_food_key(n) for n in TACO_NAMES]
    shared = set(shared_keys)
    has_table = shared.issubset(keys)
    own = [n for n in names if inline_foods or not has_table or _food_key(n) not in shared]
    # Keep an explicit empty names list: on the old page this safely offers zero own foods.
    if has_table and not inline_foods:
        out["ft"] = "taco4"
        out["foods"] = own
    rows: dict[str, list[Any]] = {}
    for row in result.get("foodTable") or []:
        if not isinstance(row, list) or len(row) != 9 or not isinstance(row[0], str):
            continue
        if any(type(v) not in (int, float) or not math.isfinite(v) or v < 0 for v in row[2:7]):
            continue
        base = unicodedata.normalize("NFC", str(row[1])).strip().lower()
        base = {"grama": "g", "gramas": "g", "gr": "g", "mililitro": "ml", "mililitros": "ml"}.get(base, base)
        if row[2] <= 0 or base not in ("g", "ml"):
            continue
        if (row[7] is not None or row[8] is not None) and (
            not isinstance(row[7], str)
            or not row[7].strip()
            or type(row[8]) not in (int, float)
            or not math.isfinite(row[8])
            or row[8] <= 0
        ):
            continue
        key = _food_key(row[0])
        if keys.count(key) == 1:
            rows[key] = [row[0], base, *row[2:]]
    units: list[str] = []

    def unit_index(unit: str | None) -> int | None:
        if unit is None:
            return None
        if unit not in units:
            units.append(unit)
        return units.index(unit)

    values = []
    for i, name in enumerate(own):
        if _food_key(name) in rows:
            row = rows[_food_key(name)]
            values.append([i, unit_index(row[1]), *row[2:7], unit_index(row[7]), row[8]])
    if values:
        out["fv"] = values
        out["fu"] = units
    if has_table and all(k in rows for k in shared_keys):
        # Names alone cannot prove the sheet still has TACO values: foods.seed skips existing
        # names. The page checks this digest before using the shared file for arithmetic.
        # The name key is hashed with its values, so values cannot be attached to another name.
        data = [
            [k, *(int(v) if type(v) is float and v.is_integer() else v for v in rows[k][1:])]
            for k in shared_keys
        ]
        canonical = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
        out["fh"] = hashlib.sha256(canonical.encode("utf-8")).hexdigest()


FOOD_ALIASES_MAX = 300
FOOD_PORTIONS_MAX = 6
PORTION_LABEL_MAX = 40
PORTION_GRAMS_MAX = 2000


def _food_extras(result: dict[str, Any], out: dict[str, Any]) -> None:
    """`foodExtras` ([name, "alias|alias", [[label, grams]]]) → `fx` ([[index in foods, aliases,
    portions]]). Only with inline food names: the indices point into `out["foods"]`."""
    names = out.get("foods")
    if not isinstance(names, list):
        return
    index = {}
    for i, name in enumerate(names):
        index.setdefault(name, i)
    rows: list[list[Any]] = []
    for row in result.get("foodExtras") or []:
        if not isinstance(row, list) or len(row) != 3 or row[0] not in index:
            continue
        aliases = row[1] if isinstance(row[1], str) and len(row[1]) <= FOOD_ALIASES_MAX else ""
        portions = [
            [p[0], _finite_num(p[1], positive=True)]
            for p in (row[2] if isinstance(row[2], list) else [])[:FOOD_PORTIONS_MAX]
            if isinstance(p, list)
            and len(p) == 2
            and isinstance(p[0], str)
            and 0 < len(p[0]) <= PORTION_LABEL_MAX
            and _finite_num(p[1], positive=True) is not None
            and p[1] <= PORTION_GRAMS_MAX
        ]
        if aliases or portions:
            rows.append([index[row[0]], aliases, portions])
    if rows:
        out["fx"] = rows


def _week(values: Any) -> list[list[Any]]:
    """`recentGroups` as [[group, work sets]] for the body map; anything malformed is left out."""
    out: list[list[Any]] = []
    for row in values if isinstance(values, list) else []:
        if not isinstance(row, dict):
            continue
        group, sets = row.get("group"), _finite_num(row.get("sets"), positive=True)
        if isinstance(group, str) and group and sets is not None:
            out.append([group, sets])
    return out[:WEEK_GROUPS_MAX]


def _finite_num(value: Any, *, positive: bool = False) -> int | float | None:
    if type(value) not in (int, float) or not math.isfinite(value):
        return None
    if value <= 0 if positive else value < 0:
        return None
    rounded = round(float(value), 2)
    return int(rounded) if rounded.is_integer() else rounded


def _daily_goal(result: dict[str, Any]) -> dict[str, int | float]:
    phase = result.get("phase")
    goal = phase.get("goal") if isinstance(phase, dict) else None
    if not isinstance(goal, dict):
        return {}
    out: dict[str, int | float] = {}
    for src, dst in (("kcal", "k"), ("protein", "p"), ("carbs", "c"), ("fat", "g")):
        val = _finite_num(goal.get(src), positive=True)
        if val is not None:
            out[dst] = val
    return out


def _daily_intake(result: dict[str, Any]) -> dict[str, int | float]:
    out: dict[str, int | float] = {}
    totals = result.get("todayTotals")
    if isinstance(totals, dict):
        for src, dst in (("kcal", "k"), ("protein", "p"), ("carbs", "c"), ("fat", "g")):
            val = _finite_num(totals.get(src), positive=False)
            if val is not None:
                out[dst] = val
    if "todayDiary" in result:
        # No row or no water yet is a known zero. Without "w" the page shows only the delta.
        diary = result["todayDiary"]
        raw = diary.get("waterL") if isinstance(diary, dict) else None
        water = 0 if raw is None else _finite_num(raw, positive=False)
        if water is not None:
            out["w"] = water
    return out


def catalog_v1(result: dict[str, Any], *, inline_foods: bool = False) -> dict[str, Any]:
    """The catalog the page receives (short keys, empty fields omitted) from `catalog` result."""
    out: dict[str, Any] = {"v": 1}
    client = result.get("client")
    pairs = (
        ("today", result.get("today")),
        ("tz", result.get("timezone")),
        ("client", client.get("name") if isinstance(client, dict) else None),
        ("next", result.get("nextSession")),
        ("sessions", _names(result.get("sessions"))),
    )
    out.update({k: v for k, v in pairs if v})
    weekly_sessions = result.get("weeklySessions")
    if (
        isinstance(weekly_sessions, list)
        and len(weekly_sessions) == 4
        and all(type(count) is int and 0 <= count < 2**53 for count in weekly_sessions)
    ):
        out["ws"] = weekly_sessions
    plan = []
    for row in result.get("plan") or []:
        if not isinstance(row, dict) or not row.get("exercise"):
            continue
        last = row.get("lastWork")
        item = {
            "s": row.get("session"),
            "e": row.get("exercise"),
            "g": row.get("group"),
            "p": row.get("prescription"),
            "l": last.get("text") if isinstance(last, dict) else None,
        }
        plan.append({k: v for k, v in item.items() if v})
    if plan:
        out["plan"] = plan
    exercises = [
        [e["name"], e.get("group") or ""]
        for e in result.get("exercises") or []
        if isinstance(e, dict) and e.get("name")
    ]
    for key, value in (
        ("ex", exercises),
        ("wk", _week(result.get("recentGroups"))),
        ("foods", _names(result.get("foods"))),
        ("fav", _names(result.get("favorites"))),
        ("meals", _names(result.get("meals"))),
        ("units", _names(result.get("units"))),
    ):
        if value:
            out[key] = value
    _food_values(result, out, inline_foods=inline_foods)
    if inline_foods:
        _food_extras(result, out)
    goal = _daily_goal(result)
    if goal:
        out["goal"] = goal
    day = _daily_intake(result)
    if day:
        out["day"] = day
    return out


def encode_catalog(catalog: dict[str, Any]) -> str:
    compact = json.dumps(catalog, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    compact = compact.encode("utf-8")
    deflate = zlib.compressobj(9, zlib.DEFLATED, -15)
    packed = deflate.compress(compact) + deflate.flush()
    return base64.urlsafe_b64encode(packed).rstrip(b"=").decode("ascii")


def _trim(catalog: dict[str, Any], key: str) -> bool:
    """Drops `key` (`l`/`p` of every plan row, `fv`/`wk`/`day`/`foods`, or `voice`); True if changed."""
    if key == "voice":
        removed = [catalog.pop(k, None) is not None for k in ("vu", "vc", "vx")]
        return any(removed)
    if key == "day":
        removed = [catalog.pop(k, None) is not None for k in ("day", "goal")]
        return any(removed)
    if key in ("fv", "wk", "foods"):
        if key in ("fv", "foods"):
            catalog.pop("fu", None)
        if key == "foods":
            catalog.pop("fv", None)  # indices only make sense with the matching own names
        return catalog.pop(key, None) is not None
    changed = False
    for row in catalog.get("plan") or []:
        changed = row.pop(key, None) is not None or changed
    return changed


class CatalogTooLarge(ValueError):
    """Even without last works, prescriptions, foods and voice the URL does not fit."""

    def __init__(self, length: int, max_len: int) -> None:
        super().__init__(f"link de {length} caracteres, máximo {max_len}")
        self.length = length
        self.max_len = max_len


def keyboard_markup(
    miniapp_url: str,
    catalog_result: dict[str, Any],
    max_len: int = MINIAPP_URL_MAX,
    voice_keys: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], list[str]]:
    """Separate view catalogs in two buttons. Trim only an oversized view, in this order:
    own values, week map, daily balance/goal, last works, prescriptions, own names, voice. Raise if
    either still cannot fit. Add weekly session counts to the resulting workout URL if there is room.
    The old page ignores the new keys and still has everything its launched view needs.
    """
    catalog = catalog_v1(catalog_result)
    common = {k: v for k, v in catalog.items() if k in ("v", "today", "tz", "client")}
    if voice_keys:
        common.update({k: voice_keys[k] for k in ("vu", "vc", "vx") if k in voice_keys})
    workout = {
        **common,
        "view": "workout",
        **{k: v for k, v in catalog.items() if k in ("next", "sessions", "plan", "ex", "wk")},
    }
    food_keys = ("foods", "fav", "meals", "units", "ft", "fv", "fu", "fh", "goal", "day")
    food = {
        **common,
        "view": "food",
        **{k: v for k, v in catalog.items() if k in food_keys},
    }
    dropped: list[str] = []
    workout_prefix = f"{miniapp_url}#v=workout&c="

    def urls() -> tuple[str, str]:
        return (
            workout_prefix + encode_catalog(workout),
            f"{miniapp_url}#v=food&c={encode_catalog(food)}",
        )

    for key in ("fv", "wk", "day", "l", "p", "foods", "voice"):
        if max(len(u) for u in urls()) <= max_len:
            break
        changed = False
        for page, url in zip((workout, food), urls(), strict=True):
            if len(url) > max_len:
                changed = _trim(page, key) or changed
        if changed:
            dropped.append(key)
    workout_url, food_url = urls()
    longest = max(len(workout_url), len(food_url))
    if longest > max_len:
        raise CatalogTooLarge(longest, max_len)
    if "ws" in catalog:
        with_weekly_sessions = workout_prefix + encode_catalog({**workout, "ws": catalog["ws"]})
        if len(with_weekly_sessions) <= max_len:
            workout_url = with_weekly_sessions
    markup = {
        "keyboard": [
            [
                {"text": WORKOUT_BUTTON, "web_app": {"url": workout_url}},
                {"text": FOOD_BUTTON, "web_app": {"url": food_url}},
            ]
        ],
        "is_persistent": True,
        "resize_keyboard": True,
    }
    return markup, dropped


def encode_prefill_food(draft: dict[str, Any], draft_id: str | None = None) -> dict[str, Any]:
    """Compact `df` ({id, d, m, i}) payload shipped inside a Mini App draft URL fragment."""
    items_out: list[dict[str, Any]] = []
    for item in (draft.get("items") or [])[:20]:
        if not isinstance(item, dict):
            continue
        if item.get("food"):
            entry: dict[str, Any] = {"f": item["food"], "q": item["qty"]}
            if item.get("unit"):
                entry["u"] = item["unit"]
            if item.get("measure"):
                entry["ms"] = item["measure"]
            items_out.append(entry)
        elif item.get("favorite"):
            entry = {"fav": item["favorite"]}
            if item.get("portions") is not None:
                entry["p"] = item["portions"]
            items_out.append(entry)
        elif item.get("description"):
            entry = {"ds": item["description"]}
            if item.get("qty") is not None:
                entry["q"] = item["qty"]
            if item.get("unit"):
                entry["u"] = item["unit"]
            items_out.append(entry)
    out: dict[str, Any] = {"id": draft_id} if draft_id else {}
    out.update({"d": draft["date"], "m": draft["meal"], "i": items_out})
    return out


def food_draft_markup(
    miniapp_url: str,
    catalog_result: dict[str, Any],
    draft: dict[str, Any],
    max_len: int = MINIAPP_URL_MAX,
    voice_keys: dict[str, Any] | None = None,
    draft_id: str | None = None,
) -> tuple[dict[str, Any], list[str]]:
    """Reply keyboard with a one-time Food Mini App button pre-filled with `df` (`draft`)."""
    catalog = catalog_v1(catalog_result)
    common = {k: v for k, v in catalog.items() if k in ("v", "today", "tz", "client")}
    if voice_keys:
        common.update({k: voice_keys[k] for k in ("vu", "vc", "vx") if k in voice_keys})
    food_keys = ("foods", "fav", "meals", "units", "ft", "fv", "fu", "fh", "goal", "day")
    food: dict[str, Any] = {
        **common,
        "view": "food",
        **{k: v for k, v in catalog.items() if k in food_keys},
        "df": encode_prefill_food(draft, draft_id),
    }
    dropped: list[str] = []

    def food_url() -> str:
        return f"{miniapp_url}#v=food&c={encode_catalog(food)}"

    for key in ("fv", "day", "foods", "voice"):
        if len(food_url()) <= max_len:
            break
        if _trim(food, key):
            dropped.append(key)
    url = food_url()
    if len(url) > max_len:
        raise CatalogTooLarge(len(url), max_len)
    markup = {
        "keyboard": [[{"text": DRAFT_ADJUST_BUTTON, "web_app": {"url": url}}]],
        "is_persistent": False,
        "resize_keyboard": True,
        "one_time_keyboard": True,
    }
    return markup, dropped
