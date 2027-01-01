"""正式服首次准备与只读复核。独立 007 存储，不启动业务，不接管旧资源。

固定安装在 production/bin，与 backup.py 和 runtime 同目录。以专用用户执行
/usr/bin/python3 -I -B -X utf8 .../init-storage.py。中断时保留全部文件和资源，
交由维护者核对。复跑只接受已完成、仍在运行且业务数据为空的同一套存储。
"""
from hashlib import sha256
import importlib.util
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import socket
import stat
import subprocess
import sys
import time

HOME = Path('/home/game-runner')
BASE = HOME / 'odysseia'
ROOT = BASE / 'production'
BIN, STATE, CONFIG = ROOT / 'bin', ROOT / 'state', ROOT / 'config'
UNITS = HOME / '.config/systemd/user'
PREPARING = STATE / 'storage-production.v1'
STAMP = STATE / 'postgres.system-id'
READY = STATE / 'storage-production.ready.json'
NODE = BASE / 'tools/node-v24.24.0-linux-x64/bin/node'
NODE_SHA = '33a44002e9325102d5c6b62ded489d780fa5de598991538bc3c83187718ce48f'
DATABASE = ('package.json', 'dist/index.js', 'dist/web.js', 'dist/party.js')
PG, RD = 'odysseia-production-db', 'odysseia-production-cache'
APP = 'odysseia_production'
LABEL, TAG = 'io.odysseia.source', 'odysseia-production-007-v1'
POSTGRES = 'docker.io/library/postgres@sha256:8b91ad9fee480dd9c050dd82285299bd6922db2a7cf19afb00fdb936ec561ce5'
REDIS = 'docker.io/library/redis@sha256:7c001f908c1ff6b7cb87fabf75dce17abea4de0f4a4a1e26d94a43a7c2a4ddb2'
IMAGES = {PG: POSTGRES, RD: REDIS}
IMAGE_IDS = {
    POSTGRES: '3489980cd9c3fb65e251bedfaf4d04da2c088b63580c2c161c03bca50c589938',
    REDIS: '0b68d5fc1c2e9a1dcea0d03f96ee079e5fc6ba1fe3b4e10cd3b8ce52e044d629',
}
SECRETS = {PG: 'ody-pg-production-init', RD: 'ody-cache-production-conf'}
MOUNTS = {PG: '/var/lib/postgresql', RD: '/data'}
PORTS = {PG: (55581, 5432), RD: (56581, 6379)}
KEYS = {'postgresPassword': 24, 'redisPassword': 24, 'sessionSecret': 32}
MODULES = '/usr/local/lib/redis/modules'
HEX = r'[0-9a-f]{64}'
POD = ['/usr/bin/podman', '--remote=false']
STAGE = 'local'


class Refused(RuntimeError):
    """只向操作者反馈固定文案。"""


def need(ok, label):
    if not ok:
        raise Refused(label)


def environment(home, uid):
    runtime = f'/run/user/{uid}'
    return dict(PATH='/usr/bin:/bin', LANG='C', HOME=str(home), USER='game-runner',
                LOGNAME='game-runner', XDG_RUNTIME_DIR=runtime,
                DBUS_SESSION_BUS_ADDRESS='unix:path=' + runtime + '/bus')


def run(*args, data=b'', check=True, timeout=50):
    result = subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            env=ENV, check=False, timeout=timeout)
    need(not check or result.returncode == 0, '本机命令未成功')
    return result


def pod(*args, **options):
    return run(*POD, *args, **options).stdout.strip()


def system(*args, **options):
    return run('/usr/bin/systemctl', '--user', *args, **options)


def trusted(path, directory=False):
    info = path.lstat()
    shape = stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode) and info.st_nlink == 1
    need(shape and path.resolve(strict=True) == path and info.st_uid in (0, UID)
         and not info.st_mode & 0o022, '安装路径或文件属性不符')


def private_dir(path):
    trusted(path, True)
    info = path.stat()
    need(info.st_uid == UID and stat.S_IMODE(info.st_mode) == 0o700, '专用目录属性不符')


def put(path, data):
    backup.create(path, data)
    backup.sync(path.parent)


def first_install(flags):
    need(flags and (all(flags) or not any(flags)), '残留资源或缺件，须先核对恢复目标')
    return not any(flags)


