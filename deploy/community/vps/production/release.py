"""从已验证的 Linux 离线构建目录提取正式六款运行包。无网络、无线上运行配置。"""
from hashlib import sha256
import argparse
import gzip
import io
import json
import os
from pathlib import Path
import posixpath
import re
import tarfile

# 运行依赖与 007 迁移的独立验收摘要。更换依赖时复核运行文件与边，勿自动重签。
LOCK = '68f7b2c383b42c030886f7c508a7de678ff9c8cc0ccea86d24285cdfc7362377'
VENDOR = '5775533bc4e71a5c320718063060c4bd5422687baa0d6fc3ff4d7862a9ce5238'
EDGES = 'd35168cc30a368cce234dcf4e3b0bd067c66292fb4718a4b2faaffa7954133aa'
SCHEMA = 'b341f2c83ca5fc86dbd9ff550f73d6452ec3ac8bd46efd02af14a0c2074619ca'
ROOTS = ('apps/server', 'apps/bot', 'packages/core', 'packages/database', 'packages/auth',
         'packages/game-sdk', 'games/xiangqi', 'games/doudizhu', 'games/mahjong',
         'games/bluff-deck', 'games/bomb-party')
ENTRIES = dict(server='apps/server/production-linux.mjs', bot='apps/bot/friend-linux.mjs',
               policy='apps/bot/dist/config/authorization.js')
MODULES = ('assembly', 'launch-port', 'launch-rooms', 'mahjong-port', 'runtime', 'summary',
           'party', 'fog-port', 'fuse-port')
SKIP = {'apps/server/src/main.ts', 'apps/server/src/seven.ts', 'apps/bot/src/preview.ts',
        'packages/database/src/cli.ts'}
EXCLUDE = {'node_modules', 'test', 'tests', '__tests__', 'examples', 'bench', 'benchmarks',
           'benchmark', 'fixtures', 'docs', 'coverage'}
OPTIONAL = {'pg-native', 'bufferutil', 'utf-8-validate', '@opentelemetry/api', '@node-rs/xxhash'}


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(data):
    return sha256(data).hexdigest()


def encode(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':')).encode('ascii')


def read(path):
    need(path.is_file() and path.resolve(strict=True) == path and path.stat().st_size <= 8*1024**2,
         '文件不存在、越界或体积异常 ' + path.name)
    return path.read_bytes()


def source_list(archive, head, expected):
    need(archive.resolve(strict=True) == archive and archive.stat().st_size < 48*1024**2
         and digest(archive.read_bytes()) == expected, '源码归档不符')
    with tarfile.open(archive, 'r:gz') as src:
        need(src.pax_headers.get('comment') == head, '提交与归档不符')
        result = {}
        for item in src:
            name = item.name
            if item.isdir():
                continue
            need(item.isfile() and item.size < 8*1024**2 and name not in result
                 and not name.startswith('/') and '\\' not in name and '..' not in name.split('/'),
                 '归档条目非法')
            result[name] = digest(src.extractfile(item).read())
    need(result['pnpm-lock.yaml'] == LOCK, '锁文件变化')
    return result


