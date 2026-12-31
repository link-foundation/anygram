"""One-shot Browser Commander bridge. Cancellation leaves writes unresolved."""

import asyncio
import json
import os
from dataclasses import dataclass
from typing import Literal, NotRequired, TypedDict

from . import TelegramError
from .portable import valid_message_id


class WebRequest(TypedDict):
    key: str
    account: str
    client: Literal["a", "k"]
    operation: Literal["inspect", "edit", "send"]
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


def _decode(data: bytes, request: WebRequest) -> WebResult:
    envelope = json.loads(data)
    result = envelope["result"]
    if (
        type(envelope["version"]) is not int
        or envelope["version"] != 1
        or result["key"] != request["key"]
    ):
        raise TelegramError("bridge")
    if result["state"] == "uncertain":
        return WebResult(request["key"], "uncertain")
    message = result["message"]
    if (
        result["state"] != "verified"
        or not isinstance(message, str)
        or not message.isascii()
        or not message.isdecimal()
        or message.startswith("0")
        or not valid_message_id(int(message))
        or int(message) >= 2**63
        or (request["operation"] != "send" and message != request.get("message"))
    ):
        raise TelegramError("bridge")
    return WebResult(request["key"], "verified", message)


async def web(executable: str, request: WebRequest) -> WebResult:
    # Snapshot before yielding so the result cannot be rebound by the caller.
    request = request.copy()
    body = json.dumps({"version": 1, "request": request}, ensure_ascii=False).encode()
    if not os.path.isabs(executable) or not request.get("key") or len(body) > 65536:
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
