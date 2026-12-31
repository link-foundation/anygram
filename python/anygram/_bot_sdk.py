"""Validate plain-text replies before exposing the original typed SDK object."""

import json
from collections.abc import Callable
from typing import Any, TypeVar

from . import TelegramError
from .portable import server_message_id, valid_bot_id
from .upload import Upload, payload

T = TypeVar("T")


def checked_bot(item: object, model: type[T]) -> T:
    bot_id = getattr(item, "id", None)
    if (
        not isinstance(item, model)
        or type(bot_id) is not int
        or not valid_bot_id(bot_id)
        or getattr(item, "is_bot", None) is not True
    ):
        raise TelegramError("response")
    return item


def checked_message(item: object, model: type[T], chat_id: int, text: str) -> T:
    peer = getattr(getattr(item, "chat", None), "id", None)
    message_id = getattr(item, "message_id", None)
    if (
        not isinstance(item, model)
        or type(peer) is not int
        or peer != chat_id
        or getattr(item, "text", None) != text
        or type(message_id) is not int
        or not server_message_id(message_id)
    ):
        raise TelegramError("response")
    return item


_FILE_FIELDS = frozenset(
    [
        "certificate",
        "photo",
        "live_photo",
        "audio",
        "thumbnail",
        "document",
        "video",
        "cover",
        "animation",
        "voice",
        "video_note",
        "sticker",
        "media",
    ]
)


def sdk_fields(
    params: dict[str, Any], file: Callable[[bytes, str], Any], *, inline: bool
) -> dict[str, Any]:
    """Validate once. aiogram names files itself, PTB retains top-level names."""
    body = payload(params)
    if "json" in body:
        # Named calls accept JSON and bounded Upload values. Prevent a native
        # file object or path reader bypassing the shared upload budget.
        json.dumps(params, allow_nan=False)
    files = {
        key: file(data, filename)
        for key, (filename, data, _) in body.get("files", {}).items()
    }
    used: set[str] = set()

    def resolve(key: str, value: Any) -> Any:
        if isinstance(value, dict):
            return {k: resolve(k, v) for k, v in value.items()}
        if isinstance(value, (tuple, list)):
            return [resolve(key, item) for item in value]
        if (
            key in _FILE_FIELDS
            and isinstance(value, str)
            and value.startswith("attach://")
        ):
            field = value[9:]
            if field not in files or (inline and field in used):
                raise ValueError("Missing or repeated upload reference")
            used.add(field)
            if inline:
                return files[field]
        return value

    values = {
        k: resolve(k, v)
        for k, v in params.items()
        if v is not None and not isinstance(v, Upload)
    }
    values.update({k: v for k, v in files.items() if not inline or k not in used})
    return values
