"""Unicode hygiene for request JSON.

`json.loads` accepts escapes such as "\\ud800" that decode to a lone UTF-16 surrogate: a `str`
that cannot be encoded as UTF-8. Once one is inside a key or value it breaks every later step
that encodes text (the JSON response, SQLite binds, logs), so request bodies carrying one are
refused at the parse point, the same way as malformed JSON.
"""

from __future__ import annotations

import re

_SURROGATE = re.compile("[\ud800-\udfff]")


def has_lone_surrogate(value: object) -> bool:
    """True when any string in *value* (dict keys included, at any depth) holds a surrogate code
    point. A valid escaped pair such as "\\ud83d\\udcaa" is decoded by `json` into one character
    and does not count. Iterative, so a deeply nested document cannot exhaust the stack."""
    stack: list[object] = [value]
    while stack:
        item = stack.pop()
        if isinstance(item, str):
            if _SURROGATE.search(item):
                return True
        elif isinstance(item, dict):
            for key, inner in item.items():
                stack.append(key)
                stack.append(inner)
        elif isinstance(item, list | tuple):
            stack.extend(item)
    return False


def is_lone_surrogate_error(exc: UnicodeEncodeError) -> bool:
    """True when *exc* is UTF-8 refusing a surrogate code point: the only encoding failure that
    untrusted text can cause (response JSON, SQLite binds). Anything else is a server bug."""
    codec = exc.encoding.lower().replace("-", "").replace("_", "")
    return codec == "utf8" and "surrogate" in exc.reason
