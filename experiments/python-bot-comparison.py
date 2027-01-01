"""Compare installed clients on Linux, each in a fresh interpreter, without a network."""

import asyncio
import json
import os
import subprocess
import sys
from contextlib import asynccontextmanager
from datetime import timedelta
from pathlib import Path
from resource import RUSAGE_SELF, getrusage
from time import perf_counter_ns
from unittest.mock import patch

import aiogram
import aiohttp
import httpx
import telegram
from aiogram.client.session.base import BaseSession
from aiogram.exceptions import TelegramRetryAfter
from anygram import Bot, TelegramError
from anygram.aiogram import Aiogram
from anygram.ptb import PythonTelegramBot
from anygram.telebot import PyTelegramBot
from telebot import asyncio_helper as helper  # type: ignore[import-untyped]
from telebot.async_telebot import AsyncTeleBot  # type: ignore[import-untyped]
from telegram.error import RetryAfter
from telegram.request import BaseRequest

os.environ["PTB_TIMEDELTA"] = "true"
CHAT = -1001234567890
TEXT = "🙂"
TOKEN = "1:fixture"
ROUTES = [
    ("native", "anygram"),
    ("aiogram", "original"),
    ("aiogram", "anygram"),
    ("ptb", "original"),
    ("ptb", "anygram"),
    ("telebot", "original"),
    ("telebot", "anygram"),
]
WIRE = json.loads(
    (Path(__file__).parents[1] / "contracts/bot-wire.json").read_text(encoding="utf-8")
)
BODIES = [json.dumps(value).encode() for value in WIRE]


class Exchange:
    def __init__(self):
        self.calls = []

    def respond(self, method, chat=None, text=None):
        self.calls.append((method, chat, text))
        n = len(self.calls)
        if n == 1:
            assert method == "getMe"
            return 200, BODIES[3]
        assert (method, chat, text) == ("sendMessage", CHAT, TEXT)
        # Warm up once, time 20 calls, refuse one, allow the next, then return
        # the right text and message ID for a different destination.
        if n == 23:
            return 429, BODIES[1]
        return 200, BODIES[2 if n == 25 else 0]

    def native(self, request):
        data = json.loads(request.content)
        status, body = self.respond(
            request.url.path.rsplit("/", 1)[1], data.get("chat_id"), data.get("text")
        )
        return httpx.Response(status, content=body)


class AiogramSession(BaseSession):
    def __init__(self, exchange):
        super().__init__()
        self.exchange = exchange
        self.closed = False

    async def make_request(self, bot, method, timeout=None):
        code, data = self.exchange.respond(
            method.__api_method__,
            getattr(method, "chat_id", None),
            getattr(method, "text", None),
        )
        return self.check_response(bot, method, code, data.decode()).result

    async def close(self):
        self.closed = True

    def stream_content(self, *args, **kwargs):
        raise AssertionError("unexpected download")


class PTBSession(BaseRequest):
    read_timeout = 1

    def __init__(self, exchange):
        self.exchange = exchange
        self.closed = False

    async def initialize(self):
        pass

    async def shutdown(self):
        self.closed = True

    async def do_request(self, url, method, request_data=None, *args, **kwargs):
        data = request_data.parameters
        return self.exchange.respond(
            url.rsplit("/", 1)[1], data.get("chat_id"), data.get("text")
        )


class TeleBotResponse:
    def __init__(self, status, body):
        self.status = status
        self.body = body
        self.content = self

    async def iter_chunked(self, size):
        yield self.body

    async def json(self, *, encoding):
        return json.loads(self.body.decode(encoding))


async def telebot_measure(exchange, mode):
    @asynccontextmanager
    async def request(client, *, url, data, **kwargs):
        params = {field["name"]: value for field, _, value in data._fields}
        chat = int(params["chat_id"]) if "chat_id" in params else None
        yield TeleBotResponse(
            *exchange.respond(url.rsplit("/", 1)[1], chat, params.get("text"))
        )

    sdk = AsyncTeleBot(TOKEN)
    with patch.object(aiohttp.ClientSession, "request", request):
        if mode == "original":
            try:
                assert (await sdk.get_me()).id == 1
                return await measure(sdk, mode)
            finally:
                await sdk.close_session()
                assert helper.session_manager.session.closed
        async with PyTelegramBot(sdk) as bot:
            assert (await bot.get_me()).id == 1
            result = await measure(bot, mode)
        assert helper.session_manager.session is None
        return result


async def measure(client, mode):
    async def send():
        message = await client.send_message(CHAT, TEXT)
        return (
            message["message_id"] if isinstance(message, dict) else message.message_id
        )

    assert await send() == 7
    samples = []
    for _ in range(20):
        start = perf_counter_ns()
        message_id = await send()
        samples.append(perf_counter_ns() - start)
        assert message_id == 7
    samples.sort()
    try:
        await send()
    except TelegramError as exc:
        assert mode == "anygram" and exc.retry_after_ms == 7000
        assert exc.reason(writing=True) == "flood"
    except helper.ApiTelegramException as exc:
        assert mode == "original" and exc.error_code == 429
        assert exc.result_json["parameters"]["retry_after"] == 7
    except (TelegramRetryAfter, RetryAfter) as exc:
        assert mode == "original" and exc.retry_after in (7, timedelta(seconds=7))
    else:
        raise AssertionError("accepted flood response")
    start = perf_counter_ns()
    message_id = await send()
    following = perf_counter_ns() - start
    assert message_id == 7
    try:
        assert await send() == 7
    except TelegramError as exc:
        assert exc.reason(writing=True) == "uncertain"
        accepted = False
    else:
        accepted = True
    assert mode == "original" or not accepted
    return samples[9], samples[18], following, accepted


async def run(backend, mode):
    exchange = Exchange()
    if backend == "native":
        async with Bot(TOKEN, transport=httpx.MockTransport(exchange.native)) as bot:
            assert (await bot.get_me())["id"] == 1
            result = await measure(bot, mode)
    elif backend == "aiogram":
        session = AiogramSession(exchange)
        async with aiogram.Bot(TOKEN, session=session) as sdk:
            client = sdk if mode == "original" else Aiogram(sdk)
            assert (await client.get_me()).id == 1
            result = await measure(client, mode)
        assert session.closed
    elif backend == "telebot":
        result = await telebot_measure(exchange, mode)
    else:
        request = PTBSession(exchange)
        polling = PTBSession(exchange)
        async with telegram.Bot(
            TOKEN, request=request, get_updates_request=polling
        ) as sdk:
            # The context manager performs getMe on initialization.
            assert sdk.id == 1
            result = await measure(
                sdk if mode == "original" else PythonTelegramBot(sdk), mode
            )
        assert request.closed and polling.closed
    assert len(exchange.calls) == 25
    median, p95, following, accepted = result
    print(
        "measurement",
        backend,
        mode,
        median,
        p95,
        getrusage(RUSAGE_SELF).ru_maxrss,
        len(exchange.calls),
        following,
        str(accepted).lower(),
    )


if __name__ == "__main__":
    if not __debug__ or sys.platform != "linux":
        raise RuntimeError("Requires Linux and enabled assertions")
    if len(sys.argv) == 1:
        for route in ROUTES:
            subprocess.run([sys.executable, "-I", __file__, *route], check=True)
    else:
        assert tuple(sys.argv[1:]) in ROUTES
        asyncio.run(run(*sys.argv[1:]))
