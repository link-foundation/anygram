"""Inspect the fields prepared by the installed SDKs without networking."""

import asyncio
import json
import re
import unittest
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch
from urllib.parse import parse_qsl

import aiohttp
from aiogram import Bot
from aiogram.client.session.aiohttp import AiohttpSession
from anygram import TelegramError, Upload
from anygram.aiogram import Aiogram
from anygram.ptb import PythonTelegramBot
from anygram.telebot import PyTelegramBot
from telebot.async_telebot import AsyncTeleBot
from telegram.ext import Defaults, ExtBot
from telegram.request import BaseRequest

CONTRACTS = Path(__file__).parents[1] / "contracts"


class Wire:
    def __init__(self):
        self.result: Any = {"id": 1, "is_bot": True, "first_name": "Test"}
        self.sent = []

    def reply(self, name, values, files):
        self.sent.append((name, values, files))
        return json.dumps({"ok": True, "result": self.result})


class Poll(BaseRequest):
    read_timeout = 1

    def __init__(self, wire):
        self.wire = wire

    async def initialize(self):
        pass

    async def shutdown(self):
        pass

    async def do_request(self, url, method, request_data=None, *args, **kwargs):
        if method != "POST":
            raise AssertionError(method)
        return 200, self.wire.reply(
            url.rsplit("/", 1)[-1],
            request_data.json_parameters,
            {k: v[:2] for k, v in request_data.multipart_data.items()},
        ).encode()


class Session(AiohttpSession):
    def __init__(self, wire):
        super().__init__()
        self.wire = wire

    async def make_request(self, bot, method, timeout=None):
        values = {}
        files = {}
        form = self.build_form_data(bot, method)
        if not form.is_multipart:
            payload = await form().as_bytes()
            values = dict(parse_qsl(payload.decode(), keep_blank_values=True))
        for meta, _, value in form._fields if form.is_multipart else []:
            if "filename" in meta:
                files[meta["name"]] = (
                    meta["filename"],
                    b"".join([chunk async for chunk in value]),
                )
            else:
                values[meta["name"]] = value
        response = self.wire.reply(method.__api_method__, values, files)
        return self.check_response(bot, method, 200, response).result


