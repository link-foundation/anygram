"""Exercise the release gate using tiny inert stand-ins for all runners."""

import runpy
import tempfile
import zipfile
from pathlib import Path

cli = runpy.run_path("scripts/build-cli.py")
targets = ("linux-x64", "darwin-x64", "win32-x64")


def rejected(directory: Path, reason: str, revision: str = "tested") -> None:
    try:
        cli["verify"](directory, targets, revision)
    except ValueError as error:
        if reason in str(error):
            return
        raise
    raise AssertionError(f"Expected rejection for {reason}")


with tempfile.TemporaryDirectory() as name:
    directory = Path(name)
    rejected(directory, "Incomplete")
    for target in targets:
        archive = directory / f"anygram-{target}.zip"
        with zipfile.ZipFile(archive, "w") as package:
            entry = zipfile.ZipInfo("anygram.exe" if "win32" in target else "anygram")
            entry.external_attr = 0o100755 << 16
            package.writestr(entry, Path("LICENSE").read_bytes())
            package.write("LICENSE", "LICENSE")
            package.write("scripts/BUN-LICENSE.txt", "BUN-LICENSE.txt")
            package.writestr("NOTICE", "fixture")
            package.writestr(
                "build.lino",
                cli["manifest"](archive.stem, "tested", cli["digest"](Path("LICENSE"))),
            )
        (directory / (archive.name + ".sha256")).write_bytes(cli["checksum"](archive))
    cli["verify"](directory, targets, "tested")
    rejected(directory, "revision", "different")
    archive.write_bytes(b"truncated")
    rejected(directory, "Invalid checksum")
