"""Opt-in pyTelegramBotAPI 4.38.1 transport for a dedicated asyncio thread."""

import asyncio
import json
import logging
import re
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Any, Self

import aiohttp
from telebot import asyncio_helper as helper  # type: ignore[import-untyped]
from telebot import types
from telebot.async_telebot import AsyncTeleBot  # type: ignore[import-untyped]

from . import TelegramError, _envelope
from ._bot_sdk import checked_bot, checked_message, sdk_fields
from ._methods import Methods


class _Response:
    """Give the SDK the original envelope only after status and size checks."""

    def __init__(self, data: bytearray, status: int):
        self.status = status
        self.value = _envelope(data, status)

    async def json(self, *, encoding: str) -> dict[str, Any]:
        return self.value


class _Session:
    """The SDK owns one slot per thread. Never forward an unrelated request."""

    def __init__(self, client: aiohttp.ClientSession):
        self.client = client
        self._loop = asyncio.get_running_loop()
        self.task = asyncio.current_task()

    @property
    def closed(self) -> bool:
        return self.client.closed

    @asynccontextmanager
    async def request(self, **kwargs: Any) -> AsyncIterator[_Response]:
        if asyncio.current_task() is not self.task:
            raise RuntimeError("Dedicated pyTelegramBotAPI session required")
        async with self.client.request(**kwargs, allow_redirects=False) as response:
            data = bytearray()
            async for chunk in response.content.iter_chunked(65536):
                data.extend(chunk)
                if len(data) > 4 << 20:
                    raise TelegramError("response")
            yield _Response(data, response.status)


class PyTelegramBot:
    def __init__(self, sdk: AsyncTeleBot):
        if not re.fullmatch(r"[0-9]+:[A-Za-z0-9_-]+", sdk.token):
            raise ValueError("Invalid token")
        self.sdk = sdk
        self._token = sdk.token
        self._client: aiohttp.ClientSession | None = None
        self.methods = Methods(self._request)

    async def __aenter__(self) -> Self:
        if self._client is not None:
            raise RuntimeError("Client already open")
        self._client = aiohttp.ClientSession(
            cookie_jar=aiohttp.DummyCookieJar(),
            headers={"Accept-Encoding": "identity"},
            auto_decompress=False,
        )
        return self

    async def __aexit__(self, *args: object) -> None:
        if self._client is not None:
            await self._client.close()
            self._client = None

    async def _call(self, invoke: Callable[[], Awaitable[Any]]) -> Any:
        manager = helper.session_manager
        if (
            self._client is None
            or manager.session is not None
            or self.sdk.token != self._token
            or self.sdk.parse_mode is not None
            or self.sdk.disable_web_page_preview is not None
            or self.sdk.disable_notification is not None
            or self.sdk.protect_content is not None
            or helper.RETRY_ON_ERROR
            or helper.proxy is not None
            or helper.API_URL != "https://api.telegram.org/bot{0}/{1}"
            or helper.logger.isEnabledFor(logging.DEBUG)
        ):
            raise RuntimeError("Expected a dedicated, open, plain-text SDK client")
        session = _Session(self._client)
        manager.session = session
        try:
            return await invoke()
        except TelegramError:
            raise
        except Exception:  # noqa: BLE001 - SDK errors may include tokens and files
            raise TelegramError("transport") from None
        finally:
            if manager.session is session:
                manager.session = None

    async def _request(self, method: str, params: dict[str, Any]) -> Any:
        fields = sdk_fields(params, lambda data, name: (name, data), inline=False)
        files = {
            key: fields.pop(key) for key in params if isinstance(fields.get(key), tuple)
        }
        # The SDK otherwise stringifies booleans as Python literals and
        # consumes the polling timeout as a transport option.
        values = {
            key: value if isinstance(value, str) else json.dumps(value, allow_nan=False)
            for key, value in fields.items()
        }
        return await self._call(
            lambda: helper._process_request(
                self._token,
                method,
                method="post",
                params=values,
                files=files,
                request_timeout=60,
            )
        )

    async def get_me(self) -> types.BotFullInfo:
        return checked_bot(await self._call(self.sdk.get_me), types.BotFullInfo)

    async def send_message(self, chat_id: int, text: str) -> types.Message:
        item = await self._call(lambda: self.sdk.send_message(chat_id, text))
        return checked_message(item, types.Message, chat_id, text)