def dependencies(root, packages):
    """从各工作区的运行依赖出发遍历 pnpm 实际联接。规范摘要不依赖 pnpm 目录布局。"""
    store = root / 'node_modules/.pnpm'
    need(store.is_dir() and store.resolve() == store, '依赖目录错位')
    internal = {pkg['name']: path for path, pkg in packages.items()}
    pending = [(owner, root/owner/'node_modules', pkg) for owner, pkg in packages.items()]
    locations, edges, missing, external = {}, {}, set(), {}
    while pending:
        owner, home, pkg = pending.pop()
        required = pkg.get('dependencies', {})
        for key in sorted(required.keys() | pkg.get('peerDependencies', {}).keys()
                          | pkg.get('optionalDependencies', {}).keys()):
            need(re.fullmatch(r'(?:@[\w.-]+/)?[\w.-]+', key) and key not in ('.', '..'), '依赖名异常')
            edge = owner + '/node_modules/' + key
            if key in internal:
                target = internal[key]
                need(required.get(key) == 'workspace:*' and (home/key).resolve(strict=True) == root/target,
                     '工作区解析错位')
                edges[edge] = target
                continue
            if not os.path.lexists(home/key):
                need(key in OPTIONAL and key not in required
                     and pkg.get('peerDependenciesMeta', {}).get(key, {}).get('optional') is True,
                     '缺少运行依赖 ' + key)
                missing.add(key)
                continue
            src = (home/key).resolve(strict=True)
            need(src.is_relative_to(store) and src.as_posix().endswith('/node_modules/'+key),
                 '依赖越界')
            mod = json.loads(read(src/'package.json'))
            need(mod['name'] == key and not {'os','cpu','libc','gypfile','binary'}.intersection(mod)
                 and not {'preinstall','install','postinstall'}.intersection(mod.get('scripts', {})),
                 '依赖平台限制变化')
            if owner in packages:
                need(required.get(key) == mod['version'], '直接依赖版本不符')
            target = key + '@' + mod['version']
            edges[edge] = target
            if target in locations:
                need(locations[target] == src, '依赖解析歧义')
                continue
            locations[target] = src
            pending.append((target, src.parents[1] if key.startswith('@') else src.parent, mod))
            for base, dirs, names in os.walk(src):
                dirs[:] = [d for d in dirs if not d.startswith('.') and d.lower() not in EXCLUDE]
                base = Path(base)
                for name in names:
                    path = base/name
                    if not name.startswith('.') and (path.suffix in {'.js','.mjs','.cjs','.json'}
                                                     or name.upper().startswith(('LICENSE','NOTICE'))):
                        external[target + '/' + path.relative_to(src).as_posix()] = read(path)
    need(missing == OPTIONAL and len(locations) == 85, '运行依赖数量或可选项变化')
    need(digest(encode(sorted((key, t) for key, t in edges.items() if t in locations))) == EDGES,
         '运行依赖关系变化')
    need(digest(encode(sorted((p, digest(v)) for p, v in external.items()))) == VENDOR,
         '运行依赖文件变化')
    short = {n: 'lib/p'+str(i) for i, n in enumerate(sorted(locations))}

    def relocate(path):
        first, suffix = path.split('/', 1)
        if first.startswith('@'):
            second, suffix = suffix.split('/', 1)
            first += '/' + second
        return short.get(first, first) + '/' + suffix

    return ({relocate(p): v for p, v in external.items()},
            {relocate(p): short.get(t, t) for p, t in edges.items()})


SEVEN_SCHEMA = '41793085d190d9477e568889ace290eeeb9a7e332ded84d8974bbce844a78613'
SEVEN_ENTRIES = {**ENTRIES, 'server': 'apps/server/production-seven-linux.mjs',
                 'bot': 'apps/bot/friend-seven-linux.mjs'}


