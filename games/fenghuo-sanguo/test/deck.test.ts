import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { checkCards, need } from "../src/board.js";
import {
  cardFaces,
  deck,
  deckSource,
  fenghuoEngine as engine,
  fenghuoVersion,
} from "../src/index.js";
import { eight, plain, Round } from "./round-fixture.js";

// 2026-12-30 开发者确认采用 FH-160-A1。保留送审时的原始字节与状态字段，仅供测试核对。
it("FH-160-A1 与确认的 160 张明细、43 个牌面和副本顺序逐张一致", () => {
  const bytes = readFileSync(new URL("./FH-160-A1.original.json", import.meta.url));
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    "68e0b628b752da6074f4c182a5b1c1b1e03a3401c81af6ec5acaeb4867d1e7d9",
  );
  const original = JSON.parse(bytes.toString("utf8"));
  expect(original.sourceSha256).toBe(
    "a0c8137255fcf68d4cc39645c33b9a833efabd9779d8b21f052381820a72b31c",
  );
  expect(deckSource).toBe("FH-160-A1");
  expect(fenghuoVersion).toBe("fenghuo-FH-160-A1");
  expect(original.version).toBe(deckSource);
  expect(original.cards).toHaveLength(160);
  expect(cardFaces).toHaveLength(43);
  expect(deck).toHaveLength(160);
  const attributes = new Map([
    ["C01", "normal"],
    ["C02", "fire"],
    ["C03", "thunder"],
    ["C12", "fire"],
    ["C21", "thunder"],
  ]);
  const suits = { spade: 0, heart: 0, club: 0, diamond: 0 };
  let index = 0;
  for (const face of cardFaces) {
    for (let copy = 1; copy <= face.quantity; copy++) {
      const c = need(deck[index]);
      const id = `F${String(index + 1).padStart(3, "0")}`;
      const color = c.suit === "spade" || c.suit === "club" ? "black" : "red";
      expect(c, id).toEqual({ id, artId: face.artId, suit: c.suit, rank: c.rank });
      expect(original.cards[index], id).toEqual({
        id,
        face: c.artId,
        copy,
        name: face.name,
        suit: c.suit,
        rank: c.rank,
        color,
        category: face.category,
        subtype: face.subtype,
        attribute: attributes.get(c.artId) ?? "none",
        range: "range" in face ? face.range : null,
      });
      suits[c.suit]++;
      index++;
    }
  }
  expect(index).toBe(160);
  expect(suits).toEqual({ spade: 40, heart: 40, club: 40, diamond: 40 });
});

for (const heroes of [plain, eight]) {
  it(`${heroes.length} 人锁定同一底表，旧合成局及只重写外层版本的存档均拒绝`, () => {
    const r = new Round(heroes, [], [], true);
    expect(r.b.pile).toEqual(deck);
    for (let i = 0; i < heroes.length; i++) r.choose(i);
    checkCards(r.b);
    const saved = engine.snapshot(r.state);
    expect(saved.ruleVersion).toBe(fenghuoVersion);
    expect(r.view().ruleVersion).toBe(fenghuoVersion);
    expect(r.view().self).toBeNull();
    expect(engine.restore(JSON.parse(JSON.stringify(saved)))).toEqual(r.state);
    const old = JSON.parse(JSON.stringify(saved));
    old.ruleVersion = "fenghuo-trial-1";
    expect(() => engine.restore(old)).toThrow("快照版本或序号无效");
    old.data[0].intent.input.ruleVersion = old.ruleVersion;
    expect(() => engine.restore(old)).toThrow("快照版本或序号无效");
    old.ruleVersion = fenghuoVersion;
    expect(() => engine.restore(old)).toThrow("快照动作无效");
  });
}
