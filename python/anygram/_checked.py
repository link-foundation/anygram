from collections.abc import Awaitable, Callable
from typing import Any

from .portable import valid_bot_result


def _kind(value: Any) -> int:
    if value is True:
        return 1
    if type(value) is int and -(2**63) <= value < 2**63:
        return 2
    if isinstance(value, str):
        return 3
    if isinstance(value, dict):
        return 4
    if isinstance(value, list) and all(isinstance(row, dict) for row in value):
        return 5
    return 0


class Checked:
    def __init__(self, send: Callable[[str, dict[str, Any]], Awaitable[Any]]) -> None:
        self._send = send

    async def _invoke(
        self, name: str, kind: int, required: str, params: dict[str, Any]
    ) -> Any:
        if any(params.get(key) is None for key in required.split()):
            raise ValueError("Missing Bot API parameter")
        result = await self._send(name, params)
        if not valid_bot_result(kind, _kind(result)):
            from . import TelegramError

            raise TelegramError("response")
        if name == "getMe":
            from . import _check_identity

            _check_identity(result.get("id"), result.get("is_bot"))
        return result
