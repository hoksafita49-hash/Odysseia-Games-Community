"""正式六款装配验收。只写临时合成件，不读取真实构建包、运行配置或外部依赖。"""
import ast
from hashlib import sha256
import importlib.util
import io
import json
import os
from pathlib import Path
import posixpath
import tarfile
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location('release', HERE/'release.py')
r = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(r)
HEAD, TREE = 'a' * 40, 'b' * 40
ENTRIES = dict(server='apps/server/production-linux.mjs', bot='apps/bot/friend-linux.mjs',
               policy='apps/bot/dist/config/authorization.js')
ROOTS = ('apps/server', 'apps/bot', 'packages/core', 'packages/database', 'packages/auth',
         'packages/game-sdk', 'games/xiangqi', 'games/doudizhu', 'games/mahjong',
         'games/bluff-deck', 'games/bomb-party')


def pin(items):
    raw = json.dumps(sorted(items), separators=(',', ':')).encode()
    return sha256(raw).hexdigest()


def put(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


class Release(unittest.TestCase):
    def setUp(self):
        self.base = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.root = self.base/HEAD
        self.root.mkdir()
        self.source = self.base/('verify-src-'+HEAD[:12]+'.tar.gz')

    def test_production_contract_matches_backup(self):
        # 只读取备份工具的常量，不导入或启动该工具。
        tree = ast.parse((HERE/'backup.py').read_text(encoding='utf8'))
        history = next(ast.literal_eval(s.value) for s in tree.body if isinstance(s, ast.Assign)
                       and getattr(s.targets[0], 'id', None) == 'HISTORY')
        self.assertEqual([name[:3] for name, _ in history], ['001', '002', '003', '004', '005', '007'])
        self.assertEqual(pin(('packages/database/' + ('party/' if name.startswith('007') else
                             'migrations/') + name, h) for name, h in history), r.SCHEMA)
        self.assertCountEqual(r.ROOTS, ROOTS)
        self.assertEqual(r.ENTRIES, ENTRIES)

    def archive(self, data):
        with tarfile.open(self.source, 'w:gz', format=tarfile.PAX_FORMAT,
                          pax_headers={'comment': HEAD}) as tar:
            for name, body in data.items():
                entry = tarfile.TarInfo(name)
                entry.size = len(body)
                tar.addfile(entry, io.BytesIO(body))
        return sha256(self.source.read_bytes()).hexdigest()

    def test_source_must_match_hash_commit_lock_and_relative_paths(self):
        data = {'pnpm-lock.yaml': b'fixture'}
        digest = self.archive(data)
        with self.assertRaisesRegex(ValueError, '归档不符'):
            r.source_list(self.source, HEAD, '0'*64)
        with self.assertRaisesRegex(ValueError, '提交'):
            r.source_list(self.source, TREE, digest)
        with self.assertRaisesRegex(ValueError, '锁文件'):
            r.source_list(self.source, HEAD, digest)
        with self.assertRaisesRegex(ValueError, '条目'):
            r.source_list(self.source, HEAD, self.archive({**data, '../outside': b'ignored'}))

    def synthetic_work(self):
        data = {p+'/package.json': json.dumps({'name': p}).encode() for p in ROOTS}
        data['pnpm-lock.yaml'] = b'synthetic'
        for filename in [ENTRIES['server'], ENTRIES['bot'], 'apps/bot/linux-runtime.mjs',
                         'apps/bot/assets/panel-banner.png', 'LICENSE', 'docs/licenses/server.txt',
                         *('apps/server/four/'+name+'.mjs' for name in r.MODULES)]:
            data[filename] = b'fixture'
        for module in ['apps/server/six', 'apps/server/seven', 'apps/bot/private-policy', 'apps/bot/config/authorization',
                       'packages/database/index', 'packages/database/web', 'packages/database/party',
                       'games/bluff-deck/fog-harbor', 'games/bomb-party/round']:
            first, second, name = module.split('/', 2)
            data[f'{first}/{second}/src/{name}.ts'] = b'fixture'
            put(self.root/f'{first}/{second}/dist/{name}.js', b'export {};')
        for extra in ['apps/server/src/main.ts', 'apps/bot/src/preview.ts',
                      'packages/database/src/cli.ts', 'apps/server/src/internal.d.ts',
                      'apps/server/four/fenghuo-port.mjs', 'games/fenghuo-sanguo/src/index.ts',
                      'packages/database/migrations/006_wallet.sql', 'apps/web/src/preview.ts']:
            data[extra] = b'not a runtime module'
        schema = {f'packages/database/{scope}/00{n}_sample.sql': str(n).encode()
                  for n, scope in [(i, 'migrations') for i in range(1, 6)] + [(7, 'party')]}
        data.update(schema)
        for name, body in data.items():
            put(self.root/name, body)
        put(self.root/'apps/server/dist/unused.js', b'untracked')
        self.enterContext(patch.object(r, 'SCHEMA', pin((p, r.digest(b)) for p, b in schema.items())))
        self.enterContext(patch.object(r, 'LOCK', r.digest(data['pnpm-lock.yaml'])))
        self.enterContext(patch.object(r, 'dependencies', return_value=(
            {}, {'apps/server/node_modules/@fixture/core': 'packages/core'})))
        # Windows 没有 POSIX 所有者及目录权限位。只对合成根目录模拟私有模式。
        if os.name == 'nt':
            stat = Path.stat
            self.enterContext(patch.object(r.os, 'getuid', return_value=123, create=True))
            self.enterContext(patch.object(Path, 'stat', lambda p, **kw:
                SimpleNamespace(st_uid=123, st_mode=0o40700) if p == self.base else stat(p, **kw)))
        return data, schema

    def test_repeatable_007_bundle_and_sealed_output(self):
        data, schema = self.synthetic_work()
        args = (self.base, HEAD, TREE, self.archive(data))
        with patch.object(r.os, 'getuid', return_value=self.base.stat().st_uid+1):
            with self.assertRaisesRegex(ValueError, '独占构建目录'):
                r.pack(*args)
        receipt = r.pack(*args)
        self.assertEqual(receipt, r.pack(*args))
        dest = self.base/('production-'+HEAD[:12]+'.tar.gz')
        before = dest.read_bytes()
        self.assertEqual(sha256(before).hexdigest(), receipt['sha256'])
        with tarfile.open(fileobj=io.BytesIO(before), mode='r:gz') as tar:
            raw = tar.extractfile('manifest.json').read()
            self.assertEqual(sha256(raw).hexdigest(), receipt['manifest'])
            m = json.loads(raw)
            self.assertEqual((m['catalog'], m['schema'], m['entries']), ('six', '007', ENTRIES))
            self.assertEqual((m['head'], m['tree'], m['inputs']), args[1:])
            self.assertEqual({p for p in m['files'] if p.endswith('.sql')}, set(schema))
            self.assertTrue(set(ENTRIES.values()) <= m['files'].keys())
            self.assertFalse(any('/src/' in p or p.endswith(('/main.js', '/preview.js', '/cli.js',
                                                             '/unused.js')) for p in m['files']))
            self.assertNotIn('apps/server/dist/seven.js', m['files'])
            self.assertNotIn('apps/server/four/fenghuo-port.mjs', m['files'])
            self.assertFalse(any(p.startswith('games/fenghuo-sanguo/') for p in m['files']))
            self.assertEqual(set(tar.getnames()), m['files'].keys() | m['links'].keys() | {'manifest.json'})
            for path, target in m['links'].items():
                link = tar.getmember(path)
                self.assertTrue(link.issym())
                self.assertEqual(posixpath.normpath(posixpath.join(posixpath.dirname(path),
                                                                    link.linkname)), target)
            for name, h in m['files'].items():
                self.assertEqual(sha256(tar.extractfile(name).read()).hexdigest(), h)
            # 输入迭代顺序不能改变归档、清单或时间戳。
            files = {n: tar.extractfile(n).read() for n in reversed(m.pop('files'))}
            archive, manifest = r.bundle(files, m.pop('links'), m)
            self.assertEqual((archive, manifest), (before, receipt['manifest']))
        put(self.root/'apps/server/dist/six.js', b'changed')
        with self.assertRaisesRegex(ValueError, '不可复现'):
            r.pack(*args)
        self.assertEqual(dest.read_bytes(), before)

    def test_schema_drift_input_drift_and_missing_production_module(self):
        data, schema = self.synthetic_work()
        source = {name: r.digest(body) for name, body in data.items()}
        with self.assertRaisesRegex(ValueError, '迁移历史'):
            r.collect(self.root, {p: h for p, h in source.items() if p != next(iter(schema))})
        with self.assertRaisesRegex(ValueError, '构建输入'):
            r.collect(self.root, {**source, ENTRIES['server']: '0'*64})
        with self.assertRaisesRegex(ValueError, '运行组件'):
            r.collect(self.root, {p: h for p, h in source.items()
                                  if p != 'apps/bot/src/config/authorization.ts'})

    def test_dependency_scope_and_runtime_file_selection(self):
        # 只造最小元数据。虚拟映射 pnpm 联接，保留真实目录遍历和文件筛选。
        store = self.root/'node_modules/.pnpm'
        home = self.root/'apps/server/node_modules'
        names = ['@fixture/a'] + [f'p{i}' for i in range(84)]
        deps = dict.fromkeys(names, '1.0.0')
        packages = {'apps/server': {'name': '@fixture/server',
                    'dependencies': {**deps, '@fixture/core': 'workspace:*'},
                    'devDependencies': {'skip': '1.0.0'}},
                    'packages/core': {'name': '@fixture/core'}}
        paths = {home/'@fixture/core': self.root/'packages/core'}
        versions, originals = [], []
        for key in names:
            version = key+'@1.0.0'
            paths[home/key] = src = store/version/'node_modules'/key
            mod = dict(name=key, version=deps[key])
            if key == names[0]:
                mod['peerDependencies'] = dict.fromkeys(r.OPTIONAL, '*')
                mod['peerDependenciesMeta'] = dict.fromkeys(r.OPTIONAL, {'optional': True})
            content = {'package.json': json.dumps(mod).encode()}
            if key == names[0]:
                for part in ('index.js', 'lib/part.cjs', 'lib/t.mjs', 'LICENSE', 'NOTICE.md'):
                    content[part] = b'included'
                for part in ('tests/index.js', '.env', 'src.ts', 'examples/t.js', 'index.js.map'):
                    put(src/part, b'excluded')
            for part, body in content.items():
                put(src/part, body)
                originals.append((version+'/'+part, r.digest(body)))
            versions.append(('apps/server/node_modules/'+key, version))
        resolve = Path.resolve
        self.enterContext(patch.object(Path, 'resolve', lambda p, **kw: paths[p] if p in paths
                                       else resolve(p, **kw)))
        self.enterContext(patch.object(os.path, 'lexists', side_effect=lambda p: p in paths))
        self.enterContext(patch.object(r, 'EDGES', pin(versions)))
        self.enterContext(patch.object(r, 'VENDOR', pin(originals)))
        files, links = r.dependencies(self.root, packages)
        self.assertEqual(len(files), len(originals))
        self.assertEqual(len(links), len(names)+1)
        self.assertEqual(links['apps/server/node_modules/@fixture/core'], 'packages/core')
        self.assertNotIn('apps/server/node_modules/skip', links)
        self.assertIn(links['apps/server/node_modules/@fixture/a']+'/lib/part.cjs', files)
        with patch.dict(paths, {home/names[-1]: self.base/'node_modules'/names[-1]}):
            with self.assertRaisesRegex(ValueError, '依赖越界'):
                r.dependencies(self.root, packages)
        with patch.dict(paths, {home/'@fixture/core': self.root/'games/xiangqi'}):
            with self.assertRaisesRegex(ValueError, '工作区解析错位'):
                r.dependencies(self.root, packages)
        deps = packages['apps/server']['dependencies']
        with patch.dict(deps, {names[0]: '2.0.0'}):
            with self.assertRaisesRegex(ValueError, '直接依赖版本'):
                r.dependencies(self.root, packages)
        put(paths[home/names[0]]/'index.js', b'drift')
        with self.assertRaisesRegex(ValueError, '运行依赖文件'):
            r.dependencies(self.root, packages)


if __name__ == '__main__':
    unittest.main()
