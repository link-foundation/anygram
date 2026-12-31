"""Validate plain-text replies before exposing the original typed SDK object."""

from typing import TypeVar

from . import TelegramError
from .portable import server_message_id

T = TypeVar("T")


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
