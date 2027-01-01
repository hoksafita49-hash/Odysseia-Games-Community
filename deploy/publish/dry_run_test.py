"""一次性命令的所有成功与拒绝用例均不得产生部署。"""
import base64
from contextlib import redirect_stdout
from hashlib import sha1
from io import BytesIO, StringIO
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

from dry_run import check, main, sample
from gate import Denied, digest
from rehearsal import AFTER, BEFORE, NOW, PROJECT, REPO, TREE, simulate_build


class CommandTests(unittest.TestCase):
    def setUp(self):
        self.packet, self.bundle = sample(NOW)

    def test_sample_command_and_replay(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "sample"
            command = [sys.executable, "-I", "-B", "-X", "utf8",
                       str(PROJECT / "deploy/publish/dry_run.py")]
            result = subprocess.run(command + ["--example", "--save-example", str(out)],
                                    capture_output=True, check=True, timeout=30)
            summary = json.loads(result.stdout)
            self.assertFalse(summary["deployed"])
            self.assertEqual(summary["status"], "checked")
            packet = out / "sample.json"
            args = ["--packet", str(packet), "--bundle", str(out / "sample.tar"),
                    "--sha256", summary["packet"]]
            with patch("gate.GitHub", side_effect=AssertionError), \
                    patch("builder.output", side_effect=AssertionError), redirect_stdout(StringIO()) as log:
                self.assertEqual(main(args), 0)
                packet.write_bytes(packet.read_bytes() + b" ")
                self.assertEqual(main(args), 1)
            rows = [json.loads(line) for line in log.getvalue().splitlines()]
            self.assertEqual([row["status"] for row in rows], ["checked", "rejected"])
            self.assertTrue(all(row["deployed"] is False for row in rows))

    def test_wrong_ticket_and_expired_or_incomplete_evidence(self):
        for key in ("sha", "attempt", "request", "tree", "repository_id"):
            info = json.loads(self.packet)
            info["ticket"][key] = "different"
            body = json.dumps(info).encode()
            with self.subTest(key=key), self.assertRaises(Denied):
                check(body, digest(body), self.bundle, clock=lambda: NOW)
        with self.assertRaises(Denied):
            check(self.packet, digest(self.packet), self.bundle, clock=lambda: NOW + 86400)
        d = json.loads(self.packet)
        del d["reads"][REPO + "/branches/main"]
        packet = json.dumps(d).encode()
        with patch("gate.GitHub") as network, self.assertRaises(KeyError):
            check(packet, digest(packet), self.bundle, clock=lambda: NOW)
        network.assert_not_called()

    def test_archive_digest_and_duplicate_request(self):
        with self.assertRaises(Denied):
            check(self.packet, digest(self.packet), self.bundle + b" ", clock=lambda: NOW)
        info = json.loads(self.packet)
        info["previous"] = AFTER
        packet = json.dumps(info).encode()
        with self.assertRaises(Denied):
            check(packet, digest(packet), self.bundle, clock=lambda: NOW)

    def source_archive(self, revision=AFTER, mismatch=False):
        info = json.loads(self.packet)
        records = info["reads"]
        tree = records[REPO + f"/git/trees/{TREE}?recursive=1"]
        archive = BytesIO()
        with tarfile.open(fileobj=archive, mode="w:gz", format=tarfile.PAX_FORMAT,
                          pax_headers={"comment": revision}) as tar:
            for entry in tree["tree"]:
                raw = records[REPO + "/git/blobs/" + entry["sha"]]
                data = base64.b64decode(raw["content"])
                key = sha1(b"blob %d\0" % len(data) + data, usedforsecurity=False).hexdigest()
                entry["sha"] = key
                records[REPO + "/git/blobs/" + key] = dict(raw, sha=key)
                if mismatch and entry["path"] == "main.ts":
                    data += b"extra"
                item = tarfile.TarInfo(entry["path"])
                item.size = len(data)
                tar.addfile(item, BytesIO(data))
        raw = archive.getvalue()
        info.update(source=digest(raw), archive=None)
        return json.dumps(info).encode(), raw

    def test_source_checked_before_offline_worker(self):
        def local(ticket, origin, image, body):
            return simulate_build(ticket, origin, image, source_digest=digest(body))

        with patch("dry_run.offline_build", side_effect=local) as worker:
            for revision, mismatch in ((BEFORE, False), (AFTER, True)):
                packet, archive = self.source_archive(revision, mismatch)
                with self.assertRaises(Denied):
                    check(packet, digest(packet), archive, rebuild=True, clock=lambda: NOW)
            worker.assert_not_called()
            packet, archive = self.source_archive()
            result = check(packet, digest(packet), archive, rebuild=True, clock=lambda: NOW)
            self.assertEqual(result["status"], "checked")
            self.assertEqual(result["boundary"], "systemd + Worker")
            self.assertEqual(worker.call_count, 1)

    def test_no_live_mode(self):
        with redirect_stdout(StringIO()) as stream:
            self.assertEqual(main([]), 1)
            self.assertEqual(main(["--example", "--sha256", "0" * 64]), 1)
            self.assertEqual(main(["--example", "--deploy"]), 1)
            self.assertEqual(main(["--example", "--sha256"]), 1)
        for line in stream.getvalue().splitlines():
            self.assertIs(json.loads(line)["deployed"], False)
