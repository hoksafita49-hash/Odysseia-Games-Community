"""仅正式服 007。独立加密备份、临时还原演练及隔离回滚副本，不切换业务。"""
from contextlib import contextmanager
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import re
import select
import shutil
import stat
import subprocess as sp
import sys
import time

SOURCE = 'odysseia-production-db'
DB, ROLE = 'odysseia_production', 'odysseia'
LABEL = 'odysseia-production-007-v1'
VOLUME = 'odysseia-production-db-v1'
MOUNT = '/var/lib/postgresql'
PORT = '5432/tcp -> 127.0.0.1:55581'
DRILL = 'odysseia-production-drill-'
ROLLBACK = 'odysseia-production-rollback-'
# 仅使用本机已核 postgres:18.7-alpine。写命令只认本次核对成功的隔离容器完整 ID。
IMAGE = 'docker.io/library/postgres@sha256:8b91ad9fee480dd9c050dd82285299bd6922db2a7cf19afb00fdb936ec561ce5'
TARGET = None


# 压缩前的物理规模、管道输出和最终密文分开约束。保留原 v1 格式。
DB_LIMIT = 512 * 1024**2
DUMP_LIMIT = 128 * 1024**2
ARCHIVE_LIMIT = DUMP_LIMIT + 4096
DRILL_BYTES = 1536 * 1024**2
CONTAINER_BYTES = 2 * 1024**3
RESERVE = 2 * 1024**3
BACKUP_FREE = RESERVE + ARCHIVE_LIMIT + 64 * 1024  # 回执与目录元数据余量
DAYS = 7
CYCLE_SECONDS = 750  # 15 分钟的单元另留 150 秒收尾。
DEADLINE = None
HISTORY = [
    ['001_account.sql', '8f7f2d54584debc367207f32a764d932cde4a8f3a2aa7702cc27486f8629e898'],
    ['002_web_auth.sql', '548600fb67eb1d3c6b167906c9a8a9b7c2e061b335246508f880aa7787c6b249'],
    ['003_ban_version.sql', '99798f0b52c4fa00fb434548b1cdbb785bbc0f876db5006db8e92eb4f0718df4'],
    ['004_upstream_revocation.sql', '441423b853bb70a8175893bbffad77ecaaa93b887feec53236a8096d2eafbe1a'],
    ['005_private_rooms.sql', '9f5a96aad9dade8a67d2ec3449cb4adab78fbdf96c2799a5b01a808806f19f38'],
    ['007_private_seat.sql', '925d2f3be60114eba2876c57076af1a0d563d2c4482d48d79038ac85a9b49095'],
]
KEEP = ('schema_migration', 'account', 'private_room', 'private_seat', 'private_event', 'private_receipt')
SKIP = ('oauth_transaction', 'web_session', 'web_session_key')
HEX = r'[a-f0-9]{64}'
STAGE = 'local'


def need(ok):
    if not ok:
        raise ValueError('未核实')


def warn(stage):
    print('WARN_PRODUCTION_007', stage, file=sys.stderr, flush=True)


def available(seconds):
    if DEADLINE is None:
        return seconds
    remaining = DEADLINE - time.monotonic()
    need(remaining > 0)
    return min(remaining, seconds)


def read(path, cap, private=True):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as f:
        s = os.fstat(fd)
        need(stat.S_ISREG(s.st_mode) and s.st_uid == UID and s.st_nlink == 1 and 0 < s.st_size <= cap)
        need(stat.S_IMODE(s.st_mode) == 0o600 if private else not s.st_mode & 0o022)
        data = f.read(s.st_size + 1)
        need(len(data) == s.st_size)
        return data


def create(path, data):
    # umask 077，独占新建。任何失败留下原件或未完成件，禁止覆盖。
    with path.open('xb') as f:
        need(f.write(data) == len(data))
        f.flush()
        os.fsync(f.fileno())
    need(read(path, len(data)) == data)


def sync(directory):
    fd = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def system_id():
    sid = read(ROOT/'state/postgres.system-id', 20, False)
    need(re.fullmatch(rb'[1-9][0-9]{0,19}', sid) and int(sid) < 2**64)
    return sid.decode('ascii')


