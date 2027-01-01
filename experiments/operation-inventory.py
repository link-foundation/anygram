"""Regenerate API inventories from the official documentation and schemas."""

import hashlib
import importlib
import json
import re
import sys
from pathlib import Path

methods = importlib.import_module("extract-bot-method-facts")
root = Path("docs/case-studies/issue-17")
inputs = Path(sys.argv[1])
quote = json.dumps


def bot_api():
    source = (inputs / "bot.html").read_text()
    version = re.search(r"Bot API (\d+\.\d+)", source)
    assert version
    yield f'bot-api {version[1]} "https://core.telegram.org/bots/api"'
    models = methods.models.extract(source)
    for kind, items in [("model", models), ("method", methods.extract(source, models))]:
        for item in items:
            result = (
                item.get("returns")
                or " or ".join(item["members"] + item["alternatives"])
                or "record"
            )
            yield f"{kind} {item['name']} {quote(result)}"
            for f in item["fields"]:
                requirement = "optional" if f["optional"] else "required"
                yield f"  field {f['name']} {requirement} {quote(f['type'])}"


def tdlib():
    data = (inputs / "td2.tl").read_bytes()
    yield (
        "tdlib 61f2c63ee8aa0020f00d1d937b3eefb47a466767 "
        + hashlib.sha256(data).hexdigest()
    )
    kind = "type"
    for line in data.decode().splitlines():
        if line.startswith("//") or not line:
            continue
        if line == "---functions---":
            kind = "method"
            continue
        left, right = line.removesuffix(";").split(" = ")
        name, _, args = left.partition(" ")
        yield f"{kind} {name} {quote(right)} {quote(args or '-')}"


def tl():
    data = json.loads(Path("src/schema/layer239.json").read_text())
    yield f"mtproto {data['layer']} {quote(data['source'])}"
    for kind, key in [("constructors", "predicate"), ("methods", "method")]:
        for item in data[kind]:
            args = " ".join(p["name"] + ":" + p["type"] for p in item["params"])
            yield f"{kind[:-1]} {item[key]} {item['id']} {quote(item['type'])} {quote(args or '-')}"


for name, collect in [("bot-api", bot_api), ("tdlib", tdlib), ("mtproto", tl)]:
    rows = list(collect())
    print(name, len(rows), sum(r.startswith("method ") for r in rows))
    (root / f"{name}.lino").write_text("\n".join(rows) + "\n")
