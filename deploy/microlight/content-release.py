"""Register, verify, or install the independent Quartz content copy."""

import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import tempfile


STATE = ".content-releases"
POLICY = "content-policy.json"
KEYS = {"ignorePatterns", "unlistedPatterns", "directoryHiddenPatterns"}
ARTICLE = re.compile(r"(?:blog|notes|projects)/(?:[a-z0-9-]+/)*[a-z0-9-]+\.md")
NAVIGATION = re.compile(r"about\.md|explore/[a-z0-9-]+\.md")
MEDIA = {".avif", ".gif", ".ico", ".jpeg", ".jpg", ".mp3", ".mp4", ".ogg",
         ".pdf", ".png", ".svg", ".wav", ".webm", ".webp"}


class ReleaseError(Exception):
    pass


def fail(message):
    raise ReleaseError(message)


def physical(path, mode):
    try:
        info = path.lstat()
    except FileNotFoundError:
        fail(f"缺少 {path}")
    if not mode(info.st_mode) or (mode is stat.S_ISREG and info.st_nlink != 1):
        fail(f"路径类型不受支持或存在链接：{path}")
    return info


def protect_vault(path):
    if any((parent / ".obsidian").exists() or (parent / ".obsidian").is_symlink()
           for parent in [path, *path.parents]):
        fail("拒绝在 Obsidian Vault 内读取或安装部署副本")


def directory(path):
    physical(path, stat.S_ISDIR)
    return path


def deployment(root):
    directory(root)
    protect_vault(root)
    physical(root / "compose.yaml", stat.S_ISREG)
    content = directory(root / "content")
    chronicle = directory(directory(root / "runtime") / "chronicle")
    return content, chronicle / POLICY


def staging(root, argument):
    physical(argument, stat.S_ISDIR)
    folder = argument.resolve(strict=True)
    protect_vault(folder)
    if folder == root or folder in root.parents or root in folder.parents:
        fail("暂存包必须独立于部署目录")
    return directory(folder / "content"), folder / POLICY


def canonical_json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(256 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def summarize_policy(path):
    physical(path, stat.S_ISREG)
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict) or value.keys() != KEYS:
        fail("内容策略字段不符合 Quartz 导出格式")
    for text in value.values():
        if not isinstance(text, str) or len(text) > 16000:
            fail("内容策略必须使用换行分隔的文本规则")
        patterns = {line.strip() for line in text.splitlines() if line.strip()}
        if len(patterns) > 100 or any(
            len(pattern) > 500 or pattern.startswith(("/", "!"))
            or ".." in pattern.split("/") or re.search(r"[\\\x00-\x1f\x7f]", pattern)
            for pattern in patterns
        ):
            fail("内容策略包含无效路径规则")
    return {"sha256": hashlib.sha256(canonical_json(value)).hexdigest(),
            "ruleCounts": {key: len([line for line in text.splitlines() if line.strip()])
                           for key, text in value.items()}}


def digest_inputs(content, policy):
    files = {}
    for path in sorted(content.rglob("*")):
        relative = path.relative_to(content)
        if any(part.startswith(".") for part in relative.parts):
            fail(f"导出目录包含隐藏路径：{relative}")
        if not path.is_symlink() and path.is_dir():
            continue
        physical(path, stat.S_ISREG)
        name = relative.as_posix()
        if ARTICLE.fullmatch(name) or NAVIGATION.fullmatch(name):
            markdown = path.read_text(encoding="utf-8")
            header = markdown[4:].split("\n---\n", 1)[0]
            if (not markdown.startswith("---\n") or "\n---\n" not in markdown
                    or not re.search(r"^publish: true[ \t]*$", header, re.MULTILINE)
                    or re.search(r"^\s*(?:sourceVaultPath|sourcePublishStatus|managedBy)\s*:", header, re.MULTILINE)):
                fail(f"文章缺少导出发布标记或含有来源字段：{name}")
        elif path.suffix.lower() not in MEDIA:
            fail(f"文件类型不属于独立内容副本：{name}")
        files[name] = sha256(path)
    if not any(ARTICLE.fullmatch(name) for name in files):
        fail("导出中没有已发布文章")
    inputs = {"version": 1, "files": files, "policy": summarize_policy(policy)}
    return {**inputs, "release": hashlib.sha256(canonical_json(inputs)).hexdigest()}