def cipher(init=False):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    path, witness = CONFIG/'backupKey', ROOT/'state/backup-key-check'
    scope = f'{LABEL}/{DB}/key-check/v1'.encode('ascii')
    if init:
        need(not any(BACKUPS.iterdir()) and not any(os.path.lexists(p) for p in (path,witness)))
        key = AESGCM.generate_key(bit_length=256)
        create(path, key)
        sync(CONFIG)
        nonce = os.urandom(12)
        create(witness, nonce + AESGCM(key).encrypt(nonce, b'', scope))
        sync(witness.parent)
    key = read(path, 32)
    proof = read(witness, 28)
    need(len(key) == 32 and len(proof) == 28)
    aes = AESGCM(key)
    need(aes.decrypt(proof[:12], proof[12:], scope) == b'')
    return aes


def read_dump(proc, timeout):
    # 读取超限后的第一个字节即停止，不把未加密数据落盘。
    end = time.monotonic() + timeout
    with io.BytesIO() as out:
        while True:
            remaining = end - time.monotonic()
            need(remaining > 0 and select.select([proc.stdout], [], [], remaining)[0])
            chunk = os.read(proc.stdout.fileno(), min(256 * 1024, DUMP_LIMIT - out.tell() + 1))
            if not chunk:
                break
            need(out.tell() + len(chunk) <= DUMP_LIMIT)
            out.write(chunk)
        need(proc.wait(timeout=max(0, end - time.monotonic())) == 0)
        return out.getvalue()


def pod(args, data=b'', timeout=30):
    timeout = available(timeout)
    if 'pg_dump' in args:
        need(not data)
        with sp.Popen([*POD, *args], stdin=sp.DEVNULL, stdout=sp.PIPE, stderr=sp.DEVNULL, env=ENV) as proc:
            try:
                return read_dump(proc, timeout)
            finally:
                if proc.poll() is None:
                    proc.kill()  # 仅本次 podman exec 客户端。
    return sp.run([*POD, *args], input=data, env=ENV, stdout=sp.PIPE,
                  stderr=sp.DEVNULL, timeout=timeout, check=True).stdout


def image_id():
    image = pod(['image', 'inspect', '--format', '{{.ID}}', IMAGE]).decode().strip().removeprefix('sha256:')
    need(re.fullmatch(HEX, image))
    return image


# 不取环境、启动参数、挂载来源、健康日志或容器完整 JSON。
META = r'''[{{json .ID}},{{json .Name}},{{json .Image}},{{json .State.Status}},
{{json .State.StartedAt}},{{json .State.ExitCode}},{{json (index .Config.Labels "io.odysseia.source")}}'''
TEMP = r""",{{json .HostConfig.NetworkMode}},{{json .HostConfig.ReadonlyRootfs}},
{{json .HostConfig.LogConfig.Type}},[{{range .Mounts}}{{if eq .Type "volume"}}
[{{json .Name}},{{json .Destination}},{{json .RW}}],{{else}}{{json .Type}},{{end}}{{end}}null]"""
LIVE = r""",{{json .HostConfig.LogConfig.Type}},[{{range .Mounts}}{{if eq .Type "volume"}}
[{{json .Name}},{{json .Destination}},{{json .RW}}],{{else}}{{json .Type}},{{end}}{{end}}null]"""


def inspect(name, image, cid=None):
    if cid is None:
        need(name == SOURCE)
    else:
        need(re.fullmatch(HEX, cid) and re.fullmatch(f'({DRILL}|{ROLLBACK})[a-f0-9]{{32}}',name))
    fmt = (META.replace('io.odysseia.source', 'io.odysseia.drill') + TEMP if cid else META + LIVE) + ']'
    ident, actual, iid, status, started, code, label, *extra = json.loads(
        pod(['container', 'inspect', '--format', fmt, cid or name]))
    need(re.fullmatch(HEX, ident) and iid.removeprefix('sha256:') == image and actual == name)
    need(type(code) is int)
    if cid:
        need(ident == cid and label == name and extra[:3] == ['none', True, 'none'])
        mounts = extra[3]
        need(mounts[-1] is None)
        volumes = [m for m in mounts[:-1] if m != 'tmpfs']
        need(volumes == ([[name, MOUNT, True]] if name.startswith(ROLLBACK) else []))
    else:
        need(label == LABEL and status == 'running' and started and code == 0)
        need(extra == ['none', [[VOLUME, MOUNT, True], None]])
        need(pod(['port', ident]).decode('ascii').splitlines() == [PORT])
    return ident, started, status, code


