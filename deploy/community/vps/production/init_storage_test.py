"""仅合成回执。禁用进程与网络，不访问真实账号、服务、凭据或数据库。"""
from contextlib import redirect_stdout, redirect_stderr
from hashlib import sha256
import importlib.util
import io
import json
from types import SimpleNamespace
from pathlib import Path
import secrets
import sys
import unittest
from unittest.mock import Mock, patch

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('storage', HERE / 'init-storage.py')
s = importlib.util.module_from_spec(spec)
with patch.dict(sys.modules, {'fcntl': Mock()}):
    spec.loader.exec_module(s)
CID, IID = '1' * 64, '2' * 64


class Offline(unittest.TestCase):
    def setUp(self):
        for name in ('subprocess.run', 'subprocess.Popen', 'socket.create_connection'):
            self.enterContext(patch(name, side_effect=AssertionError('禁止实跑')))

    def test_no_inherited_environment_or_remote_pod(self):
        clean = {'PATH': '/usr/bin:/bin'}
        with patch.object(s, 'ENV', clean, create=True), patch('subprocess.run') as run:
            run.return_value.returncode = 0
            s.pod('info')
        self.assertEqual(list(run.call_args.args[0]), ['/usr/bin/podman', '--remote=false', 'info'])
        self.assertEqual(run.call_args.kwargs.get('env'), clean)

    def test_systemd_has_an_explicit_clean_environment(self):
        clean = {'PATH': '/usr/bin:/bin'}
        with patch.object(s, 'ENV', clean, create=True), patch('subprocess.run') as run:
            run.return_value.returncode = 0
            s.run('/usr/bin/systemctl', '--user', 'show')
        self.assertEqual(run.call_args.kwargs.get('env'), clean)

    def test_install_requires_complete_set_or_nothing(self):
        self.assertTrue(s.first_install([False] * 6))
        self.assertFalse(s.first_install([True] * 6))
        for i in range(6):
            for bit in (True, False):
                found = [bit] * 6
                found[i] = not bit
                with self.assertRaises(RuntimeError):
                    s.first_install(found)

    def test_unit_pins_container_and_clean_environment(self):
        with patch.object(s, 'ENV', s.environment('/home/game-runner', 1001), create=True):
            unit = s.unit_text(s.PG, CID).decode('ascii')
        self.assertEqual(unit.count('/usr/bin/env -i '), 2)
        self.assertEqual(unit.count('/usr/bin/podman --remote=false '), 2)
        self.assertIn('start --attach ' + CID, unit)
        self.assertIn('stop --time 45 ' + CID, unit)
        self.assertNotIn('3061', unit)

    def test_volume_requires_local_no_options_exact_label(self):
        v = [s.PG + '-v1', 'local', {}, {s.LABEL: s.TAG}, 'created']
        self.assertEqual(s.check_volume(s.PG, v), 'created')
        for field, value in [(0, 'other'), (1, 'other'), (2, {'device': 'path'}),
                             (3, {}), (3, {s.LABEL: s.TAG, 'other': 'x'}), (4, '')]:
            with self.assertRaises(RuntimeError):
                s.check_volume(s.PG, v[:field] + [value] + v[field+1:])

    def test_stopped_wrong_image_extra_mount_or_port_rejected(self):
        ports = {'5432/tcp': [{'HostIp': '127.0.0.1', 'HostPort': '55581'}]}
        vol = ['volume', s.PG + '-v1', '/var/lib/postgresql', True]
        good = [CID, s.PG, IID, 'running', 'none', 'slirp4netns', {s.LABEL: s.TAG},
                ports, [vol, None], {}, 0]
        s.check_container(s.PG, CID, (IID, {}), good, running=True)
        for i, value in [(0, IID), (1, 'foreign'), (2, CID), (3, 'stopped'), (3, 'exited'),
                         (4, 'journald'), (5, 'host'), (6, {}), (7, {}),
                         (7, {**ports, '6379/tcp': []}),
                         (7, {'5432/tcp': [{'HostIp': '0.0.0.0', 'HostPort': '55581'}]}),
                         (8, [vol, ['bind', '', '/other', True], None]),
                         (8, [['volume', vol[1], '/other', True], None]),
                         (9, {'/data': 'rw'}), (10, 1)]:
            with self.subTest(field=i), self.assertRaises(RuntimeError):
                s.check_container(s.PG, CID, (IID, {}), good[:i] + [value] + good[i+1:], running=True)

    def test_system_id_pinned_and_well_formed(self):
        s.check_identity(b'333', b'333')
        for v in [b'', b'0', b'01', b'333\n', str(2**64).encode()]:
            with self.assertRaises(RuntimeError):
                s.check_identity(v, None)
        with self.assertRaises(RuntimeError):
            s.check_identity(b'333', b'444')

    def test_secret_only_on_stdin(self):
        value = secrets.token_hex(24).encode()
        with patch.object(s, 'pod', return_value=b'') as pod:
            s.password(CID, value)
        self.assertNotIn(value.decode(), str(pod.call_args.args))
        self.assertTrue(pod.call_args.kwargs['data'] == (value + b'\n') * 2)
        self.assertIn(CID, pod.call_args.args)

    def test_image_id_and_digest_must_both_match(self):
        with patch.object(s, 'pod') as command:
            for image, actual in s.IMAGE_IDS.items():
                digest = image.split('@')[1]
                command.return_value = json.dumps(['sha256:' + actual, digest, {}])
                self.assertEqual(s.image_info(image), (actual, {}))
                for bad in [[IID, digest, {}], [actual, IID, None], [actual, digest, {'x': 'other'}]]:
                    command.return_value = json.dumps(bad)
                    with self.assertRaises(RuntimeError):
                        s.image_info(image)

    def test_uninstalled_unit_with_no_overrides(self):
        fields = dict(Id=s.PG + '.service', LoadState='not-found', ActiveState='inactive',
                      FragmentPath='', DropInPaths='', UnitFileState='', NeedDaemonReload='no')
        with patch.object(s, 'system') as ctl:
            ctl.return_value.stdout = ''.join(f'{k}={v}\n' for k,v in fields.items()).encode()
            ctl.return_value.returncode = 0
            self.assertTrue(s.absent(s.PG))
            ctl.return_value.returncode = 1
            with self.assertRaises(RuntimeError):
                s.absent(s.PG)

    def test_redis_only_one_secret_and_one_readonly_tmpfs(self):
        ports = {'6379/tcp': [{'HostIp': '127.0.0.1', 'HostPort': '56581'}]}
        good = [CID, s.RD, IID, 'created', 'none', 'slirp4netns', {s.LABEL: s.TAG},
                ports, [['volume', s.RD + '-v1', '/data', True], None],
                {s.MODULES: 'ro,rprivate,nosuid,nodev,tmpcopyup'}, 0]
        s.check_container(s.RD, CID, (IID, {}), good, running=False)
        for bad in [{}, {s.MODULES: 'rw'}, {**good[9], '/other': 'ro'}]:
            with self.assertRaises(RuntimeError):
                s.check_container(s.RD, CID, (IID, {}), good[:9] + [bad, 0], running=False)

    def test_no_adoption_of_orphaned_units_stamps_or_secrets(self):
        with (patch.object(s.os.path, 'lexists', return_value=False) as file,
              patch.object(s, 'exists', return_value=False) as exists,
              patch.object(s, 'absent', return_value=True) as absent):
            for item in [s.PREPARING, s.READY, s.STAMP, s.CONFIG / 'redisPassword',
                         s.UNITS / (s.PG + '.service')]:
                for present in (True, False):
                    file.side_effect = lambda p: (p == item) == present
                    exists.return_value, absent.return_value = not present, present
                    with self.assertRaises(RuntimeError):
                        s.inventory()
            file.side_effect = None
            for present in (True, False):
                file.return_value, absent.return_value = not present, present
                for target in ('volume', 'container', 'secret'):
                    exists.side_effect = lambda kind, name: (kind == target) == present
                    with self.assertRaises(RuntimeError):
                        s.inventory()
            file.return_value = False
            exists.side_effect = None
            exists.return_value, absent.return_value = False, False
            with self.assertRaises(RuntimeError):
                s.inventory()

    def test_ports_require_two_exact_local_listeners_and_no_3061(self):
        def reply(*endpoints):
            return SimpleNamespace(stdout=b''.join(
                b'LISTEN 0 128 ' + v + b' 0.0.0.0:*\n' for v in endpoints))
        with patch.object(s, 'run') as run:
            run.return_value = reply()
            s.listeners(False)
            good = (b'127.0.0.1:55581', b'127.0.0.1:56581')
            run.return_value = reply(*good)
            s.listeners(True)
            for args in [good[:1], (*good, b'127.0.0.1:3061'), (good[0], b'0.0.0.0:56581')]:
                run.return_value = reply(*args)
                with self.assertRaises(RuntimeError):
                    s.listeners(True)

    def test_systemd_real_fragment_no_overrides(self):
        unit = s.PG + '.service'
        fields = dict(Id=unit, FragmentPath=str(s.UNITS / unit), LoadState='loaded',
                      ActiveState='active', UnitFileState='enabled', NeedDaemonReload='no', DropInPaths='')
        with (patch.object(s, 'system') as ctl, patch.object(s, 'backup', create=True) as backup,
              patch.object(s, 'ENV', s.environment(s.HOME, 1001), create=True)):
            ctl.return_value.returncode = 0
            backup.read.return_value = s.unit_text(s.PG, CID)
            for change in [{}, {'FragmentPath': '/other'}, {'Id': 'other'}, {'DropInPaths': '/override'},
                           {'NeedDaemonReload': 'yes'}, {'ActiveState': 'inactive'}, {'UnitFileState': 'masked'}]:
                ctl.return_value.stdout = ''.join(f'{k}={v}\n' for k,v in (fields | change).items()).encode()
                if change:
                    with self.assertRaises(RuntimeError):
                        s.check_unit(s.PG, CID, True, True)
                else:
                    s.check_unit(s.PG, CID, True, True)

    def test_cache_first_anonymous_denial_then_auth_and_no_data(self):
        ok = b'-NOAUTH Authentication required.\r\n+OK\r\n+PONG\r\n:0\r\n$12\r\n# Keyspace\r\n\r\n'
        with patch.object(s.socket, 'create_connection') as connect:
            client = connect.return_value.__enter__.return_value
            for data in (ok, b'+PONG\r\n', ok.replace(b':0', b':1'), ok.replace(b'# Keyspace', b'db1:keys=1')):
                client.makefile.return_value = io.BytesIO(data)
                key = secrets.token_hex(24).encode()
                if data == ok:
                    s.cache_health(key)
                    connect.assert_called_once_with(('127.0.0.1', 56581), timeout=4)
                else:
                    with self.assertRaises(RuntimeError):
                        s.cache_health(key)

    def test_installed_never_writes_or_recreates_missing_cluster(self):
        with (patch.object(s, 'cluster', return_value=b'333') as cluster, patch.object(s, 'node') as node,
              patch.object(s,'check_role'), patch.object(s, 'check_empty'),
              patch.object(s, 'sql', side_effect=AssertionError('不得执行写路径')),
              patch.object(s, 'password', side_effect=AssertionError('不得更改凭据'))):
            key = secrets.token_hex(24).encode()
            self.assertEqual(s.database(CID, key, b'333'), b'333')
            self.assertEqual(node.call_args.args[0], 'check')
            for bad in [b'111', b'444', b'']:
                cluster.return_value = bad
                with self.assertRaises(RuntimeError):
                    s.database(CID, key, b'333')
            self.assertEqual(node.call_count, 1)

    def test_node_passes_secret_only_through_stdin_and_only_app_migrates(self):
        with (patch.object(s, 'run', return_value=SimpleNamespace(stdout=b'OK\n')) as run,
              patch.object(s, 'backup', create=True) as backup):
            backup.HISTORY = [('x', 'y')] * 6
            key = secrets.token_hex(24).encode()
            s.node('install', CID, b'333', key)
            self.assertNotIn(key.decode(), str(run.call_args.args))
            inp = json.loads(run.call_args.kwargs['data'])
            self.assertTrue(inp['key'] == key.decode())
            self.assertIn(CID, inp['read'])
            self.assertIn('default_transaction_read_only=on', ' '.join(inp['read']))
            js = s.MIGRATOR
            steps = ['answer.trim() === p.sid', 'await migrate(db)', 'await checkSchema(db)',
                     "await migrateParty(db)", "await checkPartySchema(db)"]
            self.assertEqual([js.index(k) for k in steps], sorted(js.index(k) for k in steps))
            self.assertEqual(js.count('await checkSchema('), 1)

    def test_fresh_rejects_foreign_or_nonempty_before_role_change(self):
        with (patch.object(s, 'cluster') as cluster, patch.object(s, 'sql') as sql,
              patch.object(s, 'password') as password):
            for value in [b'01', b'333\n', b'']:
                cluster.return_value = value
                with self.assertRaises(RuntimeError):
                    s.database(CID, b'', None)
            sql.assert_not_called()
            password.assert_not_called()

    def test_runtime_digest_contract_against_workspace(self):
        # 仅核对本地受版本管理的结构与构建件，测试不生成 dist。
        root = HERE.parents[3] / 'packages/database'
        spec = importlib.util.spec_from_file_location('contract', HERE / 'backup.py')
        contract = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(contract)
        self.assertEqual((contract.IMAGE, contract.LABEL, contract.SOURCE, contract.DB),
                         (s.POSTGRES, s.TAG, s.PG, s.APP))
        self.assertEqual([f[:3] for f, _ in contract.HISTORY], ['001','002','003','004','005','007'])
        for f, digest in contract.HISTORY:
            path = root / ('party' if f.startswith('007') else 'migrations') / f
            self.assertEqual(sha256(path.read_bytes().replace(b'\r\n', b'\n')).hexdigest(), digest)
        manifest = dict(head='a'*40, tree='b'*40, catalog='six', schema='007',
                        files={'packages/database/'+key: 'c'*64 for key in s.DATABASE})
        def check(data, pin=None):
            raw = json.dumps(data).encode()
            return s.verify_manifest(raw, sha256(raw).hexdigest() if pin is None else pin)
        self.assertEqual(set(check(manifest)), set(s.DATABASE))
        for changes in [dict(schema='005'), dict(catalog='four'), dict(head=''),
                        dict(files={}), dict(files={'packages/database/dist/party.js':'0'})]:
            with self.assertRaises(RuntimeError):
                check({**manifest, **changes})
        with self.assertRaises(RuntimeError):
            check(manifest, 'd'*64)


