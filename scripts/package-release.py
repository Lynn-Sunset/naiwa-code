"""Build the npm tarball and a relocatable Windows x64 distribution from a clean lockfile install."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import platform
import shutil
import subprocess
import tempfile
import urllib.request
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
NODE = "node-v24.15.0-win-x64"
# https://nodejs.org/download/release/v24.15.0/SHASUMS256.txt
NODE_SHA256 = "cc5149eabd53779ce1e7bdc5401643622d0c7e6800ade18928a767e940bb0e62"
NODE_URL = f"https://nodejs.org/download/release/v24.15.0/{NODE}.zip"


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def unpack_node(archive, destination):
    if sha256(archive) != NODE_SHA256:
        raise ValueError("Node.js archive does not match the pinned official SHA-256")
    with ZipFile(archive) as source:
        for entry in source.infolist():
            path = PurePosixPath(entry.filename)
            if path.parts[0] != NODE or ".." in path.parts:
                raise ValueError(f"Unexpected Node.js archive path: {path}")
            if entry.is_dir():
                continue
            relative = path.parts[1:]
            # Ship Node and the npm tools for project commands. Keep their license files.
            if relative[0] not in {"node.exe", "LICENSE", "npm", "npm.cmd", "npx", "npx.cmd", "node_modules"}:
                continue
            if relative[0] == "node_modules" and relative[1] != "npm":
                continue
            target = destination.joinpath(*relative)
            target.parent.mkdir(parents=True, exist_ok=True)
            with source.open(entry) as content, target.open("wb") as out:
                shutil.copyfileobj(content, out)


def build(work, archive, output, cache, offline):
    stage = work / "portable"
    runtime, app = stage / "runtime", stage / "app"
    dist = work / "finished"
    app.mkdir(parents=True)
    dist.mkdir()
    if archive is None:
        archive = work / (NODE + ".zip")
        urllib.request.urlretrieve(NODE_URL, archive)
    unpack_node(archive, runtime)
    npm = [str(runtime / "node.exe"), str(runtime / "node_modules/npm/bin/npm-cli.js")]
    env = dict(os.environ)
    for name in ("DEEPSEEK_API_KEY", "DEEPSEEK_BASE_URL", "OPENAI_API_KEY", "ANTHROPIC_API_KEY",
                 "NODE_AUTH_TOKEN", "NPM_TOKEN", "NODE_OPTIONS", "NODE_PATH"):
        env.pop(name, None)
    env["PATH"] = str(runtime) + os.pathsep + env.get("PATH", "")
    env["NO_UPDATE_NOTIFIER"] = "1"
    env["npm_config_cache"] = str(cache or work / "npm-cache")

    # Ask npm for its allowlisted application files. Never package the working install or user home.
    listing = subprocess.check_output([*npm, "pack", "--dry-run", "--ignore-scripts", "--json"],
                                      cwd=ROOT, env=env, encoding="utf-8")
    for item in json.loads(listing)[0]["files"]:
        path = PurePosixPath(item["path"])
        if path.is_absolute() or ".." in path.parts or any(p.startswith(".") for p in path.parts):
            raise ValueError(f"Unexpected application file: {path}")
        src = ROOT.joinpath(*path.parts)
        if src.is_symlink() or not src.resolve().is_relative_to(ROOT):
            raise ValueError(f"Application file escapes source directory: {path}")
        target = app.joinpath(*path.parts)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, target)
    packed = subprocess.check_output([*npm, "pack", "--ignore-scripts", "--json", "--pack-destination", str(dist)],
                                     cwd=app, env=env, encoding="utf-8")
    artifact = json.loads(packed)[0]
    if not any(file["path"] == "npm-shrinkwrap.json" for file in artifact["files"]):
        raise ValueError("The npm distribution must include its dependency lock.")
    tarball = dist / artifact["filename"]
    print("Installing locked Windows production dependencies", flush=True)
    subprocess.run([*npm, "ci", "--omit=dev", "--offline" if offline else "--prefer-offline",
                    "--no-audit", "--no-fund", "--fetch-retries=1"], cwd=app, env=env, check=True)

    templates = ROOT / "packaging/windows"
    for name, encoding in (("naiwa-code.cmd", "ascii"), ("使用说明.txt", "utf-8-sig")):
        text = (templates / name).read_text(encoding="utf-8")
        (stage / name).write_text(text, encoding=encoding, newline="\r\n")
    version = json.loads((app / "package.json").read_text(encoding="utf-8"))["version"]
    package = dist / f"Naiwa-Code-{version}-windows-x64.zip"
    print("Compressing the portable application", flush=True)
    with ZipFile(package, "w", compression=ZIP_DEFLATED, compresslevel=5) as zipout:
        for directory, dirs, files in os.walk(stage):
            dirs.sort()
            for name in sorted(files):
                file = Path(directory, name)
                if file.is_symlink() or file.is_junction():
                    raise ValueError(f"Unexpected link in the Windows distribution: {file}")
                zipout.write(file, file.relative_to(stage).as_posix())

    sums = dist / f"SHA256SUMS-{version}.txt"
    sums.write_text("".join(f"{sha256(p)}  {p.name}\n" for p in (package, tarball)), encoding="ascii")
    output.mkdir(parents=True, exist_ok=True)
    for p in (package, tarball, sums):
        # Publish only completed files, even if the temporary directory is on another drive.
        with tempfile.NamedTemporaryFile(dir=output, prefix="." + p.name, delete=False) as handle:
            pending = Path(handle.name)
        try:
            shutil.copyfile(p, pending)
            os.replace(pending, output / p.name)
        finally:
            pending.unlink(missing_ok=True)
        print(f"{p.name}  {p.stat().st_size:,} bytes", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--node-zip", type=Path, help="use a previously downloaded official Node.js zip")
    parser.add_argument("--out", type=Path, default=ROOT / "dist")
    parser.add_argument("--work-parent", type=Path, help="existing directory for the isolated temporary build")
    parser.add_argument("--npm-cache", type=Path, help="reuse a writable npm cache across release builds")
    parser.add_argument("--offline", action="store_true", help="use only packages already in npm's cache")
    args = parser.parse_args()
    if os.name != "nt" or platform.machine().upper() not in {"AMD64", "X86_64"}:
        parser.error("Build on a Windows x64 host so native dependencies match the distributed runtime.")
    parent = (args.work_parent or Path(tempfile.gettempdir())).resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="naiwa-release-", dir=parent) as folder:
        work = Path(folder).resolve(strict=True)
        if work.parent != parent or not work.name.startswith("naiwa-release-"):
            raise ValueError("Invalid build directory")
        build(work, args.node_zip.resolve(strict=True) if args.node_zip else None, args.out.resolve(),
              args.npm_cache.resolve() if args.npm_cache else None, args.offline)


if __name__ == "__main__":
    main()
