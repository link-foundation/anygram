"""Optional aiogram binding. The caller owns its session and polling."""

from collections.abc import Awaitable
from typing import TypeVar

from aiogram import Bot
from aiogram.exceptions import (
    TelegramBadRequest,
    TelegramConflictError,
    TelegramForbiddenError,
    TelegramRetryAfter,
    TelegramUnauthorizedError,
)
from aiogram.types import BotFullInfo, Message

from . import TelegramError
from .portable import server_message_id

T = TypeVar("T")


async def _call(operation: Awaitable[T]) -> T:
    try:
        return await operation
    except TelegramRetryAfter as error:
        if not 0 <= error.retry_after < 2**31:
            raise TelegramError("response") from None
        raise TelegramError("response", 429, error.retry_after) from None
    except TelegramBadRequest:
        raise TelegramError("response", 400) from None
    except TelegramUnauthorizedError:
        raise TelegramError("response", 401) from None
    except TelegramForbiddenError:
        raise TelegramError("response", 403) from None
    except TelegramConflictError:
        raise TelegramError("response", 409) from None
    except Exception:  # noqa: BLE001 - redact arbitrary SDK middleware errors
        # Do not include SDK URLs, user data or provider bodies in diagnostics.
        raise TelegramError("transport") from None


class Aiogram:
    def __init__(self, sdk: Bot):
        self.sdk = sdk

    async def get_me(self) -> BotFullInfo:
        return await _call(self.sdk.get_me())

    async def send_message(self, chat_id: int, text: str) -> Message:
        item = await _call(self.sdk.send_message(chat_id, text, parse_mode=None))
        if (
            not isinstance(item, Message)
            or item.chat.id != chat_id
            or item.text != text
            or not server_message_id(item.message_id)
        ):
            raise TelegramError("response")
        return item
