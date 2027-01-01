"""正式服备份离线回归。全部进程入口禁用，输入与归档均为合成件。"""
from contextlib import contextmanager, redirect_stdout, redirect_stderr
from hashlib import sha256
import importlib.util
import io
import json
import os
import stat
from pathlib import Path
import sys
import tempfile
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import Mock, patch

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('production_backup', HERE/'backup.py')
b = importlib.util.module_from_spec(spec)
spec.loader.exec_module(b)
LIVE, TEMP, IMAGE = '1'*64, '2'*64, '3'*64
SID, OTHER, CODE = '1001', '2002', 'a'*32
DUMP = b'PGDMP-fixture'


def probe(source=True):
    return [b.DB, 'postgres', '180007', True, 'on',
            SID if source else OTHER, ['public'], sorted(b.KEEP+b.SKIP), [x[:] for x in b.HISTORY],
            [[n, 'f'*64] for n in (6, 8, 2, 7, 51, 42)], [6, True], True, True,
            '00000003-0000001F-1' if source else True]


class Envelope:
    """仅核调用参数，不实现加密。"""
    def encrypt(self, nonce, plain, aad):
        self.expected, self.plain = (nonce, aad), plain
        return b'fixture-sealed'

    def decrypt(self, nonce, blob, aad):
        if self.expected != (nonce, aad) or blob != b'fixture-sealed':
            raise ValueError()
        return self.plain


