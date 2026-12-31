"""File transfers use the caller's sink, without logging credential-bearing URLs."""

import re
from collections.abc import Awaitable, Callable
from typing import Any

import httpx

from .portable import fits_chunk


class InvalidFile(Exception):
    pass


def file_info(info: Any, limit: int) -> tuple[str, int | None]:
    if not isinstance(info, dict):
        raise InvalidFile
    path = info.get("file_path")
    if (
        not isinstance(path, str)
        or re.search(r"[\\?#%:\x00-\x1f\x7f-\x9f]", path)
        or any(part in ("", ".", "..") for part in path.split("/"))
    ):
        raise InvalidFile
    size = info.get("file_size")
    if "file_size" in info and (type(size) is not int or not 0 <= size <= limit):
        raise InvalidFile
    return path, size


async def transfer(
    http: httpx.AsyncBaseTransport,
    url: str,
    size: int | None,
    limit: int,
    consume: Callable[[bytes], Awaitable[None]],
) -> int:
    request = httpx.Request(
        "GET",
        url,
        headers={"Accept-Encoding": "identity"},
        extensions={"timeout": httpx.Timeout(60).as_dict()},
    )
    response = await http.handle_async_request(request)
    try:
        if (
            response.status_code != 200
            or response.headers.get("content-encoding", "identity") != "identity"
        ):
            raise InvalidFile
        budget = size if size is not None else limit
        length = response.headers.get("content-length")
        if length is not None:
            if not re.fullmatch("[0-9]+", length) or int(length) > budget:
                raise InvalidFile
            if size is not None and int(length) != size:
                raise InvalidFile
            size = budget = int(length)
        count = 0
        async for chunk in response.aiter_bytes():
            if not fits_chunk(count, len(chunk), budget):
                raise InvalidFile
            if chunk:
                await consume(chunk)
                count += len(chunk)
        if size is not None and count != size:
            raise InvalidFile
        return count
    finally:
        await response.aclose()
