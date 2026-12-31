"""Optional aiogram binding. The caller owns its session and polling."""

from collections.abc import Awaitable
from functools import lru_cache
from typing import Any, ClassVar, TypeVar

from aiogram import Bot
from aiogram.exceptions import (
    TelegramBadRequest,
    TelegramConflictError,
    TelegramForbiddenError,
    TelegramRetryAfter,
    TelegramUnauthorizedError,
)
from aiogram.methods import TelegramMethod
from aiogram.types import BotFullInfo, BufferedInputFile, Message

from . import TelegramError
from ._bot_sdk import checked_bot, checked_message, sdk_fields
from ._methods import Methods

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


@lru_cache(maxsize=194)
def _method(name: str) -> type[TelegramMethod[Any]]:
    # The generated bindings own the endpoint. Return plain JSON so a typed
    # model cannot erase future result fields or coerce a malformed result.
    class Named(TelegramMethod[Any]):
        __api_method__: ClassVar[str] = name
        __returning__: ClassVar[Any] = Any

    return Named


class _EmptyField(str):
    """Keep the zero-length string through aiogram 3.34's truthiness filter."""

    def __bool__(self) -> bool:
        return True


class Aiogram:
    def __init__(self, sdk: Bot):
        self.sdk = sdk
        self.methods = Methods(self._request)

    async def _request(self, method: str, params: dict[str, Any]) -> Any:
        fields = sdk_fields(params, BufferedInputFile, inline=True)
        for key, value in fields.items():
            if isinstance(value, str) and value == "":
                fields[key] = _EmptyField()
        request = _method(method)(**fields)
        return await _call(self.sdk(request))

    async def get_me(self) -> BotFullInfo:
        return checked_bot(await _call(self.sdk.get_me()), BotFullInfo)

    async def send_message(self, chat_id: int, text: str) -> Message:
        item = await _call(self.sdk.send_message(chat_id, text, parse_mode=None))
        return checked_message(item, Message, chat_id, text)