class MethodsTest(unittest.IsolatedAsyncioTestCase):
    async def test_no_silent_clear_or_dangling_attachment(self):
        wire = Wire()
        wire.result = True
        async with Bot("1:fixture", session=Session(wire)) as sdk:
            methods = Aiogram(sdk).methods
            self.assertIs(
                await methods.set_chat_administrator_custom_title(
                    chat_id=-1001234567890, user_id=1, custom_title=""
                ),
                True,
            )
            self.assertEqual(
                wire.sent.pop(),
                (
                    "setChatAdministratorCustomTitle",
                    {"chat_id": "-1001234567890", "user_id": "1", "custom_title": ""},
                    {},
                ),
            )
            with self.assertRaises(ValueError):
                await methods.send_media_group(
                    chat_id=1,
                    media=[
                        {"type": "photo", "media": "attach://file0"},
                        {"type": "photo", "media": "second"},
                    ],
                )
        self.assertEqual(wire.sent, [])

    async def test_aiogram(self):
        wire = Wire()
        async with Bot("1:fixture", session=Session(wire)) as sdk:
            await self.check_methods(Aiogram(sdk).methods, wire)

    async def test_telebot(self):
        wire = Wire()

        @asynccontextmanager
        async def request(client, *, url, data, method, **kwargs):
            self.assertEqual(method, "post")
            values = {}
            files = {}
            for meta, _, value in data._fields:
                if "filename" in meta:
                    files[meta["name"]] = (meta["filename"], value)
                else:
                    values[meta["name"]] = value
            body = wire.reply(url.rsplit("/", 1)[-1], values, files).encode()

            async def chunks(size):
                yield body

            yield SimpleNamespace(
                status=200, content=SimpleNamespace(iter_chunked=chunks)
            )

        with patch.object(aiohttp.ClientSession, "request", request):
            async with PyTelegramBot(AsyncTeleBot("1:fixture")) as bot:
                await self.check_methods(bot.methods, wire)

    async def test_ptb(self):
        wire = Wire()
        async with ExtBot(
            "1:fixture",
            defaults=Defaults(parse_mode="HTML"),
            request=Poll(wire),
            get_updates_request=Poll(wire),
        ) as sdk:
            self.assertEqual(wire.sent.pop(), ("getMe", {}, {}))
            await self.check_methods(PythonTelegramBot(sdk).methods, wire)

    async def check_methods(self, methods, wire):
        def operation(name):
            return getattr(methods, re.sub("[A-Z]", lambda m: "_" + m[0].lower(), name))

        rows = (CONTRACTS / "bot-methods.lino").read_text().splitlines()[1:]
        self.assertEqual(len(rows), 194)
        results: list[Any] = [
            None,
            True,
            0,
            "value",
            {
                "id": 1,
                "is_bot": True,
                "chat": {"id": 1},
                "message_id": 7,
                "text": "🙂",
                "opaque": 9007199254740993,
            },
            [{}],
            True,
        ]
        lookups = json.loads(
            (Path(__file__).parents[1] / "contracts/lookup.json").read_text()
        )
        self.assertEqual(len(lookups), 19)
        mutations = json.loads(
            (Path(__file__).parents[1] / "contracts/mutations.json").read_text()
        )
        self.assertEqual(len(mutations), 158)
        lookups.extend(mutations)
        samples = {
            n: (args, reply)
            for n, args, reply, status in json.loads(
                (Path(__file__).parents[1] / "contracts/outgoing.json").read_text()
            )
            if status == "ok"
            and n
            in {
                "editMessageChecklist",
                "sendMediaGroup",
                "copyMessage",
                "copyMessages",
                "forwardMessage",
                "forwardMessages",
            }
        }
        samples.update(
            {n: (args, reply) for n, args, reply, status in lookups if status == "ok"}
        )
        for row in rows:
            await asyncio.sleep(0)
            name, kind, *keys = row.split()
            call = operation(name)
            params = {"extension": False, **dict.fromkeys(keys, "🙂")}
            if name in samples:
                params.update(samples[name][0])
            if kind == "6":
                params["inline_message_id"] = "a"
            if kind == "7":
                params["chat_id"] = "1"
            for key in keys:
                missing = dict(params)
                del missing[key]
                with self.assertRaises(ValueError):
                    await call(**missing)
                with self.assertRaises(ValueError):
                    await call(**missing, **{key: None})
            wire.result = results[4 if kind == "7" else int(kind)]
            if name in samples:
                wire.result = samples[name][1]
            if name == "sendChecklist":
                wire.result = {**wire.result, "business_connection_id": "🙂"}
            self.assertEqual(await call(**params), wire.result, name)
            expected = {**params, "extension": "false"}
            for key, value in params.items():
                if isinstance(value, (dict, list)):
                    self.assertEqual(json.loads(wire.sent[0][1][key]), value)
                    expected[key] = wire.sent[0][1][key]
                elif type(value) is int:
                    expected[key] = str(value)
            self.assertEqual(wire.sent, [(name, expected, {})])
            wire.result = False
            with self.assertRaises(TelegramError) as failure:
                await call(**params)
            self.assertTrue(failure.exception.ambiguous)
            self.assertEqual(len(wire.sent), 2)
            wire.sent.clear()

        identities = json.loads((CONTRACTS / "bot-wire.json").read_text())[5:]
        for row in identities:
            wire.result = row["result"]
            with self.assertRaises(TelegramError):
                await methods.get_me()
            self.assertEqual(wire.sent.pop(), ("getMe", {}, {}))
        cases = json.loads(
            (Path(__file__).parents[1] / "contracts/send.json").read_text()
        )
        self.assertEqual(len(cases), 35)
        with self.assertRaises(ValueError):
            await methods.send_message(text="a")
        for params, wire.result, valid in cases:
            if valid:
                self.assertEqual(await methods.send_message(**params), wire.result)
            else:
                with self.assertRaises(TelegramError) as failure:
                    await methods.send_message(**params)
                self.assertTrue(failure.exception.ambiguous)
            self.assertEqual(wire.sent.pop()[0], "sendMessage")
        edits = json.loads((CONTRACTS / "edit.json").read_text())
        self.assertEqual(len(edits), 22)
        outgoing = json.loads(
            (Path(__file__).parents[1] / "contracts/outgoing.json").read_text()
        )
        self.assertEqual(len(outgoing), 78)
        edits.extend(outgoing)
        edits.extend(lookups)
        for name, params, wire.result, status in edits:
            call = operation(name)
            if status == "ok":
                self.assertEqual(await call(**params), wire.result)
            elif status == "invalid":
                with self.assertRaises(ValueError):
                    await call(**params)
            else:
                with self.assertRaises(TelegramError) as failure:
                    await call(**params)
                self.assertTrue(failure.exception.ambiguous)
            self.assertEqual(len(wire.sent), 0 if status == "invalid" else 1)
            wire.sent.clear()
        wire.result = [
            {"chat": {"id": 1}, "message_id": i, "media_group_id": "g"} for i in (1, 2)
        ]
        media = [
            {"type": "photo", "media": "fixture"},
            {"type": "photo", "media": "second"},
        ]
        await methods.send_media_group(chat_id=1, media=media)
        self.assertEqual(json.loads(wire.sent.pop()[1]["media"]), media)
        data = bytes([0, 255, 13, 10])
        uploads = json.loads((CONTRACTS / "upload.json").read_text())
        self.assertEqual(len(uploads), 3)
        for name, params, key, filename, result in uploads:
            call = operation(name)
            wire.result = result
            if name == "sendMediaGroup":
                params["media"][0]["caption"] = "🙂 attach://file0"
                result[0]["caption"] = params["media"][0]["caption"]
            for bad in (Upload("a\r\nb", data), Upload(filename, b"")):
                with self.assertRaises(ValueError):
                    await call(**params, **{key: bad})
            self.assertEqual(
                await call(**params, **{key: Upload(filename, data)}), result
            )
            self.assertEqual(len(wire.sent), 1)
            method, fields, files = wire.sent.pop()
            self.assertEqual(method, name)
            if name == "sendMediaGroup":
                media = json.loads(fields["media"])
                ref = media[0]["media"]
                self.assertTrue(ref.startswith("attach://"))
                file_key = ref[9:]
                media[0]["media"] = "attach://file0"
                fields["media"] = json.dumps(media)
            else:
                ref = fields.pop(key, "attach://" + key)
                self.assertTrue(ref.startswith("attach://"))
                file_key = ref[9:]
            self.assertEqual(files, {file_key: (filename, data)})
            self.assertEqual(set(fields), set(params))
            for field, value in params.items():
                raw = fields[field]
                self.assertEqual(
                    raw if isinstance(value, str) else json.loads(raw), value
                )


if __name__ == "__main__":
    unittest.main()
