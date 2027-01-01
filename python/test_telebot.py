"""Exercise installed AsyncTeleBot with no Telegram credentials or network."""

import asyncio
import json
import unittest
from contextlib import asynccontextmanager
from pathlib import Path
from unittest.mock import patch

import aiohttp
from anygram import TelegramError
from anygram.telebot import PyTelegramBot
from telebot import asyncio_helper as helper
from telebot import types
from telebot.async_telebot import AsyncTeleBot

WIRE = json.loads((Path(__file__).parents[1] / "contracts/bot-wire.json").read_text())
CHAT = -1001234567890


class Response:
    def __init__(self, status, value):
        self.status = status
        self.data = json.dumps(value).encode()
        self.content = self

    async def json(self, *, encoding):
        return json.loads(self.data.decode(encoding))

    async def iter_chunked(self, size):
        for offset in range(0, len(self.data), size):
            yield self.data[offset : offset + size]


class AdapterTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.sdk = AsyncTeleBot("1:fixture")
        self.sent = []
        self.responses = [Response(row.get("error_code", 200), row) for row in WIRE]
        self.started = asyncio.Event()

        @asynccontextmanager
        async def request(client, *, url, data, allow_redirects=None, **kwargs):
            if allow_redirects is not None:
                self.assertFalse(allow_redirects)
            self.assertFalse(client.closed)
            self.sent.append(
                (url.rsplit("/", 1)[1], {m["name"]: v for m, _, v in data._fields})
            )
            if self.responses:
                yield self.responses.pop(0)
            else:
                self.started.set()
                await asyncio.Event().wait()

        self.enterContext(patch.object(aiohttp.ClientSession, "request", request))

    async def test_send(self):
        async with PyTelegramBot(self.sdk) as bot:
            item = await bot.send_message(CHAT, "🙂")
            self.assertIsInstance(item, types.Message)
            self.assertEqual(item.message_id, 7)
            with self.assertRaises(TelegramError) as failure:
                await bot.send_message(CHAT, "🙂")
            self.assertEqual(failure.exception.retry_after_ms, 7000)
            self.assertNotIn("private", str(failure.exception))
            with self.assertRaises(TelegramError):
                await bot.send_message(CHAT, "🙂")
            me = await bot.get_me()
            self.assertIsInstance(me, types.BotFullInfo)
            self.assertEqual(me.id, 1)
            with self.assertRaises(TelegramError):
                await bot.send_message(CHAT, "🙂")
            for _ in WIRE[5:]:
                with self.assertRaises(TelegramError):
                    await bot.get_me()
            self.assertIsNone(helper.session_manager.session)
        send = ("sendMessage", {"chat_id": str(CHAT), "text": "🙂"})
        get = ("getMe", {})
        self.assertEqual(self.sent, [send, send, send, get, send, get, get, get])

    async def test_original_returns_mismatched_messages(self):
        self.responses = [self.responses[2], self.responses[4]]
        try:
            first = await self.sdk.send_message(CHAT, "🙂")
            self.assertEqual(first.chat.id, 1)
            second = await self.sdk.send_message(CHAT, "🙂")
            self.assertEqual(second.text, "different")
        finally:
            await self.sdk.close_session()
            helper.session_manager.session = None
        self.assertEqual(len(self.sent), 2)

    async def test_conflicting_http_status(self):
        bad = Response(502, WIRE[0])
        # Upstream control. Retire this expectation after upgrading to a fix.
        self.assertEqual(await helper._check_result("sendMessage", bad), WIRE[0])
        duplicate = Response(200, {})
        duplicate.data = b'{"ok":false,' + bad.data[1:]
        large = Response(200, {})
        large.data = b" " * (4 << 20) + bad.data
        self.responses = [bad, duplicate, large]
        async with PyTelegramBot(self.sdk) as bot:
            for _ in range(3):
                with self.assertRaises(TelegramError) as failure:
                    await bot.send_message(CHAT, "🙂")
                self.assertEqual(failure.exception.reason(writing=True), "uncertain")
        self.assertEqual(len(self.sent), 3)

    async def test_cancel_and_exclusive_session(self):
        self.responses.clear()
        async with PyTelegramBot(self.sdk) as bot:
            client = bot._client
            for obj, prop, value in [
                (self.sdk, "parse_mode", "HTML"),
                (self.sdk, "token", "2:fixture"),
                (helper, "RETRY_ON_ERROR", True),
                (helper, "proxy", "invalid"),
                (helper, "API_URL", "invalid"),
            ]:
                with patch.object(obj, prop, value), self.assertRaises(RuntimeError):
                    await bot.get_me()
            task = asyncio.create_task(bot.send_message(CHAT, "🙂"))
            try:
                await asyncio.wait_for(self.started.wait(), 3)
                with self.assertRaises(RuntimeError):
                    await bot.get_me()
            finally:
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
            self.assertIsNone(helper.session_manager.session)
        self.assertTrue(client.closed)
        with self.assertRaises(RuntimeError):
            await bot.get_me()
        self.assertEqual(len(self.sent), 1)


if __name__ == "__main__":
    unittest.main()
