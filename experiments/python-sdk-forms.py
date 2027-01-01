"""Recheck raw SDK form handling on upgrade. All HTTP boundaries stay offline."""

import asyncio
from unittest.mock import AsyncMock, patch

import aiogram
import telegram
from aiogram.client.session.aiohttp import AiohttpSession
from aiogram.methods import SetChatAdministratorCustomTitle
from telegram.ext import Defaults, ExtBot
from telegram.request import HTTPXRequest


async def probe():
    session = AiohttpSession()
    async with aiogram.Bot("1:fixture", session=session) as bot:
        method = SetChatAdministratorCustomTitle(
            chat_id=-1001234567890, user_id=1, custom_title=""
        )
        form = session.build_form_data(bot, method)
        values = {meta["name"]: value for meta, _, value in form._fields}
        print(
            "aiogram",
            aiogram.__version__,
            "custom_title",
            repr(values.get("custom_title", "<omitted>")),
        )
        assert values["chat_id"] == "-1001234567890" and values["user_id"] == "1"
    # A new endpoint avoids the modeled-method warning in do_api_request.
    with patch.object(
        HTTPXRequest, "post", new_callable=AsyncMock, return_value=True
    ) as post:
        async with HTTPXRequest() as request:
            client = ExtBot(
                "1:fixture",
                defaults=Defaults(parse_mode="HTML"),
                request=request,
                get_updates_request=request,
            )
            try:
                await client.do_api_request(
                    "sendTestMedia",
                    api_kwargs={"media": [{"type": "photo", "media": "fixture"}]},
                )
            except AttributeError as exc:
                assert "parse_mode" in str(exc)
                print("python-telegram-bot", telegram.__version__, str(exc))
            print("HTTP calls intercepted", post.await_count)


if __name__ == "__main__":
    asyncio.run(probe())
