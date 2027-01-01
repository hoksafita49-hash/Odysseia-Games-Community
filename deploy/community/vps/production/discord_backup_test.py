"""仅临时合成文件与内存回执。禁止调用真实密钥、服务、数据库或 Discord。"""
from contextlib import redirect_stderr, redirect_stdout
from hashlib import sha256
import importlib.util
import io
from itertools import combinations
import json
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent


def load(name):
    spec = importlib.util.spec_from_file_location(name, HERE/(name+'.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


d = load('discord_backup')
PANEL = f'{d.PREFIX}-123.panel'
PENDING = PANEL + '.replacing'
RULES = json.dumps(dict(applicationId=d.APP, guildId=d.GUILD, allowedIds=['123'], excludedIds=['456']))
ACCESS = dict(areas={'123': dict(owner={'duel': True}, manager={'table': False},
                                  minutes={'mystery': 0, 'pressure': 1440})},
              cooldowns={'200:duel': 123456})
MYSTERY = dict(version=1, app=d.APP, guild=d.GUILD, rooms={}, locks={},
               book=dict(players={'200': {'duel': {'wins': 1}}}, receipts={'m:demo': True}),
               names=['测试昵称'], garbage={},
               audit=[], recent=[], nextCheck=0)


class Archive(unittest.TestCase):
    def setUp(self):
        self.base = Path(self.enterContext(tempfile.TemporaryDirectory(dir=HERE)))
        self.source, self.drills = self.base/'state', self.base/'run'
        self.b = b = load('backup')
        b.BACKUPS = self.base/'archives'
        for folder in (self.source, self.drills, b.BACKUPS):
            folder.mkdir()
        for field in ('run', 'Popen'):
            self.enterContext(patch.object(b.sp, field, side_effect=AssertionError('禁用子进程')))
        for field in ('cipher', 'system_id', 'scheduled', 'sync'):
            self.enterContext(patch.object(b, field, return_value='1001' if field == 'system_id' else None))
        self.enterContext(patch.object(b.shutil, 'disk_usage', return_value=SimpleNamespace(free=4*1024**3)))
        self.enterContext(redirect_stdout(io.StringIO()))
        self.enterContext(redirect_stderr(io.StringIO()))
        # Windows 无 POSIX 模式位，用合成目录的真实文件标识检查变化。
        def read(path, limit):
            self.assertTrue(path.is_relative_to(self.base))
            data = path.read_bytes()
            self.assertTrue(0 < len(data) <= limit)
            return data
        self.enterContext(patch.object(b, 'read', side_effect=read))
        self.enterContext(patch.object(b, 'private_info', side_effect=lambda path: path.lstat()))
        if sys.platform == 'win32':
            # Windows 沙箱不提供硬链接。仅合成件模拟独占发布，不替代 Linux 的文件语义验收。
            def publish(src, dst, *, follow_symlinks):
                self.assertFalse(follow_symlinks)
                self.assertEqual(src.parent, b.BACKUPS)
                self.assertEqual(dst.parent, b.BACKUPS)
                with dst.open('xb') as file:
                    file.write(src.read_bytes())
            self.enterContext(patch.object(os, 'link', side_effect=publish))
        # 替身只验证封装、上下文和轮转，不实现任何密码算法。
        receipts = {}
        def seal(nonce, data, context):
            token = os.urandom(32)
            receipts[nonce, token, context] = data
            return token
        self.raw = SimpleNamespace(encrypt=seal, decrypt=lambda *args: receipts[args])
        self.aes = d.Scope(self.raw)
        (self.source/d.AREAS).write_text(RULES, encoding='utf8')
        (self.source/PANEL).write_bytes(b'789\n')
        (self.source/PENDING).touch()

    def cycle(self):
        return d.execute(self.b, self.aes, self.source, self.drills, ['cycle'])

    def test_game_state_roundtrips_even_when_only_one_file_exists(self):
        # 老版本没有这两个文件，首次使用其中一项也不要求另一项已存在。
        for name, raw in (('game-access.json', ACCESS), ('mystery.json', MYSTERY)):
            data = json.dumps(raw, ensure_ascii=False, separators=(',', ':'))
            (self.source/name).write_bytes(data.encode())
            (self.source/(name+'.pending')).write_text('pending', encoding='utf8')
            code, digest = self.cycle()
            (self.source/name).unlink()
            recovered = d.drill(self.b, self.aes, '1001', code, digest, self.drills)
            self.assertEqual(recovered, {d.AREAS: RULES, PANEL: '789\n', PENDING: '', name: data})
            self.assertFalse((self.source/name).exists())
        self.assertFalse(list(self.drills.iterdir()))

    def test_game_state_rejects_wrong_identity_and_incomplete_data(self):
        for data in (dict(MYSTERY, app='10003'), dict(MYSTERY, guild='10003'),
                     dict(MYSTERY, version=True), dict(MYSTERY, book={}),
                     dict(MYSTERY, names=[3]), dict(MYSTERY, rooms=[]),
                     dict(MYSTERY, mutes=[]), dict(MYSTERY, mutes={'200': {'game': 'mute', 'segment': 0}}),
                     dict(MYSTERY, book={'players': {'abc': {}}, 'receipts': {}}),
                     dict(MYSTERY, book={'players': {}, 'receipts': {'m:demo': False}}),
                     dict(MYSTERY, nextCheck=-1), dict(MYSTERY, obsolete={}),
                     dict(MYSTERY, nextCheck=float('nan'))):
            with self.assertRaises(ValueError):
                d.validate({'mystery.json': json.dumps(data)})
        for data in (dict(ACCESS, areas={'123': {'minutes': {'duel': 1441}}}),
                     dict(ACCESS, areas={'123': {'owner': {'duel': 1}}}),
                     dict(ACCESS, areas={'123': {'manager': {'invalid': True}}}),
                     dict(ACCESS, cooldowns={'200:duel': False}),
                     dict(ACCESS, cooldowns={'200:x1': 100}), dict(ACCESS, areas=[])):
            with self.assertRaises(ValueError):
                d.validate({'game-access.json': json.dumps(data)})
        for name in ('game-access.json', 'mystery.json'):
            for invalid in ('', '[]', '{"areas":{},"areas":{},"cooldowns":{}}'):
                with self.assertRaises(ValueError):
                    d.validate({name: invalid})

    def test_parameters_and_pending_room_penalties(self):
        for value in ([], None, {'duelTurn': 0}, {'devilMute': -1}, {'pressureTurn': 1.5},
                      {'pressureTurn': True}, {'pressureStep': 2**53}):
            with self.subTest(value=value), self.assertRaises(ValueError):
                d.validate({'mystery.json': json.dumps(dict(MYSTERY, parameters=value))})
        pending = dict(id='demo', game='pressure', roomId='333', auto=False, segment=2,
                       through=500, until=1000, check=750)
        source = dict(MYSTERY, parameters={'duelTurn': 30, 'pressureStep': 15},
                      rooms={'123': {'id': '333', 'game': 'pressure', 'pending': [pending]}},
                      mutes={'200': pending})
        data = json.dumps(source, separators=(',', ':'), ensure_ascii=False)
        (self.source/'mystery.json').write_bytes(data.encode())
        code, digest = self.cycle()
        snapshot = d.drill(self.b, self.aes, '1001', code, digest, self.drills)
        self.assertEqual(snapshot['mystery.json'], data)
        self.assertFalse(list(self.drills.iterdir()))

    def test_game_snapshot_and_archive_size_bound(self):
        self.assertEqual(d.LIMIT, load('health').DISCORD_ARCHIVE_LIMIT)
        self.b.ARCHIVE_LIMIT = d.LIMIT
        (self.source/'game-access.json').write_text(json.dumps(ACCESS), encoding='utf8')
        path = self.source/'mystery.json'
        active = dict(id='demo', game='duel', auto=False, segment=1, through=500, until=1000, check=750)
        body = json.dumps(dict(MYSTERY, mutes={'200': active}), ensure_ascii=False).encode() + b' '*(4*1024**2)
        path.write_bytes(body)
        code, digest = self.cycle()
        recovered = d.drill(self.b, self.aes, '1001', code, digest, self.drills)
        self.assertEqual(recovered['mystery.json'].encode(), body)
        self.assertEqual(json.loads(recovered['game-access.json']), ACCESS)
        with path.open('ab') as out:
            out.truncate(d.LIMIT)
        with self.assertRaises(ValueError):
            self.cycle()

    def test_optional_area_lists_roundtrip_independently(self):
        extra = {'ownerIds': ['701'], 'forumIds': ['702'], 'textIds': ['703']}
        for count in range(len(extra) + 1):
            for fields in combinations(extra, count):
                with self.subTest(fields=fields):
                    rules = json.loads(RULES)
                    rules.update({name: extra[name] for name in fields})
                    text = json.dumps(rules, separators=(',', ':'))
                    (self.source/d.AREAS).write_bytes(text.encode('utf8'))
                    code, digest = self.cycle()
                    result = d.drill(self.b, self.aes, '1001', code, digest, self.drills)
                    self.assertEqual(result[d.AREAS], text)
        self.assertFalse(list(self.drills.iterdir()))

    def test_area_lists_reject_invalid_or_repeated_ids(self):
        fields = ('allowedIds', 'excludedIds', 'ownerIds', 'forumIds', 'textIds')
        rules = dict.fromkeys(fields, [])
        rules.update(applicationId=d.APP, guildId=d.GUILD)
        def validate(config):
            d.validate({d.AREAS: json.dumps(config)})
        validate(rules)
        validate(dict(rules, ownerIds=['18446744073709551615']))
        for key in fields:
            for value in (None, '1', {}, [1], ['0'], ['01'], ['-1'], ['18446744073709551616'],
                          ['1', '1']):
                with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                    validate({**rules, key: value})
        for left, right in combinations(fields, 2):
            with self.subTest(pair=(left, right)), self.assertRaises(ValueError):
                validate({**rules, left: ['123'], right: ['123']})
        for key in ('allowedIds', 'excludedIds', 'guildId', 'applicationId'):
            with self.subTest(missing=key), self.assertRaises(ValueError):
                validate({k:v for k,v in rules.items() if k != key})
        with self.assertRaises(ValueError):
            validate(dict(rules, unknownIds=[]))

    def test_only_area_and_permanent_bindings_roundtrip(self):
        (self.source/f'{d.PREFIX}-999.panel').touch()
        for name in (d.AREAS+'.tmp', 'entry-mode', 'session', '1-2-3.panel', PANEL+'.invite',
                     PANEL+'.recruit', 'private.key', '.lock'):
            (self.source/name).write_bytes(b'not-part-of-backup')
        files = d.capture(self.b, self.source)
        self.assertEqual(files, {d.AREAS: RULES, PANEL: '789\n', PENDING: '',
                                 f'{d.PREFIX}-999.panel': ''})
        code, digest = self.cycle()
        path = self.b.BACKUPS/(code+'.aesgcm')
        self.assertEqual(sha256(path.read_bytes()).hexdigest(), digest)
        self.assertFalse(path.with_suffix('.daily').exists())
        # 只演练旧档。演练不得重新读取或覆盖已更新的区域和面板。
        (self.source/PENDING).write_bytes(b'800\n')
        (self.source/d.AREAS).unlink()
        self.assertEqual(d.execute(self.b, self.aes, self.source, self.drills,
                                   ['drill', code, digest]), (code, digest))
        self.assertEqual(d.capture(self.b, self.source)[PENDING], '800\n')
        self.assertFalse((self.source/d.AREAS).exists())
        self.assertEqual(list(self.drills.iterdir()), [])
        self.assertEqual(d.capture(self.b, self.drills), {})

    def test_bad_source_and_unstable_snapshot_fail_closed(self):
        for text in ('{}', RULES.replace('456', '123'), RULES.replace(d.GUILD, '321'),
                     RULES.replace('"123"', '123'), RULES.replace('123', '18446744073709551616'),
                     RULES[:-1]+',"allowedIds":[]}'):
            (self.source/d.AREAS).write_text(text, encoding='utf8')
            with self.assertRaises(ValueError):
                self.cycle()
        (self.source/d.AREAS).unlink()
        for text in (b'123', b'0\n', b'12\n34\n', b'001\n', b'18446744073709551616\n'):
            (self.source/PANEL).write_bytes(text)
            with self.assertRaises(ValueError):
                self.cycle()
        (self.source/PANEL).unlink()
        with self.assertRaises(ValueError):
            self.cycle()
        (self.source/PENDING).unlink()
        with patch.object(d, 'inventory', side_effect=[{}, {'changed': (0,)}]), self.assertRaises(ValueError):
            d.capture(self.b, self.source)
        self.assertFalse(list(self.b.BACKUPS.iterdir()))
        with self.assertRaises(ValueError):
            d.validate({'../x.panel': '123\n'})

    def test_context_tamper_and_failed_drill_never_rotate(self):
        code, digest = self.cycle()
        path = self.b.BACKUPS/(code+'.aesgcm')
        data = path.read_bytes()
        args = ['drill', code, digest]
        for scope in (self.raw, d.Scope(self.aes)):
            with self.assertRaises(KeyError):
                d.execute(self.b, scope, self.source, self.drills, args)
        self.b.system_id.return_value = '2002'
        with self.assertRaises(KeyError):
            d.execute(self.b, self.aes, self.source, self.drills, args)
        self.b.system_id.return_value = '1001'
        path.write_bytes(data+b'x')
        with self.assertRaises(ValueError):
            d.execute(self.b, self.aes, self.source, self.drills, args)
        self.b.scheduled.return_value = True
        with patch.object(d, 'drill', side_effect=ValueError()), self.assertRaises(ValueError):
            self.cycle()
        self.assertFalse(list(self.b.BACKUPS.glob('*.daily')))
        self.assertFalse(list(self.drills.iterdir()))

    def test_only_successful_automatic_archives_rotate(self):
        manual, _ = self.cycle()
        self.b.scheduled.return_value = True
        codes = []
        for day in range(10):
            with patch.object(self.b.time, 'time', return_value=1_800_000_000+day*86400):
                code, _ = self.cycle()
            codes.append(code)
            if day == 0:
                (self.b.BACKUPS/(code+'.keep')).touch()
        actual = {p.stem for p in self.b.BACKUPS.glob('*.aesgcm')}
        self.assertEqual(actual, {manual, codes[0], *codes[-7:]})
        self.assertEqual({p.stem for p in self.b.BACKUPS.glob('*.daily')}, actual-{manual})
        self.assertFalse(list(self.drills.iterdir()))


@unittest.skipUnless(sys.platform == 'linux', '需要 Linux 私有文件权限与系统 python3-cryptography')
class LocalFiles(unittest.TestCase):
    def test_linux_archive_and_isolated_materialization(self):
        from cryptography.exceptions import InvalidTag
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        self.addCleanup(os.umask, os.umask(0o077))
        b = load('backup')
        b.UID = os.getuid()
        b.ROOT = Path(self.enterContext(tempfile.TemporaryDirectory(dir=HERE)))
        b.BACKUPS = b.ROOT/'archives'
        source, runtime = b.ROOT/'state', b.ROOT/'run'
        for folder in (source, runtime, b.BACKUPS):
            folder.mkdir()
        (source/'postgres.system-id').write_bytes(b'1001')
        (source/d.AREAS).write_text(RULES, encoding='utf8')
        (source/PANEL).write_bytes(b'789\n')
        (source/PENDING).touch()
        (source/'game-access.json').write_text(json.dumps(ACCESS), encoding='utf8')
        (source/'mystery.json').write_text(json.dumps(MYSTERY, ensure_ascii=False), encoding='utf8')
        raw = AESGCM(AESGCM.generate_key(bit_length=256))
        with patch.object(b, 'scheduled', return_value=False), patch.object(
                b.shutil, 'disk_usage', return_value=SimpleNamespace(free=4*1024**3)):
            code, digest = d.execute(b, d.Scope(raw), source, runtime, ['cycle'])
        self.assertEqual(d.drill(b, d.Scope(raw), '1001', code, digest, runtime), d.capture(b, source))
        with self.assertRaises(InvalidTag):
            d.drill(b, raw, '1001', code, digest, runtime)
        self.assertFalse(list(runtime.iterdir()))
        (source/'mystery.json').chmod(0o644)
        with self.assertRaises(ValueError):
            d.capture(b, source)
        (source/'mystery.json').chmod(0o600)
        (source/PANEL).chmod(0o644)
        with self.assertRaises(ValueError):
            d.capture(b, source)
        (source/PANEL).unlink()
        (source/PANEL).symlink_to(source/d.AREAS)
        with self.assertRaises(ValueError):
            d.capture(b, source)


if __name__ == '__main__':
    unittest.main()
