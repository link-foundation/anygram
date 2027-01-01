"""Refresh scoped source evidence. Keep unknown candidates in the denominator."""

import json
import re
import subprocess
from datetime import date
from pathlib import Path

root = Path("docs/case-studies/issue-17")
sources = [line.split() for line in (root / "sources.lino").read_text().splitlines()]


def api(*args):
    for _ in range(4):
        result = subprocess.run(
            ["gh", "api", "--cache", "1h", *args],
            check=False,
            capture_output=True,
            text=True,
        )
        if not result.returncode or "HTTP 404" in result.stderr:
            break
    if result.returncode and '"data"' not in result.stdout:
        raise RuntimeError(result.stderr[:200])
    return json.loads(result.stdout)


def collect_candidates():
    entries = [row for row in sources if row[0] == "candidate"]
    for start in range(0, len(entries), 8):
        batch = entries[start : start + 8]
        fields = []
        for i, (_, _, repo) in enumerate(batch):
            owner, name = repo.split("/")
            fields.append(
                f'r{i}:repository(owner:"{owner}",name:"{name}")'
                + """{
              nameWithOwner isArchived pushedAt licenseInfo{spdxId}
              latestRelease{tagName}
              defaultBranchRef{target{oid}}
              issues(first:1,orderBy:{field:COMMENTS,direction:DESC}){nodes{number}}
              recent:issues(first:1,orderBy:{field:CREATED_AT,direction:DESC}){nodes{number}}
            }"""
            )
        response = api("graphql", "-f", "query={" + " ".join(fields) + "}")["data"]
        for i, (_, lang, repo) in enumerate(batch):
            r = response[f"r{i}"] or {}

            def first(key, r=r):
                return next(
                    (str(n["number"]) for n in r.get(key, {}).get("nodes", [])),
                    "unknown",
                )

            yield " ".join(
                [
                    "repository",
                    lang,
                    repo,
                    json.dumps("https://github.com/" + r.get("nameWithOwner", repo)),
                    "unavailable"
                    if not r
                    else "archived"
                    if r["isArchived"]
                    else "review",
                    (r.get("licenseInfo") or {}).get("spdxId") or "unknown",
                    json.dumps(r.get("pushedAt") or "unknown"),
                    (r.get("defaultBranchRef") or {})
                    .get("target", {})
                    .get("oid", "unknown"),
                    json.dumps(
                        (r.get("latestRelease") or {}).get("tagName", "unknown")
                    ),
                    first("issues"),
                    first("recent"),
                ]
            )


def modules(repo, rev):
    tree = api(f"repos/{repo}/git/trees/{rev}?recursive=1")
    if tree["truncated"]:
        raise ValueError(repo)
    return {
        r["path"]: r["sha"]
        for r in tree["tree"]
        if r["type"] == "blob"
        and re.search(r"\.(?:[mc]?[jt]sx?|lino|sql|vue|svelte)$", r["path"])
        and not re.search(r"^(?:dev/log|node_modules|vendor)/", r["path"])
        and ("telegram" in r["path"].lower() or repo.startswith("konard/telegram-"))
    }


def applications():
    for kind, repo, rev in sources:
        if kind != "application":
            continue
        latest = api(f"repos/{repo}/commits/HEAD")["sha"]
        before = modules(repo, rev)
        after = before if latest == rev else modules(repo, latest)
        yield f"application {repo} {rev} {latest}"
        for path in sorted(before.keys() | after.keys()):
            yield (
                "  module "
                + json.dumps(path)
                + " "
                + before.get(path, "absent")
                + " "
                + after.get(path, "absent")
            )


if __name__ == "__main__":
    for name, collect in [
        ("candidates", collect_candidates),
        ("applications", applications),
    ]:
        rows = list(collect())
        (root / f"{name}.lino").write_text(
            f"inventory 1 {date.today()}\n" + "\n".join(rows) + "\n"
        )
        print(name, len(rows), flush=True)