def check_identity(ident, expected):
    need(re.fullmatch(rb'[1-9][0-9]{0,19}', ident) and int(ident) < 2**64, '数据库标识无效')
    need(expected is None or ident == expected, '数据库标识冲突')


def verify_manifest(raw, pin):
    # 摘要在验收发行包时单独封存。禁止按待运行目录自行生成信任锚。
    need(re.fullmatch(HEX, pin) and sha256(raw).hexdigest() == pin, '发行清单变更')
    m = json.loads(raw)
    need(m.get('catalog') == 'six' and m.get('schema') == '007'
         and all(re.fullmatch(r'[a-f0-9]{40}', m.get(k, '')) for k in ('head', 'tree')),
         '发行包来源不符')
    files = {n: m['files'].get('packages/database/' + n, '') for n in DATABASE}
    need(all(re.fullmatch(HEX, v) for v in files.values()), '缺少数据库构建件')
    return files


def verify_runtime():
    runtime = BIN / 'runtime'
    trusted(runtime, True)
    trusted(NODE)
    with NODE.open('rb') as f:
        digest = sha256()
        for chunk in iter(lambda: f.read(1024**2), b''):
            digest.update(chunk)
    need(digest.hexdigest() == NODE_SHA, 'Node 实体不符')
    manifest = runtime / 'manifest.json'
    trusted(manifest)
    pin = BIN / 'runtime.sha256'
    trusted(pin)
    raw = manifest.read_bytes()
    files = verify_manifest(raw, pin.read_text('ascii').removesuffix('\n'))
    m = json.loads(raw)
    need([n[:3] for n, _ in backup.HISTORY] == ['001', '002', '003', '004', '005', '007'],
         '迁移目录不符')
    for name, digest in backup.HISTORY:
        files[('party/' if name.startswith('007') else 'migrations/') + name] = digest
    for name, digest in files.items():
        key = 'packages/database/' + name
        path = runtime / key
        trusted(path)
        need(m['files'].get(key) == digest == sha256(path.read_bytes()).hexdigest(), '数据库包摘要不符')
    # 无口令预检，仅装入经过同版装配核验的模块，不打开连接。
    node('preflight')


def listeners(running):
    # 只核固定三个本机监听槽，不连接业务进程。
    out = run('/usr/bin/ss', '-Hlnt', 'sport = :55581 or sport = :56581 or sport = :3061').stdout
    expected = ['127.0.0.1:55581', '127.0.0.1:56581'] if running else []
    need(sorted(line.split()[3] for line in out.decode('ascii').splitlines()) == expected,
         '存储监听或业务端口不符')


def unit_text(name, cid):
    need(name in IMAGES and re.fullmatch(HEX, cid), '单元目标不符')
    command = ' '.join(['/usr/bin/env', '-i', *(f'{k}={v}' for k, v in ENV.items()), *POD])
    return f"""[Unit]
Description=Odysseia production {name}
StartLimitIntervalSec=180
StartLimitBurst=6

[Service]
Type=simple
ExecStart={command} start --attach {cid}
ExecStop={command} stop --time 45 {cid}
Restart=always
RestartSec=5
TimeoutStartSec=90
TimeoutStopSec=70
KillMode=process
StandardInput=null
StandardOutput=null
StandardError=null
UMask=0077
LimitCORE=0

[Install]
WantedBy=default.target
""".encode('ascii')


def properties(name):
    fields = 'Id,LoadState,FragmentPath,DropInPaths,ActiveState,UnitFileState,NeedDaemonReload'
    result = system('show', '--all', '--property=' + fields, name + '.service', check=False)
    values = dict(line.split('=', 1) for line in result.stdout.decode().splitlines())
    need(result.returncode == 0 or (result.returncode == 4 and values.get('LoadState') == 'not-found'),
         '单元状态未知')
    need(values['Id'] == name + '.service' and not values['DropInPaths'], '单元别名或覆盖配置')
    return values


def absent(name):
    p = properties(name)
    return (p['LoadState'] == 'not-found' and p['ActiveState'] == 'inactive'
            and not p['FragmentPath'] and not p['UnitFileState'])


