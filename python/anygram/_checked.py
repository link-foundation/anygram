from collections.abc import Awaitable, Callable
from typing import Any

from .portable import server_message_id, valid_bot_result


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


def _addressed(params: dict[str, Any]) -> bool:
    ephemeral = params.get("ephemeral_message_parameters")
    if (
        isinstance(ephemeral, dict)
        and isinstance(ephemeral.get("callback_query_id"), str)
        and ephemeral.get("callback_query_id")
        and ephemeral.get("receiver_user_id") is None
    ):
        return False
    if params.get("chat_id") is None:
        raise ValueError("Missing Bot API parameter chat_id")
    return True


def _matches(item: dict[str, Any], params: dict[str, Any]) -> bool:
    peer = item.get("chat")
    if not isinstance(peer, dict) or type(peer.get("id")) is not int or not peer["id"]:
        return False
    chat_id = params["chat_id"]
    if isinstance(chat_id, str) and chat_id.startswith("@"):
        username = peer.get("username")
        if not isinstance(username, str) or username.lower() != chat_id[1:].lower():
            return False
    elif str(chat_id) != str(peer["id"]):
        return False
    topic = item.get("direct_messages_topic", {})
    if not isinstance(topic, dict):
        return False
    for received, expected in (
        (topic.get("topic_id"), params.get("direct_messages_topic_id")),
        (item.get("message_thread_id"), params.get("message_thread_id")),
        (item.get("business_connection_id"), params.get("business_connection_id")),
    ):
        if type(received) is not type(expected) or received != expected:
            return False
    return (
        type(item.get("message_id")) is int
        and server_message_id(item["message_id"])
        and isinstance(item.get("text"), str)
        and (bool(params.get("parse_mode")) or item["text"] == params["text"])
    )


class Checked:
    def __init__(self, send: Callable[[str, dict[str, Any]], Awaitable[Any]]) -> None:
        self._send = send

    async def _invoke(
        self, name: str, kind: int, required: str, params: dict[str, Any]
    ) -> Any:
        if any(params.get(key) is None for key in required.split()):
            raise ValueError("Missing Bot API parameter")
        addressed = name == "sendMessage" and _addressed(params)
        result = await self._send(name, params)
        if not valid_bot_result(kind, _kind(result)) or (
            addressed and not _matches(result, params)
        ):
            from . import TelegramError

            raise TelegramError("response")
        if name == "getMe":
            from . import _check_identity

            _check_identity(result.get("id"), result.get("is_bot"))
        return result