def collect(root, source, *, seven=False):
    roots = ROOTS + (('games/fenghuo-sanguo',) if seven else ())
    entries = SEVEN_ENTRIES if seven else ENTRIES
    def original(p):
        data = read(root/p)
        need(digest(data) == source[p], '构建输入变化 ' + p)
        return data

    for path in source:
        if path == 'pnpm-lock.yaml' or path.startswith(tuple(r+'/' for r in roots)):
            original(path)
    files = {p + '/package.json': original(p + '/package.json') for p in roots}
    packages = {p: json.loads(files[p+'/package.json']) for p in roots}
    if seven:
        # 六款保留开发工具引用。七款将已锁定的内部引擎计入生产运行依赖。
        name = '@odysseia/fenghuo-sanguo'
        server = packages['apps/server']
        need(server['devDependencies'].get(name) == 'workspace:*'
             and packages['games/fenghuo-sanguo']['name'] == name, '烽火三国依赖不符')
        server['dependencies'][name] = 'workspace:*'
    ext, links = dependencies(root, packages)
    files.update(ext)
    paths = {ENTRIES['bot'], ENTRIES['server'], 'apps/bot/linux-runtime.mjs',
             'apps/bot/assets/panel-banner.png', 'LICENSE', 'docs/licenses/server.txt'}
    paths.update('apps/server/four/'+p+'.mjs' for p in MODULES)
    sql = {p: h for p, h in source.items()
           if re.fullmatch(r'packages/database/(?:migrations/00[1-5]|party/007)_[\w-]+\.sql', p)}
    if seven:
        migration = 'packages/database/fenghuo/008_private_seat.sql'
        sql[migration] = source[migration]
        paths.update({entries['server'], entries['bot'], 'apps/server/four/fenghuo-port.mjs'})
    need(digest(encode(sorted(sql.items()))) == (SEVEN_SCHEMA if seven else SCHEMA), '数据库迁移历史变化')
    files.update({p: original(p) for p in paths | sql.keys()})
    built = {p.replace('/src/', '/dist/', 1)[:-2]+'js' for p in source if p not in SKIP
             and p.startswith(tuple(r+'/src/' for r in roots)) and p.endswith(('.ts', '.mts'))
             and not p.endswith(('.d.ts', '.d.mts'))}
    for name in sorted(built):
        files[name] = read(root/name)
    need({'apps/server/dist/six.js', 'apps/bot/dist/private-policy.js', 'packages/database/dist/party.js',
          'games/bluff-deck/dist/fog-harbor.js','games/bomb-party/dist/round.js',
          *ENTRIES.values()} <= files.keys(), '缺少六款运行组件')
    if seven:
        need({'games/fenghuo-sanguo/dist/index.js', 'apps/server/four/fenghuo-port.mjs',
              *entries.values()} <= files.keys() and 'apps/server/dist/seven.js' not in files
             and links.get('apps/server/node_modules/@odysseia/fenghuo-sanguo') == 'games/fenghuo-sanguo',
             '七款宿主不全或误带临时模块')
    return files, links


def bundle(files, links, meta):
    expected = {p: digest(v) for p, v in files.items()}
    raw = encode(dict(meta, files=expected, links=links)) + b'\n'
    data = io.BytesIO()
    with gzip.GzipFile(filename='', fileobj=data, mode='wb', mtime=0, compresslevel=6) as g, \
            tarfile.open(fileobj=g, mode='w|') as tar:
        for name, body in sorted({**files, 'manifest.json': raw}.items()):
            info = tarfile.TarInfo(name)
            info.size, info.mode = len(body), 0o400
            tar.addfile(info, io.BytesIO(body))
        for name, target in sorted(links.items()):
            info = tarfile.TarInfo(name)
            info.type = tarfile.SYMTYPE
            info.linkname = posixpath.relpath(target, posixpath.dirname(name))
            tar.addfile(info)
    return data.getvalue(), digest(raw)


def pack(directory, head, tree, source_hash, *, seven=False):
    need(all(re.fullmatch(r'[a-f0-9]{40}', x) for x in (head, tree)), '提交或树号异常')
    work = directory/head
    need(work.resolve(strict=True) == work and directory.stat().st_uid == os.getuid()
         and not directory.stat().st_mode & 0o077, '必须使用本人独占构建目录')
    source = source_list(directory/('verify-src-'+head[:12]+'.tar.gz'), head, source_hash)
    files, links = collect(work, source, seven=seven)
    archive, pin = bundle(files, links, dict(catalog='seven' if seven else 'six', schema='008' if seven else '007', lock=LOCK, head=head,
                                            tree=tree, inputs=source_hash, entries=SEVEN_ENTRIES if seven else ENTRIES))
    output = directory / ('production-'+head[:12]+'.tar.gz')
    if not output.exists():
        with output.open('xb') as handle:
            handle.write(archive)
    need(read(output) == archive, '同版产物不可复现')
    return dict(sha256=digest(archive), manifest=pin, head=head, tree=tree,
                files=len(files), links=len(links), size=len(archive))


if __name__ == '__main__':
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ('head', 'tree', 'source_hash'):
        parser.add_argument(arg)
    print(json.dumps(pack(Path.cwd(), **vars(parser.parse_args()))))
