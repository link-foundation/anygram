"""One-shot Browser Commander bridge. Cancellation leaves writes unresolved."""

import asyncio
import json
import os
import re
from dataclasses import dataclass
from typing import Literal, NotRequired, TypedDict

from . import TelegramError, _unique_json
from .portable import (
    basic_dialog,
    channel_dialog,
    monoforum_dialog,
    server_message_id,
    user_dialog,
    valid_intent_size,
    valid_reaction_size,
    valid_text_size,
)


class WebRequest(TypedDict):
    key: str
    account: str
    client: Literal["a", "k"]
    operation: Literal[
        "draft",
        "dialogs",
        "archive",
        "unarchive",
        "schedule",
        "thread",
        "inspect",
        "search",
        "edit",
        "send",
        "reply",
        "pin",
        "unpin",
        "reaction",
        "unreact",
    ]
    peer: str
    topic: NotRequired[str]
    message: NotRequired[str]
    text: NotRequired[str]
    write: NotRequired[bool]


@dataclass(frozen=True)
class WebResult:
    key: str
    state: Literal["verified", "uncertain"]
    message: str | None = None
    reply_to: str | None = None
    pinned: bool | None = None
    reaction: str | None = None
    chosen: bool | None = None
    peer: str | None = None
    archived: bool | None = None
    topic: str | None = None
    scheduled_at: int | None = None
    draft_date: int | None = None


def _decode(data: bytes, request: WebRequest) -> WebResult:
    envelope = _unique_json(data)
    result = envelope["result"]
    if (
        type(envelope["version"]) is not int
        or envelope["version"] != 1
        or result["key"] != request["key"]
    ):
        raise TelegramError("bridge")
    if result["state"] == "uncertain":
        return WebResult(request["key"], "uncertain")
    if request["operation"] != "schedule" and "scheduledAt" in result:
        raise TelegramError("bridge")
    for field in ("account", "peer", "topic", "client", "operation"):
        if field in result and (
            field not in request or result[field] != request.get(field)
        ):
            raise TelegramError("bridge")
    if request["operation"] == "draft":
        date = result.get("draftDate")
        if (
            result["state"] != "verified"
            or result.get("peer") != request["peer"]
            or "message" in result
            or type(date) is not int
            or not 0 < date <= 2147483647
        ):
            raise TelegramError("bridge")
        return WebResult(request["key"], "verified", peer=request["peer"], draft_date=date)
    if request["operation"] in ("dialogs", "archive", "unarchive"):
        archived = result.get("archived")
        if (
            result["state"] != "verified"
            or result.get("peer") != request["peer"]
            or not isinstance(archived, bool)
            or (request["operation"] != "dialogs" and archived != (request["operation"] == "archive"))
            or "message" in result
            or "topic" in result
        ):
            raise TelegramError("bridge")
        return WebResult(
            request["key"], "verified", peer=request["peer"], archived=archived
        )
    message = result["message"]
    if (
        result["state"] != "verified"
        or not isinstance(message, str)
        or not message.isascii()
        or not message.isdecimal()
        or message.startswith("0")
        or not server_message_id(int(message))
    ):
        raise TelegramError("bridge")
    if request["operation"] == "schedule":
        date = result.get("scheduledAt")
        if (
            type(date) is not int
            or not 0 < date <= 0x7FFFFFFF
            or message != request["message"]
        ):
            raise TelegramError("bridge")
        return WebResult(request["key"], "verified", message, scheduled_at=date)
    if request["operation"] == "thread":
        if "topic" not in result or message != request["message"]:
            raise TelegramError("bridge")
        return WebResult(request["key"], "verified", message, topic=request["topic"])
    if request["operation"] == "reply":
        parent = request["message"]
        if message == parent or result.get("replyTo") != parent:
            raise TelegramError("bridge")
        return WebResult(request["key"], "verified", message, parent)
    if request["operation"] in ("send", "search"):
        if "replyTo" in result:
            raise TelegramError("bridge")
    elif message != request["message"]:
        raise TelegramError("bridge")
    if request["operation"] in ("reaction", "unreact"):
        chosen = request["operation"] == "reaction"
        if (
            result.get("reaction") != request["text"]
            or result.get("chosen") is not chosen
        ):
            raise TelegramError("bridge")
        return WebResult(
            request["key"], "verified", message, reaction=request["text"], chosen=chosen
        )
    if request["operation"] in ("pin", "unpin"):
        pinned = request["operation"] == "pin"
        if result.get("pinned") is not pinned:
            raise TelegramError("bridge")
        return WebResult(request["key"], "verified", message, pinned=pinned)
    return WebResult(request["key"], "verified", message)


