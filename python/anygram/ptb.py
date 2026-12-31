"""Optional python-telegram-bot binding. The caller manages Bot initialization."""

from collections.abc import Awaitable
from datetime import timedelta
from typing import TypeVar

from telegram import Bot, Message, User
from telegram.error import (
    BadRequest,
    ChatMigrated,
    Conflict,
    Forbidden,
    InvalidToken,
    RetryAfter,
)

from . import TelegramError
from ._bot_sdk import checked_message

T = TypeVar("T")


async def _call(operation: Awaitable[T]) -> T:
    try:
        return await operation
    except RetryAfter as error:
        wait = error.retry_after
        if isinstance(wait, timedelta):
            if wait.microseconds:
                raise TelegramError("response") from None
            wait = wait // timedelta(seconds=1)
        if type(wait) is not int or not 0 <= wait < 2**31:
            raise TelegramError("response") from None
        raise TelegramError("response", 429, wait) from None
    except (BadRequest, ChatMigrated):
        raise TelegramError("response", 400) from None
    except InvalidToken:
        raise TelegramError("response", 401) from None
    except Forbidden:
        raise TelegramError("response", 403) from None
    except Conflict:
        raise TelegramError("response", 409) from None
    except Exception:  # noqa: BLE001 - the SDK can include private data in errors
        raise TelegramError("transport") from None


class PythonTelegramBot:
    def __init__(self, sdk: Bot):
        self.sdk = sdk

    async def get_me(self) -> User:
        return await _call(self.sdk.get_me())

    async def send_message(self, chat_id: int, text: str) -> Message:
        item = await _call(self.sdk.send_message(chat_id, text, parse_mode=None))
        return checked_message(item, Message, chat_id, text)
