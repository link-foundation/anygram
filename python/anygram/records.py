"""Single-line Anygram records. Only explicit identities can form graph edges."""

import base64
import json
import math
import re
from dataclasses import dataclass
from typing import Any, Literal

from links_notation import Parser
from links_notation.parser import ParseError

from .portable import valid_record_depth, valid_record_shape, valid_record_size

Format = Literal["lino", "json"]
UNDEFINED = object()
_SAFE = 2**53 - 1


class Integer(int):
    """Preserve the explicit integer tag even for small Telegram identifiers."""


@dataclass
class File:
    data: bytes | bytearray
    name: str | object = UNDEFINED
    mime_type: str | object = UNDEFINED


def _check(text: str, fmt: Format) -> None:
    if fmt not in ("json", "lino") or not valid_record_size(len(text.encode())):
        raise ValueError
    if fmt == "lino" and re.search(r"[^a-zA-Z0-9_+/:=() .{}~-]", text):
        raise ValueError
    depth = nodes = 0
    quoted = escaped = False
    for c in text:
        if escaped:
            escaped = False
        elif quoted and c == "\\":
            escaped = True
        elif c == '"':
            quoted = not quoted
        elif not quoted and c in "([{":
            nodes += 1
            depth += 1
            if not valid_record_shape(depth, nodes):
                raise ValueError
        elif not quoted and c in ")]}":
            depth -= 1
            if depth < 0:
                raise ValueError
    if depth or quoted:
        raise ValueError


def _key(key: str) -> int:
    if type(key) is not str or key == "__proto__":
        raise ValueError
    if re.fullmatch(r"0|[1-9][0-9]{0,9}", key):
        return min(int(key), 4294967295)
    return 4294967295


def _b64(value: bytes | bytearray) -> str:
    return base64.b64encode(value).decode()


def _pack(root: Any) -> Any:
    # A shared value needs a definition at its first appearance. Count
    # references before walking the graph in JavaScript property order.
    repeated: set[int] = set()
    seen: set[int] = set()
    names: dict[int, str] = {}

    def walk(v: Any, scan: bool, depth: int = 0) -> Any:
        if not valid_record_depth(depth):
            raise ValueError
        if v is UNDEFINED:
            return ["undefined"]
        if v is None or type(v) in (str, bool):
            return v
        if isinstance(v, int):
            if type(v) is int and abs(v) <= _SAFE:
                return v
            if abs(v) >= 10**128:
                raise ValueError
            return ["integer", str(int(v))]
        if type(v) is float:
            if (
                not math.isfinite(v)
                or abs(v) > _SAFE
                or (v == 0 and math.copysign(1, v) < 0)
            ):
                raise ValueError
            return int(v) if v.is_integer() else v
        key = id(v)
        if scan:
            if key in seen:
                repeated.add(key)
                return None
            seen.add(key)
        if key in names:
            return ["ref", names[key]]
        if not scan and key in repeated:
            names[key] = f"obj_{len(names)}"

        def child(item: Any) -> Any:
            return walk(item, scan, depth + 1)

        result: Any
        if type(v) is dict:
            result = {k: child(v[k]) for k in sorted(v, key=_key)}
        elif type(v) is list:
            result = ["list", [child(item) for item in v]]
        elif isinstance(v, (bytes, bytearray)):
            result = ["bytes", "" if scan else _b64(v)]
        elif isinstance(v, File) and isinstance(v.data, (bytes, bytearray)):
            if any(
                x is not UNDEFINED and type(x) is not str for x in (v.name, v.mime_type)
            ):
                raise ValueError
            result = ["file", child(v.data), child(v.name), child(v.mime_type)]
        else:
            raise ValueError
        return ["define", names[key], result] if key in names else result

    walk(root, True)
    return walk(root, False)


def _number(v: float) -> str:
    raw = repr(v)
    if "e" not in raw:
        return raw
    digits, exponent = raw.split("e")
    if int(exponent) < -6:
        return f"{digits}e{int(exponent)}"
    from decimal import Decimal

    return format(Decimal(raw), "f")