def unit_binding(name, cid):
    path = UNITS / (name + '.service')
    need(backup.read(path, 4096) == unit_text(name, cid), '单元内容不符')
    p = properties(name)
    need(p['LoadState'] == 'loaded' and p['FragmentPath'] == str(path)
         and p['NeedDaemonReload'] == 'no', '单元来源不符')
    return p


def check_unit(name, cid, active, enabled):
    p = unit_binding(name, cid)
    need(p['ActiveState'] == ('active' if active else 'inactive')
         and p['UnitFileState'] == ('enabled' if enabled else 'disabled'), '单元启停状态不符')


def exists(kind, name):
    code = run(*POD, kind, 'exists', name, check=False).returncode
    need(code in (0, 1), '容器资源状态未知')
    return code == 0


def image_info(ref):
    fmt = '[{{json .ID}},{{json .Digest}},{{json .Labels}}]'
    raw, digest, labels = json.loads(pod('image', 'inspect', '--format', fmt, ref))
    iid = raw.removeprefix('sha256:')
    need(iid == IMAGE_IDS[ref] and digest == ref.split('@')[1]
         and labels in (None, {}), '镜像标识、摘要或标签不符')
    return iid, labels or {}


def check_volume(name, v):
    actual, driver, options, labels, created = v
    need(actual == name + '-v1' and driver == 'local' and options in ({}, None)
         and labels == {LABEL: TAG} and isinstance(created, str) and created, '卷属性不符')
    return created


def volume(name):
    fmt = '[{{json .Name}},{{json .Driver}},{{json .Options}},{{json .Labels}},{{json .CreatedAt}}]'
    return check_volume(name, json.loads(pod('volume', 'inspect', '--format', fmt, name + '-v1')))


def secret_id(name):
    fmt = '[{{json .ID}},{{json .Spec.Name}},{{json .Spec.Labels}}]'
    sid, actual, labels = json.loads(pod('secret', 'inspect', '--format', fmt, SECRETS[name]))
    need(re.fullmatch('[a-z0-9]{20,64}', sid) and actual == SECRETS[name]
         and labels == {LABEL: TAG}, '受保护配置归属不符')
    return sid


CONTAINER = r"""[{{json .ID}},{{json .Name}},{{json .Image}},{{json .State.Status}},
{{json .HostConfig.LogConfig.Type}},{{json .HostConfig.NetworkMode}},{{json .Config.Labels}},
{{json .HostConfig.PortBindings}},[{{range .Mounts}}[{{json .Type}},{{json .Name}},
{{json .Destination}},{{json .RW}}],{{end}}null],{{json .HostConfig.Tmpfs}},{{json .State.ExitCode}}]"""


def check_container(name, cid, image, values, running):
    actual, label, iid, status, log, network, labels, ports, mounts, tmpfs, code = values
    host, target = PORTS[name]
    need(re.fullmatch(HEX, cid) and actual == cid and label == name
         and iid.removeprefix('sha256:') == image[0] and labels == {**image[1], LABEL: TAG},
         '容器身份不符')
    need(log == 'none' and network == 'slirp4netns', '容器隔离不符')
    if running is not None:
        need(status in (('running',) if running else ('created', 'configured'))
             and type(code) is int and code == 0, '容器状态不符')
    need(ports == {f'{target}/tcp': [{'HostIp': '127.0.0.1', 'HostPort': str(host)}]}, '端口配置不符')
    need(mounts == [['volume', name + '-v1', MOUNTS[name], True], None]
         and tmpfs == ({} if name == PG else {MODULES: 'ro,rprivate,nosuid,nodev,tmpcopyup'}),
         '容器挂载不符')
    return status


def inspect(name, resource, image, running):
    cid = resource['cid']
    need(volume(name) == resource['volume'] and secret_id(name) == resource['secret'], '卷或配置已更换')
    # 名称重新查到的完整 ID 必须仍是本次创建或已封存的那个。后续只按 ID 执行。
    values = json.loads(pod('container', 'inspect', '--format', CONTAINER, name))
    status = check_container(name, cid, image, values, running)
    if running:
        host, target = PORTS[name]
        need(pod('port', cid).splitlines() == [f'{target}/tcp -> 127.0.0.1:{host}'.encode()],
             '实际监听不符')
    return status