class Production(unittest.TestCase):
    def setUp(self):
        for name in ('run','Popen'):
            self.enterContext(patch.object(b.sp, name, side_effect=AssertionError('禁用子进程')))
        self.enterContext(patch.object(b,'read',side_effect=AssertionError('禁止读取实物')))
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(dir=HERE)))
        for name,p in [('ROOT', self.root), ('CONFIG',self.root/'config'), ('BACKUPS',self.root/'backups')]:
            self.enterContext(patch.object(b,name,p,create=True))
        for p in (b.CONFIG,b.BACKUPS,b.ROOT/'state'):
            p.mkdir()

    def test_size_budgets_and_bounded_dump_pipe(self):
        self.assertEqual(b.DB_LIMIT,512*1024**2)
        self.assertEqual(b.DUMP_LIMIT,128*1024**2)
        self.assertEqual(b.ARCHIVE_LIMIT,b.DUMP_LIMIT+4096)
        self.assertGreaterEqual(b.DRILL_BYTES,3*b.DB_LIMIT)
        self.assertGreater(b.CONTAINER_BYTES,b.DRILL_BYTES)
        self.assertLessEqual(b.CYCLE_SECONDS+120,900)
        self.assertIn("TimeoutStartSec=15min",
                      (HERE/'odysseia-production-backup.service').read_text(encoding='utf8'))
        with patch.object(b,'pod',return_value=json.dumps([SID,95*1024**2]).encode()):
            b.check_size(LIVE,SID)
        for bad in (True,0,-1,b.DB_LIMIT+1):
            with patch.object(b,'pod',return_value=json.dumps([SID,bad]).encode()), \
                 redirect_stderr(io.StringIO()),self.assertRaises(ValueError):
                b.check_size(LIVE,SID)
        stderr=io.StringIO()
        with patch.object(b,'pod',return_value=json.dumps([SID,b.DB_LIMIT]).encode()),redirect_stderr(stderr):
            b.check_size(LIVE,SID)
        self.assertEqual(stderr.getvalue(),'WARN_PRODUCTION_007 DATABASE_SIZE\n')
        proc=Mock()
        proc.wait.return_value=0
        with patch.object(b,'DUMP_LIMIT',len(DUMP)),patch.object(b.select,'select',return_value=([1],[],[])), \
             patch.object(b.os,'read',side_effect=[DUMP,b'']) as read:
            self.assertEqual(b.read_dump(proc,15),DUMP)
            self.assertEqual(read.call_args.args[-1],1)
            read.side_effect=[DUMP,b'x']
            with self.assertRaises(ValueError):
                b.read_dump(proc,15)
        with patch.object(b.select,'select',return_value=([],[],[])),self.assertRaises(ValueError):
            b.read_dump(proc,15)

    def test_manual_and_incomplete_runs_never_grant_rotation(self):
        for fn,answer in [('cipher',Envelope()),('system_id',SID),('image_id',IMAGE),
                          ('backup',(CODE,IMAGE)),('restore',b.DRILL+CODE)]:
            self.enterContext(patch.object(b,fn,return_value=answer))
        space=self.enterContext(patch.object(b.shutil,'disk_usage',return_value=SimpleNamespace(free=4*1024**3)))
        self.enterContext(redirect_stdout(io.StringIO()))
        schedule=self.enterContext(patch.object(b,'scheduled',return_value=False))
        record=self.enterContext(patch.object(b,'daily'))
        for args in (['backup'],['cycle'],['drill',CODE,IMAGE],['rollback',CODE,IMAGE]):
            b.execute(args)
        record.assert_not_called()
        schedule.return_value=True
        b.restore.side_effect=ValueError()
        with self.assertRaises(ValueError):
            b.execute(['cycle'])
        record.assert_not_called()
        b.restore.side_effect=None
        space.return_value.free=b.BACKUP_FREE-1
        with self.assertRaises(ValueError):
            b.execute(['cycle'])
        record.assert_not_called()
        space.return_value.free+=1
        b.execute(['cycle'])
        record.assert_called_once_with(b.cipher.return_value,SID,CODE,IMAGE)

        with patch.dict(os.environ,{'INVOCATION_ID':'e'*32},clear=True),redirect_stderr(io.StringIO()) as err:
            schedule.return_value=False
            b.execute(['cycle'])
            self.assertEqual(err.getvalue(),'WARN_PRODUCTION_007 UNRECOGNIZED_TIMER\n')
            schedule.return_value=True
            record.side_effect=OSError('private fixture')
            b.execute(['cycle'])
            self.assertTrue(err.getvalue().endswith('WARN_PRODUCTION_007 RETENTION\n'))
            self.assertNotIn('fixture',err.getvalue())

    def test_timeout_stops_work_and_unsafe_metadata_is_not_read(self):
        with patch.object(b,'DEADLINE',12.0),patch.object(b.time,'monotonic',return_value=10.0):
            self.assertEqual(b.available(20),2)
            b.time.monotonic.return_value=12.0
            with self.assertRaises(ValueError):
                b.available(1)
        path=b.BACKUPS/(CODE+'.daily')
        with patch.object(b,'UID',77,create=True):
            for changes in (dict(st_mode=stat.S_IFLNK|0o600),dict(st_mode=stat.S_IFREG|0o644),
                            dict(st_nlink=2),dict(st_uid=0),dict(st_mode=stat.S_IFDIR|0o600)):
                fields=dict(st_mode=stat.S_IFREG|0o600,st_uid=77,st_nlink=1)
                fields.update(changes)
                with patch.object(Path,'lstat',return_value=SimpleNamespace(**fields)), \
                     self.assertRaises(ValueError):
                    b.private_info(path)
        b.read.assert_not_called()

    def test_timer_identity_is_not_just_an_environment_value(self):
        env={'TRIGGER_UNIT':'odysseia-production-backup.timer','INVOCATION_ID':'a'*32}
        with patch.dict(os.environ,env,clear=True),patch.object(Path,'read_text') as cg:
            cg.return_value='0::/user.slice/user@1001.service/app.slice/odysseia-production-backup.service\n'
            self.assertTrue(b.scheduled())
            with patch.dict(os.environ,{'TRIGGER_UNIT':'other.timer'}):
                self.assertFalse(b.scheduled())
            with patch.dict(os.environ,{},clear=True):
                self.assertFalse(b.scheduled())
            cg.return_value='0::/user.slice/other.service\n'
            self.assertFalse(b.scheduled())
            cg.side_effect=OSError('fixture')
            self.assertFalse(b.scheduled())

    def test_only_verified_unmodified_daily_pairs_rotate(self):
        self.enterContext(patch.object(b,'sync'))
        self.enterContext(patch.object(b,'system_id',return_value=SID))
        self.enterContext(patch.object(b,'UID',0,create=True))
        def private(path):
            meta=path.lstat()
            return SimpleNamespace(st_dev=meta.st_dev,st_ino=meta.st_ino,st_nlink=1,
                st_mtime_ns=meta.st_mtime_ns,st_ctime_ns=meta.st_ctime_ns,st_size=meta.st_size,
                st_uid=0,st_mode=stat.S_IFREG | 0o600)
        self.enterContext(patch.object(b,'private_info',side_effect=private))
        self.enterContext(patch.object(b,'DEADLINE',None))
        def read(p,n):
            self.assertEqual(p.parent,b.BACKUPS)
            v=p.read_bytes()
            self.assertLessEqual(len(v),n)
            return v
        b.read.side_effect=read
        receipts={}
        def encrypt(nonce,plain,aad):
            token=os.urandom(32)
            receipts[(nonce,token,aad)]=plain
            return token
        def decrypt(nonce,token,aad):
            if (nonce,token,aad) not in receipts:
                raise ValueError()
            return receipts[nonce,token,aad]
        aes=SimpleNamespace(encrypt=encrypt,decrypt=decrypt)
        err=self.enterContext(redirect_stderr(io.StringIO()))
        def archive(n):
            return b.BACKUPS/(f'{n:032x}'+'.aesgcm')
        def one(n,day):
            path=archive(n)
            path.write_bytes(b'mock-encrypted-'+str(n).encode())
            with patch.object(b.time,'time',return_value=1_800_000_000+day*86400):
                b.daily(aes,SID,path.stem,sha256(path.read_bytes()).hexdigest())
        manual=archive(90)
        manual.write_bytes(b'manual')
        pending=archive(91).with_suffix('.pending')
        pending.write_bytes(b'unfinished')
        folder=b.BACKUPS/'manual'
        folder.mkdir()
        for i in range(1,8):
            one(i,i)
        archive(1).with_suffix('.keep').touch()
        archive(2).write_bytes(b'different')
        archive(3).with_suffix('.daily').write_bytes(b'unverified')
        archive(4).with_suffix('.daily').write_bytes(archive(5).with_suffix('.daily').read_bytes())
        archive(5).with_suffix('.daily').unlink()
        for i in range(8,13):
            one(i,i)
        # 同一天重复触发不挤掉前面七个成功日。
        one(30,12)
        one(31,12)
        self.assertTrue(archive(6).exists())
        one(13,13)
        self.assertTrue(archive(30).exists())
        self.assertTrue(archive(31).exists())
        for i in (1,2,3,4,5):
            self.assertTrue(archive(i).exists())
        self.assertFalse(archive(6).exists())
        self.assertFalse(archive(6).with_suffix('.daily').exists())
        for i in range(7,14):
            self.assertTrue(archive(i).exists())
        self.assertEqual(manual.read_bytes(),b'manual')
        self.assertEqual(pending.read_bytes(),b'unfinished')
        self.assertTrue(folder.is_dir())
        self.assertIn('WARN_PRODUCTION_007 UNMANAGED',err.getvalue())
        self.assertNotIn(str(b.ROOT),err.getvalue())
        # 旧日常件刚被标为保留，复核后不得再撤销其凭证。
        # 先只生成第八天证明，不在生成时清理。
        with patch.object(b,'rotate'):
            one(14,14)
        original=archive(7).read_bytes()
        def protect():
            archive(7).with_suffix('.keep').touch()
            return SID
        with patch.object(b,'system_id',side_effect=protect),self.assertRaises(ValueError):
            b.rotate(aes,SID,archive(14).stem,1_800_000_000+15*86400)
        self.assertEqual(archive(7).read_bytes(),original)
        self.assertTrue(archive(7).with_suffix('.daily').exists())

    def test_scope_and_unit(self):
        self.assertEqual((b.SOURCE,b.DB,b.ROLE),('odysseia-production-db','odysseia_production','odysseia'))
        self.assertEqual(b.PORT, '5432/tcp -> 127.0.0.1:55581')
        self.assertEqual([x[0][:3] for x in b.HISTORY], ['001','002','003','004','005','007'])
        self.assertEqual(b.SKIP, ('oauth_transaction','web_session','web_session_key'))
        script=(HERE/'backup.py').read_text(encoding='utf8')
        for text in ('odysseia_party_test','odysseia_beta_four','odysseia-db-six','backups-six',
                     '55561','56561','redis','PGPASSWORD','.config/odysseia','--force'):
            self.assertNotIn(text,script)
        unit=(HERE/'odysseia-production-backup.service').read_text(encoding='utf8')
        self.assertIn('is-active odysseia-production-db.service',unit)
        self.assertIn('production/bin/backup.py cycle',unit)
        self.assertIn('StandardOutput=null',unit)
        for forbidden in ('init-key','rollback',' start ',' stop ',' restart ','Requires=','Wants='):
            self.assertNotIn(forbidden,unit)
        timer=(HERE/'odysseia-production-backup.timer').read_text(encoding='utf8')
        self.assertIn('21:37:00 UTC',timer)
        self.assertIn('Persistent=true',timer)
        for args in ([],['rollback'],['drill',CODE],['cycle',CODE],['init-key','extra'],
                     ['drill','../'+CODE,IMAGE],['rollback',CODE,'short'],['switch',CODE,IMAGE]):
            self.assertFalse(b.valid(args))
        for args in (['init-key'],['backup'],['cycle'],['check'],['drill',CODE,IMAGE],['rollback',CODE,IMAGE]):
            self.assertTrue(b.valid(args))

    def test_history_permissions_and_snapshot(self):
        good, _, snap=b.verify(probe(),SID,True)
        self.assertTrue(snap)
        self.assertEqual(good,b.verify(probe(False),SID,False)[0])
        for source in (True,False):
            invalid={0:'odysseia_party_test',1:'odysseia',2:'170000',3:False,4:'off',
                     5:OTHER if source else SID,6:['other'],7:sorted(b.KEEP),8:b.HISTORY[:-1],
                     9:[[5,'f'*64]]*6,10:[1,1],11:False,12:False,13:'' if source else False}
            for i,x in invalid.items():
                row=probe(source)
                row[i]=x
                with self.subTest(source=source,i=i), self.assertRaises(ValueError):
                    b.verify(row,SID,source)
            bad=probe(source)
            bad[8][-1]=['006_wallet.sql','0'*64]
            with self.assertRaises(ValueError):
                b.verify(bad,SID,source)
            for text in (b'private_seat_party_check',b'seat <= 4',b'PRIMARY KEY (account_id)',
                         b'UNIQUE (room_id, seat)',b'i.indisvalid',b"rolname='odysseia'",b'NOT rolsuper'):
                self.assertIn(text,b.report(source))
        self.assertIn(b'pg_export_snapshot()',b.report(True))
        for privilege in ('SELECT','INSERT','UPDATE','DELETE'):
            self.assertIn(("has_table_privilege('odysseia',t.oid,'"+privilege+"')").encode(), b.report(False))
        self.assertIn(b'NOT rolcanlogin',b.report(False))
        self.assertIn(b"('private_room','private_seat','web_session')",b.report(False))
        for table in b.SKIP:
            self.assertIn(('NOT EXISTS(SELECT FROM public.'+table+')').encode(), b.report(False))

    def test_key_explicit_and_never_overwrite(self):
        m=ModuleType('cryptography.hazmat.primitives.ciphers.aead')
        m.AESGCM=Mock()
        m.AESGCM.generate_key.return_value=b'x'*32
        m.AESGCM.return_value.encrypt.return_value=b'y'*16
        m.AESGCM.return_value.decrypt.return_value=b''
        def read(p,n):
            self.assertIn(p,(b.CONFIG/'backupKey',b.ROOT/'state/backup-key-check'))
            data=p.read_bytes()
            self.assertEqual(len(data),n)
            return data
        b.read.side_effect=read
        with patch.dict(sys.modules,{m.__name__:m}),patch.object(b,'sync'):
            with self.assertRaises(FileNotFoundError):
                b.cipher()
            sentinel=b.BACKUPS/'synthetic.pending'
            sentinel.touch()
            with self.assertRaises(ValueError):
                b.cipher(True)
            sentinel.unlink()
            b.cipher(True)
            b.cipher()
            with self.assertRaises(ValueError):
                b.cipher(True)
            (b.CONFIG/'backupKey').unlink()
            with self.assertRaises(ValueError):
                b.cipher(True)
            m.AESGCM.generate_key.assert_called_once_with(bit_length=256)
            self.assertIn(b'production',m.AESGCM.return_value.encrypt.call_args.args[2])
            self.assertNotEqual(b.aad(CODE,SID),b.aad(CODE,OTHER))

    @unittest.skipIf(sys.platform!='linux' and not importlib.util.find_spec('cryptography'),
                     '需要 Linux python3-cryptography')
    def test_system_aesgcm(self):
        from cryptography.exceptions import InvalidTag
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        a=AESGCM.generate_key(bit_length=256)
        tag=b'0'*12
        scope=f'{b.LABEL}/{b.DB}/key-check/v1'.encode()
        b.read.side_effect=[a,tag+AESGCM(a).encrypt(tag,b'',scope)]
        cipher=b.cipher()
        nonce=b'1'*12
        data=cipher.encrypt(nonce,DUMP,b.aad(CODE,SID))
        self.assertEqual(cipher.decrypt(nonce,data,b.aad(CODE,SID)),DUMP)
        for aad in (b.aad(CODE,OTHER),b.aad('e'*32,SID),b.aad(CODE,SID).replace(b'production',b'trial')):
            with self.assertRaises(InvalidTag):
                cipher.decrypt(nonce,data,aad)

    def test_source_isolation(self):
        row=[LIVE,b.SOURCE,IMAGE,'running','one',0,b.LABEL,'none',[[b.VOLUME,b.MOUNT,True],None]]
        with patch.object(b,'pod',side_effect=[json.dumps(row).encode(),b.PORT.encode()]) as call:
            self.assertEqual(b.inspect(b.SOURCE,IMAGE)[0],LIVE)
            fmt=call.call_args_list[0].args[0][3]
            for text in ('.Config.Env','.Args','.Source','.State.Health'):
                self.assertNotIn(text,fmt)
        for i,x in [(0,'short'),(1,'odysseia-db-six'),(2,'0'*64),(3,'stopped'),
                    (6,'odysseia-vps-007-v1'),(7,'journald'),(8,[[b.VOLUME,b.MOUNT,True],'bind',None]),
                    (8,[['other',b.MOUNT,True],None]),(8,[[b.VOLUME,b.MOUNT,False],None])]:
            case=row.copy()
            case[i]=x
            with patch.object(b,'pod',return_value=json.dumps(case).encode()),self.assertRaises(ValueError):
                b.inspect(b.SOURCE,IMAGE)
        for text in (b.PORT.replace('55581','55561'),b.PORT.replace('127.0.0.1','0.0.0.0'),b.PORT+'\nextra'):
            with patch.object(b,'pod',side_effect=[json.dumps(row).encode(),text.encode()]),self.assertRaises(ValueError):
                b.inspect(b.SOURCE,IMAGE)
        for db in (b.DB,'postgres','odysseia_party_test'):
            with self.assertRaises(ValueError):
                b.pg(LIVE,db,'pg_restore',write=True)
        with patch.object(b,'TARGET',TEMP):
            with self.assertRaises(ValueError):
                b.pg(LIVE,b.DB,'pg_restore',write=True)
        b.read.side_effect=None
        b.read.return_value=SID.encode()
        self.assertEqual(b.system_id(),SID)
        b.read.assert_called_once_with(b.ROOT/'state/postgres.system-id',20,False)
        for invalid in (b'001',b'0',b'123\n',b'18446744073709551616'):
            b.read.return_value=invalid
            with self.assertRaises(ValueError):
                b.system_id()


    def test_round_trip_and_failure_guards(self):
        def read(p,n):
            self.assertEqual(p.parent,b.BACKUPS)
            v=p.read_bytes()
            self.assertLessEqual(len(v),n)
            return v
        b.read.side_effect=read
        gate=[]
        report=probe(False)
        report[10]=[7,True]
        @contextmanager
        def snapshot(cid,sid):
            self.assertEqual((cid,sid),(LIVE,SID))
            gate.append('transaction')
            try:
                yield b.verify(probe(),sid,True)
            finally:
                gate.pop()
        @contextmanager
        def isolated(image,keep):
            self.assertEqual(image,IMAGE)
            self.assertFalse(gate)
            name=(b.ROLLBACK if keep else b.DRILL)+CODE
            with patch.object(b,'TARGET',TEMP):
                yield TEMP,name,b.DURABLE if keep else b.TRANSIENT
        def pod(cmd,data=b'',timeout=30):
            self.assertEqual(cmd[:3],['exec','-i','--user=postgres'])
            self.assertIn('-w',cmd)
            db=cmd[cmd.index('-d')+1]
            if cmd[3]==LIVE:
                self.assertEqual(db,b.DB)
                self.assertIn('default_transaction_read_only=on',' '.join(cmd))
                if 'pg_dump' in cmd:
                    self.assertEqual(gate,['transaction'])
                    self.assertIn('--snapshot='+probe()[-1],cmd)
                    self.assertEqual([x for x in cmd if x.startswith('--exclude')],
                                     ['--exclude-table-data=public.'+t for t in b.SKIP])
                    return DUMP
                self.assertIn('psql',cmd)
                return json.dumps([SID,95*1024**2 if b'pg_database_size' in data else [8,True]]).encode()
            self.assertEqual(cmd[3],TEMP)
            self.assertIn('/tmp',cmd)
            if data==b.EMPTY:
                return json.dumps([db,'postgres','180007',True,'',path,True,OTHER]).encode()
            if data==b.CREATE:
                self.assertEqual(db,'postgres')
                self.assertIn(b'CREATE ROLE odysseia NOLOGIN',data)
                self.assertIn(b'CREATE DATABASE odysseia_production OWNER odysseia',data)
                return b''
            if data==DUMP:
                self.assertEqual(db,b.DB)
                for flag in ('pg_restore','--role=odysseia','-1','--exit-on-error','--no-owner'):
                    self.assertIn(flag,cmd)
                return b''
            self.assertEqual(data,b.report(False))
            return json.dumps(report).encode()
        for fn,replacement in (('snapshot',snapshot),('temporary',isolated),('pod',pod),
                               ('inspect',lambda *_:(LIVE,'stamp','running',0)),
                               ('system_id',lambda:SID),('sync',lambda *_:None)):
            self.enterContext(patch.object(b,fn,replacement))
        if sys.platform=='win32':
            # Windows 隔离测试只核独占写语义。Linux 保留实际的同目录硬链接操作。
            def link(src,dst,*,follow_symlinks):
                self.assertFalse(follow_symlinks)
                self.assertEqual(src.parent,dst.parent)
                self.assertEqual(dst.parent,b.BACKUPS)
                with dst.open('xb') as f:
                    f.write(src.read_bytes())
            self.enterContext(patch.object(b.os,'link',link))
        aes=Envelope()
        code,digest=b.backup(aes,SID,IMAGE)
        archive=b.BACKUPS/(code+'.aesgcm')
        sealed=archive.read_bytes()
        self.assertEqual(sha256(sealed).hexdigest(),digest)
        self.assertNotIn(DUMP,sealed)
        self.assertEqual(list(b.BACKUPS.iterdir()),[archive])
        for keep in (False,True):
            path=b.DURABLE if keep else b.TRANSIENT
            self.assertEqual(b.restore(aes,SID,IMAGE,code,digest,keep),(b.ROLLBACK if keep else b.DRILL)+CODE)
        for index,value in ((10,[5,True]),(10,[9,True]),(13,False),(5,SID),(12,False),
                            (9,[[6,'e'*64]]*6)):
            old=report[index]
            report[index]=value
            with self.subTest(field=index),self.assertRaises(ValueError):
                b.restore(aes,SID,IMAGE,code,digest,True)
            report[index]=old
        other='b'*32 if code!='b'*32 else CODE
        (b.BACKUPS/(other+'.aesgcm')).write_bytes(sealed)
        for sn,which,expected in ((OTHER,code,digest),(SID,other,digest),(SID,code,'0'*64)):
            with self.assertRaises(ValueError):
                b.unpack(aes,sn,which,expected)
        self.assertEqual(sealed,archive.read_bytes())

    def test_anchor_change_blocks_publication(self):
        @contextmanager
        def snapshot(cid,sid):
            yield b.verify(probe(),sid,True)
        original=(LIVE,'first','running',0)
        for last in [(LIVE,'second','running',0),(TEMP,'first','running',0)]:
            with patch.object(b,'inspect',side_effect=[original,last]),patch.object(b,'snapshot',snapshot), \
                 patch.object(b,'system_id',return_value=SID),patch.object(b,'pod',side_effect=[
                     json.dumps([SID,95*1024**2]).encode(),DUMP,json.dumps([SID,[6,True]]).encode()]):
                with self.assertRaises(ValueError):
                    b.backup(Envelope(),SID,IMAGE)
            self.assertFalse(any(b.BACKUPS.iterdir()))

    def test_command_gates(self):
        for fn,answer in [('cipher',Envelope()),('system_id',SID),('image_id',IMAGE),
                          ('backup',(CODE,IMAGE)),('restore',b.ROLLBACK+CODE)]:
            self.enterContext(patch.object(b,fn,return_value=answer))
        space=self.enterContext(patch.object(b.shutil,'disk_usage',return_value=SimpleNamespace(free=4*1024**3)))
        out=self.enterContext(redirect_stdout(io.StringIO()))
        with patch.object(b,'scheduled',return_value=False):
            b.execute(['cycle'])
        self.assertEqual(b.restore.call_count,1)
        self.assertEqual(b.restore.call_args.args[-2:],(CODE,IMAGE))
        self.assertFalse(b.restore.call_args.kwargs)
        self.assertEqual(out.getvalue().splitlines(),
                         [k+' '+CODE+' '+IMAGE for k in ('BACKUP_PRODUCTION_007','DRILL_PRODUCTION_007')])
        b.restore.reset_mock()
        b.restore.side_effect=ValueError()
        with self.assertRaises(ValueError):
            b.execute(['rollback',CODE,IMAGE])
        self.assertEqual(b.restore.call_count,1)
        self.assertNotIn('ROLLBACK',out.getvalue())
        b.restore.reset_mock()
        b.restore.side_effect=None
        b.execute(['rollback',CODE,IMAGE])
        calls=b.restore.call_args_list
        self.assertEqual(len(calls),2)
        self.assertEqual(calls[0].args,calls[1].args)
        self.assertEqual([c.kwargs for c in calls],[{},{'keep':True}])
        self.assertTrue(out.getvalue().endswith('ROLLBACK_PREPARED_PRODUCTION_007 '+CODE+' '+IMAGE+' '+b.ROLLBACK+CODE+'\n'))
        b.backup.assert_called_once()
        space.return_value.free=0
        with self.assertRaises(ValueError):
            b.execute(['cycle'])
        b.backup.assert_called_once()
        self.assertEqual(b.restore.call_count,2)

    def test_new_volume_requires_own_label_and_local_storage(self):
        name=b.ROLLBACK+CODE
        for meta in ([name,'local',{},'trial'],[name,'local',{'device':'foreign'},name],
                     [name,'other',{},name],['other','local',{},name]):
            with patch.object(b,'pod',side_effect=[name.encode(),json.dumps(meta).encode()]) as pod:
                with self.assertRaises(ValueError):
                    b.new_volume(name)
                self.assertNotIn('--ignore',pod.call_args_list[0].args[0])
        with patch.object(b,'pod') as pod,self.assertRaises(ValueError):
            b.new_volume(b.VOLUME)
        pod.assert_not_called()

    def test_private_cleanup(self):
        for keep,failed,foreign,rc in ((False,False,False,0),(True,False,False,0),
                                       (True,True,False,0),(False,False,True,0),(True,False,False,1)):
            state='configured'
            calls=[]
            name=None
            def pod(cmd,data=b'',timeout=30):
                nonlocal state,name
                calls.append(cmd)
                if cmd[:2]==['volume','create']:
                    self.assertTrue(keep)
                    name=cmd[-1]
                    return name.encode()
                if cmd[:2]==['volume','inspect']:
                    self.assertEqual(cmd[-1],name)
                    return json.dumps([name,'local',{},name]).encode()
                if cmd[0]=='create':
                    for flag in ('--network=none','--pull=never','--image-volume=ignore','--read-only',
                                 '--log-driver=none','--cap-drop=all','--user=postgres'):
                        self.assertIn(flag,cmd)
                    self.assertFalse(any(x.startswith(('--publish','--env','--mount')) for x in cmd))
                    self.assertIn('--memory='+str(b.CONTAINER_BYTES),cmd)
                    self.assertIn('--memory-swap='+str(b.CONTAINER_BYTES),cmd)
                    self.assertIn('size='+str(b.DRILL_BYTES),next(x for x in cmd if x.startswith('--tmpfs=')))
                    own=next(x[7:] for x in cmd if x.startswith('--name='))
                    if keep:
                        self.assertEqual(name,own)
                    name=own
                    self.assertEqual([x for x in cmd if x.startswith('--volume=')],
                                     ['--volume='+name+':'+b.MOUNT+':nocopy,U'] if keep else [])
                    return TEMP.encode()
                self.assertIn(TEMP,cmd)
                self.assertNotIn(LIVE,cmd)
                if cmd[:2]==['container','inspect']:
                    mounts=['tmpfs']+([[name,b.MOUNT,True]] if keep else [])+[None]
                    return json.dumps([TEMP,name,IMAGE,state,'stamp',rc if state=='exited' else 0,'other' if foreign else name,
                                       'none',True,'none',mounts]).encode()
                if cmd[0]=='start':
                    state='running'
                elif cmd[0]=='kill':
                    self.assertEqual(cmd,['kill','--signal=SIGINT',TEMP])
                    state='exited'
                elif cmd[0]=='rm':
                    self.assertEqual(cmd,['rm',TEMP])
                    self.assertEqual(state,'exited')
                else:
                    self.assertIn(cmd[0],('wait','exec'))
                return b''
            def run():
                with b.temporary(IMAGE,keep) as (cid,owner,path):
                    self.assertEqual((cid,owner,path),(TEMP,name,b.DURABLE if keep else b.TRANSIENT))
                    self.assertEqual(b.TARGET,TEMP)
                    if failed:
                        raise RuntimeError()
            with patch.object(b,'pod',pod):
                if failed or foreign or rc:
                    with self.assertRaises(RuntimeError if failed else ValueError):
                        run()
                else:
                    run()
            self.assertIsNone(b.TARGET)
            self.assertEqual([cmd[0] for cmd in calls if cmd[0] in ('kill','wait','rm')],
                             [] if foreign else ['kill','wait','rm'])
            self.assertFalse(any(cmd[:2]==['volume','rm'] for cmd in calls))
            if keep and rc==0:
                self.assertEqual(sum(cmd[:2]==['volume','inspect'] for cmd in calls),2)


if __name__=='__main__':
    unittest.main(verbosity=2)
