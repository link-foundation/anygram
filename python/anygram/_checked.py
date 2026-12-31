from typing import TYPE_CHECKING, Any

from .portable import valid_bot_result

if TYPE_CHECKING:
    from . import Bot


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
    def __init__(self, bot: "Bot") -> None:
        self._bot = bot

    async def _invoke(
        self, name: str, kind: int, required: str, params: dict[str, Any]
    ) -> Any:
        if any(params.get(key) is None for key in required.split()):
            raise ValueError("Missing Bot API parameter")
        result = await self._bot.call(name, **params)
        if not valid_bot_result(kind, _kind(result)):
            from . import TelegramError

            raise TelegramError("response")
        return result
