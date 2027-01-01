import { setImmediate } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { isolatedConfig, setupBoth } from "./isolated-config.js";

const openPool = vi.hoisted(() =>
  vi.fn<() => { query: (sql: string) => Promise<void>; end: () => Promise<void> }>(),
);
vi.mock("@odysseia/database", () => ({ openPool }));
vi.mock("../src/index.js", () => ({
  readConfig: () => ({ mode: "test", database: { database: "odysseia_test" } }),
}));

it.for([
  { first: 0, stage: "创建" },
  { first: 1, stage: "创建" },
  { first: 0, stage: "迁移" },
  { first: 1, stage: "迁移" },
  { first: 1, stage: "双失败" },
])(
  "第 $first 侧发生 $stage 故障，等另一侧落定后原样报错并收齐资源",
  async ({ first, stage }, { onTestFinished }) => {
    const original = Error("先发生的故障");
    const schemas = new Set<string>();
    let admins = 0,
      pools = 0,
      services = 0,
      settled = 0,
      started = 0;
    // 最先登记，最后核对真实 Vitest 钩子的回收结果。
    onTestFinished(() => {
      expect({ admins, pools, services, schemas: schemas.size }).toEqual({
        admins: 0,
        pools: 0,
        services: 0,
        schemas: 0,
      });
    });
    const setup = async () => {
      const side = started++;
      openPool.mockImplementationOnce(() => {
        admins++;
        return {
          async query(sql) {
            const name = sql.split(" ")[2];
            if (!name) throw Error("缺少测试模式名");
            if (sql.startsWith("DROP SCHEMA ")) {
              expect(schemas.delete(name)).toBe(true);
              return;
            }
            if (stage === "创建") {
              if (side === first) throw original;
              await setImmediate();
            }
            schemas.add(name);
          },
          async end() {
            admins--;
          },
        };
      });
      try {
        await isolatedConfig(onTestFinished);
        pools++;
        onTestFinished(() => {
          pools--;
        });
        if (stage !== "创建") {
          if (side === first) throw original;
          await setImmediate();
          if (stage === "双失败") throw Error("迟到的第二个故障");
        }
        services++;
        onTestFinished(() => {
          services--;
        });
      } finally {
        settled++;
      }
    };
    await expect(setupBoth(setup)).rejects.toBe(original);
    expect(settled).toBe(2);
    expect(schemas.size).toBe(stage === "创建" ? 1 : 2);
    expect(pools).toBe(schemas.size);
    expect(services).toBe(stage === "双失败" ? 0 : 1);
  },
);
