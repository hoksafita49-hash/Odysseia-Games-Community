"""正式服区域、常驻面板与小游戏。cycle 备份并演练，drill <编号> <摘要> 仅演练，不写现役目录。"""
from hashlib import sha256
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
import time

# 对齐 apps/bot/src/{config/authorization,private-policy,area-store,panel-binding}.ts。
APP, GUILD = '10001', '10002'
PREFIX = f'{APP}-{GUILD}'
AREAS = PREFIX + '.areas.json'
PANEL = re.compile(re.escape(PREFIX) + r'-([0-9]+)\.panel(\.replacing)?')
CONTEXT = f'odysseia/discord/{APP}/{GUILD}/v1\0'.encode('ascii')
LIMIT = 16 * 1024**2  # 包括小游戏战绩，对齐 health.DISCORD_ARCHIVE_LIMIT。
GAME_FILES = {'game-access.json', 'mystery.json'}
GAMES = {'mute', 'name', 'duel', 'devil', 'pressure'}
TARGETS = GAMES | {'mystery', 'table', 'x1', 'd1', 'm1', 'm2', 'fog', 'fuse', 'fh5', 'fh8'}
STAGE = 'local'


def need(ok):
    if not ok:
        raise ValueError('正式服面板归档未确认')


class Scope:
    """复用原机密钥。密文和轮转凭证均与 PG 归档分域，仍校验集群、编号和用途。"""
    def __init__(self, aes):
        self.aes = aes

    def encrypt(self, nonce, data, aad):
        return self.aes.encrypt(nonce, data, CONTEXT + aad)

    def decrypt(self, nonce, data, aad):
        return self.aes.decrypt(nonce, data, CONTEXT + aad)


def select_deployment(path, uid):
    global APP, GUILD, PREFIX, AREAS, PANEL, CONTEXT
    st = path.lstat()
    need(path.resolve(strict=True) == path and stat.S_ISREG(st.st_mode)
         and st.st_uid in (0, uid) and not st.st_mode & 0o077 and st.st_size <= 16384)
    data = json.loads(path.read_text(encoding='utf8'), object_pairs_hook=unique)
    app, guild = data['applicationId'], data['guildId']
    need(all(identifier(v) and len(v) >= 17 for v in (app, guild)))
    APP, GUILD = app, guild
    PREFIX = f'{APP}-{GUILD}'
    AREAS = PREFIX + '.areas.json'
    PANEL = re.compile(re.escape(PREFIX) + r'-([0-9]+)\.panel(\.replacing)?')
    CONTEXT = f'odysseia/discord/{APP}/{GUILD}/v1\0'.encode('ascii')


def identifier(value):
    return (isinstance(value, str) and re.fullmatch('[1-9][0-9]{0,19}', value)
            and int(value) < 2**64)


def unique(items):
    result = dict(items)
    need(len(items) == len(result))
    return result


def validate_access(data):
    # 对齐 Bot 的 GameAccess。单服目录由部署配置选定，归档上下文绑定应用与服务器。
    need(isinstance(data, dict) and set(data) == {'areas', 'cooldowns'}
         and isinstance(data['areas'], dict) and isinstance(data['cooldowns'], dict))
    for area, setting in data['areas'].items():
        need(identifier(area) and isinstance(setting, dict)
             and set(setting) <= {'manager', 'owner', 'minutes'})
        for key, values in setting.items():
            need(isinstance(values, dict))
            if key == 'minutes':
                need(set(values) <= GAMES | {'mystery'}
                     and all(type(v) is int and 0 <= v <= 1440 for v in values.values()))
            else:
                need(set(values) <= TARGETS and all(type(v) is bool for v in values.values()))
    for key, expiry in data['cooldowns'].items():
        user, _, game = key.partition(':')
        need(identifier(user) and game in GAMES and type(expiry) is int and 0 < expiry < 2**53)