class Lifecycle(unittest.TestCase):
    def setUp(self):
        for command in ('subprocess.run', 'subprocess.Popen', 'socket.create_connection'):
            self.enterContext(patch(command, side_effect=AssertionError('禁止实跑')))
        self.calls, self.files = [], {}
        self.ids = {s.PG: '1' * 64, s.RD: '2' * 64}
        self.fail_at, self.replaced = None, None
        self.active, self.enabled, self.override = set(), set(), {}
        self.changed_cid = self.swap_after_disable = self.disable_failed = self.stuck = None
        self.show_stale = self.before_enable = self.lost_reply = self.edited = None
        self.images = {name: (s.IMAGE_IDS[ref], {}) for name, ref in s.IMAGES.items()}
        def event(label):
            self.calls.append(label)
            if self.fail_at == label:
                if self.before_enable:
                    self.enabled.add(self.before_enable)
                if self.edited:
                    self.files[s.UNITS / (self.edited + '.service')] += b'changed'
                raise RuntimeError('合成中断')
        def put(path, data):
            self.assertNotIn(path, self.files)
            self.files[path] = data
            event('write:' + path.name)
        def create(name, keys):
            self.assertIn(s.PREPARING, self.files)
            event('create:' + name)
            return {'cid': self.ids[name], 'volume': 'created', 'secret': 'opaque'}
        def system(cmd, *args, **kwargs):
            self.assertIn(cmd, ('start', 'stop', 'daemon-reload', 'enable', 'disable', 'show', 'is-enabled'))
            if cmd == 'daemon-reload':
                return event(cmd)
            if cmd == 'enable':
                self.assertEqual(args, (s.PG + '.service', s.RD + '.service'))
                self.enabled.add(s.PG)
                if self.fail_at != 'enable':
                    self.enabled.add(s.RD)
                return event(cmd)
            unit = args[-1]
            name = unit.removesuffix('.service')
            self.assertIn(name, s.IMAGES)
            if cmd == 'is-enabled':
                enabled = name in self.enabled
                return SimpleNamespace(returncode=0 if enabled else 1,
                                       stdout=b'enabled\n' if enabled else b'disabled\n')
            if cmd == 'show':
                path = s.UNITS / unit
                if name == self.replaced and self.fail_at in self.calls:
                    path = path.parent / 'other'
                values = dict(Id=unit, LoadState='loaded', FragmentPath=str(path),
                              DropInPaths='', NeedDaemonReload='no',
                              ActiveState='active' if name in self.active else 'inactive',
                              UnitFileState='enabled' if name in self.enabled else 'disabled')
                if name == s.RD and self.fail_at in self.calls:
                    values.update(self.override)
                if name == self.show_stale and self.fail_at in self.calls:
                    values['UnitFileState'] = 'disabled'
                raw = '\n'.join(f'{k}={v}' for k, v in values.items()).encode()
                return SimpleNamespace(returncode=0, stdout=raw)
            self.assertEqual(args, (unit,))
            if cmd == 'start':
                self.active.add(name)
            elif cmd == 'stop':
                self.active.discard(name)
            elif cmd == 'disable':
                self.assertIn(name, self.enabled)
                if name != self.disable_failed:
                    self.enabled.remove(name)
                if name == self.swap_after_disable:
                    self.replaced = name
            event(cmd + ':' + unit)
            if cmd == self.lost_reply:
                raise TimeoutError('回执中断')
        def pod(*args):
            if args[0] == 'port':
                name = next(k for k, cid in self.ids.items() if cid == args[1])
                host, target = s.PORTS[name]
                return f'{target}/tcp -> 127.0.0.1:{host}'.encode()
            self.assertEqual(args[:4], ('container', 'inspect', '--format', s.CONTAINER))
            name = args[-1]
            cid = self.ids[name]
            if name == self.changed_cid and self.fail_at in self.calls:
                cid = 'f' * 64
            host, target = s.PORTS[name]
            status = 'running' if name in self.active else 'configured'
            if 'stop:' + name + '.service' in self.calls:
                status = 'running' if name == self.stuck else 'exited'
            ports = {f'{target}/tcp': [{'HostIp': '127.0.0.1', 'HostPort': str(host)}]}
            mounts = [['volume', name + '-v1', s.MOUNTS[name], True], None]
            tmpfs = {} if name == s.PG else {s.MODULES: 'ro,rprivate,nosuid,nodev,tmpcopyup'}
            return json.dumps([cid, name, s.IMAGE_IDS[s.IMAGES[name]], status, 'none',
                               'slirp4netns', {s.LABEL: s.TAG}, ports, mounts, tmpfs, 0]).encode()
        def database(cid, key, stamp):
            self.assertEqual(cid, self.ids[s.PG])
            event('install' if stamp is None else 'verify')
            return b'333'
        self.enterContext(patch.object(s, 'ENV', s.environment(s.HOME, 1001), create=True))
        b = self.enterContext(patch.object(s, 'backup', create=True))
        b.create.side_effect = put
        b.read.side_effect = lambda path, cap: self.files[path]
        b.system_id.side_effect = lambda: self.files[s.STAMP].decode()
        for func, fake in {
            'create': create, 'system': system, 'pod': pod, 'database': database,
            'wait_started': lambda *_: event('started'), 'cache_health': lambda *_: event('redis'),
            'listeners': lambda *_: event('listeners'), 'volume': lambda name: 'created',
            'secret_id': lambda name: 'opaque', 'image_info': lambda img: (s.IMAGE_IDS[img], {}),
        }.items():
            self.enterContext(patch.object(s, func, side_effect=fake))

    def prepare(self, initial=True):
        s.run_storage(initial, self.images)

    def test_success_first_health_then_enable_and_second_read_only(self):
        with redirect_stdout(io.StringIO()):
            self.prepare()
            self.assertEqual(self.calls[0], 'write:' + s.PREPARING.name)
            self.assertLess(self.calls.index('started'), self.calls.index('install'))
            self.assertLess(self.calls.index('install'), self.calls.index('enable'))
            self.assertEqual(self.calls[:self.calls.index('enable')].count('redis'), 2)
            self.assertTrue(self.files[s.STAMP] == b'333')
            self.assertEqual(self.calls[-1], 'write:' + s.READY.name)
            self.calls.clear()
            self.prepare(False)
        self.assertIn('verify', self.calls)
        self.assertFalse(any(x.startswith(('start', 'stop', 'write', 'create', 'enable', 'disable')) for x in self.calls))

    def test_redis_start_or_schema_failure_only_stops_this_attempt(self):
        self.fail_at = 'start:' + s.RD + '.service'
        with self.assertRaises(RuntimeError):
            self.prepare()
        self.assertEqual(self.calls[-2:], ['stop:' + n + '.service' for n in (s.RD, s.PG)])
        self.assertNotIn('enable', self.calls)
        self.assertNotIn(s.STAMP, self.files)
        self.assertIn(s.PREPARING, self.files)

    def test_partial_creation_does_not_stop_anything(self):
        self.fail_at = 'create:' + s.RD
        with self.assertRaises(RuntimeError):
            self.prepare()
        self.assertFalse(any(k.startswith(('start', 'stop', 'enable')) for k in self.calls))

    def test_registration_replacement_never_stopped(self):
        self.fail_at, self.replaced = 'install', s.RD
        with redirect_stderr(io.StringIO()), self.assertRaises(RuntimeError):
            self.prepare()
        self.assertNotIn('enable', self.calls)
        self.assertEqual([k for k in self.calls if k.startswith('stop')], ['stop:' + s.PG + '.service'])

    def failed_registration(self, stage, registered):
        self.fail_at = stage
        with redirect_stderr(io.StringIO()) as warning, self.assertRaises(RuntimeError):
            self.prepare()
        self.assertEqual(warning.getvalue(), '')
        self.assertEqual(self.enabled, set())
        self.assertEqual(self.active, set())
        self.assertEqual([k for k in self.calls if k.startswith('disable:')],
                         ['disable:' + n + '.service' for n in registered])
        self.assertIn(s.PREPARING, self.files)
        self.assertTrue(all(s.UNITS / (n + '.service') in self.files for n in s.IMAGES))

    def test_partial_enable_retracts_only_registered_unit(self):
        self.failed_registration('enable', [s.PG])

    def test_stamp_failure_retracts_both(self):
        self.failed_registration('write:' + s.STAMP.name, [s.RD, s.PG])

    def test_ready_failure_retracts_both(self):
        self.failed_registration('write:' + s.READY.name, [s.RD, s.PG])

    def expect_untouched_replacement(self):
        self.fail_at = 'write:' + s.STAMP.name
        with redirect_stderr(io.StringIO()) as warning, self.assertRaises(RuntimeError):
            self.prepare()
        self.assertIn(s.RD, warning.getvalue())
        self.assertEqual(self.enabled, {s.RD})
        self.assertEqual(self.active, {s.RD})
        self.assertFalse(any(k.endswith(':' + s.RD + '.service') and k.startswith(('disable:', 'stop:'))
                             for k in self.calls))

    def test_different_cid_after_enable_untouched(self):
        self.changed_cid = s.RD
        self.expect_untouched_replacement()

    def test_dropin_after_enable_untouched(self):
        self.override = {'DropInPaths': '/other.conf'}
        self.expect_untouched_replacement()

    def test_changed_fragment_after_enable_untouched(self):
        self.replaced = s.RD
        self.expect_untouched_replacement()

    def test_recheck_after_disable_before_stop(self):
        self.fail_at, self.swap_after_disable = 'write:' + s.READY.name, s.RD
        with redirect_stderr(io.StringIO()) as warning, self.assertRaises(RuntimeError):
            self.prepare()
        self.assertIn(s.RD, warning.getvalue())
        self.assertEqual(self.enabled, set())
        self.assertEqual(self.active, {s.RD})

    def test_disable_unconfirmed_still_stops_owned_and_warns(self):
        self.fail_at, self.disable_failed = 'write:' + s.STAMP.name, s.RD
        with redirect_stderr(io.StringIO()) as warning, self.assertRaises(RuntimeError):
            self.prepare()
        self.assertIn(s.RD, warning.getvalue())
        self.assertEqual(self.active, set())
        self.assertEqual(self.enabled, {s.RD})

    def test_container_still_running_after_stop_warns(self):
        self.fail_at, self.stuck = 'write:' + s.READY.name, s.PG
        with redirect_stderr(io.StringIO()) as warning, self.assertRaises(RuntimeError):
            self.prepare()
        self.assertIn(s.PG, warning.getvalue())
        self.assertEqual(self.enabled, set())
        self.assertEqual(self.active, set())

    def test_unrelated_enable_before_our_attempt_untouched(self):
        self.fail_at, self.before_enable = 'install', s.RD
        with redirect_stderr(io.StringIO()) as warning, self.assertRaises(RuntimeError):
            self.prepare()
        self.assertIn(s.RD, warning.getvalue())
        self.assertEqual(self.enabled, {s.RD})
        self.assertEqual(self.active, {s.RD})
        self.assertFalse(any(k.startswith(('enable', 'disable')) for k in self.calls))

    def test_modified_unit_text_after_enable_untouched(self):
        self.edited = s.RD
        self.expect_untouched_replacement()

    def test_partial_enable_before_daemon_refresh(self):
        self.show_stale = s.PG
        self.failed_registration('enable', [s.PG])

    def test_disable_timeout_after_effect_rechecked(self):
        self.lost_reply = 'disable'
        self.failed_registration('write:' + s.STAMP.name, [s.RD, s.PG])

    def test_stop_timeout_after_effect_rechecked(self):
        self.lost_reply = 'stop'
        self.failed_registration('write:' + s.STAMP.name, [s.RD, s.PG])

    def test_recheck_error_cannot_control_existing_units(self):
        with redirect_stdout(io.StringIO()):
            self.prepare()
        self.calls.clear()
        self.fail_at = 'verify'
        with self.assertRaises(RuntimeError):
            self.prepare(False)
        self.assertFalse(any(k.startswith(('start', 'stop', 'write', 'create', 'enable', 'disable')) for k in self.calls))


if __name__ == '__main__':
    unittest.main()
