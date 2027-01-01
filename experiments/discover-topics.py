"""Enumerate PyPI names and GitHub topic memberships without installing search hits."""

import json
import re
import subprocess
import sys
import time
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from urllib.parse import urlencode

from registry_terms import TOPICS

ROOT = Path("docs/case-studies/issue-17")
LANGUAGES = ("Go", "Python", "TypeScript", "JavaScript", "Rust")
KEYWORDS = re.compile(
    rb"telegram|mtproto|tdlib|telethon|pyrogram|aiogram|telebot|tgcalls", re.IGNORECASE
)
PROJECT = re.compile(rb"<a [^>]*>([A-Za-z0-9._-]+)</a>")


def pypi():
    names = set()
    total = 0
    status = "review"
    with subprocess.Popen(
        ["curl", "-fsSL", "--compressed", "https://pypi.org/simple/"],
        stdout=subprocess.PIPE,
    ) as process:
        assert process.stdout is not None
        for line in process.stdout:
            if b"<a " not in line:
                continue
            total += line.count(b"<a ")
            if not KEYWORDS.search(line):
                continue
            items = PROJECT.findall(line)
            if len(items) != line.count(b"<a "):
                status = "schema-change"
            for name in items:
                if KEYWORDS.search(name):
                    names.add(re.sub("[-_.]+", "-", name.decode().lower()))
        if process.wait() or not total or not names:
            status = "incomplete"
    return {"status": status, "count": total, "names": sorted(names)}


def search(query):
    endpoint = "search/repositories?" + urlencode({"q": query, "per_page": 100})
    result = subprocess.run(
        ["gh", "api", "--paginate", "--slurp", endpoint],
        capture_output=True,
        check=False,
    )
    if result.returncode:
        if b"rate limit" in result.stderr.lower():
            raise RuntimeError("rate-limit")
        raise RuntimeError("github-api-error")
    pages = json.loads(result.stdout)
    identity = {}
    for page in pages:
        for item in page["items"]:
            name = item["full_name"]
            license_id = (item["license"] or {}).get("spdx_id") or "unknown"
            if not (
                re.fullmatch("[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+", name)
                and re.fullmatch("[a-zA-Z0-9.+-]+", license_id)
                and type(item["id"]) is int
            ):
                raise ValueError("invalid GitHub metadata")
            identity[item["id"]] = [
                name,
                license_id,
                "fork" if item["fork"] else "source",
                "archived" if item["archived"] else "review",
            ]
    count = pages[0]["total_count"]
    complete = len(identity) == count and all(
        not page["incomplete_results"] and page["total_count"] == count
        for page in pages
    )
    return {
        "status": "review" if complete else "incomplete",
        "count": count,
        "hits": identity,
    }


def cached(folder, label, read):
    path = folder / (label + ".json")
    if not path.exists():
        try:
            value = read()
        except RuntimeError as exc:
            if str(exc) != "rate-limit":
                raise
            time.sleep(61)
            value = read()
        path.write_text(json.dumps(value))
    return json.loads(path.read_text())


def partitions(folder, topic, language, start, end):
    label = f"{topic}-{language}-{start}-{end}"
    query = f"topic:{topic} language:{language} fork:true created:{start}..{end}"
    try:
        result = cached(folder, label, lambda: search(query))
    except (RuntimeError, ValueError, KeyError) as exc:
        status = str(exc) if isinstance(exc, RuntimeError) else "schema-change"
        result = {"status": status, "count": "unknown", "hits": {}}
    print(label, result["status"], result["count"], len(result["hits"]), flush=True)
    # Search can repeat a repository across pages even below the 1000 item
    # window. Partition these queries too, retaining the parent denominator.
    if result["status"] == "incomplete" and result["count"] > 0 and start < end:
        yield query, {**result, "status": "split"}
        mid = start + timedelta(days=(end - start).days // 2)
        yield from partitions(folder, topic, language, start, mid)
        yield from partitions(folder, topic, language, mid + timedelta(days=1), end)
        return
    yield query, result


def run(folder):
    folder.mkdir(parents=True, exist_ok=True)
    today = date.fromisoformat(
        cached(folder, "date", lambda: datetime.now(UTC).date().isoformat())
    )
    rows = [f"topics 1 {today}"]
    index = cached(folder, "pypi", pypi)
    print("PyPI", index["status"], index["count"], len(index["names"]), flush=True)
    rows.append(
        f'index pypi "{KEYWORDS.pattern.decode()}" {index["status"]} {index["count"]} {len(index["names"])}'
    )
    rows.extend(f'  project "{name}"' for name in index["names"])
    repositories = {}
    for topic in TOPICS:
        for language in LANGUAGES:
            for query, data in partitions(
                folder, topic, language, date(2008, 1, 1), today
            ):
                hits = data["hits"]
                if data["status"] == "split":
                    rows.append(
                        f'partition github "{query}" {data["count"]} {len(hits)}'
                    )
                    continue
                rows.append(
                    f'query github "{query}" {data["status"]} {data["count"]} {len(hits)}'
                )
                for key in sorted(hits, key=int):
                    rows.append(f"  match repo-{key}")
                    repositories[key] = hits[key]
    for key in sorted(repositories, key=int):
        name, license_id, kind, state = repositories[key]
        rows.append(
            f'repo-{key}: repository "https://github.com/{name}" {license_id} {kind} {state}'
        )
    (ROOT / "topics.lino").write_text("\n".join(rows) + "\n")


if __name__ == "__main__":
    run(Path(sys.argv[1]))