def pg(cid, db, tool, *args, write=False):
    # 唯一写入口限本次还原容器。来源不用 TCP、密码或宿主环境。
    target = cid == TARGET
    need(re.fullmatch(HEX, cid))
    if target:
        need(db in (DB, 'postgres'))
        if write:
            need((db, tool) in (('postgres', 'psql'), (DB, 'pg_restore')))
        else:
            need(tool == 'psql')
    else:
        need(TARGET is None and not write and db == DB and tool in ('psql','pg_dump'))
    options = ('-c statement_timeout=90000 -c lock_timeout=3000 -c timezone=UTC '
               '-c search_path=pg_catalog -c idle_in_transaction_session_timeout=210000')
    if not write:
        options += ' -c default_transaction_read_only=on'
    return ['exec', '-i', '--user=postgres', cid, 'env', '-i', 'PATH=/usr/local/bin:/usr/bin:/bin',
            'PGOPTIONS=' + options, 'PGCLIENTENCODING=UTF8', 'PGCONNECT_TIMEOUT=5',
            tool, '-w', '-U', 'postgres', '-h', '/tmp' if target else '/var/run/postgresql', '-d', db, *args]


PSQL = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-f', '-']
COMMON = ['--no-owner', '--no-acl', '--no-tablespaces', '--no-publications', '--no-subscriptions']
ORDER = '(SELECT jsonb_build_array(last_value,is_called) FROM public.web_auth_order)'
SYSID = '(SELECT system_identifier::text FROM pg_control_system())'
ROWS = ','.join(f"""(SELECT jsonb_build_array(count(*),
 encode(sha256(coalesce(string_agg(h,''::bytea ORDER BY h),''::bytea)),'hex'))
 FROM (SELECT sha256(convert_to(to_jsonb(t)::text,'UTF8')) h FROM public.{t} t) q)""" for t in KEEP)

# 与 packages/database/src/party.ts 核对同一席位范围、主键、唯一约束及索引状态。
SEATS = """(SELECT count(*)=3 AND bool_and(c.convalidated AND
 (c.contype='c' OR coalesce(i.indisunique AND i.indisready AND i.indisvalid,false)))
 AND bool_or(c.contype='p' AND pg_get_constraintdef(c.oid)='PRIMARY KEY (account_id)')
 AND bool_or(c.contype='u' AND pg_get_constraintdef(c.oid)='UNIQUE (room_id, seat)')
 AND bool_or(c.contype='c' AND c.conname='private_seat_party_check'
 AND translate(pg_get_constraintdef(c.oid),'()','')='CHECK seat >= 0 AND seat <= 4')
 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attname='seat'
 AND a.attnotnull AND a.atttypid='smallint'::regtype
 LEFT JOIN pg_index i ON i.indexrelid=c.conindid
 WHERE c.conrelid='public.private_seat'::regclass AND c.contype IN ('c','u','p'))"""


# 来源和恢复库都须具备同一应用角色及必要权限。恢复库角色只能 NOLOGIN。
def role_ok(source):
    closed = '' if source else ' AND NOT rolcanlogin'
    return f"""EXISTS (SELECT FROM pg_roles
 WHERE rolname='{ROLE}' AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
 AND NOT rolreplication AND NOT rolbypassrls {closed}
 AND has_database_privilege(oid,current_database(),'CONNECT')
 AND has_schema_privilege(oid,'public','USAGE')
 AND has_sequence_privilege(oid,'public.web_auth_order','USAGE')
 AND NOT EXISTS (SELECT FROM pg_class t
   WHERE t.relnamespace='public'::regnamespace AND t.relkind='r'
   AND (NOT has_table_privilege('{ROLE}',t.oid,'SELECT')
     OR (t.relname <> 'schema_migration' AND NOT has_table_privilege('{ROLE}',t.oid,'INSERT'))
     OR (t.relname IN ('private_room','private_seat','web_session') AND NOT has_table_privilege('{ROLE}',t.oid,'UPDATE'))
     OR (t.relname IN ('private_room','private_seat','oauth_transaction','web_session')
         AND NOT has_table_privilege('{ROLE}',t.oid,'DELETE')))))"""


