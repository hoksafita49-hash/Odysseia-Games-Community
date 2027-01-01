"""一次轮询。只由独立受控服务调用，仓库不安装生产适配或后台作业。"""
from contextlib import closing
import os
from pathlib import Path
import sqlite3
import tempfile
import time

from builder import settings
from gate import Denied, oid, require
from package import verify
from source import SCHEMA, review


def pointer(root, expected, target):
    """单发布者持锁期间，以同目录原子替换提交下一版本。"""
    require(current(root) == expected, "版本指针已变")
    with tempfile.NamedTemporaryFile(dir=root, delete=False) as stream:
        stream.write((oid(target) + "\n").encode("ascii"))
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(stream.name, root / "CURRENT")
    if os.name == "posix":
        fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def current(root):
    path = root / "CURRENT"
    require(not path.is_symlink() and path.is_file(), "缺少已验收的在服版本")
    return oid(path.read_text("ascii").strip())


def idle(host):
    rooms = host.active_games()
    require(type(rooms) is int and rooms >= 0, "在局数未知")
    return rooms == 0


def healthy(host, sha):
    data = host.health()
    require(data["sha"] == sha and all(data[name] is True for name in (
        "server", "bot", "web", "auth", "storage", "rooms"
    )) and host.schema() == SCHEMA, "健康检查未通过")


class Journal:
    def __init__(self, connection):
        self.db = connection
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.execute("""CREATE TABLE IF NOT EXISTS events(
            ts INTEGER, sha TEXT, pr INTEGER, ci INTEGER, attempt INTEGER, request INTEGER,
            artifact TEXT, phase TEXT, status TEXT)""")
        self.db.execute("""CREATE TABLE IF NOT EXISTS baseline(
            singleton INTEGER PRIMARY KEY CHECK(singleton=1), repository INTEGER, sha TEXT)""")
        self.ticket = None
        self.checksum = ""

    def blocked(self):
        row = self.db.execute("SELECT status FROM events ORDER BY rowid DESC LIMIT 1").fetchone()
        return row and row[0] in ("pending", "manual")

    def duplicate(self):
        return self.db.execute(
            "SELECT 1 FROM events WHERE sha=? AND status IN ('published','skipped','rolled_back')",
            (self.ticket.sha,)).fetchone()

    def matches(self, previous):
        # 首次由独立核准的 CURRENT 建档。此后以最近一次成功切换为准。
        with self.db:
            self.db.execute("INSERT OR IGNORE INTO baseline VALUES(1,?,?)",
                            (self.ticket.repository_id, previous))
        repo, initial = self.db.execute("SELECT repository,sha FROM baseline").fetchone()
        row = self.db.execute(
            "SELECT sha FROM events WHERE status='published' ORDER BY rowid DESC LIMIT 1"
        ).fetchone()
        return self.ticket.repository_id == repo and previous == (row[0] if row else initial)

    def save(self, phase, status):
        t = self.ticket
        values = (t.sha, t.pr, t.ci, t.attempt, t.request) if t else ("", 0, 0, 0, 0)
        with self.db:
            self.db.execute("INSERT INTO events VALUES (?,?,?,?,?,?,?,?,?)",
                            (int(time.time()), *values, self.checksum, phase, status))
        return status


def transition(root, log, gate, host, previous):
    """冻结期禁止新写入。恢复入口后可能已产生新写入，回执不明时停止自动操作。"""
    ticket = log.ticket
    phase = "hold"
    log.save(phase, "pending")
    try:
        require(host.hold(previous) is True)
    except Exception:
        return log.save(phase, "manual")
    active = previous
    result = "deferred"
    try:
        if idle(host):
            phase = "freeze"
            require(host.freeze(previous) is True and idle(host) and host.schema() == SCHEMA)
            phase = "backup"
            backup_id = host.backup(previous)
            require(isinstance(backup_id, str) and backup_id
                    and host.restore_probe(previous, backup_id) is True, "备份或隔离恢复失败")
            phase = "recheck"
            require(gate.verify() == ticket and idle(host) and host.schema() == SCHEMA
                    and current(root) == previous, "切换条件已变")
            phase = "switch"
            log.save(phase, "pending")
            pointer(root, previous, ticket.sha)
            require(host.activate(ticket.sha) is True)
            phase = "health"
            healthy(host, ticket.sha)
            active, result = ticket.sha, "published"
    except Exception:
        try:
            if phase in ("switch", "health") and current(root) == ticket.sha:
                pointer(root, ticket.sha, previous)
                require(host.activate(previous) is True)
                result = "rolled_back"
            else:
                result = "rejected"
            require(current(root) == previous)
            healthy(host, previous)
        except Exception:
            return log.save("rollback", "manual")
    try:
        require(current(root) == active and host.resume(active) is True)
    except Exception:
        return log.save("resume", "manual")
    return log.save(phase, result)


def process(root, log, gate, worker, host, origin, image):
    if log.blocked():
        return "manual"
    phase = "gate"
    try:
        ticket = log.ticket = gate.verify()
        previous = current(root)
        if not log.matches(previous):
            return log.save("baseline", "manual")
        if previous == ticket.sha or log.duplicate():
            return log.save(phase, "duplicate")
        phase = "source"
        notices = review(gate.get, previous, ticket)
        if not notices:
            return log.save(phase, "skipped")
        phase = "preflight"
        healthy(host, previous)
        if not idle(host):
            return log.save(phase, "deferred")
        phase = "build"
        env = settings(ticket, origin, image)
        build = worker(ticket, origin, image)
        files = verify(build, ticket, origin, image, notices)
        log.checksum = build.checksum
        phase = "prepare"
        require(gate.verify() == ticket and current(root) == previous)
        require(host.prepare(ticket.sha, files, env) is True, "配置或安装条件未通过")
    except Denied as error:
        # 只记阶段，底层异常可能带有隐私内容。
        return log.save(phase, "disabled" if error.args == ("未启用",) else "rejected")
    except Exception:
        return log.save(phase, "rejected")
    return transition(root, log, gate, host, previous)


def poll(directory, gate, worker, host, origin, image):
    """一个本地文件系统、一把跨进程写锁。不同主机不得各自运行。"""
    if gate.trust.enabled is not True:
        return "disabled"
    root = Path(directory).absolute()
    require(root.resolve(strict=True) == root and root.is_dir())
    if os.name == "posix":
        require(root.stat().st_uid == os.getuid() and not root.stat().st_mode & 0o077)
    with closing(sqlite3.connect(root / "writer.sqlite", timeout=0)) as lock:
        try:
            lock.execute("BEGIN IMMEDIATE")
        except sqlite3.OperationalError as error:
            if getattr(error, "sqlite_errorcode", None) == sqlite3.SQLITE_BUSY:
                return "busy"
            raise
        with closing(sqlite3.connect(root / "history.sqlite")) as journal:
            return process(root, Journal(journal), gate, worker, host, origin, image)
