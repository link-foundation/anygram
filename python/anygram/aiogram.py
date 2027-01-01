"""Optional aiogram binding. The caller owns its session and polling."""

from collections.abc import Awaitable
from functools import lru_cache
from typing import Any, ClassVar, TypeVar, cast

from aiogram import Bot
from aiogram.client.session.aiohttp import AiohttpSession
from aiogram.exceptions import (
    TelegramBadRequest,
    TelegramConflictError,
    TelegramForbiddenError,
    TelegramRetryAfter,
    TelegramUnauthorizedError,
)
from aiogram.methods import GetMe, SendMessage, TelegramMethod
from aiogram.types import BotFullInfo, BufferedInputFile, Message
from aiohttp import ClientTimeout

from . import TelegramError, _envelope
from ._bot_sdk import checked_bot, checked_message, sdk_fields
from ._methods import Methods

T = TypeVar("T")


async def _call(operation: Awaitable[T]) -> T:
    try:
        return await operation
    except TelegramError:
        raise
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

    async def _dispatch(self, request: TelegramMethod[T]) -> T:
        session = self.sdk.session
        if (
            not isinstance(session, AiohttpSession)
            or type(session).make_request is not AiohttpSession.make_request
        ):
            # Explicitly supplied transports own their I/O and retry policy.
            return await self.sdk(request)

        # Keep aiogram's session, middleware, multipart encoding and typed
        # results. Its default session.post follows redirects, including 307.
        attempted = False

        async def post(bot: Bot, method: TelegramMethod[T]) -> T:
            nonlocal attempted
            if attempted:
                raise TelegramError("transport")
            attempted = True
            client = await session.create_session()
            url = session.api.api_url(token=bot.token, method=method.__api_method__)
            async with client.post(
                url,
                data=session.build_form_data(bot, method),
                timeout=ClientTimeout(total=session.timeout),
                allow_redirects=False,
            ) as response:
                data = bytearray()
                async for chunk in response.content.iter_chunked(65536):
                    data.extend(chunk)
                    if len(data) > 4 << 20:
                        raise TelegramError("response")
                _envelope(data, response.status)
                parsed = session.check_response(
                    bot, method, response.status, data.decode()
                )
                return cast(T, parsed.result)

        # aiogram 3.34 annotates the middleware callback as Response[T],
        # but BaseSession.__call__ passes the unwrapped T to the middleware.
        wrap = cast(Any, session.middleware.wrap_middlewares)
        return cast(T, await wrap(post)(self.sdk, request))

    async def _request(self, method: str, params: dict[str, Any]) -> Any:
        fields = sdk_fields(params, BufferedInputFile, inline=True)
        for key, value in fields.items():
            if isinstance(value, str) and value == "":
                fields[key] = _EmptyField()
        request = _method(method)(**fields)
        return await _call(self._dispatch(request))

    async def get_me(self) -> BotFullInfo:
        return checked_bot(await _call(self._dispatch(GetMe())), BotFullInfo)

    async def send_message(self, chat_id: int, text: str) -> Message:
        item = await _call(
            self._dispatch(SendMessage(chat_id=chat_id, text=text, parse_mode=None))
        )
        return checked_message(item, Message, chat_id, text)
