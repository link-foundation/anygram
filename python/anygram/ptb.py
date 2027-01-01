"""Optional python-telegram-bot binding. The caller manages Bot initialization."""

from collections.abc import Awaitable
from datetime import timedelta
from typing import Any, TypeVar

from telegram import Bot, InputFile, Message, User
from telegram.error import (
    BadRequest,
    ChatMigrated,
    Conflict,
    Forbidden,
    InvalidToken,
    RetryAfter,
)
from telegram.request import HTTPXRequest

from . import TelegramError
from ._bot_sdk import checked_bot, checked_message, sdk_fields
from ._methods import Methods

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
        self.methods = Methods(self._request)

    def _check_transport(self, method: str) -> None:
        # PTB 22.8 uses independent HTTP clients for polling and other calls.
        # Check each at dispatch without changing the caller's configuration.
        request = self.sdk._request[0] if method == "getUpdates" else self.sdk.request
        if isinstance(request, HTTPXRequest) and request._client.follow_redirects:
            raise TelegramError("transport")

    async def _request(self, method: str, params: dict[str, Any]) -> Any:
        # PTB 22.8's ExtBot._insert_defaults assumes media contains SDK
        # objects with .parse_mode, even for a JSON-encoded media field.
        # Enter the SDK after default insertion and before rate limiting,
        # request preparation and selection of the separate polling pool.
        self._check_transport(method)
        fields = sdk_fields(
            params, lambda data, name: InputFile(data, filename=name), inline=False
        )
        return await _call(self.sdk._do_post(method, data=fields))

    async def get_me(self) -> User:
        self._check_transport("getMe")
        return checked_bot(await _call(self.sdk.get_me()), User)

    async def send_message(self, chat_id: int, text: str) -> Message:
        self._check_transport("sendMessage")
        item = await _call(self.sdk.send_message(chat_id, text, parse_mode=None))
        return checked_message(item, Message, chat_id, text)