def report(source):
    # 表数据和 pg_dump 共用 MVCC 快照。三个认证临时表只核结构，演练后须为空。
    extra = 'pg_export_snapshot()' if source else ' AND '.join(
        f'NOT EXISTS(SELECT FROM public.{t})' for t in SKIP)
    if not source:
        extra += f' AND pg_database_size(current_database()) <= {DB_LIMIT + 128 * 1024**2}'
    return f"""SELECT state_hash,pre_hash,authorization_order FROM public.oauth_transaction LIMIT 0;
SELECT current_hash,session_id,upstream_revoked_order FROM public.web_session
 JOIN public.web_session_key ON id=session_id LIMIT 0;
SELECT id,discord_id,auth_ver,banned_until FROM public.account LIMIT 0;
SELECT jsonb_build_array(current_database(),current_user,current_setting('server_version_num'),
 inet_server_addr() IS NULL, current_setting('transaction_read_only'),{SYSID},
 (SELECT array_agg(nspname ORDER BY nspname) FROM pg_namespace
  WHERE nspname !~ '^pg_' AND nspname<>'information_schema'),
 (SELECT array_agg(relname ORDER BY relname COLLATE "C") FROM pg_class
  WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p','f','v','m')),
 (SELECT jsonb_agg(jsonb_build_array(name,digest) ORDER BY name) FROM public.schema_migration),
 jsonb_build_array({ROWS}),{ORDER},{SEATS},{role_ok(source)},{extra});
""".encode()


def seq(value):
    n, used = value
    need(type(n) is int and 1 <= n < 2**63 and type(used) is bool)
    return n, used


def verify(result, sid, source):
    db, user, version, local, ro, cluster, schemas, tables, history, rows, order, seats, role, extra = result
    need(db == DB and role is True and user == 'postgres' and version == '180007')
    need(local is True and ro == 'on' and re.fullmatch('[1-9][0-9]{0,19}', cluster)
         and (cluster == sid) is source and schemas == ['public'])
    need(tables == sorted(KEEP + SKIP) and history == HISTORY and len(rows) == len(KEEP))
    need(seats is True and rows[0][0] == len(HISTORY)
         and all(type(n) is int and n >= 0 and re.fullmatch(HEX, h) for n, h in rows))
    need(re.fullmatch(r'[0-9A-F]+-[0-9A-F]+-[1-9][0-9]*', extra) if source else extra is True)
    return sha256(json.dumps(rows).encode()).hexdigest(), seq(order), extra


@contextmanager
def snapshot(cid, sid):
    # psql 保持同一只读事务直至 pg_dump 退出。超时或异常亦结束会话，不占住源库。
    cmd = pg(cid, DB, 'psql', *PSQL)
    with sp.Popen([*POD, *cmd], stdin=sp.PIPE, stdout=sp.PIPE, stderr=sp.DEVNULL, env=ENV) as proc:
        try:
            proc.stdin.write(b'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\n' + report(True))
            proc.stdin.flush()
            end = time.monotonic() + available(100)
            line = b''
            while not line.endswith(b'\n'):
                need(select.select([proc.stdout], [], [], max(0, end-time.monotonic()))[0])
                chunk = os.read(proc.stdout.fileno(), 8192)
                need(chunk and len(line) + len(chunk) <= 16384)
                line += chunk
            yield verify(json.loads(line), sid, True)
        finally:
            try:
                tail, _ = proc.communicate(b'ROLLBACK;\n', timeout=10)
                need(not tail and proc.returncode == 0)
            except sp.TimeoutExpired:
                proc.terminate()  # 只结束本次卡住的 podman exec 客户端。
                raise


def check_size(cid, sid):
    query = f'SELECT json_build_array({SYSID},pg_database_size(current_database()));'.encode()
    cluster, size = json.loads(pod(pg(cid, DB, 'psql', *PSQL), query))
    need(cluster == sid and type(size) is int and size > 0)
    if size * 5 >= DB_LIMIT * 4:
        warn('DATABASE_SIZE')
    need(size <= DB_LIMIT)


