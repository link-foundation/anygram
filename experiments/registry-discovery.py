"""Collect review candidates without executing packages or dropping failed queries."""

import html
import json
import re
import subprocess
import sys
import time
from datetime import date
from pathlib import Path
from urllib.parse import urlencode

from registry_terms import TOPICS

root = Path("docs/case-studies/issue-17")


def request(base, **params):
    url = base + "?" + urlencode(params)
    agent = "Anygram registry inventory (https://github.com/link-foundation/anygram/issues/13)"
    result = subprocess.run(
        ["curl", "-sSL", "--fail", "-A", agent, url], capture_output=True, check=False
    )
    if result.returncode:
        code = re.search(rb"error: (\d+)", result.stderr)
        raise RuntimeError("http-" + code[1].decode() if code else "network-error")
    return result.stdout.decode()


def npm(query):
    offset = 0
    while True:
        result = json.loads(
            request(
                "https://registry.npmjs.org/-/v1/search",
                text=query,
                size=250,
                **{"from": offset},
            )
        )
        for entry in result["objects"]:
            package = entry["package"]
            yield package["name"], package["version"]
        offset += len(result["objects"])
        if offset >= result["total"]:
            return
        if not result["objects"]:
            raise RuntimeError("truncated")


def go(query):
    url = "https://pkg.go.dev/search"
    limit = 100
    while True:
        page = request(url, q=query, limit=limit, m="package")
        matches = re.findall('SearchSnippet-header-path">\\(([^<>]+)\\)', page)
        if not matches:
            raise RuntimeError("missing-results")
        for path in matches:
            yield html.unescape(path), "unknown"
        link = re.search(r'href="/search\?limit=(\d+)[^"]+#more-results"', page)
        if not link:
            raise RuntimeError("end-of-public-window")
        if int(link[1]) <= limit:
            raise RuntimeError("repeated-page")
        limit = int(link[1])


def pypi(query):
    page = 1
    while True:
        doc = request("https://pypi.org/search/", q=query, page=page)
        if "Client Challenge" in doc:
            raise RuntimeError("client-challenge")
        names = re.findall(r'class="package-snippet__name">([^<]+)', doc)
        if not names:
            raise RuntimeError("missing-results")
        for name in names:
            yield name, "unknown"
        if 'rel="next"' not in doc:
            return
        page += 1


def crates(query):
    page = 1
    count = 0
    while True:
        time.sleep(1)
        result = json.loads(
            request(
                "https://crates.io/api/v1/crates",
                q=query,
                sort="alpha",
                per_page=100,
                page=page,
            )
        )
        for item in result["crates"]:
            yield item["name"], item["max_version"]
            count += 1
        if not result["meta"].get("next_page"):
            if count != result["meta"]["total"]:
                raise RuntimeError("count-mismatch")
            return
        page += 1


def codeberg(query):
    page = 1
    while True:
        result = json.loads(
            request(
                "https://codeberg.org/api/v1/repos/search", q=query, limit=50, page=page
            )
        )
        if not result["data"]:
            return
        for item in result["data"]:
            yield item["full_name"], "unknown"
        page += 1


def gitlab(query):
    page = 1
    while True:
        rows = json.loads(
            request(
                "https://gitlab.com/api/v4/projects",
                search=query,
                per_page=100,
                page=page,
            )
        )
        for row in rows:
            yield row["path_with_namespace"], "unknown"
        if len(rows) < 100:
            return
        page += 1


def github(query):
    page = 1
    while True:
        result = subprocess.run(
            [
                "gh",
                "api",
                "--paginate",
                "--slurp",
                "search/repositories?"
                + urlencode({"q": query, "per_page": 100, "page": page}),
            ],
            capture_output=True,
            check=False,
        )
        if result.returncode:
            raise RuntimeError("github-api-error")
        batches = json.loads(result.stdout)
        for batch in batches:
            for row in batch["items"]:
                yield row["full_name"], "unknown"
        if (
            any(b["incomplete_results"] for b in batches)
            or sum(len(b["items"]) for b in batches) < batches[0]["total_count"]
        ):
            raise RuntimeError("search-window-incomplete")
        return


def expansion():
    yield crates, "telegram"
    for term in TOPICS:
        yield crates, term
        yield npm, "keywords:" + term
        yield go, term
        if term != "mtproto":
            yield gitlab, term
    yield codeberg, "telegram"


def run(expand=False):
    tasks = [
        (pypi, "telegram"),
        (crates, "telegram"),
        (codeberg, "telegram"),
        (npm, "keywords:telegram"),
        (go, "telegram"),
        (gitlab, "mtproto"),
    ]
    tasks.extend(
        (github, "topic:mtproto language:" + lang)
        for lang in ["TypeScript", "JavaScript", "Rust", "Python", "Go"]
    )
    if expand:
        tasks = list(expansion())
    rows = [f"discovery 1 {date.today()}"]
    for collect, query in tasks:
        found = set()
        status = "review"
        try:
            for name, version in collect(query):
                entry = (name, version)
                if entry in found and collect is not go:
                    raise RuntimeError("duplicate-results")
                found.add(entry)
        except (RuntimeError, ValueError, KeyError) as e:
            status = str(e) if isinstance(e, RuntimeError) else "schema-change"
        rows.append(f'query {collect.__name__} "{query}" {status} {len(found)}')
        print(rows[-1], flush=True)
        for name, version in sorted(found):
            if not re.fullmatch("[a-zA-Z0-9_./@~+%:-]+", name) or not re.fullmatch(
                "[a-zA-Z0-9_.+-]+", version
            ):
                raise ValueError("Unexpected package identifier")
            rows.append(f'  candidate "{name}" "{version}"')
    output = "registries.lino" if expand else "discovery.lino"
    (root / output).write_text("\n".join(rows) + "\n")


if __name__ == "__main__":
    run("--expand" in sys.argv)
