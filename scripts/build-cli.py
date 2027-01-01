"""Build and test a standalone Anygram command, or check release inputs."""

import argparse
import base64
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

BUN = "1.5.0+9749a871a"
LICENSE = "16f24303cf09bbea532339982d76693e126fc8baa86238279419fa86926eb1ff"
TARGETS = ("linux", "darwin", "win32")
# These opt-in library bindings are unreachable from the native CLI.
EXTERNAL = (
    "@mtcute/*",
    "@mtproto/core",
    "telegram",
    "teleproto",
    "gramio",
    "wrappergram",
    "grammy",
    "node-telegram-bot-api",
    "telegraf",
)


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def notices(metadata: Path) -> str:
    packages = json.loads(Path("package-lock.json").read_bytes())["packages"]
    used = set()
    for path in json.loads(metadata.read_bytes())["inputs"]:
        source = path.replace("\\", "/")
        if source.startswith("src/"):
            continue
        matches = [key for key in packages if key and source.startswith(key + "/")]
        require(bool(matches), f"Unexpected compiler input {source}")
        used.add(max(matches, key=len))

    parts = []
    for key in sorted(used):
        package = packages[key]
        license_id = package["license"]
        require(not package.get("dev"), f"Bundled development dependency {key}")
        require(license_id in ("ISC", "MIT", "Unlicense"), f"Review license for {key}")
        parts.append(f"{key} {package['version']} ({license_id})")
        files = [
            p
            for p in Path(key).iterdir()
            if re.fullmatch(r"licen[cs]e(-mit)?(\.\w+)?", p.name, re.IGNORECASE)
        ]
        if not files and license_id == "Unlicense":
            files = [Path("LICENSE")]
        require(len(files) == 1, f"Missing or ambiguous license for {key}")
        parts.append(files[0].read_text(encoding="utf8").strip())
    require(bool(parts), "Empty dependency inventory")
    return "\n\n".join(parts) + "\n"


def smoke(binary: Path, root: Path) -> None:
    home = root / "profiles"
    home.mkdir(mode=0o700)
    profile = home / "work.lino"
    profile.write_text("anygram\n  account work\n  role bot\n  backend native\n")
    profile.chmod(0o600)
    (root / ".env").write_text("ANYGRAM_WORK_TOKEN=123:fixture\n")
    env = {k: os.environ[k] for k in ("SystemRoot", "TEMP", "TMP") if k in os.environ}
    env["ANYGRAM_HOME"] = str(home)
    if binary.parent != root:
        env["PATH"] = os.environ["PATH"]  # npm shim invokes Node via env.

    def run(*args: str, code: int = 0, data: bytes = b"") -> dict:
        result = subprocess.run(
            [binary, *args, "--format", "json"],
            cwd=root,
            check=False,
            env=env,
            capture_output=True,
            input=data,
        )
        require(result.returncode == code, f"{args[0]} exited {result.returncode}")
        require(not (result.stdout if code else result.stderr), "Unexpected output")
        output = result.stderr if code else result.stdout
        require(
            b"private" not in output and b"fixture" not in output, "CLI leaked input"
        )
        return json.loads(output)

    require(run("doctor")["backend"] == "native", "Wrong default backend")
    require(
        "reply" in run("capabilities", "--backend", "web-a")["commands"],
        "Missing reply",
    )
    account = ("--account", "work")
    require(run("auth", "status", *account)["configured"] is False, "Loaded local .env")
    stream = ("listen", *account, "--stream", "--batches", "2")
    require(
        run(*stream, "--dry-run", code=2) == {"error": "invalid-input"},
        "Accepted polling without pinned identity",
    )
    profile.write_text(profile.read_text() + "  identity 123\n")
    require(run(*stream, "--dry-run")["dryRun"] is True, "Polling dry run failed")
    require(
        run(*stream, "--write", code=2) == {"error": "invalid-input"},
        "Missing polling confirmation",
    )
    send = ("send", *account, "--chat", "123", "--text", "private")
    require(run(*send, "--dry-run")["dryRun"] is True, "Failed dry run")
    require(run(*send, code=2) == {"error": "invalid-input"}, "Missing write guard")
    env["ANYGRAM_WORK_WEBHOOK_URL"] = "https://example.test/private"
    env["ANYGRAM_WORK_WEBHOOK_SECRET"] = "fixture"
    require(
        run("webhook", "set", *account, "--dry-run")["dryRun"] is True,
        "Webhook dry run failed",
    )
    env["ANYGRAM_WORK_TOKEN"] = "123:fixture"
    require(
        run("journal", *account)["limits"]["requests"] == 0, "Journal worker failed"
    )

    user = home / "personal.lino"
    user.write_text("anygram\n  account personal\n  role user\n  backend native\n")
    user.chmod(0o600)
    personal = ("--account", "personal")
    consent = (*personal, "--write", "--confirm")
    # Synthetic packed Telethon v1 with a documentation-only IPv4 address.
    legacy = b"1" + base64.urlsafe_b64encode(
        bytes.fromhex("02c000020101bb") + bytes([7]) * 256
    )
    require(
        run("auth", "import", *consent, data=legacy + b"!", code=2)
        == {"error": "invalid-input"},
        "Accepted damaged import",
    )
    require(
        run("auth", "import", *consent, data=legacy) == {"saved": True}, "Import failed"
    )
    require(run("auth", "status", *personal)["configured"] is True, "Missing local key")
    backup = root / "backup.session"
    export = ("auth", "export", *consent, "--output", str(backup))
    require(run(*export) == {"saved": True}, "Export failed")
    original = (home / "personal.session").read_bytes()
    require(
        original.startswith(b"anygram:1:") and backup.read_bytes() == original,
        "Changed session",
    )
    backup.write_bytes(b"private")
    require(
        run(*export, code=1) == {"error": "request-failed"}
        and backup.read_bytes() == b"private",
        "Overwrote backup",
    )
    require(run("auth", "logout", *consent) == {"localSession": False}, "Logout failed")
    require(
        run("auth", "status", *personal)["configured"] is False, "Logout retained key"
    )


