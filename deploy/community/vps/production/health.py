"""正式服用户级只读巡检。仅检查本机，不发消息、不启停任何服务。

未安装或已禁用且正常停用游戏时只查正式存储、备份与磁盘。启用后的停机
视为异常，不能自动退回预部署。此检查不授予开服权限，不签发发布凭证。
"""
from contextlib import closing
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import time

HOME = Path("/home/game-runner")
ROOT = HOME / "odysseia/production"
BACKUPS = ROOT / "backups"
DISCORD_BACKUPS = ROOT / "discord-backups"
PG = "odysseia-production-db.service"
CACHE = "odysseia-production-cache.service"
GAME = "odysseia-production.service"
BOT = "odysseia-bot.service"
TUNNEL = "odysseia-tunnel.service"
BACKUP = "odysseia-production-backup.service"
TIMER = "odysseia-production-backup.timer"
# 每日一次。给定时精度、两次 15 分钟作业及中间退避合计留一小时余量。
ARCHIVE_AGE = 25 * 3600
ARCHIVE_LIMIT = 128 * 1024**2 + 4096
DISCORD_ARCHIVE_LIMIT = 16 * 1024**2
FREE = 2 * 1024**3 + ARCHIVE_LIMIT + 64 * 1024


def need(ok):
    if not ok:
        raise ValueError("巡检未通过")


def identity(uid, euid, user):
    need(uid == euid != 0 and user.pw_name == "game-runner" and Path(user.pw_dir) == HOME)


def local_uid():
    need(sys.platform == "linux" and sys.version_info >= (3, 12) and len(sys.argv) == 1
         and sys.flags.isolated and sys.flags.dont_write_bytecode and sys.flags.utf8_mode)
    import pwd
    import resource
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    uid = os.getuid()
    identity(uid, os.geteuid(), pwd.getpwuid(uid))
    path = Path(__file__).absolute()
    need(path == ROOT / "bin/health.py" and path.resolve(strict=True) == path)
    for target in (HOME, ROOT.parent, ROOT, path.parent, path):
        meta = target.lstat()
        need(meta.st_uid in (0, uid) and not meta.st_mode & 0o022)
    return uid


def environment(uid):
    runtime = f"/run/user/{uid}"
    return dict(PATH="/usr/bin:/bin", LANG="C", HOME=str(HOME), USER="game-runner",
                LOGNAME="game-runner", XDG_RUNTIME_DIR=runtime,
                DBUS_SESSION_BUS_ADDRESS="unix:path=" + runtime + "/bus")


def run(uid, *args):
    return subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, env=environment(uid), timeout=1.5, check=False)


def unit(uid, name):
    fields = "Id,LoadState,ActiveState,UnitFileState,Result"
    if name.endswith(".service"):
        fields += ",ExecMainStatus"
    result = run(uid, "/usr/bin/systemctl", "--user", "show", "--all", "--property=" + fields, name)
    values = {}
    for line in result.stdout.decode("ascii").splitlines():
        key, value = line.split("=", 1)
        need(key not in values)
        values[key] = value
    need(values["Id"] == name)
    if name == GAME and values["LoadState"] == "not-found":
        need(result.returncode in (0, 4) and values["ActiveState"] == "inactive"
             and not values.get("UnitFileState"))
        return None
    need(result.returncode == 0 and values["LoadState"] == "loaded"
         and values["Result"] == "success")
    if name.endswith(".service"):
        need(values["ExecMainStatus"] == "0")
    if name == BACKUP:
        # oneshot 成功后为 inactive。作业运行中也要检查近期归档。
        need(values["ActiveState"] in ("inactive", "activating"))
    elif name != GAME:
        need(values["UnitFileState"] == "enabled" and values["ActiveState"] == "active")
    return values


def serving(uid):
    game = unit(uid, GAME)
    if game is None or (game["UnitFileState"] == "disabled" and game["ActiveState"] == "inactive"):
        return False
    need(game["UnitFileState"] == "enabled" and game["ActiveState"] == "active")
    return True


def listeners(uid, online):
    # 只读取这三个端口的监听地址，不接触数据库、缓存或其他服务的内容。
    result = run(uid, "/usr/bin/ss", "-Hlnt", "sport = :55581 or sport = :56581 or sport = :3061")
    expected = ["127.0.0.1:55581", "127.0.0.1:56581"]
    if online:
        expected.append("127.0.0.1:3061")
    addresses = [line.split()[3] for line in result.stdout.decode("ascii").splitlines()]
    need(result.returncode == 0 and sorted(addresses) == sorted(expected))
    return True


def private_dir(path, uid):
    info = path.lstat()
    need(stat.S_ISDIR(info.st_mode) and info.st_uid == uid and stat.S_IMODE(info.st_mode) == 0o700)


def disk(uid):
    private_dir(BACKUPS, uid)
    need(shutil.disk_usage(ROOT).free >= FREE and shutil.disk_usage(BACKUPS).free >= FREE)


