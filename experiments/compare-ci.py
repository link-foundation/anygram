"""Compare pinned CI trees and index runner messages without modifying the archives."""

import csv
import re
import sys
from hashlib import sha256
from pathlib import Path
from subprocess import check_output
from zipfile import ZipFile

folder = Path("dev/log/issues/5/pulls/6")
categories = [
    (
        "artifact|buildx|pages|preview|docker|desktop|example-app|javascript-first|web.archive|pypi|dist_size",
        "No artifact transfer, app build, website, container or Python distribution",
    ),
    ("rerun|cancel.in.progress", "rerun-unacquired.yml and pipeline-status.mjs"),
    (
        "github-api|github_cli|github-actions-log|debug-print",
        "github-api.mjs and CI_SCRIPTS_DEBUG",
    ),
    (
        "dependabot|dependency|audit|deprecated|security|codeql|analysis",
        "quality lock audits and codeql jobs",
    ),
    (
        "[Ll]inks|lychee|required-docs|docs.yml|file.line|file_size",
        "check-files.mjs, local links and bounded source and docs",
    ),
    (
        "version|changeset|bump|push|land-via",
        "changesets.mjs, version-lock.mjs and version-and-commit.mjs",
    ),
    (
        "publish|npm.registry|npm-userconfig|setup-npm|preflight|wait-for-npm",
        "npm-identity.mjs, npm-registry.mjs and publish-to-npm.mjs",
    ),
    ("release|markdown-lines", "release.yml and release note helpers"),
    (
        "pr-comparison|detect.code|fresh-merge",
        "pr-comparison.mjs, detect-code-changes.mjs and simulate-fresh-merge.sh",
    ),
    (
        "status|workflow|zizmor|actionlint|syntax|budget",
        "actionlint, zizmor, job deadlines, pipeline-status.mjs and ci.test.mjs",
    ),
    ("secret|hook|lint|format", "Husky, Secretlint and npm run check"),
    ("tarball|smoke", "npm pack rehearsal and integration suites"),
    (
        "install|bootstrap|root-cache|setup-bun|package|manifest|module|command|retry|js-path|freshness",
        "ci-install.mjs, locked tools, Node builtins and js-paths.mjs",
    ),
]


def use(path: str) -> str:
    if not path.startswith((".github/", ".husky/", "scripts/")):
        return "compared by path and digest"
    for pattern, label in categories:
        if re.search(pattern, path):
            return label
    return "review separately"


def digest(path: Path) -> str:
    return sha256(path.read_bytes()).hexdigest()


def compare() -> None:
    trees = []
    for lang, root in zip(("js", "python"), sys.argv[1:], strict=True):
        commit, truncated, *paths = (
            (folder / f"{lang}-tree.txt").read_text().splitlines()
        )
        if truncated != "false" or len(commit) != 40:
            raise ValueError("Incomplete tree")
        trees.append({p: digest(Path(root) / p) for p in paths})
    local = check_output(["git", "ls-files", "-z"]).decode().split("\0")
    local_files = {
        p: digest(Path(p)) for p in local if p and not p.startswith("dev/log/")
    }
    with (folder / "comparison.tsv").open("w") as out:
        writer = csv.writer(out, delimiter="\t", lineterminator="\n")
        writer.writerow(
            [
                "file",
                "JavaScript SHA256",
                "Python SHA256",
                "Anygram SHA256",
                "CI treatment",
            ]
        )
        for path in sorted(set(trees[0]) | set(trees[1]) | set(local_files)):
            label = use(path)
            if path in local_files and path.startswith(
                ("scripts/", ".github/", ".husky/")
            ):
                label = "Anygram implementation"
            writer.writerow(
                [path, *(tree.get(path, "-") for tree in [*trees, local_files]), label]
            )


def logs() -> None:
    pattern = re.compile(
        r"##\[(?:error|warning)\]|npm warn|Malformed accepted CodeQL|Bot API request timed out|primaryLocationLineHash|TimeoutNegativeWarning|DeprecationWarning|[0-9]+ vulnerabilities?\b|packages are deprecated|build scripts were ignored|lifecycle scripts|^warning:",
        re.IGNORECASE,
    )
    with (folder / "diagnostics.tsv").open("w") as out:
        writer = csv.writer(out, delimiter="\t", lineterminator="\n")
        writer.writerow(["run", "job log", "line", "diagnostic"])
        for archive in sorted(folder.glob("*.zip")):
            with ZipFile(archive) as zipped:
                for name in zipped.namelist():
                    if "/" in name or not name.endswith(".txt"):
                        continue
                    with zipped.open(name) as data:
                        for number, line in enumerate(data, 1):
                            message = re.sub(
                                r"\x1b\[[\d;]*m", "", line.decode(errors="replace")
                            ).strip()
                            message = re.sub(r"^\S+Z ", "", message)
                            if pattern.search(message):
                                writer.writerow(
                                    [archive.stem, name, number, message[:420]]
                                )


if __name__ == "__main__":
    compare()
    logs()