def checksum(path: Path) -> bytes:
    return f"{digest(path)}  {path.name}\n".encode()


def verify(directory: Path, targets: tuple[str, ...], revision: str) -> None:
    expected = {f"anygram-{target}.zip" for target in targets}
    names = expected | {name + ".sha256" for name in expected}
    require(
        {p.name for p in directory.iterdir()} == names,
        "Incomplete or extra release inputs",
    )
    for name in sorted(expected):
        archive = directory / name
        require(
            (directory / (name + ".sha256")).read_bytes() == checksum(archive),
            f"Invalid checksum for {name}",
        )
        with zipfile.ZipFile(archive) as package:
            binary = "anygram.exe" if "win32" in name else "anygram"
            require(
                package.namelist()
                == [binary, "LICENSE", "BUN-LICENSE.txt", "NOTICE", "build.lino"],
                "Invalid archive contents",
            )
            require(
                package.getinfo(binary).external_attr >> 16 == 0o100755,
                "Lost executable mode",
            )
            with package.open(binary) as stream:
                executable = hashlib.sha256()
                while block := stream.read(131072):
                    executable.update(block)
                executable_hash = executable.hexdigest()
            require(
                package.read("build.lino")
                == manifest(archive.stem, revision, executable_hash),
                "Wrong release target, revision or binary",
            )
            require(
                hashlib.sha256(package.read("BUN-LICENSE.txt")).hexdigest() == LICENSE,
                "Review Bun license",
            )


def manifest(target: str, revision: str, executable_hash: str) -> bytes:
    return (
        f"build 1\n  target {target}\n  bun {BUN}\n  sha256 {executable_hash}\n"
        f'  source "https://github.com/link-foundation/anygram/tree/{revision}"\n'
        '  compiler "https://github.com/oven-sh/bun/tree/9749a871ac9f4fec0bc51eea60116890314e5e37"\n'
    ).encode()


def build(root: Path, revision: str) -> None:
    machine = platform.machine().lower()
    arch = {"amd64": "x64", "x86_64": "x64", "aarch64": "arm64", "arm64": "arm64"}.get(
        machine
    )
    require(
        sys.platform in TARGETS and arch is not None,
        "Expected an x64 or arm64 runner",
    )
    require(
        subprocess.check_output(["bun", "--revision"], text=True).strip() == BUN,
        f"Expected Bun {BUN}",
    )
    binary = root / ("anygram.exe" if sys.platform == "win32" else "anygram")
    metadata = root / "inputs.json"
    subprocess.run(
        [
            "bun",
            "build",
            "--compile",
            "--no-compile-autoload-dotenv",
            "--no-compile-autoload-bunfig",
            "--no-compile-autoload-tsconfig",
            "--no-compile-autoload-package-json",
            *(arg for dep in EXTERNAL for arg in ("--external", dep)),
            "src/cli/main.js",
            "src/journal-worker.js",
            "--outfile",
            binary,
            f"--metafile={metadata}",
        ],
        check=True,
    )
    target = f"anygram-{sys.platform}-{arch}"
    (root / "NOTICE").write_bytes(notices(metadata).encode())
    (root / "build.lino").write_bytes(manifest(target, revision, digest(binary)))
    stage = root / "stage"
    stage.mkdir()
    archive = stage / f"{target}.zip"
    with zipfile.ZipFile(archive, "w") as package:
        for path in (
            binary,
            Path("LICENSE"),
            Path("scripts/BUN-LICENSE.txt"),
            root / "NOTICE",
            root / "build.lino",
        ):
            entry = zipfile.ZipInfo(path.name)
            entry.create_system = 3
            entry.external_attr = (0o100755 if path == binary else 0o100644) << 16
            entry.compress_type = zipfile.ZIP_DEFLATED
            with path.open("rb") as source, package.open(entry, "w") as dest:
                shutil.copyfileobj(source, dest)
    (stage / (archive.name + ".sha256")).write_bytes(checksum(archive))
    verify(stage, (f"{sys.platform}-{arch}",), revision)
    binary.unlink()
    with zipfile.ZipFile(archive) as package:
        package.extract(binary.name, root)
    binary.chmod(0o755)
    smoke(binary, root)
    output = Path("dist")
    output.mkdir(exist_ok=True)
    require(not output.is_symlink(), "Refusing symbolic output directory")
    with tempfile.TemporaryDirectory(dir=output) as tmp:
        for path in stage.iterdir():
            copy = Path(tmp) / path.name
            shutil.copyfile(path, copy)
            copy.replace(output / path.name)
    print(f"Verified {archive.name} at {revision}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--verify", type=Path)
    modes.add_argument("--smoke", type=Path)
    args = parser.parse_args()
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    if args.smoke:
        with tempfile.TemporaryDirectory(prefix="anygram consumer ") as temp:
            smoke(args.smoke.absolute(), Path(temp))
    elif args.verify:
        verify(args.verify, tuple(f"{os_name}-x64" for os_name in TARGETS), head)
    else:
        with tempfile.TemporaryDirectory(prefix="anygram standalone ") as temp:
            build(Path(temp), head)