def create(name, keys):
    label = LABEL + '=' + TAG
    host, target = PORTS[name]
    vol = name + '-v1'
    pod('volume', 'create', '--label', label, vol)
    created = volume(name)
    secret = SECRETS[name]
    if name == PG:
        content = secrets.token_hex(32).encode()
        args = ['--secret', secret + ',uid=70,gid=70,mode=0400',
                '-e', 'POSTGRES_PASSWORD_FILE=/run/secrets/' + secret,
                '-e', 'POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256 --auth-local=peer',
                POSTGRES, 'postgres', '-c', 'log_min_error_statement=panic',
                '-c', 'log_statement=none', '-c', 'log_parameter_max_length_on_error=0',
                '-c', 'max_connections=48']
    else:
        content = (b'requirepass ' + keys['redisPassword'] +
                   b'\nmaxmemory 128mb\nmaxmemory-policy noeviction\nappendonly yes\nappendfsync everysec\n')
        args = ['--secret', secret + ',uid=999,gid=1000,mode=0400',
                '--tmpfs', MODULES + ':ro', REDIS, 'redis-server', '/run/secrets/' + secret]
    sid = pod('secret', 'create', '--label', label, secret, '-', data=content).decode('ascii')
    need(secret_id(name) == sid and volume(name) == created, '新建资源不符')
    cid = pod('create', '--name', name, '--label', label, '--pull=never', '--log-driver=none',
              '--pids-limit=160', '--memory=1024m' if name == PG else '--memory=384m',
              '--cpus=1.5' if name == PG else '--cpus=0.5', '--ulimit=core=0:0',
              '--network=slirp4netns', '--publish', f'127.0.0.1:{host}:{target}',
              '--volume', vol + ':' + MOUNTS[name], *args).decode('ascii')
    need(re.fullmatch(HEX, cid), '创建未返回完整容器标识')
    return {'cid': cid, 'volume': created, 'secret': sid}


def wait_started(resources):
    for _ in range(60):
        a = run(*POD, 'exec', '--user=postgres', resources[PG]['cid'],
                'pg_isready', '-q', '-h', '127.0.0.1', '-U', 'postgres', check=False, timeout=6)
        b = run(*POD, 'exec', resources[RD]['cid'], 'redis-cli', '--raw', 'PING',
                check=False, timeout=6)
        if a.returncode == 0 and b.stdout.strip() == b'NOAUTH Authentication required.':
            return
        time.sleep(1)
    raise Refused('数据库或缓存未就绪')


def cache_health(key):
    # 匿名请求先须被拒绝。只在精确核对回环映射后通过这条连接认证。
    with socket.create_connection(('127.0.0.1', 56581), timeout=4) as client:
        with client.makefile('rb') as response:
            client.sendall(b'PING\r\n')
            need(response.readline(128) == b'-NOAUTH Authentication required.\r\n', '缓存匿名认证不符')
            client.sendall(b'AUTH ' + key + b'\r\nPING\r\nDBSIZE\r\nINFO keyspace\r\n')
            need([response.readline(64) for _ in range(3)] == [b'+OK\r\n', b'+PONG\r\n', b':0\r\n'],
                 '缓存认证失败或已有数据')
            size = response.readline(64)
            need(re.fullmatch(rb'\$[0-9]{1,4}\r\n', size), '缓存响应异常')
            body = response.read(int(size[1:]) + 2)
            need(body == b'# Keyspace\r\n\r\n', '其他缓存库已有数据')


PSQL = ['psql', '-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-h', '/var/run/postgresql']


def local(cid, db, write=False):
    need(re.fullmatch(HEX, cid) and db in ('postgres', APP), '目标数据库不符')
    options = '-c statement_timeout=15000 -c lock_timeout=3000 -c search_path=pg_catalog'
    if not write:
        options += ' -c default_transaction_read_only=on'
    return ['exec', '-i', '--user=postgres', cid, 'env', '-i', 'PATH=/usr/local/bin:/usr/bin:/bin',
            'PGCONNECT_TIMEOUT=5', 'PGCLIENTENCODING=UTF8', 'PGOPTIONS=' + options, *PSQL, '-d', db]


def sql(cid, statement, db='postgres', write=False):
    return pod(*local(cid, db, write), '-f', '-', data=statement.encode('utf8') + b'\n')


