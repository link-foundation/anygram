"""Collect ranked defect reports without copying untrusted issue bodies into the inventory."""

import json
import re
import shlex
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path("docs/case-studies/issue-17")
RANKS = ("reactions", "comments", "created")
FILTER = (
    "is:issue (label:bug OR type:bug OR bug in:title OR error in:title OR "
    "crash in:title OR regression in:title OR fails in:title OR broken in:title)"
)
FIELDS = "issueCount nodes{... on Issue{number state title url createdAt reactions{totalCount} comments{totalCount}}}"


def block(key, repo):
    owner, name = repo.split("/")
    fields = [
        (
            f'{key}release:repository(owner:"{owner}",name:"{name}")'
            "{hasIssuesEnabled latestRelease{tagName url publishedAt description}}"
        )
    ]
    for rank in RANKS:
        query = f"repo:{repo} {FILTER} sort:{rank}-desc"
        fields.append(
            f'{key}{rank}:search(type:ISSUE_ADVANCED,first:1,query:"{query}")'
            + "{"
            + FIELDS
            + "}"
        )
    return " ".join(fields)


def collect(repos, folder):
    folder.mkdir(parents=True, exist_ok=True)
    for start in range(0, len(repos), 3):
        batch = repos[start : start + 3]
        path = folder / f"group-{start}.json"
        if not path.exists():
            query = " ".join(block(f"r{i}", repo) for i, repo in enumerate(batch))
            result = subprocess.run(
                ["gh", "api", "graphql", "-f", "query={" + query + "}"],
                capture_output=True,
                check=False,
            )
            if result.returncode:
                raise RuntimeError(f"GitHub query failed at group {start}")
            path.write_text(
                json.dumps({"repos": batch, "response": json.loads(result.stdout)})
            )
        data = json.loads(path.read_text())
        if data["repos"] != batch or data["response"].get("errors"):
            raise ValueError(f"Invalid data at group {start}")
        values = data["response"]["data"]
        for i, repo in enumerate(batch):
            yield repo, {k: values[f"r{i}{k}"] for k in (*RANKS, "release")}
        print("Reviewed sources collected", start + len(batch), flush=True)


def rows(repo, data):
    if not data:
        yield f"source {repo} unavailable"
        return
    info = data["release"]
    status = "indexed" if info["hasIssuesEnabled"] else "disabled"
    yield f"source {repo} {status}"
    for rank in RANKS:
        batch = data[rank]
        count = batch["issueCount"]
        if not count:
            yield f"  {rank} 0 unknown"
            continue
        report = batch["nodes"][0]
        url = report["url"]
        if (
            url.lower()
            != f"https://github.com/{repo}/issues/{report['number']}".lower()
        ):
            raise ValueError("Unexpected issue source")
        yield (
            f'  {rank} {count} "{url}" {report["state"].lower()} '
            f"{report['reactions']['totalCount']} {report['comments']['totalCount']} "
            f'"{report["createdAt"]}" unverified'
        )
    release = info["latestRelease"]
    if not release:
        yield "  release unknown"
        return
    url = release["url"]
    if not url.lower().startswith(
        f"https://github.com/{repo.lower()}/releases/"
    ) or not re.fullmatch(r"[a-zA-Z0-9_./+%:@~-]+", url):
        raise ValueError("Unexpected release URL")
    matches = re.findall(
        r"\b(?:fix(?:es|ed)?|bugfix(?:es)?|regressions?)\b",
        release["description"] or "",
        re.IGNORECASE,
    )
    yield f'  release "{url}" "{release["publishedAt"]}" {len(matches)} unverified'


def run(folder):
    sources = {}
    for line in (ROOT / "candidates.lino").read_text().splitlines()[1:]:
        fields = shlex.split(line)
        repo = fields[3].removeprefix("https://github.com/")
        if not re.fullmatch(r"[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+", repo):
            raise ValueError("Invalid repository")
        sources[repo] = fields[4]
    records = dict(
        collect(
            [repo for repo, state in sources.items() if state != "unavailable"], folder
        )
    )
    date = datetime.fromtimestamp((folder / "group-0.json").stat().st_mtime, UTC)
    output = [f"defects 1 {date.date()}"]
    for repo in sources:
        output.extend(rows(repo, records.get(repo)))
    (ROOT / "defects.lino").write_text("\n".join(output) + "\n")


if __name__ == "__main__":
    run(Path(sys.argv[1]))