def _render(v: Any, lino: bool, members: bool = False) -> str:
    if type(v) is float:
        return f"(float {_number(v)})" if lino else _number(v)
    if isinstance(v, dict):
        if lino:
            return (
                "(object"
                + "".join(
                    f" ({_render(k, True)} {_render(x, True)})" for k, x in v.items()
                )
                + ")"
            )
        return (
            "{"
            + ",".join(
                _render(k, False) + ":" + _render(x, False) for k, x in v.items()
            )
            + "}"
        )
    if isinstance(v, list):
        if not lino:
            return "[" + ",".join(_render(x, False) for x in v) + "]"
        if not members:
            if v[0] == "define":
                return f"({v[1]}: " + _render(v[2], True)[1:]
            if v[0] == "ref":
                return v[1]
            if v[0] == "undefined":
                return "(undefined)"
        return (
            "(array"
            + "".join(
                " " + _render(x, True, not members and i == 1 and v[0] == "list")
                for i, x in enumerate(v)
            )
            + ")"
        )
    if not lino:
        return json.dumps(v, ensure_ascii=False)
    if type(v) is str:
        return "(str " + (_b64(v.encode()) or "~1{}") + ")"
    if v is None:
        return "(null)"
    if type(v) is bool:
        return "(bool true)" if v else "(bool false)"
    return f"(int {v})"


def _link(link: Any) -> Any:
    if not link.values:
        return ["ref", link.id]
    marker, *items = link.values
    kind = marker.id
    value: Any
    if kind == "array":
        value = [_link(x) for x in items]
    elif kind == "object":
        value = {_link(x.values[0]): _link(x.values[1]) for x in items}
    elif kind == "str":
        return base64.b64decode(items[0].id, validate=True).decode()
    elif kind == "null":
        return None
    elif kind == "undefined":
        return ["undefined"]
    elif kind in ("bool", "float", "int"):
        return json.loads(items[0].id)
    else:
        raise ValueError
    return ["define", link.id, value] if link.id else value


def _restore(root: Any) -> Any:
    memo: dict[str, Any] = {}

    def visit(v: Any, name: str | None = None) -> Any:
        def save(result: Any) -> Any:
            if name is not None:
                if name in memo:
                    raise ValueError
                memo[name] = result
            return result

        if isinstance(v, dict):
            output = save({})
            output.update((k, visit(x)) for k, x in v.items())
            return output
        if not isinstance(v, list):
            return v
        match v:
            case ["define", str(key), body]:
                return visit(body, key)
            case ["ref", str(key)]:
                return memo[key]
            case ["undefined"]:
                return UNDEFINED
            case ["integer", str(number)] if len(number) <= 129:
                return Integer(number)
            case ["bytes", str(raw)]:
                return save(bytearray(base64.b64decode(raw, validate=True)))
            case ["file", data, filename, mime]:
                return save(File(visit(data), visit(filename), visit(mime)))
            case ["list", list(items)]:
                array = save([])
                array.extend(visit(x) for x in items)
                return array
        raise ValueError

    return visit(root)


def encode_record(value: Any, fmt: Format = "lino") -> str:
    try:
        result = _render(_pack(value), fmt == "lino")
        _check(result, fmt)
        return result
    except (
        ValueError,
        TypeError,
        ArithmeticError,
        RecursionError,
        LookupError,
        ParseError,
        AttributeError,
    ):
        raise ValueError("Invalid Anygram record") from None


def decode_record(text: str, fmt: Format = "lino") -> Any:
    try:
        _check(text, fmt)
        packed = json.loads(text) if fmt == "json" else _link(Parser().parse(text)[0])
        result = _restore(packed)
        if encode_record(result, fmt) == text:
            return result
    except (
        ValueError,
        TypeError,
        ArithmeticError,
        RecursionError,
        LookupError,
        ParseError,
        AttributeError,
    ):
        raise ValueError("Invalid Anygram record") from None
    raise ValueError("Invalid Anygram record")