def compare(expected, actual):
    if expected == actual:
        return
    previous, current = expected["files"], actual["files"]
    changed = [name for name in sorted(previous.keys() | current.keys())
               if previous.get(name) != current.get(name)]
    if expected["policy"] != actual["policy"]:
        changed.append(POLICY)
    fail("部署副本与登记不一致，请对账后再安装。差异路径：" + ", ".join(changed[:12]))


def transaction_path(state, manifest):
    return Path(tempfile.mkdtemp(prefix=manifest["release"][:12] + "-", dir=str(state)))


def write_record(path, manifest):
    with path.open("x", encoding="utf-8") as record:
        record.write(json.dumps(manifest, ensure_ascii=False, sort_keys=True, indent=2) + "\n")


def read_record(path):
    physical(path, stat.S_ISREG)
    record = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(record, dict) or record.get("version") != 1 or not isinstance(record.get("files"), dict):
        fail("部署登记格式无效")
    return record


def apply_permissions(path, owner, mode):
    current = path.stat()
    if (current.st_uid, current.st_gid) != owner:
        os.chown(path, *owner)
    path.chmod(mode)


def install(active, incoming, state, record, snapshot, owner):
    content, policy = active
    lock_path = policy.parent / "quartz-build.lock"
    physical(lock_path, stat.S_ISREG)
    with lock_path.open("rb") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            fail("Quartz 构建仍持有锁，请先停止 watcher 和一次性构建")

        registered = read_record(record)
        compare(registered, digest_inputs(*active))
        if registered == snapshot:
            return {"release": snapshot["release"], "changed": False}
        transaction = transaction_path(state, snapshot)
        pending = transaction / "pending"
        pending.mkdir(mode=0o700)
        backup = transaction / "previous"
        backup.mkdir(mode=0o700)
        shutil.copytree(incoming[0], pending / "content", symlinks=True)
        shutil.copyfile(incoming[1], pending / POLICY, follow_symlinks=False)
        compare(snapshot, digest_inputs(pending / "content", pending / POLICY))
        for path in [pending / "content", *(pending / "content").rglob("*")]:
            apply_permissions(path, owner, 0o755 if path.is_dir() else 0o644)
        apply_permissions(pending / POLICY, owner, 0o600)
        write_record(backup / "manifest.json", registered)
        write_record(transaction / "manifest.json", snapshot)
        write_record(pending / "active.json", snapshot)
        compare(registered, digest_inputs(*active))

        moves = []
        try:
            for old, new in [
                (content, backup / "content"),
                (policy, backup / POLICY),
                (pending / "content", content),
                (pending / POLICY, policy),
            ]:
                os.replace(old, new)
                moves.append((old, new))
            compare(snapshot, digest_inputs(*active))
            os.replace(pending / "active.json", record)
        except BaseException as error:
            failed = []
            for old, new in reversed(moves):
                try:
                    os.replace(new, old)
                except OSError:
                    failed.append(old.name)
            if failed:
                raise ReleaseError(
                    f"安装失败且回滚不完整，请检查 {transaction} 中的备份：{', '.join(failed)}"
                ) from error
            raise
        return {"release": snapshot["release"], "changed": True, "backup": backup.name,
                "transaction": transaction.name}


def run(root, command, source=None, owner=(1000, 1000)):
    active = deployment(root)
    state = root / STATE
    record = state / "active.json"
    if command == "verify":
        directory(state)
        current = digest_inputs(*active)
        compare(read_record(record), current)
        return current
    incoming = staging(root, source)
    snapshot = digest_inputs(*incoming)
    if command == "install":
        directory(state)
        return install(active, incoming, state, record, snapshot, owner)
    compare(snapshot, digest_inputs(*active))
    state.mkdir(mode=0o700, exist_ok=True)
    directory(state)
    if record.exists() or record.is_symlink():
        fail("当前部署已登记，现有登记保持有效")
    transaction = transaction_path(state, snapshot)
    manifest = transaction / "manifest.json"
    write_record(manifest, snapshot)
    current = transaction / "initial.json"
    write_record(current, snapshot)
    os.link(current, record, follow_symlinks=False)
    current.unlink()
    return {"release": snapshot["release"], "files": len(snapshot["files"])}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="command")
    subcommands.add_parser("verify")
    for command in ["register", "install"]:
        subcommands.add_parser(command).add_argument("--staging", required=True, type=Path)
    args = parser.parse_args()
    if args.command is None:
        parser.error("需要指定 verify、register 或 install")
    try:
        result = run(Path(__file__).resolve().parent, args.command, getattr(args, "staging", None))
    except (OSError, ValueError, ReleaseError) as error:
        sys.exit(str(error))
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
