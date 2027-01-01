"""正式服健康检查的离线合成测试。禁用进程、网络及运行目录访问。"""
from contextlib import redirect_stderr, redirect_stdout
import importlib.util
import io
from pathlib import Path
import stat
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("health", HERE / "health.py")
h = importlib.util.module_from_spec(spec)
spec.loader.exec_module(h)
UID = 1001
NOW = 1_800_000_000
SAMPLE = "不应公开的示例"
ARCHIVE = "a" * 32 + ".aesgcm"
DISCORD = h.ROOT / "discord-backups"
BOT_SOCKET = Path("/run/user/1001/odysseia-bot/production.sock")


def item(kind=stat.S_IFREG, mode=0o600, **changes):
    fields = dict(st_uid=UID, st_mode=kind | mode, st_nlink=1, st_size=4096, st_mtime=NOW)
    return SimpleNamespace(**{**fields, **changes})


class Offline(unittest.TestCase):
    def setUp(self):
        def deny(*args, **kwargs):
            self.fail("禁止实际进程、网络及目录读取")

        for target in ("subprocess.Popen", "socket.create_connection", "socket.socket",
                       "os.scandir", "pathlib.Path.open"):
            self.enterContext(patch(target, side_effect=deny))
        self.enterContext(patch.object(h, "local_uid", return_value=UID))
        self.enterContext(patch.object(h.time, "time", return_value=NOW))
        self.usage = self.enterContext(patch.object(h.shutil, "disk_usage"))
        self.usage.return_value.free = h.FREE
        self.units = {}
        for name in (h.PG, h.CACHE, h.BOT, h.GAME, h.BACKUP, h.TIMER, "odysseia-tunnel.service"):
            self.units[name] = dict(Id=name, LoadState="loaded", ActiveState="active",
                                    UnitFileState="enabled", Result="success")
            if name.endswith(".service"):
                self.units[name]["ExecMainStatus"] = "0"
        self.units[h.GAME].update(ActiveState="inactive", UnitFileState="disabled")
        self.units[h.BACKUP].update(ActiveState="inactive", UnitFileState="static")
        self.ports = ["127.0.0.1:55581", "127.0.0.1:56581"]
        self.run = self.enterContext(patch.object(h.subprocess, "run", side_effect=self.query))
        self.http = self.enterContext(patch.object(h, "HTTPConnection"))
        self.conn = Mock()
        self.gateway = Mock()
        self.tunnel_port = "127.0.0.1:20241"
        self.gate_response = self.gateway.getresponse.return_value
        self.gate_response.status = 200
        self.gate_response.getheader.return_value = None
        self.gate_response.read.return_value = b"ready"
        def local_http(host, port, timeout):
            self.assertEqual(host, "127.0.0.1")
            self.assertIn(port, (3061, 20241))
            self.assertGreater(timeout, 0)
            self.assertLessEqual(timeout, 4 if port == 3061 else 2)
            return self.conn if port == 3061 else self.gateway
        self.http.side_effect = local_http
        self.response = self.conn.getresponse.return_value
        self.response.status = 200
        self.headers = {"cache-control": "no-store"}
        self.response.getheader.side_effect = lambda name: self.headers.get(name.lower())
        self.response.read.return_value = b'{"status":"ready"}'
        self.files = {
            h.BACKUPS: item(stat.S_IFDIR, 0o700),
            h.BACKUPS / ARCHIVE: item(),
            DISCORD: item(stat.S_IFDIR, 0o700),
            DISCORD / ARCHIVE: item(st_size=30),
            h.socket_path(UID).parent: item(stat.S_IFDIR, 0o700),
            h.socket_path(UID): item(stat.S_IFSOCK),
            BOT_SOCKET.parent: item(stat.S_IFDIR, 0o700),
            BOT_SOCKET: item(stat.S_IFSOCK),
        }
        self.archive_names = [h.BACKUPS / ARCHIVE]
        self.discord_names = [DISCORD / ARCHIVE]
        self.enterContext(patch.object(Path, "iterdir", autospec=True, side_effect=self.entries))
        self.stats = self.enterContext(
            patch.object(Path, "lstat", autospec=True, side_effect=self.file_stat)
        )

    def file_stat(self, path):
        if path not in self.files:
            raise FileNotFoundError(SAMPLE)
        return self.files[path]

    def entries(self, path):
        if path == DISCORD:
            return iter(self.discord_names)
        self.assertEqual(path, h.BACKUPS)
        return iter(self.archive_names)

    def query(self, argv, **kwargs):
        self.assertFalse(kwargs.get("shell"))
        self.assertEqual(kwargs["stdin"], h.subprocess.DEVNULL)
        self.assertEqual(kwargs["stderr"], h.subprocess.DEVNULL)
        self.assertTrue(0 < kwargs["timeout"] <= 3)
        self.assertEqual(kwargs["env"], h.environment(UID))
        self.assertNotIn("HTTP_PROXY", kwargs["env"])
        self.assertNotIn("CREDENTIALS_DIRECTORY", kwargs["env"])
        if argv[0] == "/usr/bin/ss" and argv[-1] == "sport = :20241":
            data = f"LISTEN 0 128 {self.tunnel_port} 0.0.0.0:*\n"
            return SimpleNamespace(returncode=0, stdout=data.encode())
        if argv[0] == "/usr/bin/ss":
            self.assertEqual(tuple(argv[1:]), ("-Hlnt", "sport = :55581 or sport = :56581 or sport = :3061"))
            data = "".join(f"LISTEN 0 128 {addr} 0.0.0.0:*\n" for addr in self.ports)
            return SimpleNamespace(returncode=0, stdout=data.encode())
        self.assertEqual(tuple(argv[:3]), ("/usr/bin/systemctl", "--user", "show"))
        row = self.units[argv[-1]]
        self.assertTrue(any(arg.startswith("--property=") for arg in argv))
        data = "".join(f"{key}={value}\n" for key, value in row.items())
        return SimpleNamespace(returncode=4 if row["LoadState"] == "not-found" else 0,
                               stdout=data.encode())

    def running(self):
        self.units[h.GAME].update(ActiveState="active", UnitFileState="enabled")
        self.ports.append("127.0.0.1:3061")

    def check(self, ok, expected=None):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            result = h.main()
        self.assertEqual(result, 0 if ok else 1, (out.getvalue(), err.getvalue()))
        self.assertNotIn(SAMPLE, out.getvalue() + err.getvalue())
        if not ok:
            self.assertEqual(out.getvalue(), "")
            self.assertRegex(err.getvalue(), r"^(FAILED_PRODUCTION_HEALTH [A-Z_]+\n)+$")
            if expected is not None:
                self.assertEqual(err.getvalue().splitlines(),
                                 ["FAILED_PRODUCTION_HEALTH " + stage for stage in expected])
        else:
            self.assertEqual(err.getvalue(), "")
        return out.getvalue().strip()

    def test_predeployment_without_game_or_bot_does_not_open_any_connection(self):
        self.units.pop(h.BOT)
        self.units.pop("odysseia-tunnel.service")
        self.assertEqual(self.check(True), "PRODUCTION_STORAGE_OK")
        self.units[h.GAME] = dict(Id=h.GAME, LoadState="not-found",
                                  ActiveState="inactive", UnitFileState="")
        self.assertEqual(self.check(True), "PRODUCTION_STORAGE_OK")
        self.http.assert_not_called()
        self.assertTrue(all(c.args[0] not in (h.socket_path(UID), BOT_SOCKET, BOT_SOCKET.parent)
                            for c in self.stats.call_args_list))

    def test_running_checks_only_the_production_route_and_socket(self):
        self.running()
        self.assertEqual(self.check(True), "PRODUCTION_READY")
        self.http.assert_any_call("127.0.0.1", 3061, timeout=4)
        self.http.assert_any_call("127.0.0.1", 20241, timeout=2)
        self.conn.request.assert_called_once_with("GET", "/ready", headers={"Connection": "close"})
        self.response.close.assert_called_once()
        self.conn.close.assert_called_once()
        self.assertEqual(str(h.socket_path(UID)).replace("\\", "/"),
                         "/run/user/1001/odysseia-production/discord.sock")
        self.stats.assert_any_call(BOT_SOCKET.parent)
        self.stats.assert_any_call(BOT_SOCKET)
        self.assertEqual({c.args[0][-1] for c in self.run.call_args_list
                          if c.args[0][0] == "/usr/bin/systemctl"}, set(self.units))

    def test_web_socket_is_production_only_and_must_be_private(self):
        self.running()
        self.files[BOT_SOCKET.with_name("other.sock")] = item(stat.S_IFSOCK)
        del self.files[BOT_SOCKET]

        def verify(*stages):
            before = self.conn.request.call_count
            self.check(False, list(stages))
            self.assertEqual(self.conn.request.call_count, before + 1)

        verify("BOT_SOCKET")
        for wrong in (item(), item(stat.S_IFLNK), item(stat.S_IFSOCK, 0o660),
                      item(stat.S_IFSOCK, st_uid=UID+1)):
            with patch.dict(self.files, {BOT_SOCKET: wrong}):
                verify("BOT_SOCKET")
        self.files[BOT_SOCKET] = item(stat.S_IFSOCK)
        for wrong in (item(stat.S_IFLNK, 0o700), item(stat.S_IFDIR, 0o755),
                      item(stat.S_IFDIR, 0o700, st_uid=0)):
            with patch.dict(self.files, {BOT_SOCKET.parent: wrong}):
                verify("BOT_SOCKET")
        del self.files[h.socket_path(UID)]
        del self.files[BOT_SOCKET]
        verify("SOCKET", "BOT_SOCKET")

    def test_stopped_enabled_or_failed_game_is_not_predeployment(self):
        for change in (dict(UnitFileState="enabled"), dict(ActiveState="failed"),
                       dict(LoadState="masked"), dict(Result="exit-code"),
                       dict(ExecMainStatus="78"), dict(ActiveState="activating")):
            with self.subTest(change=change), patch.dict(self.units[h.GAME], change):
                self.check(False)
        self.http.assert_not_called()

    def test_missing_units_disabled_timers_and_failed_backup(self):
        for unit in (h.PG, h.CACHE, h.TIMER, h.BOT):
            if unit == h.BOT:
                self.running()
            for change in (dict(Id="odysseia-four.service"), dict(UnitFileState="disabled"),
                           dict(ActiveState="inactive"), dict(LoadState="not-found")):
                with self.subTest(unit=unit, change=change), patch.dict(self.units[unit], change):
                    self.check(False)
        for change in (dict(ActiveState="failed"), dict(ExecMainStatus="1"),
                       dict(Result="timeout"), dict(LoadState="not-found")):
            with patch.dict(self.units[h.BACKUP], change):
                self.check(False)
        with patch.dict(self.units[h.BACKUP], ActiveState="activating"):
            self.check(True)

    def test_ports_are_exact_even_before_launch(self):
        for invalid in (self.ports[:1], [*self.ports, "127.0.0.1:3061"],
                        [*self.ports, "[::]:55581"], ["0.0.0.0:55581", self.ports[1]]):
            with patch.object(self, "ports", invalid):
                self.check(False)
        self.running()
        self.ports[-1] = "0.0.0.0:3061"
        self.check(False)
        self.conn.request.assert_not_called()

    def test_only_recent_completed_private_backup_metadata_counts(self):
        self.archive_names = [h.BACKUPS / ("a" * 32 + ".pending")]
        self.check(False)
        self.archive_names.append(h.BACKUPS / ARCHIVE)
        for bad in (item(st_mtime=NOW-26*3600), item(st_mtime=NOW+10), item(st_size=0),
                    item(st_uid=0), item(mode=0o644), item(stat.S_IFLNK), item(st_nlink=2)):
            with patch.dict(self.files, {h.BACKUPS / ARCHIVE: bad}):
                self.check(False)
        self.check(True)
        self.usage.return_value.free -= 1
        self.check(False)

    def test_size_warning_and_limits_match_backup(self):
        archive=h.BACKUPS / ARCHIVE
        with patch.dict(self.files,{archive:item(st_size=96*1024**2)}):
            self.assertEqual(self.check(True),"PRODUCTION_STORAGE_OK")
        with patch.dict(self.files,{archive:item(st_size=128*1024**2+4097)}):
            self.check(False,["BACKUP_ARCHIVE"])
        out,err=io.StringIO(),io.StringIO()
        with patch.dict(self.files,{archive:item(st_size=128*1024**2)}), \
             redirect_stdout(out),redirect_stderr(err):
            self.assertEqual(h.main(),0)
        self.assertEqual(err.getvalue(),"WARN_PRODUCTION_HEALTH ARCHIVE_SIZE\n")
        self.assertNotIn(str(archive),err.getvalue())
        self.assertNotIn(ARCHIVE,err.getvalue())

    def test_cumulative_backup_capacity_warning_is_separate_from_free_space(self):
        marker=(h.BACKUPS / ARCHIVE).with_suffix(".daily")
        self.files[marker]=item(st_size=128)
        self.archive_names.append(marker)
        for i in range(8):
            name=h.BACKUPS / (f"{i:032x}"+".aesgcm")
            self.archive_names.append(name)
            self.files[name]=item(st_size=h.ARCHIVE_LIMIT,st_mtime=NOW-48*3600)
        out,err=io.StringIO(),io.StringIO()
        with redirect_stdout(out),redirect_stderr(err):
            self.assertEqual(h.main(),0)
        self.assertEqual(err.getvalue(),"WARN_PRODUCTION_HEALTH ARCHIVE_TOTAL\n")
        self.assertNotIn(ARCHIVE,err.getvalue())

    def test_backup_startup_grace_cannot_mask_a_missing_first_daily_marker(self):
        first=h.BACKUPS / ARCHIVE
        manual=h.BACKUPS / ("e"*32+".aesgcm")
        self.files[manual]=item()
        self.archive_names.append(manual)
        self.files[first]=item(st_mtime=NOW-25*3600)
        self.check(True)
        self.files[first]=item(st_mtime=NOW-25*3600-1)
        self.check(False,["BACKUP_ARCHIVE"])
        marker=manual.with_suffix(".daily")
        self.files[marker]=item(st_size=128)
        self.archive_names.append(marker)
        self.check(True)

    def test_daily_marker_needs_recent_matching_archive_legacy_can_roll_forward(self):
        archive=h.BACKUPS / ARCHIVE
        marker=archive.with_suffix(".daily")
        manual=h.BACKUPS / ("d"*32+".aesgcm")
        self.files[manual]=item()
        self.files[marker]=item(st_size=128)
        self.archive_names.extend([marker,manual])
        self.check(True)
        for wrong in (item(st_size=0),item(stat.S_IFLNK),item(st_nlink=2),
                      item(st_uid=0),item(st_size=128,st_mtime=NOW-26*3600)):
            with patch.dict(self.files,{marker:wrong}):
                self.check(False,["BACKUP_ARCHIVE"])
        with patch.dict(self.files,{archive:item(st_mtime=NOW-26*3600)}):
            self.check(False,["BACKUP_ARCHIVE"])
        self.archive_names.remove(marker)
        self.check(True)

    def test_discord_first_manual_drill_and_daily_receipts_are_independent(self):
        # 首次在空目录完成的手动演练允许等到首轮定时任务。
        self.assertEqual(self.check(True), "PRODUCTION_STORAGE_OK")
        archive = DISCORD / ARCHIVE
        marker = archive.with_suffix(".daily")
        manual = DISCORD / ("d" * 32 + ".aesgcm")
        self.files[manual] = item()
        self.discord_names.append(manual)
        self.files[archive] = item(st_mtime=NOW - 25 * 3600 - 1)
        self.check(False, ["DISCORD_ARCHIVE"])
        self.files[marker] = item(st_size=128)
        self.discord_names.append(marker)
        self.check(False, ["DISCORD_ARCHIVE"])
        # 保留早期手动演练件不影响新一对有效定时件。
        current = manual.with_suffix(".daily")
        with patch.dict(self.files, {current: item(st_size=128)}), \
                patch.object(self, "discord_names", [*self.discord_names, current]):
            self.check(True)
        self.files[archive] = item(st_mtime=NOW - 25 * 3600)
        self.check(True)
        for invalid in (item(st_size=27), item(st_size=1025), item(stat.S_IFLNK),
                        item(st_mtime=NOW + 1), item(st_mtime=NOW - 26 * 3600)):
            with patch.dict(self.files, {marker: invalid}):
                self.check(False, ["DISCORD_ARCHIVE"])
        self.discord_names.remove(archive)
        # 同编号的数据库归档不能补齐 Discord 凭证，手动件也不能顶替。
        self.running()
        self.check(False, ["DISCORD_ARCHIVE"])
        self.conn.request.assert_called_once()
        self.archive_names.clear()
        self.check(False, ["BACKUP_ARCHIVE", "DISCORD_ARCHIVE"])

    def test_discord_directory_metadata_and_capacity(self):
        archive = DISCORD / ARCHIVE
        limit = 16 * 1024**2
        with patch.dict(self.files, {archive: item(st_size=5 * 1024**2)}):
            self.check(True)
        for bad in (item(st_size=29), item(st_size=limit + 1), item(st_mtime=NOW + 1),
                    item(st_uid=0), item(mode=0o644), item(stat.S_IFLNK), item(st_nlink=2)):
            with patch.dict(self.files, {archive: bad}):
                self.check(False, ["DISCORD_ARCHIVE"])
        with patch.dict(self.files):
            del self.files[DISCORD]
            self.check(False, ["DISCORD_ARCHIVE"])
        with patch.dict(self.files, {DISCORD: item(stat.S_IFDIR, 0o755)}):
            self.check(False, ["DISCORD_ARCHIVE"])
        with patch.object(self, "discord_names", [archive.with_suffix(".pending")]):
            self.check(False, ["DISCORD_ARCHIVE"])
        for i in range(7):
            path = DISCORD / (f"{i:032x}" + ".aesgcm")
            self.files[path] = item(st_size=limit)
            self.discord_names.append(path)
        err = io.StringIO()
        with redirect_stdout(io.StringIO()), redirect_stderr(err):
            self.assertEqual(h.main(), 0)
        self.assertEqual(err.getvalue().splitlines(), [
            "WARN_PRODUCTION_HEALTH DISCORD_ARCHIVE_SIZE",
            "WARN_PRODUCTION_HEALTH DISCORD_ARCHIVE_TOTAL",
        ])

    def test_isolated_room_warning_only_in_running_phase_without_reading_file(self):
        indicator=h.socket_path(UID).parent/"isolated-count"
        self.files[indicator]=item()
        self.check(True)
        self.assertFalse(any(c.args[0]==indicator for c in self.stats.call_args_list))
        self.running()
        for entry in (item(),item(st_size=0),item(stat.S_IFLNK),item(stat.S_IFDIR,0o700)):
            self.files[indicator]=entry
            self.check(False,["ISOLATED_ROOMS"])
        self.assertEqual(self.conn.request.call_count,4)
        del self.files[indicator]
        self.check(True)

    def test_tunnel_ready_is_local_bounded_and_independent(self):
        self.running()
        unit = self.units["odysseia-tunnel.service"]
        with patch.dict(unit, ActiveState="failed"):
            self.check(False, ["TUNNEL"])
        self.gateway.request.assert_not_called()
        self.conn.request.assert_called_once()
        with patch.object(self, "tunnel_port", "0.0.0.0:20241"):
            self.check(False, ["TUNNEL_READY"])
        self.gateway.request.assert_not_called()
        for status in (301, 403, 503):
            self.gate_response.status = status
            self.check(False, ["TUNNEL_READY"])
        self.gate_response.status = 200
        self.gate_response.read.return_value = SAMPLE.encode() + b"x"*4097
        self.check(False, ["TUNNEL_READY"])
        self.gate_response.read.assert_called_with(4097)
        self.gateway.request.assert_called_with("GET", "/ready", headers={"Connection":"close"})
        self.gateway.getresponse.side_effect = TimeoutError(SAMPLE)
        self.check(False, ["TUNNEL_READY"])
        self.assertEqual(self.gateway.close.call_count, self.gateway.request.call_count)

    def test_bad_socket_or_response_never_logs_content(self):
        self.running()
        for bad in (item(), item(stat.S_IFLNK), item(stat.S_IFSOCK, 0o666), item(stat.S_IFSOCK, st_uid=0)):
            with patch.dict(self.files, {h.socket_path(UID): bad}):
                self.check(False)
        for status in (302, 401, 503):
            self.response.status = status
            self.check(False)
        self.response.status = 200
        for bad in (b"{}", b'{"status":"ok"}', SAMPLE.encode(), b"x" * 4097):
            self.response.read.return_value = bad
            self.check(False)
        self.response.read.return_value = b'{"status":"ready"}'
        with patch.dict(self.headers, {"set-cookie": SAMPLE}):
            self.check(False)
        with patch.dict(self.headers, {"cache-control": "public"}):
            self.check(False)
        self.assertEqual(self.response.close.call_count, self.conn.request.call_count)
        self.conn.getresponse.side_effect = TimeoutError(SAMPLE)
        self.check(False)
        self.assertEqual(self.conn.close.call_count, self.conn.request.call_count)

    def test_failure_to_read_user_state_is_not_a_disabled_service(self):
        self.run.side_effect = TimeoutError(SAMPLE)
        self.check(False)
        self.run.side_effect = None
        for status, output in ((1, b""), (0, b"Id=other\nId=other\n"), (0, SAMPLE.encode())):
            self.run.return_value = SimpleNamespace(returncode=status, stdout=output)
            self.check(False)
        self.http.assert_not_called()

    def test_backup_or_bot_failure_cannot_hide_an_independent_game_failure(self):
        self.running()
        self.units[h.BOT]["ActiveState"] = "failed"
        self.units[h.BACKUP]["ExecMainStatus"] = "1"
        self.usage.return_value.free = 0
        self.response.status = 503
        self.check(False, ["DISK", "BACKUP_RESULT", "BOT", "READY"])
        self.conn.request.assert_called_once()
        self.conn.close.assert_called_once()

    def test_ready_rejects_truncation_oversize_and_ambiguous_payload(self):
        self.running()
        self.headers["content-length"] = "912"
        self.check(False, ["READY"])
        self.headers.clear()
        self.headers["cache-control"] = "no-store"
        self.response.read.return_value = b'{"status":"ok","status":"ready"}'
        self.check(False, ["READY"])
        self.response.read.return_value = b'{"status":"ready"}' + b" " * 4096
        self.check(False, ["READY"])
        self.response.read.assert_called_with(4097)

    def test_identity_is_strictly_non_root_local_ops(self):
        good = SimpleNamespace(pw_name="game-runner", pw_dir="/home/game-runner")
        wrong = SimpleNamespace(pw_name="other", pw_dir=good.pw_dir)
        other = SimpleNamespace(pw_name=good.pw_name, pw_dir="/tmp")
        h.identity(UID, UID, good)
        for args in [(0, 0, good), (UID, 0, good), (UID, UID, wrong), (UID, UID, other)]:
            with self.assertRaises(ValueError):
                h.identity(*args)

    def test_wrong_operating_identity_is_rejected_before_probing(self):
        with patch.object(h, "local_uid", side_effect=ValueError(SAMPLE)):
            self.check(False)
        self.run.assert_not_called()
        self.http.assert_not_called()