def recent_archive(uid, discord=False):
    # 只查元数据。旧备份无日常凭证，出现凭证后只有同号近期密文才算通过。
    folder = DISCORD_BACKUPS if discord else BACKUPS
    limit = DISCORD_ARCHIVE_LIMIT if discord else ARCHIVE_LIMIT
    prefix = "DISCORD_" if discord else ""
    private_dir(folder, uid)
    now = time.time()
    archives, confirmed = {}, set()
    tracked, total = False, 0
    for path in folder.iterdir():
        if not re.fullmatch(r"[a-f0-9]{32}\.(aesgcm|daily)", path.name):
            continue
        marker = path.suffix == ".daily"
        tracked |= marker
        try:
            info = path.lstat()
        except FileNotFoundError:
            continue  # 日常轮转恰好移除了旧件。
        if not (stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == uid
                and stat.S_IMODE(info.st_mode) == 0o600):
            continue
        if not marker:
            total += info.st_size
            # 各目录首次部署允许手动演练。首件超期后不能再用手动件代替定时作业。
            if now - info.st_mtime > ARCHIVE_AGE:
                tracked = True
        if not 0 <= now - info.st_mtime <= ARCHIVE_AGE:
            continue
        # Discord 密文至少包含 28 字节的封装和空目录的两个 JSON 字节。
        if marker and (28 if discord else 1) <= info.st_size <= 1024:
            confirmed.add(path.stem)
        elif not marker and (30 if discord else 1) <= info.st_size <= limit:
            archives[path.stem] = info.st_size
    recent = archives.keys() & confirmed if tracked else archives.keys()
    need(recent)
    if max(archives[code] for code in recent) * 5 >= limit * 4:
        print(f"WARN_PRODUCTION_HEALTH {prefix}ARCHIVE_SIZE", file=sys.stderr)
    if total >= 7 * limit:
        print(f"WARN_PRODUCTION_HEALTH {prefix}ARCHIVE_TOTAL", file=sys.stderr)


def socket_path(uid):
    return Path(f"/run/user/{uid}/odysseia-production/discord.sock")


def private_socket(uid, path):
    private_dir(path.parent, uid)
    info = path.lstat()
    need(stat.S_ISSOCK(info.st_mode) and info.st_uid == uid and stat.S_IMODE(info.st_mode) == 0o600)


def no_isolated_rooms(uid):
    # 有标记即告警，连数字也不读取，不跟随链接。
    directory = socket_path(uid).parent
    private_dir(directory, uid)
    try:
        (directory / "isolated-count").lstat()
    except FileNotFoundError:
        return
    raise ValueError("存在隔离房间")


def readiness(tunnel=False):
    # 固定回环地址，HTTPConnection 不使用代理、不跟随跳转，不回显正文。
    conn = HTTPConnection("127.0.0.1", 20241 if tunnel else 3061, timeout=2 if tunnel else 4)
    try:
        conn.request("GET", "/ready", headers={"Connection": "close"})
        with closing(conn.getresponse()) as response:
            need(response.status == 200 and response.getheader("set-cookie") is None)
            if not tunnel:
                need(response.getheader("cache-control") == "no-store")
            length = response.getheader("content-length")
            need(length is None or (re.fullmatch("[0-9]{1,4}", length) and int(length) <= 4096))
            body = response.read(4097)
        need(len(body) <= 4096 and (length is None or length == str(len(body))))
        if not tunnel:
            need(json.loads(body.decode("utf8"), object_pairs_hook=tuple) == (("status", "ready"),))
    finally:
        conn.close()


def tunnel_ready(uid):
    result = run(uid, "/usr/bin/ss", "-Hlnt", "sport = :20241")
    addresses = [line.split()[3] for line in result.stdout.decode("ascii").splitlines()]
    need(result.returncode == 0 and addresses == ["127.0.0.1:20241"])
    readiness(tunnel=True)


def inspect(uid):
    failures = []

    def probe(stage, check, *args):
        try:
            return check(*args)
        except Exception:
            failures.append(stage)
            return None

    # 各服务分开检查。阶段或相应监听不明时不发起该项 HTTP。
    probe("DATABASE", unit, uid, PG)
    probe("CACHE", unit, uid, CACHE)
    online = probe("GAME", serving, uid)
    bound = online is not None and probe("LISTENERS", listeners, uid, online)
    probe("DISK", disk, uid)
    probe("BACKUP_TIMER", unit, uid, TIMER)
    probe("BACKUP_RESULT", unit, uid, BACKUP)
    probe("BACKUP_ARCHIVE", recent_archive, uid)
    probe("DISCORD_ARCHIVE", recent_archive, uid, True)
    if online:
        probe("BOT", unit, uid, BOT)
        # Bot 访问游戏与网页查询 Bot 是两条独立通道。
        probe("SOCKET", private_socket, uid, socket_path(uid))
        probe("BOT_SOCKET", private_socket, uid,
              Path(f"/run/user/{uid}/odysseia-bot/production.sock"))
        probe("ISOLATED_ROOMS", no_isolated_rooms, uid)
        if bound:
            probe("READY", readiness)
        if probe("TUNNEL", unit, uid, TUNNEL):
            probe("TUNNEL_READY", tunnel_ready, uid)
    return online, failures


def main():
    try:
        online, failures = inspect(local_uid())
    except BaseException:
        online, failures = None, ["LOCAL"]
    if failures:
        for stage in failures:
            print("FAILED_PRODUCTION_HEALTH", stage, file=sys.stderr)
        return 1
    print("PRODUCTION_READY" if online else "PRODUCTION_STORAGE_OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
