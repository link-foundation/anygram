import asyncio
import json
import unittest
from pathlib import Path

import httpx

from anygram import Bot, TelegramError, portable


class Contracts(unittest.IsolatedAsyncioTestCase):
    def test_vectors(self):
        methods = dict(
            newer=portable.newer,
            inWindow=portable.in_window,
            validMessageId=portable.valid_message_id,
            retryMilliseconds=portable.retry_milliseconds,
            nextOffset=portable.next_offset,
        )
        for row in (
            (Path(__file__).parents[1] / "contracts/delivery.lino")
            .read_text()
            .splitlines()[1:]
        ):
            name, *args, expected = row.split()
            self.assertEqual(methods[name](*map(int, args)), json.loads(expected))

    async def test_client(self):
        async def handler(request):
            if request.url.path.endswith("getUpdates"):
                return httpx.Response(
                    200, json={"ok": True, "result": [{"update_id": 2}]}
                )
            self.assertEqual(
                json.loads(request.content),
                {"chat_id": -1001234567890, "text": "🙂", "silent": False},
            )
            return httpx.Response(
                429,
                json={"ok": False, "error_code": 429, "parameters": {"retry_after": 7}},
            )

        async with Bot("1:fixture", transport=httpx.MockTransport(handler)) as bot:
            with (
                self.assertNoLogs("httpx", level="INFO"),
                self.assertRaises(TelegramError) as exc,
            ):
                await bot.send_message(-1001234567890, "🙂", silent=False)
            self.assertEqual(exc.exception.retry_after_ms, 7000)
            self.assertFalse(exc.exception.ambiguous)
            self.assertEqual(await anext(bot.updates()), {"update_id": 2})
        with self.assertRaises(RuntimeError):
            await bot.call("getMe")

    async def test_cancellation(self):
        ready = asyncio.Event()

        async def handler(_):
            ready.set()
            await asyncio.Future()

        async with Bot("1:fixture", transport=httpx.MockTransport(handler)) as bot:
            task = asyncio.create_task(bot.call("getMe"))
            await asyncio.wait_for(ready.wait(), 2)
            with self.assertRaises(RuntimeError):
                await bot.call("getMe")
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task


if __name__ == "__main__":
    unittest.main()