def password(cid, pg):
    # psql 自行生成 SCRAM 验证值。非 TTY 的两次提示都从独立标准输入读取。
    need(re.fullmatch(rb'[a-f0-9]{48}', pg), '数据库保护输入不符')
    pod(*local(cid, 'postgres', True), '-c', r'\password odysseia', data=(pg + b'\n') * 2)


def cluster(cid, installed):
    role = ",'odysseia'" if installed else ''
    database = ",'odysseia_production'" if installed else ''
    # 不返回角色名称或业务数据，只读聚合判据和集群号。
    return sql(cid, f"""SELECT system_identifier::text FROM pg_control_system()
      WHERE current_database()='postgres' AND current_user='postgres' AND inet_server_addr() IS NULL
        AND current_setting('server_version_num')='180007'
        AND current_setting('password_encryption')='scram-sha-256'
        AND current_setting('log_statement')='none'
        AND current_setting('log_min_error_statement')='panic'
        AND current_setting('data_directory')='/var/lib/postgresql/18/docker'
        AND NOT EXISTS (SELECT FROM pg_database WHERE datname NOT IN ('template0','template1','postgres'{database}))
        AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname !~ '^pg_' AND rolname NOT IN ('postgres'{role}))
        AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace);""")


def check_role(cid, sid):
    result = sql(cid, """SELECT system_identifier::text FROM pg_control_system(), pg_authid r
      JOIN pg_database d ON d.datdba=r.oid
      WHERE r.rolname='odysseia' AND d.datname='odysseia_production' AND d.datallowconn
        AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
             OR r.rolreplication OR r.rolbypassrls)
        AND r.rolpassword LIKE 'SCRAM-SHA-256$%'
        AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid);""")
    need(result == sid, '正式角色、登录方式或数据库归属不符')


def check_empty(cid, sid):
    empty = ' AND '.join('NOT EXISTS (SELECT FROM public.' + t + ')' for t in backup.KEEP[1:] + backup.SKIP)
    result = sql(cid, f"""SELECT system_identifier::text FROM pg_control_system()
      WHERE current_database()='odysseia_production' AND current_user='postgres'
      AND (SELECT array_agg(relname::text ORDER BY relname COLLATE "C") FROM pg_class
           WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p','f','v','m'))
           =ARRAY[{','.join(repr(t) for t in sorted(backup.KEEP + backup.SKIP))}]
      AND NOT EXISTS (SELECT FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('public','information_schema'))
      AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()
                      AND backend_type='client backend')
      AND {backup.SEATS} AND {backup.role_ok(True)} AND {empty}
      AND (SELECT NOT is_called FROM public.web_auth_order);""", APP)
    need(result == sid, '007 结构或授权不符、存在业务数据或其他连接')


