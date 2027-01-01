"""Record pkg.go.dev's versioned package results alongside earlier HTML surveys."""

import json
import re
import subprocess
import sys
import time
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlencode

from registry_terms import TOPICS

ENDPOINT = "https://pkg.go.dev/v1/search"
OUTPUT = Path("docs/case-studies/issue-17/go-packages.lino")
TERMS = ("telegram", *TOPICS, *(t.replace("-", " ") for t in TOPICS if "-" in t))


def fetch(folder, term, page, token):
    path = folder / f"{term}-{page}.json"
    if not path.exists():
        params = {"q": term, "limit": 1000}
        if token:
            params["token"] = token
        time.sleep(3)
        data = subprocess.check_output(
            [
                "curl",
                "-fsSL",
                "--retry",
                "2",
                "--retry-delay",
                "60",
                ENDPOINT + "?" + urlencode(params),
            ]
        )
        json.loads(data)
        path.write_bytes(data)
    return json.loads(path.read_bytes())


def collect(term, read):
    tokens: set[str] = set()
    token = None
    total = None
    rows = {}
    while True:
        page = read(term, len(tokens) + 1, token)
        if total is None:
            total = page["total"]
        if page["total"] != total:
            raise ValueError("Go result count changed")
        for item in page.get("items") or []:
            path, module, version = (
                item[k] for k in ("packagePath", "modulePath", "version")
            )
            if not all(
                re.fullmatch(r"[a-zA-Z0-9_./~+-]+", value)
                for value in (path, module, version)
            ):
                raise ValueError("Unexpected Go package identifier")
            if path in rows:
                raise ValueError("Repeated Go package")
            rows[path] = (module, version)
        token = page.get("nextPageToken")
        if not token:
            break
        if token in tokens:
            raise ValueError("Repeated pagination token")
        tokens.add(token)
    if total != -1 and len(rows) != total:
        raise ValueError("Incomplete Go package search")
    return total, len(tokens) + 1, rows


def run(folder):
    folder.mkdir(parents=True, exist_ok=True)
    stamp = folder / "date"
    if not stamp.exists():
        stamp.write_text(datetime.now(UTC).date().isoformat())
    lines = [f'packages 1 {stamp.read_text()} "{ENDPOINT}"']
    for term in TERMS:
        total, pages, rows = collect(term, lambda *args: fetch(folder, *args))
        # A round thousand may be the service's search window, even when
        # there is no continuation. Do not infer an ecosystem denominator.
        state = "possible-window" if total == 1000 else "review"
        lines.append(f'query "{term}" {state} {total} {pages} {len(rows)}')
        print(lines[-1], flush=True)
        for path, (module, version) in sorted(rows.items()):
            lines.append(f'  package "{path}" "{module}" "{version}"')
    OUTPUT.write_text("\n".join(lines) + "\n")


if __name__ == "__main__":
    run(Path(sys.argv[1]))
