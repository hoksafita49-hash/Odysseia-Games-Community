"""合成 GitHub 响应与公开工作流的验收。全程不访问网络。"""
from dataclasses import replace
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from gate import Denied, Gate
from rehearsal import AFTER, BEFORE, NOW, PROJECT, Fixture, iso
from source import remove_preface, runtime_changed


class GateTests(unittest.TestCase):
    def test_official_merge_including_fork_contribution(self):
        f = Fixture()
        self.assertTrue(f.pr["head"]["repo"]["fork"])
        ticket = f.gate.verify()
        self.assertEqual((ticket.sha, ticket.ci, ticket.attempt, ticket.request), (AFTER, 5, 1, 6))

    def test_disabled_and_missing_private_pins(self):
        f = Fixture()
        for change in ({"enabled": False}, {"since": 0}, {"owner_id": 0}, {"ci_id": True},
                       {"repository": "../project"}, {"jobs": ()}, {"ttl": -1}):
            with self.subTest(change=change), self.assertRaises(Denied):
                Gate(replace(f.trust, **change), f.read, lambda: NOW).verify()
        self.assertEqual(f.calls, [])

    def rejects(self, target, *changes):
        for change in changes:
            f = Fixture()
            value = getattr(f, target)
            if isinstance(value, list):
                value = value[-1]
            value.update(change)
            with self.subTest(target=target, change=change), self.assertRaises(Denied):
                f.gate.verify()

    def test_repository_and_branch(self):
        self.rejects("repo", {"id": 11}, {"fork": True}, {"private": True},
                     {"full_name": "fixture/other"}, {"visibility": "internal"},
                     {"allow_auto_merge": True}, {"archived": True},
                     {"owner": {"id": 8}}, {"default_branch": "other"})
        self.rejects("ref", {"ref": "refs/heads/next"})
        self.rejects("branch", {"protected": False}, {"commit": {"sha": BEFORE}})

    def test_no_direct_push_or_ambiguous_pr(self):
        for count in (0, 2):
            f = Fixture()
            f.links *= count
            with self.subTest(count=count), self.assertRaises(Denied):
                f.gate.verify()

    def test_merge_identity_and_freshness(self):
        self.rejects("pr", {"merged_by": {"id": 8, "type": "User"}},
                     {"merged_by": {"id": 7, "type": "Bot"}},
                     {"state": "open"}, {"draft": True}, {"merged": False}, {"auto_merge": {}},
                     {"merge_commit_sha": BEFORE}, {"number": 3}, {"merged_at": iso(NOW + 5)},
                     {"merged_at": iso(NOW - 301)}, {"merged_at": iso(NOW - 86500)})
        for name in ("repository", "branch"):
            f = Fixture()
            if name == "repository":
                f.pr["base"]["repo"]["id"] += 1
            else:
                f.pr["base"]["ref"] = "other"
            with self.subTest(name=name), self.assertRaises(Denied):
                f.gate.verify()

    def test_ci_event_id_attempt_and_outcome(self):
        self.rejects("ci", {"event": "pull_request"}, {"event": "workflow_dispatch"},
                     {"name": "other"}, {"path": ".github/workflows/other.yml"}, {"workflow_id": 4},
                     {"head_sha": BEFORE}, {"head_branch": "other"}, {"status": "in_progress"},
                     {"conclusion": "cancelled"}, {"actor": {"id": 8}}, {"triggering_actor": {"id": 8}},
                     {"created_at": iso(NOW - 241)})
        for target in ("ci", "signal"):
            for field in ("repository", "head_repository"):
                f = Fixture()
                getattr(f, target)[field]["fork"] = True
                with self.subTest(target=target, field=field), self.assertRaises(Denied):
                    f.gate.verify()

    def test_signal_must_match_attempt(self):
        self.rejects("signal", {"display_title": "candidate-5-2"}, {"event": "push"},
                     {"head_sha": BEFORE}, {"run_attempt": 2}, {"workflow_id": 5},
                     {"created_at": iso(NOW - 170)})

    def test_jobs_must_be_unique_complete_and_successful(self):
        for name in ("jobs", "signal_jobs"):
            self.rejects(name, {"conclusion": "skipped"}, {"status": "queued"},
                         {"conclusion": "failure"}, {"run_id": 1}, {"head_sha": BEFORE},
                         {"labels": ["self-hosted"]}, {"name": "other"})
        f = Fixture()
        f.jobs[0]["name"] = "verify"
        with self.assertRaises(Denied):
            f.gate.verify()
        f = Fixture()
        f.jobs.pop()
        with self.assertRaises(Denied):
            f.gate.verify()

    def test_workflow_content_pin_and_inflight_update(self):
        for key in ("ci_digest", "release_digest"):
            f = Fixture()
            f.gate.trust = replace(f.trust, **{key: "0" * 64})
            with self.subTest(key=key), self.assertRaises(Denied):
                f.gate.verify()
        f = Fixture()

        def race(path):
            data = f.read(path)
            if "/git/commits/" in path:
                f.ref["object"]["sha"] = BEFORE
            return data

        f.gate.read = race
        with self.assertRaises(Denied):
            f.gate.verify()

    def test_only_skip_unambiguous_preface(self):
        self.assertEqual(remove_preface(b"// heading\ncode"), b"code")
        for body in (b"/// doc\ncode", b"// @ts-check\ncode", b"// sourceMappingURL=@\ncode",
                     b"let s = \x60\n// text\n\x60", b"code // inline\n"):
            self.assertEqual(remove_preface(body), body)
        self.assertTrue(runtime_changed({}, {"new.ts": ("100644", "x")}, None))
        self.assertTrue(runtime_changed({"main.js": ("100644", "x")},
                                        {"main.js": ("100755", "x")}, None))
        self.assertTrue(runtime_changed({"src/live.ts": ("100644", "x")},
                                        {"docs/live.md": ("100644", "x")}, None))


