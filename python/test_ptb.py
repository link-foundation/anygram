import asyncio
import json
import os
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from anygram import TelegramError
from anygram.ptb import PythonTelegramBot
from telegram import Message, User
from telegram.ext import Defaults, ExtBot
from telegram.request import BaseRequest, HTTPXRequest


class Session(BaseRequest):
    read_timeout = 1

    def __init__(self):
        self.requests = []
        self.closed = False
        data = json.loads(
            (Path(__file__).parents[1] / "contracts/bot-wire.json").read_text()
        )
        # Bot.initialize calls getMe once, before any of the comparison requests.
        self.responses = iter([data[3], *data, data[2], data[4]])
        self.wait = asyncio.Event()

    async def initialize(self):
        pass

    async def shutdown(self):
        self.closed = True

    async def do_request(self, url, method, request_data=None, **kwargs):
        params = request_data.parameters
        self.requests.append((url.rsplit("/", 1)[-1], method, params))
        if params.get("text") == "cancel":
            self.wait.set()
            await asyncio.Event().wait()
        response = next(self.responses)
        return response.get("error_code", 200), json.dumps(response).encode()


class AdapterTest(unittest.IsolatedAsyncioTestCase):
    async def test_disallow_redirects_in_both_sdk_pools(self):
        attempts = []

        async def send(request):
            attempts.append(request.url.path)
            if request.url.path == "/again":
                return httpx.Response(200, json={"ok": True, "result": []})
            return httpx.Response(307, headers={"location": "/again"})

        def pool():
            return HTTPXRequest(
                httpx_kwargs={
                    "follow_redirects": True,
                    "transport": httpx.MockTransport(send),
                }
            )

        api, updates = pool(), pool()
        sdk = ExtBot("1:fixture", request=api, get_updates_request=updates)
        try:
            bot = PythonTelegramBot(sdk)
            for call in (bot.get_me, bot.methods.get_updates, bot.methods.get_me):
                with self.assertRaises(TelegramError):
                    await call()
            with self.assertRaises(TelegramError):
                await bot.send_message(1, "hello")
            self.assertEqual(attempts, [])
        finally:
            await api.shutdown()
            await updates.shutdown()

    @patch.dict(os.environ, PTB_TIMEDELTA="true")
    async def test_errors_do_not_switch_destinations_or_retry(self):
        cases = [
            (400, {"migrate_to_chat_id": -1001234567000}, "rejected"),
            (403, {}, "revoked"),
            (409, {}, "conflict"),
            (502, {}, "uncertain"),
            (429, {"retry_after": 2**31}, "uncertain"),
        ]
        session = Session()
        async with ExtBot(
            "1:fixture", request=session, get_updates_request=Session()
        ) as sdk:
            session.responses = iter(
                {
                    "error_code": code,
                    "ok": False,
                    "description": "private",
                    "parameters": params,
                }
                for code, params, _ in cases
            )
            bot = PythonTelegramBot(sdk)
            for _, _, reason in cases:
                with self.assertRaises(TelegramError) as failure:
                    await bot.send_message(-123, "🙂")
                self.assertEqual(failure.exception.reason(writing=True), reason)
                self.assertNotIn("private", str(failure.exception))
        self.assertEqual(
            [params["chat_id"] for _, _, params in session.requests[1:]],
            [-123] * len(cases),
        )

    @patch.dict(os.environ, PTB_TIMEDELTA="true")
    async def test_send(self):
        session, updates = Session(), Session()
        chat = -1001234567890
        async with ExtBot(
            "1:fixture",
            request=session,
            get_updates_request=updates,
            defaults=Defaults(parse_mode="HTML"),
        ) as sdk:
            bot = PythonTelegramBot(sdk)
            message = await bot.send_message(chat, "🙂")
            self.assertIsInstance(message, Message)
            self.assertIs(message.get_bot(), sdk)
            self.assertEqual(message.message_id, 7)
            with self.assertRaises(TelegramError) as failure:
                await bot.send_message(chat, "🙂")
            self.assertEqual(failure.exception.reason(writing=True), "flood")
            self.assertEqual(failure.exception.retry_after_ms, 7000)
            self.assertNotIn("private", str(failure.exception))
            with self.assertRaises(TelegramError) as wrong:
                await bot.send_message(chat, "🙂")
            self.assertTrue(wrong.exception.ambiguous)
            me = await bot.get_me()
            self.assertIsInstance(me, User)
            self.assertEqual(me.id, 1)
            with self.assertRaises(TelegramError) as changed:
                await bot.send_message(chat, "🙂")
            self.assertTrue(changed.exception.ambiguous)
            self.assertEqual(
                [m for m, _, _ in session.requests],
                ["getMe", *["sendMessage"] * 3, "getMe", "sendMessage"],
            )
            for name, verb, params in session.requests:
                self.assertEqual(verb, "POST")
                if name == "sendMessage":
                    self.assertEqual((params["chat_id"], params["text"]), (chat, "🙂"))
                    self.assertNotIn("parse_mode", params)
            for reason in ("human account", "zero ID", "oversized ID"):
                with self.subTest(reason=reason):
                    with self.assertRaises(TelegramError) as bad:
                        await bot.get_me()
                    self.assertTrue(bad.exception.ambiguous)
            self.assertEqual((await sdk.send_message(chat, "🙂")).chat.id, 1)
            self.assertEqual((await sdk.send_message(chat, "🙂")).text, "different")
            self.assertEqual(session.requests[-1][2]["parse_mode"], "HTML")
            task = asyncio.create_task(bot.send_message(chat, "cancel"))
            await asyncio.wait_for(session.wait.wait(), 5)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertEqual(len(session.requests), 12)
            self.assertFalse(session.closed)
        self.assertTrue(session.closed and updates.closed)
        self.assertEqual(updates.requests, [])


if __name__ == "__main__":
    unittest.main()