def backup(aes, sid, image):
    global STAGE
    STAGE = 'source'
    original = inspect(SOURCE, image)
    cid = original[0]
    check_size(cid, sid)
    STAGE = 'snapshot'
    with snapshot(cid, sid) as (digest, low, snap):
        STAGE = 'dump'
        data = pod(pg(cid, DB, 'pg_dump', '-Fc', '-B', *COMMON, '--lock-wait-timeout=3000',
                      '--snapshot=' + snap, *('--exclude-table-data=public.' + t for t in SKIP)), timeout=180)
        need(data.startswith(b'PGDMP') and len(data) <= DUMP_LIMIT)
    # web_auth_order 是 CACHE 1 序列，不服从 MVCC。允许并发增长，恢复值必须落在两次采样之间。
    end = f'SELECT json_build_array({SYSID},{ORDER});'.encode()
    cluster, high = json.loads(pod(pg(cid, DB, 'psql', *PSQL), end))
    need(cluster == sid == system_id() and low <= seq(high) and inspect(SOURCE, image) == original)
    STAGE = 'encrypt'
    code = os.urandom(16).hex()
    meta = json.dumps([digest, low, high, sha256(data).hexdigest()]).encode()
    nonce = os.urandom(12)
    blob = nonce + aes.encrypt(nonce, meta + b'\n' + data, aad(code, sid))
    del data
    need(len(blob) <= ARCHIVE_LIMIT)
    if len(blob) * 5 >= ARCHIVE_LIMIT * 4:
        warn('ARCHIVE_SIZE')
    need(shutil.disk_usage(BACKUPS).free >= RESERVE + len(blob) + 64 * 1024)
    pending, final = BACKUPS/(code+'.pending'), BACKUPS/(code+'.aesgcm')
    create(pending, blob)
    os.link(pending, final, follow_symlinks=False)
    pending.unlink()
    sync(BACKUPS)
    need(read(final, ARCHIVE_LIMIT) == blob and shutil.disk_usage(BACKUPS).free >= RESERVE)
    return code, sha256(blob).hexdigest()


def aad(code, sid):
    return f'{LABEL}/{DB}/{IMAGE}/AESGCM/v1/{sid}/{code}'.encode('ascii')


def unpack(aes, sid, code, expected):
    need(re.fullmatch('[0-9a-f]{32}', code))
    blob = read(BACKUPS/(code+'.aesgcm'), ARCHIVE_LIMIT)
    need(re.fullmatch(HEX, expected) and sha256(blob).hexdigest() == expected)
    plain = aes.decrypt(blob[:12], blob[12:], aad(code, sid))
    del blob
    need(0 < plain.find(b'\n', 0, 4096) < 4096)
    meta, data = plain.split(b'\n', 1)
    digest, low, high, check = json.loads(meta)
    need(data.startswith(b'PGDMP') and len(data) <= DUMP_LIMIT and sha256(data).hexdigest() == check)
    need(re.fullmatch(HEX, digest) and seq(low) <= seq(high))
    return data, digest, seq(low), seq(high)


# 演练只用 tmpfs。显式回滚才建带独立标签的新卷，原库与业务进程始终不在写路径。
TRANSIENT = '/tmp/pgdata'
DURABLE = MOUNT + '/18/docker'
INIT = r"""umask 077
grep -q ' /tmp .* - tmpfs ' /proc/self/mountinfo
test "$(df -kP /tmp | awk 'NR==2 {print $2}')" = "$2"
test ! -e "$1"
initdb -D "$1" -U postgres --auth-local=peer --auth-host=reject --no-locale -E UTF8
exec postgres -D "$1" -k /tmp -c listen_addresses= -c logging_collector=off \
  -c shared_buffers=32MB -c max_connections=12 -c max_wal_size=256MB \
  -c maintenance_work_mem=32MB -c max_parallel_maintenance_workers=0 -c temp_file_limit=256MB"""
READY = r"""test "$(cat /proc/1/comm)" = postgres &&
exec pg_isready -q -h /tmp -U postgres -d postgres"""
EMPTY = f"""SELECT jsonb_build_array(current_database(),current_user,current_setting('server_version_num'),
 inet_server_addr() IS NULL,current_setting('listen_addresses'),current_setting('data_directory'),
 NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace),{SYSID});""".encode()
CREATE = f"""CREATE ROLE {ROLE} NOLOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
CREATE DATABASE {DB} OWNER {ROLE} TEMPLATE template0;
""".encode()


def verify_volume(name):
    need(re.fullmatch(ROLLBACK+'[a-f0-9]{32}',name))
    fmt = ('[{{json .Name}},{{json .Driver}},{{json .Options}},'
           '{{json (index .Labels "io.odysseia.rollback")}}]')
    actual, driver, options, owner = json.loads(pod(['volume','inspect','--format',fmt,name]))
    need(actual == owner == name and driver == 'local' and options in ({}, None))


