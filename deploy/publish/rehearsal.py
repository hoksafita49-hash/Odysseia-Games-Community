"""纯本地合成演练适配。没有远端、Discord、生产服务或生产数据库连接。"""
from base64 import b64encode
from contextlib import closing
from datetime import datetime, timezone
import importlib.util
from io import BytesIO
import json
from pathlib import Path
import sqlite3
import tarfile

from builder import Build, settings
from gate import Gate, Trust, digest, require
from source import SCHEMA, SEVEN_SCHEMA


PROJECT = Path(__file__).resolve().parents[2]
BEFORE, AFTER, PRE_TREE, TREE = [char * 40 for char in "abcd"]
ORIGIN = "https://play.example.org"
IMAGE = "localhost/build@sha256:" + "e" * 64
REPO = "fixture/rehearsal"
NOW = 1700000000


def iso(value):
    return datetime.fromtimestamp(value, timezone.utc).isoformat()


def encoded(body):
    return {"encoding": "base64", "content": b64encode(body).decode()}


class Fixture:
    def __init__(self):
        self.author = {"id": 7, "type": "User"}
        self.repo = {"id": 10, "owner": self.author.copy(), "fork": False, "private": False,
                     "full_name": REPO, "visibility": "public", "default_branch": "main",
                     "archived": False, "disabled": False, "allow_auto_merge": False}
        self.pr = {"number": 2, "merged_by": self.author.copy(), "merge_commit_sha": AFTER,
                   "merged_at": iso(NOW - 180), "merged": True, "state": "closed", "draft": False,
                   "auto_merge": None, "base": {"ref": "main", "repo": self.repo.copy()},
                   "head": {"repo": {"fork": True}}}
        self.ref = {"ref": "refs/heads/main", "object": {"type": "commit", "sha": AFTER}}
        self.links = [{"number": 2, "merge_commit_sha": AFTER}]
        self.branch = {"name": "main", "protected": True, "commit": {"sha": AFTER}}
        self.compare = {"base_commit": {"sha": BEFORE}, "merge_base_commit": {"sha": BEFORE},
                        "status": "ahead"}
        self.data = {"": self.repo, "/git/ref/heads/main": self.ref, "/branches/main": self.branch,
                     f"/commits/{AFTER}/pulls?per_page=100": self.links, "/pulls/2": self.pr,
                     f"/git/commits/{BEFORE}": {"sha": BEFORE, "tree": {"sha": PRE_TREE}},
                     f"/git/commits/{AFTER}": {"sha": AFTER, "tree": {"sha": TREE}},
                     f"/compare/{BEFORE}...{AFTER}?per_page=1": self.compare}
        self.ci, self.jobs, ci_pin = self.workflow(3, 5, "push", "ci", "CI", ("tests", "verify"))
        self.signal, self.signal_jobs, pin = self.workflow(
            4, 6, "workflow_run", "release", "Release request", ("request",))
        self.signal["display_title"] = "candidate-5-1"
        self.trust = Trust(REPO, 10, 7, 7, 3, 4, ci_pin, pin,
                           jobs=("tests", "verify"), enabled=True, since=NOW - 300)
        self.gate = Gate(self.trust, self.read, lambda: NOW)
        self.calls = []
        self.inputs = {
            name: (PROJECT / name).read_bytes() for name in
            ("pnpm-lock.yaml", "LICENSE", "docs/licenses/server.txt", "docs/licenses/browser.txt")
        }
        # 模拟审核整棵源码树，不能只读取六款打包器拣出的 SQL。
        for path in (PROJECT / "packages/database").rglob("*"):
            name = path.relative_to(PROJECT)
            if ("node_modules" not in name.parts and path.name.lower().endswith(".sql")
                    and path.is_file()):
                self.inputs[name.as_posix()] = path.read_bytes()
        self.tree(PRE_TREE, {"main.ts": b"// before\nrun(1)\n"})
        self.tree(TREE, {"main.ts": b"run(2)\n"})

    def read(self, path):
        if not path.startswith(REPO):
            raise ValueError("意外来源")
        self.calls.append(path)
        return self.data[path[len(REPO):]]

    def workflow(self, workflow, run_id, event, filename, name, jobs):
        path = f".github/workflows/{filename}.yml"
        body = (PROJECT / path).read_bytes()
        self.data[f"/contents/{path}?ref={AFTER}"] = dict(path=path, type="file", **encoded(body))
        run = {"workflow_id": workflow, "id": run_id, "run_attempt": 1, "head_sha": AFTER,
               "head_branch": "main", "event": event, "name": name, "path": path + "@main",
               "status": "completed", "conclusion": "success",
               "actor": self.author.copy(), "triggering_actor": self.author.copy(),
               "created_at": iso(NOW - 160 if event == "push" else NOW - 10),
               "repository": self.repo.copy(), "head_repository": self.repo.copy()}
        self.data[f"/actions/workflows/{workflow}/runs?event={event}&branch=main"
                  f"&head_sha={AFTER}&per_page=100"] = {"total_count": 1, "workflow_runs": [run]}
        entries = [{"name": job, "run_id": run_id, "head_sha": AFTER, "status": "completed",
                    "conclusion": "success", "labels": ["ubuntu-24.04"]} for job in jobs]
        self.data[f"/actions/runs/{run_id}/attempts/1/jobs?per_page=100"] = {
            "total_count": len(entries), "jobs": entries}
        return run, entries, digest(body)

    def tree(self, sha, delta):
        files = []
        for path, body in {**self.inputs, **delta}.items():
            key = digest(body)[:40]
            files.append({"path": path, "type": "blob", "mode": "100644", "sha": key})
            self.data[f"/git/blobs/{key}"] = dict(sha=key, **encoded(body))
        self.data[f"/git/trees/{sha}?recursive=1"] = {"sha": sha, "truncated": False, "tree": files}


