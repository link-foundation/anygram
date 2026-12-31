import asyncio
import json
import unittest
from pathlib import Path

import httpx
from anygram import Bot, TelegramError


class Download(unittest.IsolatedAsyncioTestCase):
    async def test_download(self):
        fixture = json.loads(
            (Path(__file__).parents[1] / "contracts/download.json").read_text()
        )
        first, last = bytes(fixture["first"]), bytes(fixture["last"])

        class Body(httpx.AsyncByteStream):
            closed = False

            async def __aiter__(self):
                yield first
                if mode == "cancel":
                    waiting.set()
                    await asyncio.Future()
                if mode != "short":
                    yield last

            async def aclose(self):
                self.closed = True

        async def handler(request):
            if request.url.path == "/bot1:fixture/getFile":
                self.assertEqual(request.method, "POST")
                self.assertEqual(json.loads(request.content), {"file_id": "x"})
                info = fixture["info"]
                if mode == "overflow":
                    info = {"ok": True, "result": {"file_path": "documents/f.bin"}}
                if mode in fixture["invalid"]:
                    info = {"ok": True, "result": {"file_path": mode}}
                return httpx.Response(200, json=info)
            self.assertEqual(request.method, "GET")
            self.assertEqual(request.url.path, "/file/bot1:fixture/documents/f.bin")
            self.assertNotIn(mode, ["oversize", *fixture["invalid"]])
            return httpx.Response(200, stream=body)

        async def consume(chunk):
            if mode == "sink":
                raise OSError("sink closed")
            output.extend(chunk)

        async with Bot("1:fixture", transport=httpx.MockTransport(handler)) as bot:
            for mode in [
                "cancel",
                "complete",
                "short",
                "overflow",
                "oversize",
                "sink",
                *fixture["invalid"],
            ]:
                with self.subTest(mode=mode):
                    output = bytearray()
                    body = Body()
                    waiting = asyncio.Event()
                    limit = 3 if mode in ("oversize", "overflow") else 4
                    work = bot.download_to("x", consume, max_bytes=limit)
                    if mode == "cancel":
                        task = asyncio.create_task(work)
                        await asyncio.wait_for(waiting.wait(), 2)
                        with self.assertRaises(RuntimeError):
                            await bot.call("getMe")
                        task.cancel()
                        with self.assertRaises(asyncio.CancelledError):
                            await task
                        self.assertEqual(output, first)
                    elif mode == "complete":
                        self.assertEqual(await work, 4)
                        self.assertEqual(output, first + last)
                    else:
                        with self.assertRaises(TelegramError):
                            await work
                    self.assertLessEqual(len(output), limit)
                    if mode not in ["oversize", *fixture["invalid"]]:
                        self.assertTrue(body.closed)


if __name__ == "__main__":
    unittest.main()
