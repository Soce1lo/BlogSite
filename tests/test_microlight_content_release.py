import fcntl
import importlib.util
import json
import os
from pathlib import Path
import shutil
import stat
import tempfile
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "deploy/microlight/content-release.py"
SPEC = importlib.util.spec_from_file_location("content_release", SCRIPT)
release = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(release)
POLICY = {"unlistedPatterns": "", "directoryHiddenPatterns": "", "ignorePatterns": ""}


class ContentReleaseTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        workspace = Path(temporary.name).resolve()
        self.root = workspace / "deployment"
        self.previous = workspace / "first"
        self.upcoming = workspace / "second"
        self.chronicle = self.root / "runtime/chronicle"
        self.chronicle.mkdir(parents=True)
        (self.root / "compose.yaml").write_text("services: {}\n")
        (self.root / ".env").write_text("secret=sentinel\n")
        (self.root / "runtime/untouched").write_text("volume sentinel\n")
        (self.chronicle / "quartz-build.lock").touch()
        self.make_stage(self.previous, "第一版")
        self.make_stage(self.upcoming, "同一 slug 的第二版")
        shutil.copytree(self.previous / "content", self.root / "content")
        shutil.copyfile(self.previous / release.POLICY, self.chronicle / release.POLICY)
        self.article = self.root / "content/blog/same-slug.md"
        self.policy = self.chronicle / release.POLICY
        self.owner = (os.getuid(), os.getgid())

    def make_stage(self, root, body):
        (root / "content/blog").mkdir(parents=True)
        (root / "content/images").mkdir(parents=True)
        (root / "content/blog/same-slug.md").write_text(
            f"---\npublish: true\ntitle: test\n---\n{body}\n", encoding="utf-8",
        )
        (root / "content/images/screenshot.png").write_bytes(b"image fixture")
        (root / release.POLICY).write_text(json.dumps(POLICY))

    def test_register_accepts_equivalent_policy_json_and_install_retains_previous(self):
        self.policy.write_text(json.dumps(POLICY, sort_keys=True, indent=2))
        first = release.run(self.root, "register", self.previous)
        self.assertEqual(release.run(self.root, "verify")["release"], first["release"])
        new_policy = {**POLICY, "unlistedPatterns": "blog/same-slug.md"}
        (self.upcoming / release.POLICY).write_text(json.dumps(new_policy))
        second = release.run(self.root, "install", self.upcoming, self.owner)
        self.assertNotEqual(first["release"], second["release"])
        self.assertEqual(release.run(self.root, "verify")["release"], second["release"])
        self.assertIn("同一 slug 的第二版", self.article.read_text(encoding="utf-8"))
        backup = self.root / release.STATE / second["transaction"] / second["backup"]
        self.assertIn("第一版", (backup / "content/blog/same-slug.md").read_text(encoding="utf-8"))
        self.assertEqual(json.loads((backup / release.POLICY).read_text()), POLICY)
        self.assertEqual(json.loads(self.policy.read_text()), new_policy)
        self.assertEqual(stat.S_IMODE(self.policy.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(self.article.stat().st_mode), 0o644)
        self.assertEqual((self.root / ".env").read_text(), "secret=sentinel\n")
        self.assertEqual((self.root / "runtime/untouched").read_text(), "volume sentinel\n")

    def test_drift_and_live_watcher_preserve_deployed_content(self):
        release.run(self.root, "register", self.previous)
        with (self.chronicle / "quartz-build.lock").open("rb") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaisesRegex(release.ReleaseError, "仍持有锁"):
                release.run(self.root, "install", self.upcoming, self.owner)
        changed = self.article.read_text(encoding="utf-8").replace("title: test", "title: test\ntags: [local]")
        self.article.write_text(changed, encoding="utf-8")
        for command, source in [("verify", None), ("install", self.upcoming)]:
            with self.assertRaisesRegex(release.ReleaseError, "对账.*blog/same-slug.md"):
                release.run(self.root, command, source)
        self.assertEqual(self.article.read_text(encoding="utf-8"), changed)

    def test_swap_failure_restores_content_policy_and_registration(self):
        expected = release.run(self.root, "register", self.previous)
        (self.upcoming / release.POLICY).write_text(json.dumps({**POLICY, "unlistedPatterns": "blog/same-slug.md"}))
        replace = release.os.replace

        def fail_once(source, destination):
            if source.parent.name == "pending" and destination == self.policy:
                raise OSError("injected policy swap failure")
            replace(source, destination)

        with patch.object(release.os, "replace", side_effect=fail_once):
            with self.assertRaisesRegex(OSError, "injected"):
                release.run(self.root, "install", self.upcoming, self.owner)
        self.assertEqual(release.run(self.root, "verify")["release"], expected["release"])
        self.assertIn("第一版", self.article.read_text(encoding="utf-8"))
        self.assertEqual(json.loads(self.policy.read_text()), POLICY)

    def test_registration_rejects_mismatch_vault_and_symlinks(self):
        with self.assertRaisesRegex(release.ReleaseError, "对账"):
            release.run(self.root, "register", self.upcoming)
        self.assertFalse((self.root / release.STATE).exists())
        (self.previous / ".obsidian").mkdir()
        with self.assertRaisesRegex(release.ReleaseError, "Obsidian Vault"):
            release.run(self.root, "register", self.previous)
        (self.previous / ".obsidian").rmdir()
        asset = self.previous / "content/images/screenshot.png"
        asset.unlink()
        asset.symlink_to(self.root / ".env")
        with self.assertRaisesRegex(release.ReleaseError, "存在链接"):
            release.run(self.root, "register", self.previous)


if __name__ == "__main__":
    unittest.main()