# 口令只走 stdin。使用发行包原迁移器、事务和历史，不手工填 migration。
# 应用角色不需要 pg_control_system 权限。对等管理员在该容器核对这条 TCP
# 连接的 PID 与本次随机 application_name，确认后只在同一连接上执行。
MIGRATOR = r"""
import { readFileSync, realpathSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { dirname } from 'node:path';

function need(ok) { if (!ok) throw new Error(); }
async function main() {
  need(process.versions.node === '24.24.0');
  const runtime = process.argv[1];
  const pkg = runtime + '/packages/database';
  const load = createRequire(pkg + '/package.json');
  const files = JSON.parse(readFileSync(runtime + '/manifest.json')).files;
  const pg = dirname(load.resolve('pg/package.json'));
  need(pg.startsWith(runtime + '/') && load.resolve('pg') === pg + '/lib/index.js');
  for (const path of [pg + '/package.json', pg + '/lib/index.js', pg + '/esm/index.mjs']) {
    need(realpathSync(path) === path &&
      createHash('sha256').update(readFileSync(path)).digest('hex') === files[path.slice(runtime.length + 1)]);
  }
  need(load('pg/package.json').version === '8.23.1');
  const { Pool } = load('pg');
  const { migrate, checkSchema } = await import(pathToFileURL(pkg + '/dist/index.js'));
  const { partyDbConfig, migrateParty, checkPartySchema } = await import(pathToFileURL(pkg + '/dist/party.js'));
  need([Pool, migrate, checkSchema, partyDbConfig, migrateParty, checkPartySchema].every(f => typeof f === 'function'));
  const p = JSON.parse(readFileSync(0, 'utf8'));
  if (p.mode === 'preflight') return;
  need(['install','check'].includes(p.mode) && /^[1-9][0-9]{0,19}$/.test(p.sid));
  const config = partyDbConfig(p.key);
  need(config.host === '127.0.0.1' && config.port === 55581 &&
    config.database === 'odysseia_production' && config.user === 'odysseia');
  const nonce = randomBytes(16).toString('hex');
  const pool = new Pool({ ...config, max: 1, application_name: nonce,
    options: config.options + ' -c lock_timeout=3000' +
      (p.mode === 'check' ? ' -c default_transaction_read_only=on' : '') });
  try {
    const client = await pool.connect();
    try {
      const query = client.query.bind(client);
      const db = {query, connect: async () => ({query, release() {}})};
      const { rows: [r] } = await query(
        "SELECT pg_backend_pid() AS pid,inet_server_port() AS port,current_setting('server_version_num') AS version");
      need(r.version === '180007' && r.port === 5432 && Number.isInteger(r.pid) && r.pid > 0);
      const proof = "SELECT system_identifier::text FROM pg_control_system() WHERE EXISTS (" +
        "SELECT FROM pg_stat_activity WHERE datname=current_database() AND usename='odysseia' " +
        "AND client_addr IS NOT NULL AND application_name='" + nonce + "' AND pid=" + r.pid + ");";
      const answer = execFileSync('/usr/bin/podman', ['--remote=false', ...p.read, '-f', '-'],
        { input: proof, encoding: 'utf8', timeout: 15000, stdio: ['pipe','pipe','ignore'] });
      need(answer.trim() === p.sid);
      const {rows:[state]} = await query("SELECT pg_try_advisory_lock(73101,1) AS locked, " +
        "NOT EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database() " +
        "AND pid<>pg_backend_pid() AND backend_type='client backend') AS alone");
      need(state.locked && state.alone);
      if (p.mode === 'install') {
        const {rows:[before]} = await query("SELECT NOT EXISTS " +
          "(SELECT FROM pg_class WHERE relnamespace='public'::regnamespace) AND NOT EXISTS " +
          "(SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace) AND NOT EXISTS " +
          "(SELECT FROM pg_type WHERE typnamespace='public'::regnamespace) AS blank");
        need(before.blank);
        const applied = await migrate(db);
        need(JSON.stringify(applied) === JSON.stringify(p.files.slice(0,5)));
        await checkSchema(db);
        need(JSON.stringify(await migrateParty(db)) === JSON.stringify(p.files.slice(5)));
      }
      await checkPartySchema(db);
    } finally { client.release(true); }
  } finally { await pool.end(); }
}
main().then(() => process.stdout.write('OK\n')).catch(() => { process.exitCode = 1; });
"""


def node(mode, cid=None, sid=None, key=None):
    payload = {'mode': mode}
    if mode != 'preflight':
        payload.update(sid=sid.decode('ascii'), key=key.decode('ascii'), read=local(cid, APP),
                       files=[name for name, _ in backup.HISTORY])
    result = run(str(NODE), '--no-global-search-paths', '--input-type=module', '-e',
                 MIGRATOR, str(BIN / 'runtime'), data=json.dumps(payload).encode(), timeout=90)
    need(result.stdout == b'OK\n', '发行包或应用连接验证失败')


def credentials(initial):
    values = {}
    for name, size in KEYS.items():
        path = CONFIG / name
        if initial:
            put(path, secrets.token_hex(size).encode())
        value = backup.read(path, 2 * size)
        need(re.fullmatch(rb'[0-9a-f]+', value) and len(value) == 2 * size, '保护配置格式不符')
        values[name] = value
    need(len(set(values.values())) == len(KEYS), '保护配置冲突')
    return values


def database(cid, key, stamp):
    initial = stamp is None
    sid = cluster(cid, not initial)
    check_identity(sid, stamp)
    if initial:
        sql(cid, """CREATE ROLE odysseia NOLOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB
                    NOREPLICATION NOBYPASSRLS;""", write=True)
        password(cid, key)
        sql(cid, """CREATE DATABASE odysseia_production OWNER odysseia TEMPLATE template0;
                   REVOKE CONNECT ON DATABASE odysseia_production FROM PUBLIC;
                   ALTER ROLE odysseia LOGIN;""", write=True)
    check_role(cid, sid)
    node('install' if initial else 'check', cid, sid, key)
    need(cluster(cid, True) == sid, '数据库已切换')
    check_role(cid, sid)
    check_empty(cid, sid)
    return sid


