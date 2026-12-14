"""Report voluntary Shape survey totals from an authorized offline SQLite backup."""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
import time
from contextlib import closing
from pathlib import Path
from typing import Any

MIN_GROUP = 5
CHANNELS = ("community", "professional", "invitation", "search", "other", "skip")


def report(snapshot: Path) -> dict[str, Any]:
    """No arbitrarily chosen time window, group filters, account data or small cohorts."""
    path = snapshot.resolve(strict=True)
    if not path.is_file() or any(Path(str(path) + ext).exists() for ext in ("-wal", "-shm", "-journal")):
        raise ValueError("offline backup required")
    now = int(time.time())
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("PRAGMA trusted_schema=OFF")
        if db.execute("PRAGMA user_version").fetchone()[0] < 15:
            raise ValueError("schema version")
        by_price = db.execute(
            """
            SELECT p.price_cents, COUNT(*), SUM(p.choice='consider'), SUM(p.choice='unsure'),
                   SUM(p.choice='free')
            FROM shape_pilot_interest p JOIN users u ON u.id=p.user_id
            WHERE p.expires_at>? AND u.is_active=1
              AND typeof(p.price_cents)='integer' AND p.price_cents BETWEEN 1 AND 999999
              AND p.choice IN ('consider','unsure','free')
            GROUP BY p.price_cents HAVING COUNT(*)>=? ORDER BY p.price_cents
            """,
            (now, MIN_GROUP),
        ).fetchall()
        by_channel = db.execute(
            """
            SELECT p.channel, COUNT(*) FROM shape_pilot_interest p JOIN users u ON u.id=p.user_id
            WHERE p.expires_at>? AND u.is_active=1 AND p.choice IN ('consider','unsure','free')
              AND typeof(p.price_cents)='integer' AND p.price_cents BETWEEN 1 AND 999999
            GROUP BY p.channel HAVING COUNT(*)>=? ORDER BY p.channel
            """,
            (now, MIN_GROUP),
        ).fetchall()
    return {
        "minimo_por_grupo": MIN_GROUP,
        "por_preco": [
            {
                "centavos": cents,
                "respostas": n,
                "consideraria": yes,
                "indecisos": maybe,
                "gratuito": free,
            }
            for cents, n, yes, maybe, free in by_price
        ],
        "por_canal": {channel: n for channel, n in by_channel if channel in CHANNELS},
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Pesquisa do Shape em cópia SQLite v15+ fechada.")
    parser.add_argument("--copia", type=Path, required=True, help="Backup autorizado, separado do serviço")
    args = parser.parse_args()
    try:
        summary = report(args.copia)
    except (OSError, ValueError, RuntimeError, sqlite3.Error):
        print("Não foi possível ler a cópia. Verifique o formato e a versão do backup.", file=sys.stderr)
        return 2
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