def new_volume(name):
    need(re.fullmatch(ROLLBACK+'[a-f0-9]{32}',name))
    # 不用 --ignore，不打开旧卷，也不复用失败目标。只给新卷赋本次容器用户属主。
    made = pod(['volume','create','--driver=local','--label=io.odysseia.rollback='+name,name])
    need(made.decode().strip() == name)
    verify_volume(name)
    return ['--volume='+name+':'+MOUNT+':nocopy,U']


@contextmanager
def temporary(image, keep=False):
    global TARGET, DEADLINE
    need(TARGET is None)
    name = (ROLLBACK if keep else DRILL) + os.urandom(16).hex()
    volume = new_volume(name) if keep else []
    path = DURABLE if keep else TRANSIENT
    cid = pod(['create', '--pull=never', '--name='+name, '--label=io.odysseia.drill='+name,
               '--network=none', '--image-volume=ignore', '--read-only', '--read-only-tmpfs=false',
               f'--tmpfs=/tmp:rw,nodev,nosuid,noexec,size={DRILL_BYTES},mode=1777', '--log-driver=none',
               '--memory='+str(CONTAINER_BYTES), '--memory-swap='+str(CONTAINER_BYTES), '--pids-limit=64',
               '--cap-drop=all', '--security-opt=no-new-privileges', '--user=postgres', *volume,
               '--entrypoint=/bin/sh', IMAGE, '-ec', INIT, 'restore', path, str(DRILL_BYTES // 1024)]).decode().strip()
    need(re.fullmatch(HEX, cid))

    def own():
        return inspect(name, image, cid)

    try:
        need(own()[2] in ('configured', 'created'))
        pod(['start', cid])
        end = time.monotonic() + available(45)
        while True:
            before = own()
            need(before[2] == 'running' and time.monotonic() < end)
            try:
                pod(['exec', '--user=postgres', cid, '/bin/sh', '-ec', READY], timeout=6)
                break
            except sp.CalledProcessError:
                time.sleep(0.5)
        TARGET = cid
        yield cid, name, path
        need(own() == before)
    finally:
        TARGET = None
        # 收尾另留 110 秒，不因主流程用尽预算而跳过本次容器核验。
        saved = DEADLINE
        DEADLINE = time.monotonic() + 110
        try:
            # 仅清理本次容器。即便还原失败也保留已生成的独立回滚卷。
            _, _, state, _ = own()
            if state == 'running':
                pod(['kill', '--signal=SIGINT', cid])
                pod(['wait', cid], timeout=45)
            _, _, state, code = own()
            need(state in ('exited', 'stopped', 'configured', 'created'))
            pod(['rm', cid])
            need(state in ('exited', 'stopped') and code == 0)
            if keep:
                verify_volume(name)
        finally:
            DEADLINE = saved


def restore(aes, sid, image, code, expected, keep=False):
    global STAGE
    STAGE = 'decrypt'
    data, digest, low, high = unpack(aes, sid, code, expected)
    STAGE = 'temporary'
    with temporary(image, keep) as (cid, name, directory):
        def blank(db):
            row = json.loads(pod(pg(cid, db, 'psql', *PSQL), EMPTY))
            need(row[:-1] == [db, 'postgres', '180007', True, '', directory, True])
            need(row[-1] != sid and re.fullmatch('[1-9][0-9]{0,19}', row[-1]))
            return row[-1]

        cluster = blank('postgres')
        pod(pg(cid, 'postgres', 'psql', *PSQL, write=True), CREATE)
        need(blank(DB) == cluster)
        STAGE = 'restore'
        pod(pg(cid, DB, 'pg_restore', '-1', '--exit-on-error', '--role='+ROLE,
               *COMMON, write=True), data, 180)
        STAGE = 'compare'
        result = json.loads(pod(pg(cid, DB, 'psql', *PSQL), report(False), 100))
        restored, order, _ = verify(result, sid, False)
        need(result[5] == cluster and digest == restored and low <= order <= high)
        STAGE = 'cleanup'
    need(sid == system_id() and sha256(read(BACKUPS/(code+'.aesgcm'), ARCHIVE_LIMIT)).hexdigest() == expected)
    return name


def scheduled():
    # 只认用户级定时器直接触发的本服务。手动调用和来源不明的补跑均不参与轮转。
    if (os.environ.get('TRIGGER_UNIT') != 'odysseia-production-backup.timer'
            or not re.fullmatch(r'[0-9a-f]{32}', os.environ.get('INVOCATION_ID', ''))):
        return False
    try:
        lines = Path('/proc/self/cgroup').read_text(encoding='ascii').splitlines()
        return any(re.fullmatch(r'0::/(?:[^/\n]+/)*odysseia-production-backup\.service', v)
                   for v in lines)
    except (OSError, UnicodeError):
        return False


def private_info(path):
    info = path.lstat()
    need(stat.S_ISREG(info.st_mode) and info.st_uid == UID and info.st_nlink == 1
         and stat.S_IMODE(info.st_mode) == 0o600)
    return info


def fingerprint(path):
    info = private_info(path)
    need(0 < info.st_size <= ARCHIVE_LIMIT)
    return [info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns]


def pair(aes, sid, code, now):
    # 只读取能严格匹配编号的本目录常规文件。不依据文件名或文件时间单独认定归属。
    archive, marker = BACKUPS/(code+'.aesgcm'), BACKUPS/(code+'.daily')
    before = fingerprint(marker)
    proof = read(marker, 1024)
    need(28 <= len(proof) <= 1024)
    plain = aes.decrypt(proof[:12], proof[12:], aad(code, sid) + b'/daily/v1')
    when, sealed, original = json.loads(plain)
    need(type(when) is int and 0 < when <= now and re.fullmatch(HEX, sealed))
    need(fingerprint(archive) == original)
    available(1)
    need(sha256(read(archive, ARCHIVE_LIMIT)).hexdigest() == sealed)
    need(fingerprint(marker) == before and fingerprint(archive) == original)
    return when, code, original, before


def rotate(aes, sid, current, now):
    # 当前备份已演练成功。任何无凭证件、重命名件、额外保留标记均只告警。
    names = set()
    for path in BACKUPS.iterdir():
        need(len(names) < 4096)
        names.add(path.name)
    known, pairs = set(), []
    for name in sorted(names):
        if not re.fullmatch(r'[0-9a-f]{32}\.daily', name):
            continue
        code = name[:32]
        group = {name, code+'.aesgcm'}
        if {other for other in names if code in other} != group:
            continue
        try:
            pairs.append(pair(aes, sid, code, now))
            known.update(group)
        except Exception:
            continue
    if names != known:
        warn('UNMANAGED')
    if current not in {p[1] for p in pairs}:
        return
    # 最近七个成功日及近七个整日的副本都保留。重复触发不能挤掉其他日期。
    latest = sorted({stamp//86400 for stamp, *_ in pairs}, reverse=True)[:DAYS]
    retained = [p for p in pairs if p[0]//86400 in latest]
    for stamp, code, original, proof in sorted(pairs):
        if code == current or stamp//86400 in latest or now-stamp < DAYS*86400:
            continue
        available(1)
        archive, marker = BACKUPS/(code+'.aesgcm'), BACKUPS/(code+'.daily')
        need(sid == system_id() and fingerprint(marker) == proof and fingerprint(archive) == original)
        for _, kept, data, marker_id in retained:
            need(fingerprint(BACKUPS/(kept+'.aesgcm')) == data
                 and fingerprint(BACKUPS/(kept+'.daily')) == marker_id)
        need({p.name for p in BACKUPS.iterdir() if code in p.name}
             == {marker.name, archive.name})
        # 同目录已持有独占锁。先撤凭证，意外中止只会留下无人自动清理的密文。
        marker.unlink()
        need(fingerprint(archive) == original)
        archive.unlink()
        sync(BACKUPS)


def daily(aes, sid, code, sealed):
    need(re.fullmatch(r'[0-9a-f]{32}', code) and re.fullmatch(HEX, sealed))
    now = int(time.time())
    archive = BACKUPS/(code+'.aesgcm')
    original = fingerprint(archive)
    need(sha256(read(archive, ARCHIVE_LIMIT)).hexdigest() == sealed
         and fingerprint(archive) == original and sid == system_id())
    nonce = os.urandom(12)
    receipt = json.dumps([now, sealed, original]).encode()
    proof = nonce + aes.encrypt(nonce, receipt, aad(code, sid) + b'/daily/v1')
    need(28 <= len(proof) <= 1024)
    create(BACKUPS/(code+'.daily'), proof)
    sync(BACKUPS)
    rotate(aes, sid, code, now)


def execute(args):
    global DEADLINE
    DEADLINE = time.monotonic() + CYCLE_SECONDS if args == ['cycle'] else None
    try:
        command(args)
    finally:
        DEADLINE = None


def command(args):
    global STAGE
    need(valid(args))
    mode = args[0]
    STAGE = 'key'
    if mode == 'init-key':
        cipher(True)
        print('KEY_PRODUCTION_007', flush=True)
        return
    aes = cipher()
    STAGE = 'anchor'
    sid = system_id()
    image = image_id()
    if mode == 'check':
        STAGE = 'source'
        original = inspect(SOURCE, image)
        check_size(original[0], sid)
        with snapshot(original[0], sid):
            pass
        need(inspect(SOURCE, image) == original and sid == system_id())
        print('CHECK_PRODUCTION_007', flush=True)
        return
    STAGE = 'space'
    required = BACKUP_FREE if mode in ('backup', 'cycle') else RESERVE
    need(shutil.disk_usage(BACKUPS).free >= required)
    if mode in ('backup', 'cycle'):
        code, sealed = backup(aes, sid, image)
        print('BACKUP_PRODUCTION_007', code, sealed, flush=True)
        if mode == 'backup':
            return
    else:
        _, code, sealed = args
    restore(aes, sid, image, code, sealed)
    print('DRILL_PRODUCTION_007', code, sealed, flush=True)
    if mode == 'cycle':
        STAGE = 'daily'
        if scheduled():
            try:
                available(1)
                daily(aes, sid, code, sealed)
            except Exception:
                # 备份和演练均已完成。轮转失败不触发重复备份，不自动补写凭证。
                warn('RETENTION')
        elif os.environ.get('TRIGGER_UNIT') or os.environ.get('INVOCATION_ID'):
            warn('UNRECOGNIZED_TIMER')
    if mode == 'rollback':
        # 禁止跳过当次演练。发布链接、集群锚点、角色登录及原容器均由外层独立管理。
        need(sid == system_id() and min(shutil.disk_usage(p).free for p in (ROOT, BACKUPS, ROOT.parent.parent))
             >= RESERVE + DRILL_BYTES)
        volume = restore(aes, sid, image, code, sealed, keep=True)
        print('ROLLBACK_PREPARED_PRODUCTION_007', code, sealed, volume, flush=True)


def valid(args):
    return (args in (['init-key'], ['check'], ['backup'], ['cycle'])
            or (len(args) == 3 and args[0] in ('drill','rollback')
                and re.fullmatch('[a-f0-9]{32}',args[1]) and re.fullmatch(HEX,args[2]) is not None))


def main(args):
    global UID, ROOT, CONFIG, BACKUPS, POD, ENV, STAGE
    need(sys.platform == 'linux' and sys.version_info >= (3, 12) and sys.flags.isolated
         and sys.flags.dont_write_bytecode and sys.flags.utf8_mode)
    import fcntl
    import pwd
    import resource
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    os.umask(0o077)
    need(valid(args))
    UID = os.getuid()
    user = pwd.getpwuid(UID)
    need(UID != 0 and UID == os.geteuid() and user.pw_name == 'game-runner')
    home = Path(user.pw_dir)
    ROOT = home/'odysseia/production'
    CONFIG, BACKUPS = ROOT/'config', ROOT/'backups'
    need(Path(__file__).absolute() == ROOT/'bin/backup.py' == Path(__file__).resolve(strict=True))
    for path in (home, ROOT.parent, ROOT, ROOT/'bin', ROOT/'state', CONFIG, BACKUPS):
        need(path.resolve(strict=True) == path and path.is_dir())
        s = path.stat()
        need(s.st_uid in (0, UID) and not s.st_mode & 0o022)
        if path in (ROOT/'state', CONFIG, BACKUPS):
            need(s.st_uid == UID and stat.S_IMODE(s.st_mode) == 0o700)
    runtime = f'/run/user/{UID}'
    ENV = dict(PATH='/usr/bin:/bin', LANG='C', HOME=str(home), USER=user.pw_name, LOGNAME=user.pw_name,
               XDG_RUNTIME_DIR=runtime, DBUS_SESSION_BUS_ADDRESS='unix:path='+runtime+'/bus')
    POD = ['/usr/bin/podman', '--remote=false']
    lock = os.open(BACKUPS, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        execute(args)
    finally:
        os.close(lock)


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except BaseException:
        print('FAILED_PRODUCTION_007', STAGE, file=sys.stderr)
        sys.exit(1)