def inventory():
    flags = [os.path.lexists(p) for p in [PREPARING, STAMP, READY, *(CONFIG / k for k in KEYS)]]
    for name in IMAGES:
        flags.extend([exists('container', name), exists('volume', name + '-v1'),
                      exists('secret', SECRETS[name]), os.path.lexists(UNITS / (name + '.service')),
                      not absent(name)])
    initial = first_install(flags)
    if initial:
        need(not any((ROOT / 'backups').iterdir()) and not os.path.lexists(CONFIG / 'backupKey')
             and not os.path.lexists(STATE / 'backup-key-check'), '已有正式备份状态')
    return initial


def attest(resources, images, enabled):
    for name, expected in IMAGES.items():
        need(image_info(expected) == images[name], '本机镜像已切换')
        check_unit(name, resources[name]['cid'], True, enabled)
        inspect(name, resources[name], images[name], True)
    listeners(True)


def registered(name):
    # enable 中断时链接可能已落盘，不能只看先前加载的 UnitFileState。
    value = system('is-enabled', name + '.service', check=False)
    state = (value.returncode, value.stdout.strip())
    need(state in ((0, b'enabled'), (1, b'disabled')), '自启注册状态未知')
    return state == (0, b'enabled')


def rollback_command(command, name):
    try:
        system(command, name + '.service', check=False, timeout=80)
    except (OSError, subprocess.TimeoutExpired):
        # 回执丢失也可能已生效。调用处重新核验归属与实际结果。
        pass


def stop_owned(started, registrations, resources, images):
    for name, cid in reversed(started):
        try:
            # 只处理本次从无到有的服务。停止时允许容器已经退出，仍逐项核对原绑定。
            def owned():
                need(name in IMAGES and resources[name]['cid'] == cid, '本次目标已更换')
                status = inspect(name, resources[name], images[name], None)
                unit = unit_binding(name, cid)
                need(unit['UnitFileState'] in ('disabled', 'enabled'), '自启状态未知')
                return unit, status, registered(name)

            unit, _, enabled = owned()
            if enabled or unit['UnitFileState'] == 'enabled':
                need((name, cid) in registrations, '非本次自启')
            if enabled:
                rollback_command('disable', name)
                owned()
            rollback_command('stop', name)
            unit, status, enabled = owned()
            need(not enabled and unit['UnitFileState'] == 'disabled' and unit['ActiveState'] == 'inactive'
                 and status in ('created', 'configured', 'stopped', 'exited'), '未确认撤回')
        except BaseException:
            print('未确认停止并撤回自启，保留现场，需人工核对', name, file=sys.stderr)


def start(resources, images, keys, started):
    # 所有创建都在独占准备标记之后。每项只新建一次，不接管同名旧件。
    for name in IMAGES:
        resources[name] = create(name, keys)
        inspect(name, resources[name], images[name], False)
        put(UNITS / (name + '.service'), unit_text(name, resources[name]['cid']))
    system('daemon-reload')
    for name in IMAGES:
        check_unit(name, resources[name]['cid'], False, False)
    listeners(False)
    for name in IMAGES:
        cid = resources[name]['cid']
        check_unit(name, cid, False, False)
        inspect(name, resources[name], images[name], False)
        started.append((name, cid))
        system('start', name + '.service')
    wait_started(resources)


def execute():
    global STAGE
    STAGE = 'preflight'
    need(shutil.disk_usage(ROOT).free > 6 * 1024**3, '磁盘余量不足')
    need(int(Path('/proc/meminfo').read_text().split('MemAvailable:')[1].split()[0]) > 3 * 1024**2,
         '内存余量不足')
    need(run('/usr/bin/loginctl', 'show-user', str(UID), '-p', 'Linger', '--value').stdout.strip() == b'yes',
         '未启用驻留')
    need(pod('info', '--format', '{{.Host.Security.Rootless}}') == b'true'
         and pod('info', '--format', '{{.Host.CgroupsVersion}}') == b'v2', '容器隔离不符')
    verify_runtime()
    images = {name: image_info(image) for name, image in IMAGES.items()}
    initial = inventory()
    listeners(not initial)
    run_storage(initial, images)