def tar(entries, gz=False):
    result = BytesIO()
    with tarfile.open(fileobj=result, mode="w:gz" if gz else "w:") as output:
        for path, data in entries.items():
            info = tarfile.TarInfo(path)
            info.size = len(data)
            output.addfile(info, BytesIO(data))
    return result.getvalue()


def simulate_build(ticket, origin, image, *, metadata=None, web=None, notices=None,
                   source_digest=None, extra_runtime=None):
    # 只在演练引用本地打包器，运行件全为合成，不执行任何归档中的程序。
    path = PROJECT / "deploy/community/vps/production/release.py"
    spec = importlib.util.spec_from_file_location("rehearsal_pack", path)
    pack = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(pack)
    require((pack.SCHEMA, pack.SEVEN_SCHEMA) == (SCHEMA, SEVEN_SCHEMA), "打包器迁移摘要不符")
    source = source_digest or digest(b"fixture archive")
    manifest = {"catalog": "six", "schema": "007", "lock": pack.LOCK, "head": ticket.sha,
                "tree": ticket.tree, "inputs": source, "entries": pack.ENTRIES, **(metadata or {})}
    files = {entry: b"fixture" for entry in pack.ENTRIES.values()}
    files["lib/p0/package.json"] = b"{}"
    files.update(extra_runtime or {})
    source_url = settings(ticket, origin, image)["ODYSSEIA_SOURCE_URL"]
    client_files = dict(web or {
        "./index.html": b'<script type="module" src="/assets/main.js"></script>',
        "./assets/main.js": f'const site="{origin}", source="{source_url}"'.encode(),
    })
    for target, name, path in (
        (files, "LICENSE", "LICENSE"),
        (files, "docs/licenses/server.txt", "docs/licenses/server.txt"),
        (client_files, "THIRD_PARTY_NOTICES.txt", "docs/licenses/browser.txt"),
    ):
        body = (notices or {}).get(name, (PROJECT / path).read_bytes())
        if body is not None:
            target[name] = body
    runtime, _ = pack.bundle(files, {"apps/server/node_modules/example": "lib/p0"}, manifest)
    client = tar(client_files, True)
    archive = tar({"runtime.tar.gz": runtime, "client.tar.gz": client})
    return Build(ticket, origin, image, source, archive, digest(archive))


class Lab:
    """临时 SQLite 做实际备份、异地恢复和版本指针演练。进程与流量切换用替身。"""
    def __init__(self, root):
        self.root = root
        self.events = []
        self.running = BEFORE
        self.held = self.frozen = False
        self.rooms = 0
        self.schema_hash = SCHEMA
        self.faults = set()
        (root / "CURRENT").write_text(BEFORE + "\n", "ascii")
        (root / BEFORE).mkdir()
        (root / "private").write_text("fixture", "ascii")
        with closing(sqlite3.connect(root / "lab.sqlite")) as db:
            db.execute("CREATE TABLE games (id INTEGER)")
            db.execute("INSERT INTO games VALUES (1)")
            db.commit()

    def prepare(self, sha, files, env):
        self.events.append("prepare")
        if "prepare" in self.faults or (self.root / "private").read_text("ascii") != "fixture":
            return False
        path = self.root / sha
        path.mkdir(exist_ok=True)
        for name, data in files.items():
            (path / name).write_bytes(data)
        (path / "site").write_text(json.dumps(env), "utf8")
        return True

    def schema(self):
        return self.schema_hash

    def active_games(self):
        return self.rooms

    def hold(self, sha):
        self.events.append("hold")
        self.held = True
        if "late_game" in self.faults:
            self.rooms += 1
        return self.running == sha and "hold" not in self.faults

    def freeze(self, sha):
        self.events.append("freeze")
        self.frozen = self.held and not self.rooms and self.running == sha
        return self.frozen and "freeze" not in self.faults

    def backup(self, sha):
        self.events.append("backup")
        if not self.frozen or "backup" in self.faults:
            raise RuntimeError("演练故障")
        with closing(sqlite3.connect(self.root / "lab.sqlite")) as data, \
                closing(sqlite3.connect(self.root / "backup.sqlite")) as backup:
            data.backup(backup)
        return digest((self.root / "backup.sqlite").read_bytes())

    def restore_probe(self, sha, backup_id):
        self.events.append("restore_probe")
        backup = self.root / "backup.sqlite"
        if digest(backup.read_bytes()) != backup_id:
            return False
        with closing(sqlite3.connect(backup)) as data, \
                closing(sqlite3.connect(self.root / "probe.sqlite")) as scratch:
            data.backup(scratch)
            return (scratch.execute("PRAGMA integrity_check").fetchone() == ("ok",)
                    and scratch.execute("SELECT * FROM games").fetchall() == [(1,)]
                    and "restore" not in self.faults)

    def activate(self, sha):
        self.events.append("switch" if sha == AFTER else "rollback")
        if not self.frozen or (self.root / "CURRENT").read_text().strip() != sha:
            raise RuntimeError("未冻结或指针错位")
        self.running = sha
        return self.events[-1] not in self.faults

    def health(self):
        self.events.append("health")
        ok = self.running != AFTER or "health" not in self.faults
        return dict(sha=self.running, server=ok, bot=True, web=True, auth=True,
                    storage=True, rooms=True)

    def resume(self, sha):
        self.events.append("resume")
        if "resume" in self.faults or self.running != sha:
            return False
        self.held = self.frozen = False
        return True
