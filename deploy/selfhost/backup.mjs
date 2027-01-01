// 受保护的备份与隔离还原。每一份包同时绑定应用、服务器与站点，不接收调用方指定的数据库名。
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { lstatSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { checkSecret, file, hex, need, save } from "./settings.mjs";

const dbName = "odysseia_production";
const max = 256 * 1024 ** 2;
// 与 areas.mjs 的 16 MiB 归档上限一致，另留版本及迁移摘要的空间。
const maxHeader = 16 * 1024 ** 2 + 64 * 1024;
const schema = "SELECT name,digest FROM public.schema_migration ORDER BY name";
function key() {
  return Buffer.from(checkSecret("backupKey", 64), "hex");
}
function archiveName(id) {
  need(typeof id === "string" && /^[0-9a-f]{32}$/.test(id), "请输入生成备份时返回的 32 位编号");
  return file("backups", id + ".og");
}
function aad({ cfg }, id) {
  return Buffer.from(
    JSON.stringify([
      "og-archive-v1",
      cfg.applicationId,
      cfg.guildId,
      cfg.origin,
      id,
      checkSecret("sessionSecret", 64),
    ]),
  );
}
function history(ctx, database) {
  const rows = ctx.sql(schema, database);
  need(
    rows
      .split("\n")
      .map((row) => row.slice(0, 3))
      .join() === "001,002,003,004,005,007",
    "数据库不是当前六款结构",
  );
  return rows;
}
function pack(ctx) {
  const before = history(ctx);
  const dump = ctx.db(["pg_dump", "-Fc", "--no-owner", "--no-acl", "-U", "postgres", dbName]);
  const discord = ctx.areas("read");
  const header = Buffer.from(
    JSON.stringify({ revision: ctx.revision, history: before, areas: JSON.parse(discord) }),
  );
  need(
    history(ctx) === before &&
      dump.subarray(0, 5).toString() === "PGDMP" &&
      header.length <= maxHeader,
  );
  const sizes = Buffer.alloc(4);
  sizes.writeUInt32BE(header.length);
  return Buffer.concat([sizes, header, dump]);
}
export function backup(ctx) {
  const id = hex(16);
  const data = pack(ctx);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), nonce);
  cipher.setAAD(aad(ctx, id));
  const blob = Buffer.concat([nonce, cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  need(blob.length <= max, "备份超过轻量维护工具的 256 MiB 上限，请改用数据库流式归档");
  writeFileSync(archiveName(id), blob, { mode: 0o600, flag: "wx", flush: true });
  console.log("已保存加密备份", id);
  drill(ctx, id);
  return id;
}
export function verifySnapshot(ctx, id) {
  // 在绑定新的实例或启动数据库前验证备份和原会话密钥。
  open(ctx, id, true);
}
function open(ctx, id, verifyOnly = false) {
  const path = archiveName(id);
  const stat = lstatSync(path);
  need(stat.isFile() && stat.nlink === 1 && stat.size <= max && stat.size > 32);
  const data = readFileSync(path);
  const cipher = createDecipheriv("aes-256-gcm", key(), data.subarray(0, 12));
  cipher.setAAD(aad(ctx, id));
  cipher.setAuthTag(data.subarray(-16));
  const bytes = Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]);
  const end = 4 + bytes.readUInt32BE();
  need(end <= 4 + maxHeader && end < bytes.length);
  const meta = JSON.parse(bytes.subarray(4, end));
  const areas = Buffer.from(JSON.stringify(meta.areas));
  const dump = bytes.subarray(end);
  need(dump.subarray(0, 5).toString() === "PGDMP");
  if (!verifyOnly) ctx.areas("check", areas);
  return { meta, areas, dump };
}
function load(ctx, snapshot, target) {
  ctx.db(
    [
      "pg_restore",
      "-U",
      "postgres",
      "--exit-on-error",
      "--single-transaction",
      "--no-owner",
      "--no-acl",
      "--role=odysseia",
      "-d",
      target,
    ],
    snapshot.dump,
  );
  need(history(ctx, target) === snapshot.meta.history, "还原后的迁移记录不一致");
  need(
    ctx.sql(
      "SELECT count(*) FROM private_seat s LEFT JOIN private_room r ON r.id=s.room_id WHERE r.id IS NULL",
      target,
    ) === "0",
    "有未能关联到房间的席位",
  );
}
export function drill(ctx, id) {
  const snap = open(ctx, id);
  const scratch = "restore_" + hex(12);
  ctx.db(["createdb", "-U", "postgres", "-O", "odysseia", scratch]);
  try {
    load(ctx, snap, scratch);
    console.log("隔离还原及区域配置检查通过", id);
  } finally {
    // 只清理本次刚建立、具有随机名称的演练库。
    ctx.db(["dropdb", "-U", "postgres", scratch]);
  }
}
export function restore(ctx, id) {
  const snap = open(ctx, id);
  need(
    !ctx.compose(["ps", "-a", "-q", "api", "bot", "web"]).toString().trim(),
    "真实恢复仅支持全新项目，不能在既有应用目录覆盖",
  );
  ctx.areas("empty");
  need(
    ctx.sql("SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace") === "0",
    "拒绝写入非空库",
  );
  drill(ctx, id);
  save("restore-pending.json", { revision: ctx.revision, id });
  load(ctx, snap, dbName);
  ctx.areas("restore", snap.areas);
  ctx.migrate();
  unlinkSync(file("restore-pending.json"));
  console.log("已恢复至新的独立卷，未启动游戏或机器人。请确认没有其他写入者，再接通入口。");
}
