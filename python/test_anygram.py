import asyncio
import json
import os
import re
import unittest
from collections.abc import Callable
from email import policy
from email.parser import BytesParser
from pathlib import Path
from typing import Literal, cast
from unittest import mock

import httpx
from anygram import Bot, TelegramError, Upload, portable
from anygram.web import WebRequest, WebResult, web


class Contracts(unittest.IsolatedAsyncioTestCase):
    def test_vectors(self):
        methods: dict[str, Callable[..., int | bool]] = {
            "newer": portable.newer,
            "revoked": portable.revoked,
            "flood": portable.flood,
            "serverFailure": portable.server_failure,
            "inWindow": portable.in_window,
            "userDialog": portable.user_dialog,
            "basicDialog": portable.basic_dialog,
            "channelDialog": portable.channel_dialog,
            "monoforumDialog": portable.monoforum_dialog,
            "validMessageId": portable.valid_message_id,
            "validIntentSize": portable.valid_intent_size,
            "validRecordSize": portable.valid_record_size,
            "validRecordShape": portable.valid_record_shape,
            "validRecordDepth": portable.valid_record_depth,
            "fitsChunk": portable.fits_chunk,
            "validReactionSize": portable.valid_reaction_size,
            "validTextSize": portable.valid_text_size,
            "validBotId": portable.valid_bot_id,
            "serverMessageId": portable.server_message_id,
            "retryMilliseconds": portable.retry_milliseconds,
            "stalePollOffset": portable.stale_poll_offset,
            "validBotResult": portable.valid_bot_result,
            "validAlbumSize": portable.valid_album_size,
            "validMessageBatchSize": portable.valid_message_batch_size,
            "validReplyTarget": portable.valid_reply_target,
            "validEditTarget": portable.valid_edit_target,
            "validProviderFailure": portable.valid_provider_failure,
            "nextOffset": portable.next_offset,
        }
        for row in (
            (Path(__file__).parents[1] / "contracts/delivery.lino")
            .read_text()
            .splitlines()[1:]
        ):
            name, *args, expected = row.split()
            self.assertEqual(methods[name](*map(int, args)), json.loads(expected))

    async def test_reply_target_is_stable(self):
        from anygram._methods import Methods

        async def send(method, params):
            params["reply_parameters"]["message_id"] = 3
            return {
                "message_id": 7,
                "text": "a",
                "chat": {"id": 1},
                "reply_to_message": {"message_id": 3, "chat": {"id": 1}},
            }

        reply = {"message_id": 4}
        with self.assertRaises(TelegramError):
            await Methods(send).send_message(
                chat_id=1, text="a", reply_parameters=reply
            )
        self.assertEqual(reply["message_id"], 4)

    async def test_wire_integers(self):
        payloads = [
            b'{"ok":true,"result":{"new":9007199254740993}}',
            b'{"ok":true,"result":"\xff"}',
            b'{"ok":true,"result":NaN}',
            '{"ok":true,"result":true}'.encode("utf-16"),
        ]

        async def send(request):
            return httpx.Response(200, content=payloads.pop(0))

        async with Bot("1:fixture", transport=httpx.MockTransport(send)) as bot:
            self.assertEqual(await bot.call("getMe"), {"new": 9007199254740993})
            for _ in range(3):
                with self.assertRaises(TelegramError):
                    await bot.call("getMe")

    async def test_uploads(self):
        rows = json.loads(
            (Path(__file__).parents[1] / "contracts/upload.json").read_text()
        )
        self.assertEqual(len(rows), 3)
        data = bytes([0, 255, 13, 10])
        calls = []

        async def send(request):
            calls.append(request.url.path)
            header = "Content-Type: " + request.headers["content-type"] + "\r\n\r\n"
            message = BytesParser(policy=policy.default).parsebytes(
                header.encode() + await request.aread()
            )
            parts = {
                part.get_param("name", header="content-disposition"): part
                for part in message.iter_parts()
            }
            upload = parts.pop(key)
            self.assertEqual(upload.get_filename(), filename)
            self.assertEqual(upload.get_payload(decode=True), data)
            self.assertEqual(set(parts), set(fields))
            for field, value in fields.items():
                text = cast(bytes, parts[field].get_payload(decode=True)).decode()
                self.assertEqual(
                    text if isinstance(value, str) else json.loads(text), value
                )
            return httpx.Response(200, json={"ok": True, "result": result})

        async with Bot("1:fixture", transport=httpx.MockTransport(send)) as bot:
            for name, fields, key, filename, result in rows:
                operation = getattr(
                    bot.methods, re.sub("[A-Z]", lambda m: "_" + m[0].lower(), name)
                )
                for file in [Upload("a\r\nb", data), Upload(filename, b"")]:
                    with self.assertRaises(ValueError):
                        await operation(**fields, **{key: file})
                self.assertEqual(
                    await operation(**fields, **{key: Upload(filename, data)}), result
                )
        self.assertEqual(calls, ["/bot1:fixture/" + row[0] for row in rows])

    async def test_methods(self):
        rows = (
            (Path(__file__).parents[1] / "contracts/bot-methods.lino")
            .read_text()
            .splitlines()[1:]
        )
        self.assertEqual(len(rows), 194)
        replies: list[object] = [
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
        sent = []

        async def send(request):
            sent.append((request.method, request.url.path, json.loads(request.content)))
            return httpx.Response(200, json={"ok": True, "result": response})

        async with Bot("1:fixture", transport=httpx.MockTransport(send)) as bot:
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
                {
                    n: (args, reply)
                    for n, args, reply, status in lookups
                    if status == "ok"
                }
            )
            for line in rows:
                name, kind, *keys = line.split()
                operation = getattr(
                    bot.methods, re.sub("[A-Z]", lambda m: "_" + m[0].lower(), name)
                )
                params = {"extension": False, **dict.fromkeys(keys, "🙂")}
                if name in samples:
                    params.update(samples[name][0])
                if kind == "6":
                    params["inline_message_id"] = "a"
                if kind == "7":
                    params["chat_id"] = "1"
                response = replies[4 if kind == "7" else int(kind)]
                if name in samples:
                    response = samples[name][1]
                if name == "sendChecklist":
                    response = {**response, "business_connection_id": "🙂"}
                for key in keys:
                    partial = dict(params)
                    del partial[key]
                    with self.assertRaises(ValueError):
                        await operation(**partial)
                    with self.assertRaises(ValueError):
                        await operation(**partial, **{key: None})
                self.assertEqual(await operation(**params), response)
                self.assertEqual(sent, [("POST", "/bot1:fixture/" + name, params)])
                response = False
                with self.assertRaises(TelegramError) as error:
                    await operation(**params)
                self.assertEqual(error.exception.reason(writing=True), "uncertain")
                self.assertEqual(len(sent), 2)
                sent.clear()
            wire = json.loads(
                (Path(__file__).parents[1] / "contracts/bot-wire.json").read_text()
            )
            for response in [{}, *(row["result"] for row in wire[5:])]:
                with self.assertRaises(TelegramError):
                    await bot.methods.get_me()
            cases = json.loads(
                (Path(__file__).parents[1] / "contracts/send.json").read_text()
            )
            self.assertEqual(len(cases), 35)
            with self.assertRaises(ValueError):
                await bot.methods.send_message(text="a")
            for params, response, valid in cases:
                if valid:
                    self.assertEqual(await bot.methods.send_message(**params), response)
                else:
                    with self.assertRaises(TelegramError) as failure:
                        await bot.methods.send_message(**params)
                    self.assertTrue(failure.exception.ambiguous)
            edits = json.loads(
                (Path(__file__).parents[1] / "contracts/edit.json").read_text()
            )
            self.assertEqual(len(edits), 22)
            outgoing = json.loads(
                (Path(__file__).parents[1] / "contracts/outgoing.json").read_text()
            )
            self.assertEqual(len(outgoing), 78)
            edits.extend(outgoing)
            edits.extend(lookups)
            for name, params, response, status in edits:
                operation = getattr(
                    bot.methods, re.sub("[A-Z]", lambda m: "_" + m[0].lower(), name)
                )
                sent.clear()
                if status == "ok":
                    self.assertEqual(await operation(**params), response)
                elif status == "invalid":
                    with self.assertRaises(ValueError):
                        await operation(**params)
                else:
                    with self.assertRaises(TelegramError) as failure:
                        await operation(**params)
                    self.assertTrue(failure.exception.ambiguous)
                self.assertEqual(len(sent), 0 if status == "invalid" else 1)
            for response in [[{}, None], 1.2, None]:
                with self.assertRaises(TelegramError):
                    await bot.methods.get_updates()

    async def test_error_envelopes(self):
        rows = json.loads(
            (Path(__file__).parents[1] / "contracts/envelopes.json").read_text()
        )
        self.assertEqual(len(rows), 24)
        for index, (status, body, expected, delay) in enumerate(rows):
            with self.subTest(index=index):
                wire = body if isinstance(body, str) else json.dumps(body)
                response = httpx.Response(status, content=wire)
                transport = httpx.MockTransport(lambda _, r=response: r)
                async with Bot("1:fixture", transport=transport) as bot:
                    with self.assertRaises(TelegramError) as caught:
                        await bot.call("sendMessage", chat_id=1, text="test")
                    self.assertEqual(caught.exception.reason(writing=True), expected)
                    self.assertEqual(caught.exception.retry_after_ms, delay)

    def test_provider_reasons(self):
        count = 0
        for line in (
            (Path(__file__).parents[1] / "contracts/errors.lino")
            .read_text()
            .splitlines()
        ):
            if line.strip().startswith("status "):
                _, code, read, write = line.split()
                error = TelegramError("response", int(code))
                self.assertEqual(error.reason(writing=False), read)
                self.assertEqual(error.reason(writing=True), write)
                count += 1
        self.assertEqual(count, 7)

    @unittest.skipUnless(
        os.getenv("ANYGRAM_TEST_HELPER"), "workspace conformance helper"
    )
    async def test_bridge(self) -> None:
        helper = os.environ["ANYGRAM_TEST_HELPER"]
        clients: tuple[Literal["a", "k"], ...] = ("a", "k")
        for client in clients:
            request: WebRequest = {
                "key": "ok",
                "account": "1",
                "client": client,
                "peer": "-100",
                "operation": "edit",
                "message": "7",
                "text": "🙂",
                "write": True,
            }
            self.assertEqual(
                await web(helper, request), WebResult("ok", "verified", "7")
            )
            search: WebRequest = {
                "key": "find",
                "client": client,
                "account": "1",
                "peer": "-100",
                "operation": "search",
                "text": "🙂",
            }
            self.assertEqual(
                await web(helper, search), WebResult("find", "verified", "7")
            )
            search["key"] = "wrong"
            with self.assertRaises(TelegramError):
                await web(helper, search)
            schedule: WebRequest = {
                "key": "find",
                "client": client,
                "account": "1",
                "peer": "-100",
                "operation": "schedule",
                "message": "7",
            }
            self.assertEqual(
                await web(helper, schedule),
                WebResult("find", "verified", "7", scheduled_at=2147483646),
            )
            thread: WebRequest = {
                "key": "find",
                "client": client,
                "account": "1",
                "peer": "-100",
                "operation": "thread",
                "topic": "5",
                "message": "7",
            }
            self.assertEqual(
                await web(helper, thread), WebResult("find", "verified", "7", topic="5")
            )
            for key in ("absent", "wrong", "other"):
                schedule["key"] = key
                with self.assertRaises(TelegramError):
                    await web(helper, schedule)
                thread["key"] = key
                with self.assertRaises(TelegramError):
                    await web(helper, thread)
            if browser := os.environ.get("ANYGRAM_TEST_BROWSER"):
                edit: WebRequest = {
                    **request,
                    "key": "matrix",
                    "account": "11",
                    "peer": "-1000000000123",
                    "message": "42",
                }
                self.assertEqual(
                    await web(browser, edit), WebResult("matrix", "verified", "42")
                )
            request["key"] = "pending"
            self.assertEqual(
                await web(helper, request), WebResult("pending", "uncertain")
            )
            for key in (
                "wrong",
                "duplicate",
                "account",
                "client",
                "peer",
                "topic",
                "operation",
            ):
                request["key"] = key
                with self.assertRaises(TelegramError) as error:
                    await web(helper, request)
                self.assertTrue(error.exception.ambiguous)

            request["operation"] = "reply"
            request["key"] = "reply"
            self.assertEqual(
                await web(helper, request), WebResult("reply", "verified", "8", "7")
            )
            for key in ("wrong-parent", "same-id"):
                request["key"] = key
                with self.assertRaises(TelegramError) as error:
                    await web(helper, request)
                self.assertTrue(error.exception.ambiguous)

            reactions: tuple[Literal["reaction", "unreact"], ...] = (
                "reaction",
                "unreact",
            )
            for reaction in reactions:
                request["operation"] = reaction
                request["key"] = "ok"
                self.assertEqual(
                    await web(helper, request),
                    WebResult(
                        "ok",
                        "verified",
                        "7",
                        reaction="🙂",
                        chosen=reaction == "reaction",
                    ),
                )
                for key in ("absent", "inverse", "other", "wrong"):
                    request["key"] = key
                    with self.assertRaises(TelegramError) as error:
                        await web(helper, request)
                    self.assertTrue(error.exception.ambiguous)
            del request["text"]
            operations: tuple[Literal["pin", "unpin"], ...] = ("pin", "unpin")
            for operation in operations:
                request["operation"] = operation
                request["key"] = "ok"
                self.assertEqual(
                    await web(helper, request),
                    WebResult("ok", "verified", "7", pinned=operation == "pin"),
                )
                for key in ("absent", "inverse", "wrong"):
                    request["key"] = key
                    with self.assertRaises(TelegramError) as error:
                        await web(helper, request)
                    self.assertTrue(error.exception.ambiguous)

            del request["message"]
            request["operation"] = "draft"
            request["key"] = "ok"
            request["text"] = "🙂"
            self.assertEqual(
                await web(helper, request),
                WebResult("ok", "verified", peer="-100", draft_date=12),
            )
            for key in ("wrong", "absent", "type", "zero", "overflow", "scoped"):
                request["key"] = key
                with self.assertRaises(TelegramError) as error:
                    await web(helper, request)
                self.assertTrue(error.exception.ambiguous)
            del request["text"]
            archives: tuple[Literal["dialogs","archive", "unarchive"], ...] = (
                "dialogs",
                "archive",
                "unarchive",
            )
            for action in archives:
                request["write"] = action != "dialogs"
                invalid = "type" if action == "dialogs" else "inverse"
                request["operation"] = action
                request["key"] = "ok"
                self.assertEqual(
                    await web(helper, request),
                    WebResult(
                        "ok", "verified", peer="-100", archived=action == "archive"
                    ),
                )
                for key in ("absent", invalid, "wrong", "scoped"):
                    request["key"] = key
                    with self.assertRaises(TelegramError) as error:
                        await web(helper, request)
                    self.assertTrue(error.exception.ambiguous)

    async def test_reject_before_start(self):
        helper = str(Path(__file__).resolve() / "missing")
        for patch in [
            {"write": False},
            {"account": "1099511627776"},
            {"peer": "-1997852516353"},
            {"account": "01"},
            {"message": "2147483648"},
            {"peer": "-9223372036854775809"},
            {"text": "🙂" * 2049},
            {"topic": "-1"},
            {"topic": "2147483648"},
            {"key": "🙂" * 65},
            {"operation": "delete"},
            {"operation": "archive"},
            {"operation": "pin"},
            {"operation": "unpin"},
            {"operation": "reaction", "text": "🙂" * 17},
        ]:
            request: WebRequest = {
                "key": "ok",
                "client": "a",
                "account": "1",
                "peer": "-100",
                "operation": "edit",
                "message": "7",
                "text": "🙂",
                "write": True,
            }
            request = cast(WebRequest, {**request, **cast(dict[str, object], patch)})
            with self.assertRaises(ValueError):
                await web(helper, request)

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

    async def test_poll_offset_expiry(self):
        rows = [
            list(map(int, line.split()[1:]))
            for line in (Path(__file__).parents[1] / "contracts/polling.lino")
            .read_text()
            .splitlines()[1:]
        ]
        clock = 0

        async def handler(request):
            nonlocal clock
            now, expected, *ids = rows.pop(0)
            self.assertEqual(json.loads(request.content)["offset"], expected)
            clock = now if ids else rows[0][0]
            return httpx.Response(
                200, json={"ok": True, "result": [{"update_id": key} for key in ids]}
            )

        with mock.patch("anygram.monotonic_ns", lambda: clock * 1_000_000):
            async with Bot("1:fixture", transport=httpx.MockTransport(handler)) as bot:
                stream = bot.updates()
                for key in [727334707, 117314199, 117314200]:
                    clock = rows[0][0]
                    self.assertEqual(await anext(stream), {"update_id": key})
                self.assertFalse(rows)

    async def test_send_destination(self):
        wire = json.loads(
            (Path(__file__).parents[1] / "contracts/bot-wire.json").read_text()
        )
        responses = iter([*wire, wire[0]])

        async def handler(request):
            return httpx.Response(200, json=next(responses))

        async with Bot("1:fixture", transport=httpx.MockTransport(handler)) as bot:
            self.assertEqual(
                (await bot.send_message(-1001234567890, "🙂"))["message_id"], 7
            )
            with self.assertRaises(TelegramError) as flood:
                await bot.send_message("-1001234567890", "🙂")
            self.assertEqual(flood.exception.retry_after_ms, 7000)
            with self.assertRaises(TelegramError) as wrong:
                await bot.send_message(-1001234567890, "🙂")
            self.assertTrue(wrong.exception.ambiguous)
            self.assertEqual(await bot.get_me(), wire[3]["result"])
            with self.assertRaises(TelegramError) as changed:
                await bot.send_message(-1001234567890, "🙂")
            self.assertTrue(changed.exception.ambiguous)
            for _ in wire[5:]:
                with self.assertRaises(TelegramError) as identity:
                    await bot.get_me()
                self.assertEqual(identity.exception.stage, "response")
            rendered = await bot.send_message(
                -1001234567890, "<b>🙂</b>", parse_mode="HTML"
            )
            self.assertEqual(rendered["text"], "🙂")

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
