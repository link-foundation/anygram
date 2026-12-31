import json
import unittest
from pathlib import Path

from aiogram import Bot
from aiogram.client.session.base import BaseSession
from aiogram.methods import GetMe, SendMessage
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