def validate_mystery(data):
    # 归档只核实宿主格式，局内细节留给相应版本 Bot 校验，不提取或打印私有信息。
    maps = {'rooms', 'locks', 'garbage', 'book'}
    lists = {'audit', 'recent', 'names'}
    fields = maps | lists | {'version', 'app', 'guild', 'nextCheck'}
    need(isinstance(data, dict) and fields <= set(data) <= fields | {'mutes', 'parameters'}
         and type(data['version']) is int and data['version'] == 1
         and data['app'] == APP and data['guild'] == GUILD
         and type(data['nextCheck']) is int and 0 <= data['nextCheck'] < 2**53
         and all(isinstance(data[key], dict) for key in maps)
         and all(isinstance(data[key], list) for key in lists)
         and all(isinstance(value, str) for value in data['names']))
    parameters = data.get('parameters', {})
    need(isinstance(parameters, dict)
         and all(type(n) is int and 0 < n < 2**53 for n in parameters.values()))
    mutes = data.get('mutes', {})
    need(isinstance(mutes, dict)
         and all(identifier(user) and isinstance(item, dict)
                 and item.get('game') in ('duel', 'devil', 'pressure')
                 and type(item.get('segment')) is int and item['segment'] >= 0
                 for user, item in mutes.items()))
    book = data['book']
    need(set(book) == {'players', 'receipts'} and all(isinstance(v, dict) for v in book.values())
         and all(identifier(user) and isinstance(row, dict) for user, row in book['players'].items())
         and all(v is True for v in book['receipts'].values()))


def reject_constant(_):
    raise ValueError('游戏状态含非 JSON 数值')


def validate(files):
    need(isinstance(files, dict) and len(files) <= 4096)
    for name, value in files.items():
        need(isinstance(value, str))
        if name in GAME_FILES:
            data = json.loads(value, object_pairs_hook=unique, parse_constant=reject_constant)
            if name == 'game-access.json':
                validate_access(data)
            else:
                validate_mystery(data)
        elif name == AREAS:
            data = json.loads(value, object_pairs_hook=unique)
            required = {'guildId', 'applicationId', 'allowedIds', 'excludedIds'}
            optional = {'ownerIds', 'forumIds', 'textIds'}
            need(isinstance(data, dict) and required <= set(data) <= required | optional
                 and data['guildId'] == GUILD and data['applicationId'] == APP)
            # 旧档和部分新增字段均原样归档，不补写缺省列表。
            ids = []
            for key in ('allowedIds', 'excludedIds', *optional):
                values = data.get(key, [])
                need(isinstance(values, list))
                ids.extend(values)
            need(all(map(identifier, ids)) and len(ids) == len(set(ids)))
        else:
            match = PANEL.fullmatch(name)
            need(match and identifier(match[1]))
            # 空绑定是首发回执不明。补发占位与旧绑定必须成对保留，绝不据此自行重发。
            need(not value or (value.endswith('\n') and identifier(value[:-1])))
            if match[2]:
                need(files.get(name.removesuffix('.replacing')))
    return files


def inventory(b, folder):
    result = {}
    total = 0
    for path in folder.iterdir():
        name = path.name
        if name != AREAS and name not in GAME_FILES and not PANEL.fullmatch(name):
            continue  # 不打开临时邀请、招募、维护开关、写入锁和其他文件。
        s = b.private_info(path)
        total += s.st_size
        need(len(result) < 4096 and total <= LIMIT
             and (name == AREAS or name in GAME_FILES or s.st_size <= 21))
        result[name] = (s.st_size, s.st_dev, s.st_ino, s.st_mtime_ns, s.st_ctime_ns)
    return result


def capture(b, folder):
    # 不锁住 Bot。发现授权或绑定正在替换时拒收混合快照，由单元退避再试。
    before = inventory(b, folder)
    files = {name: b.read(folder/name, m[0]).decode('utf8') if m[0] else ''
             for name, m in before.items()}
    need(before == inventory(b, folder))
    return validate(files)


def drill(b, aes, sid, code, digest, runtime):
    need(re.fullmatch('[0-9a-f]{32}', code) and re.fullmatch(b.HEX, digest))
    blob = b.read(b.BACKUPS/(code+'.aesgcm'), b.ARCHIVE_LIMIT)
    need(len(blob) >= 28 and sha256(blob).hexdigest() == digest)
    plain = aes.decrypt(blob[:12], blob[12:], b.aad(code, sid))
    files = validate(json.loads(plain.decode('utf8'), object_pairs_hook=unique))
    # 在专用用户的运行目录独立还原，重新扫描逐字节对照。任何结果都不写回正式状态。
    with tempfile.TemporaryDirectory(dir=runtime, prefix='odysseia-discord-') as temp:
        folder = Path(temp)
        for name, text in files.items():
            with (folder/name).open('xb') as out:
                out.write(text.encode('utf8'))
        need(capture(b, folder) == files)
    return files


