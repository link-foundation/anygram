import json
import unittest
from pathlib import Path

from aiogram import Bot
from aiogram.client.session.aiohttp import AiohttpSession
from aiogram.client.session.base import BaseSession
from aiogram.client.telegram import TelegramAPIServer
from aiogram.methods import GetMe, SendMessage
from aiohttp import web
from anygram import TelegramError
from anygram.aiogram import Aiogram


class Session(BaseSession):
    def __init__(self):
        super().__init__()
        self.requests = []
        self.closed = False
        data = json.loads(
            (Path(__file__).parents[1] / "contracts/bot-wire.json").read_text()
        )
        self.responses = iter([*data, data[2], data[4]])

    async def make_request(self, bot, method, timeout=None):
        self.requests.append(method)
        response = next(self.responses)
        return self.check_response(bot, method, 200, json.dumps(response)).result

    async def close(self):
        self.closed = True

    def stream_content(self, *args, **kwargs):
        raise AssertionError("unexpected download")


class AdapterTest(unittest.IsolatedAsyncioTestCase):
    async def test_redirect(self):
        attempts = []
        calls = []
        data = json.loads(
            (Path(__file__).parents[1] / "contracts/bot-wire.json").read_text()
        )

        async def dispatch(request):
            attempts.append(request.path)
            await request.read()
            if len(calls) <= 2 and request.path != "/repeated":
                raise web.HTTPTemporaryRedirect(location="/repeated")
            return web.json_response(data[0])

        async def middleware(next_request, bot, method):
            calls.append((bot, method.__api_method__))
            try:
                return await next_request(bot, method)
            except TelegramError:
                # Even an eager middleware retry must not post twice.
                return await next_request(bot, method)

        app = web.Application()
        app.router.add_post("/{path:.*}", dispatch)
        runner = web.AppRunner(app, access_log=None)
        await runner.setup()
        try:
            await web.TCPSite(runner, "127.0.0.1", 0).start()
            endpoint = f"http://127.0.0.1:{runner.addresses[0][1]}"
            session = AiohttpSession(api=TelegramAPIServer.from_base(endpoint))
            session.middleware.register(middleware)
            async with Bot("1:fixture", session=session) as sdk:
                bot = Aiogram(sdk)
                params = {"chat_id": -1001234567890, "text": "🙂"}
                for send in (bot.send_message, bot.methods.send_message):
                    with self.subTest(send=send.__name__):
                        with self.assertRaises(TelegramError) as failure:
                            await send(**params)
                        self.assertTrue(failure.exception.ambiguous)
                self.assertEqual((await bot.send_message(**params)).message_id, 7)
                self.assertEqual(calls, [(sdk, "sendMessage")] * 3)
                self.assertEqual(attempts, ["/bot1:fixture/sendMessage"] * 3)
        finally:
            await runner.cleanup()

    async def test_send(self):
        session = Session()
        async with Bot("1:fixture", session=session) as sdk:
            bot = Aiogram(sdk)
            self.assertEqual(
                (await bot.send_message(-1001234567890, "🙂")).message_id, 7
            )
            with self.assertRaises(TelegramError) as failure:
                await bot.send_message(-1001234567890, "🙂")
            self.assertEqual(failure.exception.reason(writing=True), "flood")
            self.assertEqual(failure.exception.retry_after_ms, 7000)
            self.assertNotIn("private", str(failure.exception))
            with self.assertRaises(TelegramError) as wrong:
                await bot.send_message(-1001234567890, "🙂")
            self.assertTrue(wrong.exception.ambiguous)
            self.assertEqual((await bot.get_me()).id, 1)
            self.assertIsInstance(session.requests[-1], GetMe)
            self.assertEqual(len(session.requests), 4)
            for method in session.requests[:3]:
                self.assertIsInstance(method, SendMessage)
                self.assertEqual((method.chat_id, method.text), (-1001234567890, "🙂"))
            with self.assertRaises(TelegramError) as changed:
                await bot.send_message(-1001234567890, "🙂")
            self.assertTrue(changed.exception.ambiguous)
            self.assertIsNone(session.requests[-1].parse_mode)
            for reason in ("human account", "zero ID", "oversized ID"):
                with self.subTest(reason=reason):
                    with self.assertRaises(TelegramError) as bad:
                        await bot.get_me()
                    self.assertTrue(bad.exception.ambiguous)
            # The SDK itself accepts a server reply for a different peer or text.
            self.assertEqual((await sdk.send_message(-1001234567890, "🙂")).chat.id, 1)
            self.assertEqual(
                (await sdk.send_message(-1001234567890, "🙂")).text, "different"
            )
        self.assertTrue(session.closed)


if __name__ == "__main__":
    unittest.main()
