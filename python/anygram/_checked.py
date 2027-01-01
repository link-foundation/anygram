from collections.abc import Awaitable, Callable
from typing import Any

from ._receipts import CHECKS
from .portable import (
    server_message_id,
    valid_album_size,
    valid_bot_id,
    valid_bot_result,
    valid_edit_target,
    valid_message_batch_size,
    valid_reply_target,
)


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


def _matches_chat(peer: Any, target: Any, aliases: bool = False) -> bool:
    if (
        not isinstance(peer, dict)
        or type(peer.get("id")) is not int
        or not valid_bot_id(abs(peer["id"]))
    ):
        return False
    if isinstance(target, str) and target.startswith("@"):
        username = target[1:].lower()
        names = [peer.get("username")]
        if aliases and isinstance(peer.get("active_usernames"), list):
            names.extend(peer["active_usernames"])
        return bool(username) and any(
            isinstance(n, str) and n.lower() == username for n in names
        )
    return type(target) in (int, str) and str(target) == str(peer["id"])


def _peer(item: dict[str, Any], params: dict[str, Any]) -> bool:
    return _matches_chat(item.get("chat"), params["chat_id"]) and item.get(
        "business_connection_id"
    ) == params.get("business_connection_id")


def _objects(value: Any) -> bool:
    return isinstance(value, list) and all(isinstance(v, dict) for v in value)


def _field(test: str, value: Any) -> bool:
    if test == "objects":
        return _objects(value)
    if test == "matrix":
        return isinstance(value, list) and all(_objects(row) for row in value)
    if test == "integer":
        return type(value) is int and abs(value) < 2**53
    if test == "count":
        return type(value) is int and 0 <= value < 2**53
    if test == "string":
        return isinstance(value, str)
    if test == "bool":
        return isinstance(value, bool)
    if test == "true":
        return value is True
    if test == "false":
        return value is False
    if test == "text":
        return isinstance(value, str) and bool(value)
    if test == "positive":
        return type(value) is int and 0 < value < 2**53
    return test == "peer" and type(value) is int and valid_bot_id(abs(value))


def _result_field(item: Any, path: str, test: str) -> bool:
    if test == "optional-text":
        return path not in item or _field("text", item[path])
    if path != "self":
        for field in path.split("."):
            if not isinstance(item, dict):
                return False
            item = item.get(field)
    return _field(test, item)


def _mutation(name: str, params: dict[str, Any], result: Any) -> bool:
    for path, test, key in CHECKS.get(name, ()):
        if path.startswith("each."):
            if not all(_result_field(item, path[5:], test) for item in result):
                return False
        elif (
            not _result_field(result, path, test)
            or key
            and (
                type(result[path]) is not type(params[key])
                or result[path] != params[key]
            )
        ):
            return False
    return True


def _lookup(name: str, params: dict[str, Any], result: Any) -> bool:
    if name == "getChat":
        return _matches_chat(result, params["chat_id"], aliases=True)
    if name == "getChatMember":
        user = result.get("user")
        if not isinstance(user, dict) or type(user.get("id")) is not int:
            return False
        return (
            valid_bot_id(user["id"])
            and type(params["user_id"]) is int
            and user["id"] == params["user_id"]
        )
    if name == "getBusinessConnection":
        key = result.get("id")
        return (
            isinstance(key, str)
            and bool(key)
            and key == params["business_connection_id"]
        )
    if name == "getFile":
        return all(
            isinstance(result.get(k), str) and result[k]
            for k in ("file_id", "file_unique_id")
        )
    return True


def _edit_kind(params: dict[str, Any]) -> int:
    key = params.get("inline_message_id")
    message = params.get("message_id")
    inline = key is not None
    if (
        (inline and (not isinstance(key, str) or not key))
        or (message is not None and (type(message) is not int or not message))
        or not valid_edit_target(
            int(inline), int(params.get("chat_id") is not None), message or 0
        )
    ):
        raise ValueError("Expected exactly one Bot API edit target")
    return 1 if inline else 4


def _edited(item: dict[str, Any], params: dict[str, Any]) -> bool:
    if (
        not _peer(item, params)
        or type(item.get("message_id")) is not int
        or item["message_id"] != params["message_id"]
    ):
        return False
    for key in ("text", "caption"):
        if (
            params.get(key) is not None
            and not params.get("parse_mode")
            and item.get(key, "") != params[key]
        ):
            return False
    return True


