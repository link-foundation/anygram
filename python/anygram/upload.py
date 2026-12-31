"""Bounded, caller-owned file values for multipart Bot API calls."""

import json
import re
from dataclasses import dataclass, field
from typing import Any

from .portable import fits_chunk


@dataclass(frozen=True, slots=True)
class Upload:
    filename: str
    data: bytes = field(repr=False)


def payload(params: dict[str, Any]) -> dict[str, Any]:
    if not any(isinstance(value, Upload) for value in params.values()):
        return {"json": params}
    files: dict[str, tuple[str, bytes, str]] = {}
    fields = {}
    used = 0
    for key, value in params.items():
        if not re.fullmatch(r"[A-Za-z_][A-Za-z_0-9]{0,127}", key):
            raise ValueError("Invalid multipart field")
        if isinstance(value, Upload):
            if (
                not isinstance(value.filename, str)
                or not re.fullmatch(
                    r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}", value.filename
                )
                or not isinstance(value.data, bytes)
                or not value.data
                or len(files) >= 1000
                or not fits_chunk(used, len(value.data), 64 << 20)
            ):
                raise ValueError("Invalid upload")
            used += len(value.data)
            files[key] = (value.filename, value.data, "application/octet-stream")
        elif value is not None:
            fields[key] = (
                value
                if isinstance(value, str)
                else json.dumps(
                    value, ensure_ascii=False, allow_nan=False, separators=(",", ":")
                )
            )
    return {"data": fields, "files": files}