def run_storage(initial, images):
    global STAGE
    started, registrations, resources = [], (), {}
    try:
        STAGE = 'anchor'
        if initial:
            put(PREPARING, TAG.encode())
        need(backup.read(PREPARING, 64) == TAG.encode(), '安装标记不符')
        stamp = None
        if not initial:
            stamp = backup.system_id().encode()
            check_identity(stamp, stamp)
            record = json.loads(backup.read(READY, 4096))
            resources = record['resources']
            need(record['cluster'] == stamp.decode() and set(resources) == set(IMAGES),
                 '封存记录不符')
        keys = credentials(initial)
        if initial:
            STAGE = 'start'
            start(resources, images, keys, started)
        STAGE = 'identity'
        attest(resources, images, not initial)
        cache_health(keys['redisPassword'])
        STAGE = 'database'
        sid = database(resources[PG]['cid'], keys['postgresPassword'], stamp)
        STAGE = 'health'
        attest(resources, images, not initial)
        cache_health(keys['redisPassword'])
        need(credentials(False) == keys and backup.read(PREPARING, 64) == TAG.encode(), '保护配置发生变化')
        if initial:
            STAGE = 'enable'
            # enable 可能仅建立部分链接后报错，调用前记录已确认未启用的本批目标。
            for name, cid in started:
                check_unit(name, cid, True, False)
                need(not registered(name), '发现已有自启注册')
            registrations = tuple(started)
            system('enable', PG + '.service', RD + '.service')
            attest(resources, images, True)
            need(all(registered(name) for name in IMAGES), '自启注册不完整')
            STAGE = 'seal'
            put(STAMP, sid)
            put(READY, json.dumps({'cluster': sid.decode(), 'resources': resources},
                                  sort_keys=True).encode())
        need(backup.system_id().encode() == sid, '数据库标识持久化失败')
    except BaseException:
        stop_owned(started, registrations, resources, images)
        raise
    print('PRODUCTION_STORAGE_LOOPBACK_READY PG18 SCHEMA_007 REDIS_AUTH_OK NO_GAME_PROCESS')


def interrupted(signum, frame):
    raise InterruptedError()


def main():
    global UID, ENV, backup
    need(sys.platform == 'linux' and sys.version_info >= (3, 12) and sys.flags.isolated
         and sys.flags.dont_write_bytecode and sys.flags.utf8_mode and len(sys.argv) == 1, '入口不符')
    import fcntl
    import pwd
    import resource
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    os.umask(0o077)
    signal.signal(signal.SIGHUP, interrupted)
    signal.signal(signal.SIGTERM, interrupted)
    UID = os.getuid()
    user = pwd.getpwuid(UID)
    need(UID == os.geteuid() != 0 and user.pw_name == 'game-runner' and Path(user.pw_dir) == HOME,
         '需要部署专用账号')
    ENV = environment(HOME, UID)
    for path in (HOME, BASE, ROOT, BIN, UNITS):
        trusted(path, True)
    need(UNITS.stat().st_uid == UID and Path(__file__).absolute() == BIN / 'init-storage.py', '入口路径不符')
    trusted(Path(__file__))
    # 复用同版备份入口的受保护文件、迁移历史和权限核对。导入不执行备份。
    script = BIN / 'backup.py'
    trusted(script)
    spec = importlib.util.spec_from_file_location('production_backup', script)
    backup = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(backup)
    backup.UID, backup.ROOT = UID, ROOT
    need((backup.SOURCE, backup.DB, backup.ROLE, backup.IMAGE, backup.LABEL, backup.VOLUME) ==
         (PG, APP, 'odysseia', POSTGRES, TAG, PG + '-v1'), '备份契约不符')
    # 与 backup.py 用同一个目录锁，目录自身必须由部署者先准备。
    backups = ROOT / 'backups'
    private_dir(backups)
    fd = os.open(backups, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        for path in (STATE, CONFIG):
            private_dir(path)
        execute()
    finally:
        os.close(fd)


if __name__ == '__main__':
    try:
        main()
    except BaseException as error:
        reason = str(error) if isinstance(error, Refused) else '核对失败'
        print('FAILED_PRODUCTION_STORAGE', STAGE, reason, file=sys.stderr)
        sys.exit(1)
