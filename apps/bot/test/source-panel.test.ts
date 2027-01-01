import { mkdtemp, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installDeployment } from "@odysseia/core/deployment";
import { expect, it, vi } from "vitest";
import type { FriendResult } from "../src/cards.js";
import type { Rest } from "../src/discord-rest.js";

const revision = "12345678" + "a".repeat(32);
const sourceUrl = `https://source.example.org/project/tree/${revision}`;
const origin = "https://game.example.org";
const sourceLine = `[查看本版本源码 · 12345678](${sourceUrl})`;
// 与正式启动器一样先安装独立部署配置，再导入渲染与发送模块。
installDeployment(
  JSON.stringify({
    revision,
    origin,
    sourceUrl,
    applicationId: "10000000000000001",
    guildId: "10000000000000002",
    developerId: "10000000000000003",
    playerRoleIds: ["10000000000000004"],
    managerRoleIds: [],
  }),
);
const { createFriendCards, friendGames } = await import("../src/cards.js");
const { payload } = await import("../src/live-interactions.js");
const { refreshPublished } = await import("../src/refresh.js");
const seven = [...friendGames, "fh5" as const, "fh8" as const];
const { render } = createFriendCards(seven, origin);
const state: FriendResult = { status: "ok", games: seven, online: 2, waiting: 1, playing: 0 };
it.each(["publish", "panel", "help"] as const)("已配置部署版本时 %s 保留一行准确源码地址", (op) => {
  for (const games of [friendGames, seven]) {
    const result = payload(render({ op }, { ...state, games }), origin);
    const first = result.embeds?.[0];
    if (!first || typeof first !== "object" || !("description" in first))
      throw Error("缺少面板说明");
    expect(
      String(first.description)
        .split("\n")
        .filter((s) => s.includes("https:")),
    ).toEqual([sourceLine]);
    expect(result).toMatchObject({ allowed_mentions: { parse: [] } });
  }
});
it("只接受说明中的完整源码行，拒绝混入第二个链接、错版、错字段和链接按钮冒用", () => {
  const valid = { description: sourceLine };
  for (const message of [
    { content: sourceLine },
    { embeds: [{ title: sourceLine }] },
    { embeds: [{ fields: [valid] }] },
    { components: [valid] },
    { embeds: [valid], components: [valid] },
    { components: [{ type: 2, style: 5, url: sourceUrl }] },
    ...[
      sourceUrl,
      sourceLine.replace("12345678", "87654321"),
      sourceLine.replace(revision, "b".repeat(40)),
      sourceLine.replace("source.example", "other.example"),
      "文字" + sourceLine,
      sourceLine + "文字",
      sourceLine + "\n" + sourceLine,
      sourceLine + "\nhttps://other.example.org",
      sourceLine + "\n#locator=sample",
      sourceLine + "\ndiscord:other",
    ].map((description) => ({ embeds: [{ description }] })),
  ])
    expect(() => payload(message, origin)).toThrow();
});
it("部署刷新略过已归档帖子，更新仍开放的面板并保留两份原绑定", async () => {
  const panelDirectory = await mkdtemp(join(tmpdir(), "source-panel-"));
  const binding = (channel: string) => join(panelDirectory, `10-20-${channel}.panel`);
  const edits: string[] = [];
  const request = vi.fn(async () => state);
  const rest: Rest = async (method, path, body) => {
    const channel_id = path.split("/")[2];
    if (method === "GET" && path === "/channels/31")
      return { id: "31", guild_id: "20", type: 15, name: "论坛" };
    if (method === "GET" && path === "/channels/" + channel_id)
      return {
        id: channel_id,
        guild_id: "20",
        parent_id: "31",
        type: 11,
        name: "帖子",
        thread_metadata: { archived: channel_id === "30" },
      };
    const message = {
      id: channel_id === "30" ? "90" : "92",
      channel_id,
      author: { id: "10" },
      components: [{ type: 1, components: [{ type: 3, custom_id: "og:1:game" }] }],
    };
    if (method === "GET") return message;
    if (method !== "PATCH" || channel_id === "30") throw Error("不得写入归档帖或补发");
    if (!(body instanceof FormData)) throw Error("缺少横幅");
    expect(String(body.get("payload_json"))).toContain(sourceLine);
    edits.push(path);
    return message;
  };
  try {
    await writeFile(binding("30"), "90\n");
    await writeFile(binding("32"), "92\n");
    const ports = {
      applicationId: "10",
      guildId: "20",
      allowsGuild: () => true,
      panelDirectory,
      origin,
      render,
      game: { request },
      banner: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    };
    expect(await refreshPublished(ports, () => true, rest, new AbortController().signal)).toBe(1);
    expect(edits).toEqual(["/channels/32/messages/92"]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(await readFile(binding("30"), "utf8")).toBe("90\n");
    expect(await readFile(binding("32"), "utf8")).toBe("92\n");
  } finally {
    for (const channel of ["30", "32"]) await unlink(binding(channel));
    await rmdir(panelDirectory);
  }
});
