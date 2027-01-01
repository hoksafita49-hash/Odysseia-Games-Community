// 所有命令共用一个受保护的配置目录和独立的 Compose 项目。
import { closeSync, existsSync, openSync, unlinkSync } from "node:fs";
import { backup, drill, restore, verifySnapshot } from "./backup.mjs";
import { context, grants } from "./containers.mjs";
import {
  checkHome,
  checkSecrets,
  file,
  get,
  head,
  init,
  need,
  Problem,
  save,
  validSha,
} from "./settings.mjs";

function state() {
  if (!existsSync(file("active.json"))) return {};
  const data = JSON.parse(get("active.json"));
  need(validSha(data.current) && (!data.previous || validSha(data.previous)));
  return data;
}

const installed = (revision) => context(revision, { installed: true });
const sameGrants = (a, b) => JSON.stringify(grants(a)) === JSON.stringify(grants(b));
function idle(ctx) {
  need(
    ctx.sql("SELECT (SELECT COUNT(*) FROM private_seat) + (SELECT COUNT(*) FROM private_room)") ===
      "0",
    "仍有房间或席位。保留原服务，请等玩家离桌后再执行。",
  );
}
function start(ctx, keep = false) {
  if (keep) ctx.verifyServices(false);
  for (const service of ["api", "bot", "web"]) ctx.up([service], keep);
  ctx.verifyServices(true);
}
function freeze(ctx) {
  ctx.verifyServices(false);
  idle(ctx);
  try {
    ctx.compose(["stop", "web", "bot"]);
    idle(ctx);
    ctx.compose(["stop", "api"]);
    need(ctx.stopped(true), "未确认原服务正常退出，暂停切换");
    // 入口关闭前最后一笔入座可能在排空过程中才落库。
    idle(ctx);
  } catch (error) {
    start(ctx, true);
    throw error;
  }
}
function change(next, old, activate, onFailure) {
  const pending = file("switch-pending.json");
  save("switch-pending.json", { from: old?.revision, to: next.revision });
  try {
    if (old) backup(old);
    activate();
    unlinkSync(pending);
  } catch (error) {
    // 开放后如有席位进入，绝不把玩家切回旧版本。保留标记阻止误记运行版本。
    if (next.sql("SELECT to_regclass('public.private_seat') IS NOT NULL") === "t") idle(next);
    next.compose(["stop", "web", "bot", "api"]);
    need(next.stopped(), "未能确认目标服务已停止");
    if (next.sql("SELECT to_regclass('public.private_seat') IS NOT NULL") === "t") idle(next);
    onFailure?.();
    if (old) {
      old.migrate();
      start(old);
      console.log("原版本已恢复", old.revision);
    }
    if (old) save("active.json", old.record);
    else if (existsSync(file("active.json"))) unlinkSync(file("active.json"));
    unlinkSync(pending);
    throw error;
  }
  console.log("本地服务健康", next.revision);
}
function switchVersion(next, old, rollback = false) {
  next.built();
  if (old) {
    old.built();
    if (rollback) next.setGrants(old.cfg);
    need(sameGrants(next.cfg, old.cfg), "新版本不能隐式变更角色。先用运行版本执行 configure。");
    old.storage();
    freeze(old);
  } else {
    next.storage();
    need(
      !next.compose(["ps", "-q", "api", "bot", "web"]).toString().trim(),
      "项目中有未登记的实例，请先核对状态",
    );
  }
  change(next, old, () => {
    next.migrate();
    start(next);
    save("active.json", { current: next.revision, previous: old?.revision });
  });
}
function execute(cmd, arg) {
  const record = state();
  const { current, previous } = record;
  const old = current && installed(current);
  if (old) old.record = record;
  if (cmd === "status") {
    if (old) old.compose(["ps", "-a"], { show: true });
    console.log("运行记录", current ?? "无", "上一版", previous ?? "无");
  }
  need(
    !existsSync(file("restore-pending.json")),
    "上次还原没有完成，不启动。请保留现场，重新初始化独立实例后再还原。",
  );
  need(
    !existsSync(file("switch-pending.json")),
    "切换未完成，状态待核对。请保留数据，核对实际容器、备份和席位后再维护。",
  );
  if (cmd === "status") {
    need(old, "尚无成功启动记录");
    old.built();
    if (old.stopped()) {
      console.log("服务已停止");
      return;
    }
    old.verifyServices(true);
    console.log("运行容器版本与健康状态已核对");
    return;
  }
  if (cmd === "check" || cmd === "build") {
    const target = context(head());
    if (cmd === "build") target.build();
    else {
      checkSecrets();
      console.log("本地格式校验通过。回调为", target.cfg.origin + "/api/v1/auth/discord/callback");
    }
    return;
  }
  if (["backup", "drill", "stop", "refresh"].includes(cmd)) {
    need(old, "没有已启动的版本");
    old.built();
    old.verifyServices(false);
    if (cmd === "backup") return backup(old);
    if (cmd === "drill") return drill(old, arg);
    if (cmd === "stop") return freeze(old);
    return old.compose(
      [
        "run",
        "--rm",
        "-T",
        "--no-deps",
        "maintenance",
        "node",
        "deploy/selfhost/boot.mjs",
        "refresh",
      ],
      { show: true },
    );
  }
  checkSecrets();
  if (cmd === "rollback") {
    need(old && previous, "尚无已验证的上一版本");
    return switchVersion(installed(previous), old, true);
  }
  const target = context(head());
  if (cmd === "configure") {
    need(old && target.revision === current, "请在运行版本的干净副本中维护角色。");
    const original = old.cfg;
    need(
      target.port === old.port &&
        ["origin", "applicationId", "guildId", "sourceUrl"].every(
          (k) => target.cfg[k] === original[k],
        ),
      "configure 只允许维护开发者、玩家和管理角色。",
    );
    if (sameGrants(original, target.cfg)) return console.log("授权未变化");
    old.built();
    freeze(old);
    return change(
      old,
      old,
      () => {
        old.setGrants(target.cfg);
        start(old);
      },
      () => old.setGrants(original),
    );
  }
  if (cmd === "upgrade" || cmd === "up") {
    need(
      cmd === "up" ? !old || current === target.revision : old && current !== target.revision,
      "首次或同版启动使用 up，切换版本使用 upgrade",
    );
    target.build();
    if (old && current === target.revision) {
      old.storage();
      start(old, true);
      return;
    }
    return switchVersion(target, old);
  }
  if (cmd === "register") {
    if (old) {
      need(old.stopped(true), "已有服务请先在空桌时执行 stop 再注册指令");
      idle(old);
      need(sameGrants(old.cfg, target.cfg), "注册指令不能更改角色");
    }
    target.built();
    target.storage();
    return target.compose(["run", "--rm", "-T", "--no-deps", "maintenance"], { show: true });
  }
  if (cmd === "restore" || cmd === "prepare") {
    need(!old, "此命令只适用于没有运行记录的新实例");
    if (cmd === "restore") verifySnapshot(target, arg);
    target.build();
    target.storage();
    if (cmd === "restore") return restore(target, arg);
    target.migrate();
    return;
  }
  throw new Problem("不支持的操作");
}
function main() {
  const [, , cmd, arg] = process.argv;
  const commands = [
    "init",
    "check",
    "build",
    "prepare",
    "register",
    "up",
    "status",
    "backup",
    "drill",
    "restore",
    "upgrade",
    "rollback",
    "configure",
    "refresh",
    "stop",
  ];
  need(
    commands.includes(cmd) && process.argv.length === (["drill", "restore"].includes(cmd) ? 4 : 3),
    "用法 node deploy/selfhost/manage.mjs " + commands.join(" | "),
  );
  if (cmd === "init") return init();
  checkHome();
  const lock = file("maintenance.lock");
  need(!existsSync(lock), "另一个维护任务正在执行。如前次异常退出，请先人工核对服务与卷");
  const fd = openSync(lock, "wx", 0o600);
  try {
    execute(cmd, arg);
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}
try {
  main();
} catch (error) {
  console.error(
    error instanceof Problem
      ? error.message
      : "未能完成操作。请检查 Git 版本、配置目录、迁移记录、密钥和本机容器状态。",
  );
  process.exitCode = 1;
}
