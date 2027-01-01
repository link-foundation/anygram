"""Bot API transport. Supply an httpx transport for isolated integration tests."""

import json
import math
import re
from collections.abc import AsyncIterator, Awaitable, Callable
from time import monotonic_ns
from typing import Any, Self

import httpx

from ._methods import Methods
from .download import InvalidFile, file_info, transfer
from .portable import (
    flood,
    next_offset,
    retry_milliseconds,
    revoked,
    server_failure,
    stale_poll_offset,
    valid_bot_id,
    valid_provider_failure,
    valid_provider_status,
)
from .upload import Upload as Upload
from .upload import payload


class TelegramError(Exception):
    def __init__(self, stage: str, code: int = 0, wait: int = 0) -> None:
        super().__init__(f"Telegram request failed during {stage}")
        self.stage, self.code = stage, code
        self.retry_after_ms = retry_milliseconds(wait)
        self.ambiguous = not code or server_failure(code)

    def reason(self, *, writing: bool) -> str:
        if writing and self.ambiguous:
            return "uncertain"
        if revoked(self.code):
            return "revoked"
        if self.code == 409:
            return "conflict"
        if server_failure(self.code):
            return "server"
        if flood(self.code) or self.retry_after_ms:
            return "flood"
        if self.code:
            return "rejected"
        return "transport" if self.stage == "transport" else "invalid-response"


def _finite(token: str) -> float:
    number = float(token)
    if not math.isfinite(number):
        raise ValueError("Invalid JSON number")
    return number


def _unique_fields(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Duplicate JSON field")
    return fields


def _result(data: bytes | bytearray, status: int) -> Any:
    return _envelope(data, status)["result"]


def _unique_json(data: bytes | bytearray) -> Any:
    return json.loads(
        data.decode("utf-8"),
        parse_constant=_finite,
        parse_float=_finite,
        object_pairs_hook=_unique_fields,
    )


def _envelope(data: bytes | bytearray, status: int) -> dict[str, Any]:
    try:
        value = _unique_json(data)
    except (ValueError, RecursionError):
        raise TelegramError("response") from None
    if not isinstance(value, dict):
        raise TelegramError("response")
    if (
        status == 200
        and value.get("ok") is True
        and "result" in value
        and "error_code" not in value
    ):
        return value
    params = value.get("parameters", {})
    if (
        value.get("ok") is not False
        or "result" in value
        or not isinstance(params, dict)
    ):
        raise TelegramError("response")
    code = value.get("error_code")
    wait = params.get("retry_after", 0)
    if (
        type(code) is not int
        or type(wait) is not int
        or not valid_provider_failure(code, wait)
        or not valid_provider_status(status, code)
    ):
        raise TelegramError("response")
    raise TelegramError("response", code if status < 500 else status, wait)


def _check_identity(bot_id: object, is_bot: object) -> None:
    if type(bot_id) is not int or not valid_bot_id(bot_id) or is_bot is not True:
        raise TelegramError("response")


class Bot:
    def __init__(
        self, token: str, *, transport: httpx.AsyncBaseTransport | None = None
    ):
        if not re.fullmatch(r"[0-9]+:[A-Za-z0-9_-]+", token):
            raise ValueError("Invalid token")
        # AsyncClient logs complete request URLs at INFO, including bot tokens.
        self._files = f"https://api.telegram.org/file/bot{token}/"
        self._url = f"https://api.telegram.org/bot{token}/"
        self._http = transport or httpx.AsyncHTTPTransport(trust_env=False)
        self._closed = False
        self.methods = Methods(self._request)
        self._active = False

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(self, *args: object) -> None:
        await self.close()

    async def close(self) -> None:
        self._closed = True
        await self._http.aclose()

    async def call(self, method: str, **params: Any) -> Any:
        if not re.fullmatch(r"[a-z][A-Za-z0-9]+", method):
            raise ValueError("Invalid method")
        return await self._request(method, params)

    async def _request(self, method: str, params: dict[str, Any]) -> Any:
        if self._active or self._closed:
            raise RuntimeError("Client closed or busy")
        body = payload(params)
        self._active = True
        try:
            request = httpx.Request(
                "POST",
                self._url + method,
                **body,
                headers={"Accept-Encoding": "identity"},
                extensions={"timeout": httpx.Timeout(60).as_dict()},
            )
            response = await self._http.handle_async_request(request)
            try:
                data = bytearray()
                async for chunk in response.aiter_bytes(65536):
                    data.extend(chunk)
                    if len(data) > 4 << 20:
                        raise TelegramError("response")
                return _result(data, response.status_code)
            finally:
                await response.aclose()
        except (httpx.HTTPError, ValueError, AttributeError, OSError):
            raise TelegramError("transport") from None
        finally:
            self._active = False

    async def download_to(
        self,
        file_id: str,
        consume: Callable[[bytes], Awaitable[None]],
        *,
        max_bytes: int,
    ) -> int:
        """Await each sink write. Only a returned count indicates completion."""
        if not isinstance(file_id, str) or not file_id or not callable(consume):
            raise ValueError("Invalid download")
        if type(max_bytes) is not int or not 0 <= max_bytes < 2**53:
            raise ValueError("Invalid download limit")
        info = await self.call("getFile", file_id=file_id)
        self._active = True
        try:
            path, size = file_info(info, max_bytes)
            return await transfer(
                self._http, self._files + path, size, max_bytes, consume
            )
        except (ValueError, InvalidFile):
            raise TelegramError("response") from None
        except (httpx.HTTPError, OSError):
            raise TelegramError("transport") from None
        finally:
            self._active = False

    async def get_me(self) -> dict[str, Any]:
        me = await self.call("getMe")
        if not isinstance(me, dict):
            raise TelegramError("response")
        _check_identity(me.get("id"), me.get("is_bot"))
        return me

    async def send_message(self, chat_id: int | str, text: str, **options: Any) -> Any:
        return await self.methods.send_message(chat_id=chat_id, text=text, **options)

    async def updates(self, offset: int = 0) -> AsyncIterator[dict[str, Any]]:
        """Request the next item only after committing the previous one."""
        received = monotonic_ns()
        while True:
            if offset > 0 and stale_poll_offset(
                (monotonic_ns() - received) // 1_000_000
            ):
                offset = 0
            batch = await self.call("getUpdates", offset=offset, limit=32, timeout=25)
            if not isinstance(batch, list) or len(batch) > 32:
                raise TelegramError("response")
            if batch:
                received = monotonic_ns()
            for update in batch:
                key = update.get("update_id") if isinstance(update, dict) else None
                if type(key) is not int or not offset <= key < 2**63 - 1:
                    raise TelegramError("response")
                yield update
                offset = next_offset(key)