def _reply(item: dict[str, Any], reply: Any) -> bool:
    if reply is None:
        return True
    if not isinstance(reply, dict) or type(reply.get("message_id")) is not int:
        return False
    local = item.get("reply_to_message")
    external = item.get("external_reply")
    original = external if local is None else local
    if original is None:
        return reply.get("allow_sending_without_reply") is True and server_message_id(
            reply["message_id"]
        )
    peer = item["chat"]["id"]
    target = reply.get("chat_id")
    if not isinstance(original, dict) or not _matches_chat(
        original.get("chat"), peer if target is None else target
    ):
        return False
    same = peer == original["chat"]["id"]
    if local is not None and (
        external is not None
        or not same
        or (
            local.get("message_thread_id") is not None
            and local["message_thread_id"] != item.get("message_thread_id")
        )
    ):
        return False
    for key in ("checklist_task_id", "poll_option_id"):
        expected, received = reply.get(key), item.get("reply_to_" + key)
        if type(expected) is not type(received) or expected != received:
            return False
    return type(original.get("message_id")) is int and valid_reply_target(
        reply["message_id"], original["message_id"], item["message_id"], int(same)
    )


def _matches(item: dict[str, Any], params: dict[str, Any], text: bool) -> bool:
    if not _peer(item, params):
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
    if type(item.get("message_id")) is not int or not server_message_id(
        item["message_id"]
    ):
        return False
    if not _reply(item, params.get("reply_parameters")):
        return False
    if text:
        return isinstance(item.get("text"), str) and (
            bool(params.get("parse_mode")) or item["text"] == params["text"]
        )
    return (
        params.get("caption") is None
        or bool(params.get("parse_mode"))
        or item.get("caption", "") == params["caption"]
    )


def _album(items: list[dict[str, Any]], params: dict[str, Any]) -> bool:
    media = params["media"]
    if len(items) != len(media):
        return False
    group = items[0].get("media_group_id")
    if not isinstance(group, str) or not group:
        return False
    seen = set()
    for item, spec in zip(items, media, strict=True):
        target = {
            **params,
            "caption": spec.get("caption"),
            "parse_mode": spec.get("parse_mode"),
        }
        if (
            not _matches(item, target, False)
            or item.get("media_group_id") != group
            or item["message_id"] in seen
        ):
            return False
        seen.add(item["message_id"])
    return True


def _transfer_count(name: str, params: dict[str, Any]) -> int:
    if name in {"copyMessage", "forwardMessage"}:
        ids = [params["message_id"]]
    elif name in {"copyMessages", "forwardMessages"}:
        ids = params["message_ids"]
        if not isinstance(ids, (list, tuple)) or not valid_message_batch_size(len(ids)):
            raise ValueError("Expected one to 100 source messages")
    else:
        return 0
    previous = 0
    for value in ids:
        if type(value) is not int or not server_message_id(value) or value <= previous:
            raise ValueError("Expected increasing source message IDs")
        previous = value
    return len(ids)


def _complete_transfer(result: Any, expected: int) -> bool:
    items = result if isinstance(result, list) else [result]
    if len(items) != expected:
        return False
    ids = [item.get("message_id") for item in items]
    return (
        all(type(i) is int and server_message_id(i) for i in ids)
        and len(set(ids)) == expected
    )


class Checked:
    def __init__(self, send: Callable[[str, dict[str, Any]], Awaitable[Any]]) -> None:
        self._send = send

    async def _invoke(
        self, name: str, kind: int, required: str, params: dict[str, Any]
    ) -> Any:
        if any(params.get(key) is None for key in required.split()):
            raise ValueError("Missing Bot API parameter")
        transfers = _transfer_count(name, params)
        addressed = kind == 7 and _addressed(params)
        edit = kind == 6 or name == "editMessageChecklist"
        expected = _edit_kind(params) if edit else kind
        album = name == "sendMediaGroup"
        media = params.get("media")
        if album and (
            not isinstance(media, list)
            or not valid_album_size(len(media))
            or not all(isinstance(row, dict) for row in media)
        ):
            raise ValueError("Expected two to ten album items")
        outbound = params.copy()
        reply = params.get("reply_parameters")
        if isinstance(reply, dict):
            params["reply_parameters"] = reply.copy()
            outbound["reply_parameters"] = reply.copy()
        result = await self._send(name, outbound)
        if (
            not valid_bot_result(expected, _kind(result))
            or not _lookup(name, params, result)
            or not _mutation(name, params, result)
            or (transfers and not _complete_transfer(result, transfers))
            or (album and not _album(result, params))
            or (edit and expected == 4 and not _edited(result, params))
            or (addressed and not _matches(result, params, name == "sendMessage"))
        ):
            from . import TelegramError

            raise TelegramError("response")
        if name == "getMe":
            from . import _check_identity

            _check_identity(result.get("id"), result.get("is_bot"))
        return result