class Units(unittest.TestCase):
    def read_bot(self, name):
        rows = (HERE.parent / f"{name}.service").read_text(encoding="utf8").splitlines()
        self.assertEqual([line for line in rows if line.startswith("LoadCredential=")],
                         ["LoadCredential=deployment:%h/odysseia/production/config/deployment.json",
                          "LoadCredential=botToken:%h/.config/odysseia/botToken"])
        self.assertIn("WorkingDirectory=%h/odysseia/production/current", rows)
        self.assertIn(f"SyslogIdentifier={name}", rows)
        self.assertIn("NoNewPrivileges=yes", rows)
        self.assertIn("UMask=0077", rows)
        self.assertFalse(any(row.startswith(("ExecStartPre=", "ExecStartPost=", "ExecCondition=",
                                             "After=", "Requires=", "Wants=", "BindsTo=", "PartOf="))
                             for row in rows))
        return rows

    def test_one_gateway_without_game_start_dependencies(self):
        rows = self.read_bot("odysseia-bot")
        self.assertIn("RuntimeDirectory=odysseia-bot", rows)
        self.assertIn("RuntimeDirectoryMode=0700", rows)
        self.assertIn("WantedBy=default.target", rows)
        self.assertIn("Restart=on-failure", rows)
        self.assertIn("RestartPreventExitStatus=78", rows)
        self.assertEqual([line for line in rows if line.startswith("ExecStart=")],
                         ["ExecStart=%h/odysseia/bin/node --no-global-search-paths apps/bot/friend-linux.mjs"])

    def test_maintenance_uses_only_the_formal_gateway(self):
        for action, flag in (("register", "--register"), ("refresh", "--refresh-panels")):
            name = f"odysseia-bot-{action}-production"
            with self.subTest(unit=name):
                rows = self.read_bot(name)
                self.assertIn("Type=oneshot", rows)
                self.assertFalse(any(row.startswith(("RuntimeDirectory=", "Restart=", "[Install]"))
                                     for row in rows))
                self.assertEqual([line for line in rows if line.startswith("ExecStart=")],
                                 ["ExecStart=%h/odysseia/bin/node --no-global-search-paths "
                                  f"apps/bot/friend-linux.mjs {flag}"])
                self.assertFalse((HERE.parent / f"odysseia-bot-{action}.service").exists())

    def test_timer_does_not_start_or_repair_other_services(self):
        unit = (HERE / "odysseia-production-health.service").read_text(encoding="utf8")
        timer = (HERE / "odysseia-production-health.timer").read_text(encoding="utf8")
        self.assertIn("ExecStart=/usr/bin/python3 -I -B -X utf8 %h/odysseia/production/bin/health.py", unit)
        self.assertIn("TimeoutStartSec=25s", unit)
        self.assertIn("StandardOutput=null", unit)
        self.assertIn("StandardError=journal", unit)
        self.assertIn("OnUnitActiveSec=5min", timer)
        self.assertIn("WantedBy=timers.target", timer)
        for word in ("Requires=", "Wants=", "Restart=", "LoadCredential=", "OnFailure=",
                     "odysseia-four", "odysseia-tunnel", "odysseia-bot", "systemctl"):
            self.assertNotIn(word, unit + timer)


if __name__ == "__main__":
    unittest.main()
