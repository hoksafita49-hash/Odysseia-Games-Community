"""演练版本切换、恢复和重入。只操作当前测试创建的临时目录。"""
from contextlib import closing
from dataclasses import replace
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from builder import build, command, settings
from gate import Denied, digest
from publish import current, poll
from rehearsal import AFTER, BEFORE, IMAGE, ORIGIN, TREE, Fixture, Lab, simulate_build, tar
from source import SEVEN_SCHEMA


class RehearsalTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.f = Fixture()
        self.host = Lab(self.root)

    def run_once(self, worker=simulate_build):
        return poll(self.root, self.f.gate, worker, self.host, ORIGIN, IMAGE)

    def history(self):
        with closing(sqlite3.connect(self.root / "history.sqlite")) as db:
            return db.execute("SELECT phase,status,sha,pr,ci,attempt,request,artifact "
                              "FROM events ORDER BY rowid").fetchall()

    def test_disabled_before_any_operation(self):
        self.f.gate.trust = replace(self.f.trust, enabled=False)
        self.assertEqual(self.run_once(), "disabled")
        self.assertEqual(self.f.calls, [])
        self.assertFalse((self.root / "history.sqlite").exists())

    def test_publish_restore_and_repeat(self):
        self.assertEqual(self.run_once(), "published")
        self.assertEqual(current(self.root), AFTER)
        self.assertTrue((self.root / BEFORE).is_dir())
        self.assertEqual(self.host.events, [
            "health", "prepare", "hold", "freeze", "backup", "restore_probe",
            "switch", "health", "resume"])
        env = json.loads((self.root / AFTER / "site").read_text())
        self.assertEqual(env["ODYSSEIA_ORIGIN"], ORIGIN)
        self.assertTrue(env["ODYSSEIA_SOURCE_URL"].endswith("/tree/" + AFTER))
        self.assertEqual(env["ODYSSEIA_REVISION"], AFTER)
        self.assertTrue((self.root / "probe.sqlite").is_file())
        self.assertFalse(self.host.held or self.host.frozen)
        row = self.history()[-1]
        self.assertEqual(row[:-1], ("health", "published", AFTER, 2, 5, 1, 6))
        self.assertRegex(row[-1], "^[0-9a-f]{64}$")
        self.assertEqual(self.run_once(), "duplicate")
        self.assertEqual(self.host.events.count("switch"), 1)

    def test_writer_lock(self):
        with closing(sqlite3.connect(self.root / "writer.sqlite")) as other:
            other.execute("BEGIN IMMEDIATE")
            self.assertEqual(self.run_once(), "busy")
        self.assertEqual(self.f.calls, [])
        self.assertEqual(self.run_once(), "published")

    def test_document_and_header_only(self):
        self.f.tree(TREE, {"main.ts": b"// changed\nrun(1)\n", "docs/help.md": b"docs"})
        self.assertEqual(self.run_once(), "skipped")
        self.assertEqual(self.run_once(), "duplicate")
        self.assertEqual(self.host.events, [])
        self.assertEqual(current(self.root), BEFORE)

    def test_governance_only_skips_but_runtime_notices_do_not(self):
        code = {"main.ts": b"// before\nrun(1)\n"}
        docs = {"CHANGELOG.md": b"news", "AGENTS.md": b"rules", "SECURITY.md": b"report",
                ".github/ISSUE_TEMPLATE/bug.yml": b"issue"}
        self.f.tree(TREE, {**code, **docs})
        self.assertEqual(self.run_once(), "skipped")
        self.assertEqual(self.host.events, [])
        self.assertEqual(current(self.root), BEFORE)

    def test_packaged_credits_change_needs_release(self):
        self.f.tree(TREE, {"main.ts": b"// before\nrun(1)\n",
                           "THIRD_PARTY_NOTICES.md": b"updated credits"})
        self.assertEqual(self.run_once(), "published")

    def test_document_and_unpublished_code(self):
        self.f.tree(TREE, {"main.ts": b"// changed\nrun(2)\n", "docs/help.md": b"docs"})
        self.assertEqual(self.run_once(), "published")

    def test_old_version_incomplete_tree_or_different_history(self):
        self.f.compare["status"] = "behind"
        self.assertEqual(self.run_once(), "rejected")
        self.f.compare["status"] = "ahead"
        self.f.data[f"/git/trees/{TREE}?recursive=1"]["truncated"] = True
        self.assertEqual(self.run_once(), "rejected")
        self.assertEqual(self.host.events, [])

    def test_database_and_lock_pins(self):
        for path in ("packages/database/migrations/008_unknown.sql",
                     "packages/database/fenghuo/009_unknown.SQL",
                     "packages/database/fenghuo/008_private_seat.sql",
                     "packages/database/party/007_private_seat.sql", "pnpm-lock.yaml"):
            with self.subTest(path=path):
                self.f.tree(TREE, {"main.ts": b"run(2)", path: b"changed"})
                self.assertEqual(self.run_once(), "rejected")
                self.assertEqual(self.host.events, [])

    def test_six_still_requires_complete_source(self):
        self.f.inputs.pop("packages/database/fenghuo/008_private_seat.sql")
        self.f.tree(TREE, {"main.ts": b"run(2)"})
        self.assertEqual(self.run_once(), "rejected")
        self.assertEqual(self.host.events, [])

    def test_seven_source_does_not_allow_live_008_on_six(self):
        self.host.schema_hash = SEVEN_SCHEMA
        self.assertEqual(self.run_once(), "rejected")
        self.assertEqual(self.host.events, ["health"])
        self.assertEqual(self.history()[-1][0], "preflight")

    def test_invalid_live_schema_or_private_config(self):
        schema = self.host.schema_hash
        self.host.schema_hash = "unknown"
        self.assertEqual(self.run_once(), "rejected")
        self.host.schema_hash = schema
        (self.root / "private").write_text("", "ascii")
        self.assertEqual(self.run_once(), "rejected")
        self.assertNotIn("hold", self.host.events)

    def test_active_game_delays_without_stop(self):
        self.host.rooms = 1
        self.assertEqual(self.run_once(), "deferred")
        self.assertNotIn("hold", self.host.events)
        self.assertEqual(self.host.rooms, 1)
        self.host.rooms = 0
        self.assertEqual(self.run_once(), "published")

    def test_late_arrival_preserved(self):
        self.host.faults.add("late_game")
        self.assertEqual(self.run_once(), "deferred")
        self.assertEqual(self.host.rooms, 1)
        self.assertNotIn("freeze", self.host.events)
        self.assertFalse(self.host.held)
        self.assertEqual(current(self.root), BEFORE)

    def test_backup_or_restore_failure(self):
        for fault in ("freeze", "backup", "restore"):
            self.host.faults = {fault}
            self.assertEqual(self.run_once(), "rejected")
            self.assertNotIn("switch", self.host.events)
            self.assertFalse(self.host.held)
            self.assertEqual(current(self.root), BEFORE)

    def test_head_moves_during_build(self):
        def race(*args):
            self.f.ref["object"]["sha"] = BEFORE
            return simulate_build(*args)

        self.assertEqual(self.run_once(race), "rejected")
        self.assertNotIn("prepare", self.host.events)

    def test_ci_changes_during_freeze(self):
        probe = self.host.restore_probe

        def race(*args):
            self.f.jobs[-1]["conclusion"] = "cancelled"
            return probe(*args)

        self.host.restore_probe = race
        self.assertEqual(self.run_once(), "rejected")
        self.assertEqual(current(self.root), BEFORE)
        self.assertFalse(self.host.held)
        self.assertNotIn("switch", self.host.events)

    def test_revoked_ci_before_private_configuration(self):
        def revoked(*args):
            self.f.jobs[-1]["conclusion"] = "cancelled"
            return simulate_build(*args)

        self.assertEqual(self.run_once(revoked), "rejected")
        self.assertNotIn("prepare", self.host.events)
        self.assertNotIn("hold", self.host.events)

    def test_invalid_phase_history_is_not_a_fresh_baseline(self):
        self.assertEqual(self.run_once(), "published")
        (self.root / "CURRENT").write_text(BEFORE + "\n", "ascii")
        self.host.running = BEFORE
        self.assertEqual(self.run_once(), "manual")
        self.assertEqual(self.host.events.count("switch"), 1)

    def check_rollback(self, fault):
        self.host.faults = {fault}
        self.assertEqual(self.run_once(), "rolled_back")
        self.assertEqual(current(self.root), BEFORE)
        self.assertEqual(self.host.running, BEFORE)
        self.assertEqual(self.host.events[-3:], ["rollback", "health", "resume"])
        self.assertFalse(self.host.held)
        self.assertEqual(self.run_once(), "duplicate")

    def test_switch_failure(self):
        self.check_rollback("switch")

    def test_health_failure(self):
        self.check_rollback("health")

    def test_rollback_failure_stops_future_work(self):
        self.host.faults = {"health", "rollback"}
        self.assertEqual(self.run_once(), "manual")
        self.assertTrue(self.host.held)
        self.assertNotIn("resume", self.host.events)
        self.assertEqual(self.run_once(), "manual")
        self.assertEqual(self.host.events.count("hold"), 1)

    def test_resume_uncertain_never_rewinds_an_open_service(self):
        self.host.faults = {"resume"}
        self.assertEqual(self.run_once(), "manual")
        self.assertEqual(current(self.root), AFTER)
        self.assertEqual(self.run_once(), "manual")
        self.assertNotIn("rollback", self.host.events)

    def test_process_interrupted_after_hold(self):
        def interrupt(*_):
            raise KeyboardInterrupt()

        self.host.backup = interrupt
        with self.assertRaises(KeyboardInterrupt):
            self.run_once()
        self.assertEqual(self.history()[-1][1], "pending")
        self.assertEqual(self.run_once(), "manual")
        self.assertEqual(self.host.events.count("hold"), 1)

    def test_independent_builder_contract(self):
        ticket = self.f.gate.verify()
        args = command(ticket, ORIGIN, IMAGE, "0" * 64)
        self.assertEqual(args[:3], ["podman", "--remote=false", "run"])
        for required in ("--pull=never", "--network=none", "--read-only", "--cap-drop=ALL",
                         "--security-opt=no-new-privileges", "--user=65532:65532", IMAGE,
                         "--env=ODYSSEIA_REVISION=" + AFTER):
            self.assertIn(required, args)
        for forbidden in ("--privileged", "--volume", "--mount", "--env-file"):
            self.assertNotIn(forbidden, args)
        for origin, image in (("http://example.org", IMAGE), ("https://games.example.invalid", IMAGE),
                              (ORIGIN, "build:latest")):
            with self.subTest(origin=origin), self.assertRaises(Denied):
                command(ticket, origin, image, "0" * 64)

    def test_untrusted_or_old_build(self):
        build = simulate_build(self.f.gate.verify(), ORIGIN, IMAGE)
        archive = tar({"runtime.tar.gz": b"old", "../client.tar.gz": b"old"})
        for change in ({"ticket": replace(build.ticket, sha=BEFORE)},
                       {"ticket": replace(build.ticket, repository_id=8)},
                       {"ticket": replace(build.ticket, attempt=3)},
                       {"origin": "https://other.example.org"}, {"image": "untrusted"},
                       {"checksum": "0" * 64}, {"archive": archive, "checksum": digest(archive)}):
            self.assertEqual(self.run_once(lambda *_: replace(build, **change)), "rejected")
        self.assertNotIn("prepare", self.host.events)

    def test_builder_fetches_only_the_approved_object(self):
        ticket = self.f.gate.verify()
        sample = simulate_build(ticket, ORIGIN, IMAGE)
        calls = []

        def fake(args, _cwd, data=b"", **kwargs):
            calls.append(args)
            if args[0] == "git":
                self.assertFalse(data)
                self.assertEqual(kwargs["env"]["GIT_ALLOW_PROTOCOL"], "https")
                if "fetch" in args:
                    self.assertEqual(args[-2:], [
                        "https://github.com/" + ticket.repository + ".git", AFTER])
                if "rev-parse" in args:
                    return (tree if args[-1].endswith("^{tree}") else AFTER).encode()
                if "archive" in args:
                    self.assertEqual(args[-1], AFTER)
                    return b"fixture archive"
                return b""
            self.assertEqual(args, command(ticket, ORIGIN, IMAGE, sample.source))
            self.assertEqual(data, b"fixture archive")
            return sample.archive

        with patch("builder.output", fake):
            tree = BEFORE
            with self.assertRaises(Denied):
                build(ticket, ORIGIN, IMAGE)
            self.assertTrue(all(args[0] == "git" for args in calls))
            tree = TREE
            self.assertEqual(build(ticket, ORIGIN, IMAGE), sample)
            self.assertEqual(sum(args[0] == "podman" for args in calls), 1)

    def test_six_runtime_excludes_test_catalog(self):
        for name in ("apps/server/dist/seven.js", "apps/server/four/fenghuo-port.mjs",
                     "games/fenghuo-sanguo/dist/index.js"):
            with self.subTest(name=name):
                self.assertEqual(self.run_once(
                    lambda *args: simulate_build(*args, extra_runtime={name: b"fixture"})), "rejected")
        self.assertNotIn("prepare", self.host.events)

    def test_invalid_inner_files_and_manifest(self):
        for metadata in ({"schema": "other"}, {"head": BEFORE}, {"tree": BEFORE},
                         {"catalog": "test"}, {"inputs": "different"}):
            self.assertEqual(self.run_once(
                lambda *args: simulate_build(*args, metadata=metadata)), "rejected")
        for name in ("../bad.js", ".env", "assets/private.key", "assets/app.js.map"):
            self.assertEqual(self.run_once(lambda *args: simulate_build(
                *args, web={"index.html": b"test", "app.js": b"test", name: b"bad"})), "rejected")
        self.assertNotIn("prepare", self.host.events)

    def test_failed_api_never_logs_response(self):
        def unavailable(_):
            raise RuntimeError("internal-fixture-marker")

        self.f.gate.read = unavailable
        self.assertEqual(self.run_once(), "rejected")
        self.assertNotIn("internal-fixture-marker", str(self.history()))
        self.assertEqual(self.host.events, [])

    def require_notices(self, name):
        for value in (None, b"", b"stale notice"):
            with self.subTest(value=value):
                self.assertEqual(self.run_once(
                    lambda *args: simulate_build(*args, notices={name: value})), "rejected")
                self.assertNotIn("prepare", self.host.events)
                self.assertEqual(current(self.root), BEFORE)

    def test_browser_notice_required(self):
        self.require_notices("THIRD_PARTY_NOTICES.txt")

    def test_empty_web_entry_or_script_is_not_a_build(self):
        for path in ("index.html", "assets/main.js"):
            web = {"index.html": b"page", "assets/main.js": b"script"}
            web[path] = b""
            with self.subTest(path=path):
                self.assertEqual(self.run_once(
                    lambda *args: simulate_build(*args, web=web)), "rejected")
                self.assertNotIn("prepare", self.host.events)

    def test_wrong_web_origin_or_revision(self):
        current_url = settings(self.f.gate.verify(), ORIGIN, IMAGE)["ODYSSEIA_SOURCE_URL"]
        other = "https://other.example.org"
        script = f'const site="{ORIGIN}", source="{current_url}"'.encode()
        for stale in (script.replace(ORIGIN.encode(), other.encode()),
                      script.replace(AFTER.encode(), BEFORE.encode()),
                      script.replace(b"github.com", b"other.example.org"),
                      script.replace(current_url.encode(), (current_url + "0").encode())):
            web = {"index.html": b'<script type="module" src="/assets/main.js"></script>',
                   "assets/main.js": stale, "assets/obsolete.js": script}
            with self.subTest(stale=stale):
                self.assertEqual(self.run_once(
                    lambda *args: simulate_build(*args, web=web)), "rejected")
                self.assertNotIn("prepare", self.host.events)
                self.assertEqual(current(self.root), BEFORE)

    def test_agpl_license_required(self):
        self.require_notices("LICENSE")

    def test_server_notice_required(self):
        self.require_notices("docs/licenses/server.txt")

    def test_notice_source_checked_before_worker(self):
        for path in ("LICENSE", "docs/licenses/server.txt", "docs/licenses/browser.txt"):
            self.f.tree(TREE, {"main.ts": b"run(2)", path: b""})
            self.assertEqual(self.run_once(), "rejected")
            self.assertEqual(self.history()[-1][0], "source")
            self.assertEqual(self.host.events, [])