def execute(b, aes, source, runtime, args):
    global STAGE
    cycle = args == ['cycle']
    need(cycle or (len(args) == 3 and args[0] == 'drill'))
    sid = b.system_id()
    if cycle:
        STAGE = 'capture'
        files = capture(b, source)
        payload = json.dumps(files, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode('utf8')
        need(len(payload) <= b.ARCHIVE_LIMIT - 28)
        STAGE = 'archive'
        code = os.urandom(16).hex()
        nonce = os.urandom(12)
        blob = nonce + aes.encrypt(nonce, payload, b.aad(code, sid))
        digest = sha256(blob).hexdigest()
        need(b.shutil.disk_usage(b.BACKUPS).free >= b.RESERVE + len(blob) + 65536)
        pending, final = b.BACKUPS/(code+'.pending'), b.BACKUPS/(code+'.aesgcm')
        b.create(pending, blob)
        os.link(pending, final, follow_symlinks=False)
        pending.unlink()
        b.sync(b.BACKUPS)
    else:
        _, code, digest = args
    STAGE = 'drill'
    recovered = drill(b, aes, sid, code, digest, runtime)
    need(b.system_id() == sid and (not cycle or files == recovered))
    if cycle and b.scheduled():
        STAGE = 'retention'
        try:
            b.daily(aes, sid, code, digest)
        except Exception:
            print('WARN_DISCORD_BACKUP RETENTION', file=sys.stderr)
    elif cycle and os.environ.get('INVOCATION_ID'):
        print('WARN_DISCORD_BACKUP UNRECOGNIZED_TIMER', file=sys.stderr)
    return code, digest


def main(args):
    global STAGE
    need(sys.platform == 'linux' and sys.version_info >= (3, 12) and sys.flags.isolated
         and sys.flags.dont_write_bytecode and sys.flags.utf8_mode)
    need(args == ['cycle'] or (len(args) == 3 and args[0] == 'drill'
         and re.fullmatch('[a-f0-9]{32}', args[1]) and re.fullmatch('[a-f0-9]{64}', args[2])))
    import fcntl
    import pwd
    import resource
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    os.umask(0o077)
    uid = os.getuid()
    home = Path('/home/game-runner')
    user = pwd.getpwuid(uid)
    need(uid == os.geteuid() != 0 and user.pw_name == home.name and Path(user.pw_dir) == home)
    root = home/'odysseia/production'
    runtime = Path(f'/run/user/{uid}')
    module, source, target = root/'bin/backup.py', root/'state/discord', root/'discord-backups'
    script = Path(__file__).absolute()
    need(script == root/'bin/discord_backup.py')
    for path in (home, root.parent, root, root/'bin', module, script):
        need(path.resolve(strict=True) == path)
        s = path.lstat()
        need(s.st_uid in (0, uid) and not s.st_mode & 0o022)
        need(stat.S_ISREG(s.st_mode) if path in (module, script) else stat.S_ISDIR(s.st_mode))
    if args == ['cycle']:
        target.mkdir(mode=0o700, exist_ok=True)
    private = [root/'config', root/'state', runtime, target]
    if args == ['cycle']:
        private.append(source)
    for path in private:
        s = path.lstat()
        need(path.resolve(strict=True) == path and stat.S_ISDIR(s.st_mode)
             and s.st_uid == uid and stat.S_IMODE(s.st_mode) == 0o700)
    select_deployment(root/'config/deployment.json', uid)
    # 仅导入同目录已核对的备份工具。独立模块实例不修改 PG 作业的目录和限额。
    spec = importlib.util.spec_from_file_location('storage_backup', module)
    b = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(b)
    b.ROOT, b.CONFIG, b.UID, b.BACKUPS = root, root/'config', uid, target
    b.ARCHIVE_LIMIT, b.DEADLINE = LIMIT, time.monotonic() + 30
    lock = os.open(target, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        STAGE = 'key'
        code, digest = execute(b, Scope(b.cipher()), source, runtime, args)
        print('DRILL_DISCORD_V1', code, digest)
    finally:
        os.close(lock)


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except BaseException:
        print('FAILED_DISCORD_BACKUP', STAGE, file=sys.stderr)
        sys.exit(1)