def _id(value: object, positive: bool = True) -> bool:
    return (
        isinstance(value, str)
        and re.fullmatch(r"-?[1-9][0-9]{0,18}", value) is not None
        and (not positive or int(value) > 0)
        and -(2**63) <= int(value) < 2**63
    )


def _units(value: object) -> int:
    return len(value.encode("utf-16-le")) // 2 if isinstance(value, str) else 0


def _valid(request: WebRequest) -> bool:
    if (
        request.get("client") not in ("a", "k")
        or not valid_intent_size(_units(request.get("key")))
        or not _id(request.get("account"))
        or not user_dialog(int(request["account"]))
        or not _id(request.get("peer"), False)
        or not any(
            check(int(request["peer"]))
            for check in (user_dialog, basic_dialog, channel_dialog, monoforum_dialog)
        )
        or (
            "topic" in request
            and (
                not _id(request["topic"])
                or not server_message_id(int(request["topic"]))
            )
        )
    ):
        return False
    operation = request.get("operation")
    if operation == "draft":
        return (
            request.get("write") is True
            and "message" not in request
            and "topic" not in request
            and valid_text_size(_units(request.get("text")))
        )
    if operation in ("dialogs", "archive", "unarchive"):
        return request.get("write", False) is (operation != "dialogs") and not {
            "message",
            "text",
            "topic",
        }.intersection(request)
    if operation in ("send", "search"):
        if "message" in request:
            return False
    elif not _id(request.get("message")) or not server_message_id(
        int(request["message"])
    ):
        return False
    if operation in ("reaction", "unreact"):
        return request.get("write") is True and valid_reaction_size(
            _units(request.get("text"))
        )
    if operation in ("pin", "unpin"):
        return request.get("write") is True and "text" not in request
    if operation == "search":
        return request.get("write", False) is False and valid_text_size(
            _units(request.get("text"))
        )
    if operation == "thread" and (
        "topic" not in request or int(request["topic"]) >= int(request["message"])
    ):
        return False
    if operation in ("thread", "inspect", "schedule"):
        return request.get("write", False) is False and "text" not in request
    return (
        operation in ("send", "edit", "reply")
        and request.get("write") is True
        and valid_text_size(_units(request.get("text")))
    )


async def web(executable: str, request: WebRequest) -> WebResult:
    # Snapshot before yielding so the result cannot be rebound by the caller.
    request = request.copy()
    if not _valid(request):
        raise ValueError("Invalid bridge request")
    body = json.dumps({"version": 1, "request": request}, ensure_ascii=False).encode()
    if not os.path.isabs(executable) or len(body) > 65536:
        raise ValueError("Invalid bridge request")
    pipe = asyncio.subprocess.PIPE
    child = await asyncio.create_subprocess_exec(
        executable,
        stdin=pipe,
        stdout=pipe,
        stderr=asyncio.subprocess.DEVNULL,
        env={"PATH": os.environ.get("PATH", os.defpath)},
        limit=4096,
    )
    assert child.stdin and child.stdout
    try:
        child.stdin.write(body)
        child.stdin.close()
        data = bytearray()
        while chunk := await child.stdout.read(4097 - len(data)):
            data.extend(chunk)
            if len(data) > 4096:
                raise TelegramError("bridge")
        if await child.wait():
            raise TelegramError("bridge")
        return _decode(bytes(data), request)
    except (OSError, ValueError, TypeError, KeyError, RecursionError):
        raise TelegramError("bridge") from None
    finally:
        if child.returncode is None:
            try:
                child.kill()
            except ProcessLookupError:
                pass
            # Drain the bounded reader so process cleanup cannot await a paused pipe.
            while await child.stdout.read(4096):
                pass
            await child.wait()