class WorkflowTests(unittest.TestCase):
    def test_workflow_has_no_checkout_artifacts_secrets_or_write_grants(self):
        body = (PROJECT / ".github/workflows/release.yml").read_text("utf8")
        for forbidden in ("secrets.", "self-hosted", "uses:", "pull_request_target", "write:",
                          "workflow_dispatch", "gh ", "curl ", "git clone"):
            self.assertNotIn(forbidden, body)
        for required in ("permissions: {}", "workflow_run:", "workflows: [CI]", "types: [completed]",
                         "branches: [main]", "vars.RELEASE_REQUESTS == 'enabled'",
                         "run-name: candidate-", "runs-on: ubuntu-24.04"):
            self.assertIn(required, body)

    def test_actual_inline_python(self):
        body = (PROJECT / ".github/workflows/release.yml").read_text("utf8")
        code = "\n".join(line[10:] for line in
                         body.split("<<'PY'\n", 1)[1].split("\n          PY", 1)[0].splitlines())
        f = Fixture()
        with tempfile.TemporaryDirectory() as tmp:
            event = Path(tmp) / "event.json"
            env = dict(REPO=f.trust.repository, GITHUB_REPOSITORY=f.trust.repository, GITHUB_SHA=AFTER,
                       GITHUB_EVENT_PATH=str(event), REPO_ID="10", OWNER_ID="7", MERGER_ID="7",
                       CI_ID="3", PYTHONUTF8="1")
            if os.name == "nt":
                env["SYSTEMROOT"] = os.environ["SYSTEMROOT"]
            for change in ({}, {"head_sha": BEFORE}, {"event": "pull_request"},
                           {"head_repository": {"id": 11}}):
                event.write_text(json.dumps(dict(repository=f.repo, workflow_run={**f.ci, **change})))
                run = subprocess.run([sys.executable, "-I", "-B", "-X", "utf8", "-"],
                                     input=code.encode(), capture_output=True, env=env, timeout=15)
                self.assertEqual(run.returncode, 1 if change else 0, run.stderr)
