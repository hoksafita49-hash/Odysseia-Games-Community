import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installDeployment } from "@odysseia/core/deployment";

const revision = "c".repeat(40);
const origin = "https://play.example.org";
const sourceUrl = "https://code.example.org/club/game/tree/" + revision;
const fixture = (n) => String(10n ** 17n + BigInt(n));
const [applicationId, guildId, developerId, player, manager, channelId] = [1, 2, 3, 4, 5, 6].map(
  fixture,
);
const games = ["x1", "d1", "m1", "m2", "fuse", "fog"];
function exercise(op, actorId, roleIds, allowedIds = [channelId]) {
  return {
    op,
    channelId,
    guildId,
    actorId,
    roleIds,
    channelType: 0,
    proof: { guildId, actorId, channelId, canView: true, ancestorIds: [] },
    areas: { guildId, allowedIds, excludedIds: [] },
  };
}
async function run(mode) {
  if (mode !== "empty")
    installDeployment(
      JSON.stringify({
        applicationId,
        guildId,
        developerId,
        origin,
        sourceUrl,
        revision,
        playerRoleIds: [player],
        managerRoleIds: mode === "solo" ? [] : [manager],
      }),
    );
  const { authorize, loginRules, createFriendCards } = await import("@odysseia/bot");
  const { site, callback } = await import("@odysseia/server/community");
  const { privatePolicy } = await import("@odysseia/bot/authorization");
  const actor = fixture(99);
  if (mode === "empty") {
    assert.deepEqual(loginRules(guildId), []);
    assert.throws(() => privatePolicy());
    assert.equal(authorize(exercise("areas", developerId, [manager])), false);
    assert.equal(authorize(exercise("game", actor, [player])), false);
    return;
  }
  assert.equal(site, origin);
  assert.equal(privatePolicy().origin, site);
  assert.equal(callback, origin + "/api/v1/auth/discord/callback");
  assert.deepEqual(loginRules(guildId), [{ guildId, roleIds: [player] }]);
  assert.deepEqual(loginRules(fixture(40)), []);
  assert.equal(authorize(exercise("game", actor, [manager])), false);
  assert.equal(authorize(exercise("game", developerId, [])), false);
  assert.equal(authorize(exercise("game", actor, [player], [])), false);
  assert.equal(authorize(exercise("game", actor, [player])), true);
  assert.equal(authorize(exercise("areas", actor, [manager])), mode === "group");
  assert.equal(authorize(exercise("areas", developerId, [])), true);
  const cards = createFriendCards(games, origin);
  const request = { status: "ok", games, online: 0, waiting: 0, playing: 0 };
  for (const op of ["panel", "publish", "help"]) {
    const card = JSON.stringify(cards.render({ op }, request));
    assert.ok(card.includes(sourceUrl) && card.includes("本版本源码"), op);
    for (const id of [developerId, applicationId, guildId, manager, player])
      assert.ok(!card.includes(id));
  }
}
if (process.argv[2]) await run(process.argv[2]);
else
  for (const mode of ["empty", "solo", "group"]) {
    test("六款独立部署的授权、源码及回调 · " + mode, async () => {
      // 无固定用户目录的容器也只使用自己的空目录，不回退到宿主的实际面板。
      const home = await mkdtemp(join(tmpdir(), "og-deployment-"));
      try {
        const child = fork(import.meta.filename, [mode], {
          execArgv: [],
          env: { NODE_ENV: "test", HOME: home, USERPROFILE: home },
        });
        const [status] = await once(child, "exit");
        assert.equal(status, 0);
      } finally {
        await rmdir(home);
      }
    });
  }
