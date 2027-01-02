import { record } from "../discord-rest.js";
import type { MysteryGame } from "./access.js";
export type Interaction = {
  id: string;
  actor: string;
  channel: string;
  event: Record<string, unknown>;
  data: Record<string, unknown>;
};
type Input = { title: string; label: string; max: number; multi?: boolean };
type Action = { kind: number; values?: string[]; max?: number; min?: number; input?: Input };
export interface Menu {
  actor: string;
  channel: string;
  admin: boolean;
  target: string;
  direct?: boolean;
  guildName?: string;
  page: string;
  offset: number;
  pending?: string[];
  cool: MysteryGame | "mystery";
  param: string;
  actions: Map<string, Action>;
}
export function start(actor: string, channel: string, admin: boolean): Menu {
  return {
    actor,
    channel,
    admin,
    target: channel,
    page: admin ? "home" : "owner",
    offset: 0,
    cool: "mystery",
    param: "",
    actions: new Map(),
  };
}
export function controls(menu: Menu, id: string) {
  const rows: { type: number; components: unknown[] }[] = [];
  const add = (name: string, spec: Action) => {
    menu.actions.set(name, spec);
    return `ma:${id}:${name}`;
  };
  const row = (...items: unknown[]) => {
    const components = items.filter(Boolean);
    if (components.length) rows.push({ type: 1, components });
  };
  function button(name: string, label: string, style = 2, disabled = false, input?: Input) {
    const custom_id = add(name, { kind: disabled ? 0 : 2, ...(input ? { input } : {}) });
    return { type: 2, label, style, disabled, custom_id };
  }
  function select(
    name: string,
    placeholder: string,
    options: { label: string; value: string; default?: boolean }[],
    multi = false,
    input?: Input,
  ) {
    if (!options.length) return;
    const limits = { min: multi ? 0 : 1, max: multi ? options.length : 1 };
    row({
      type: 3,
      custom_id: add(name, {
        kind: 3,
        values: options.map((o) => o.value),
        ...limits,
        ...(input ? { input } : {}),
      }),
      placeholder,
      options,
      min_values: limits.min,
      max_values: limits.max,
    });
  }
  return { rows, row, button, select };
}
export function privateMenu(app: string) {
  const sessions = new Map<string, Menu>();
  function component(ctx: Interaction) {
    return (
      (ctx.event.type === 3 || ctx.event.type === 5) &&
      typeof ctx.data.custom_id === "string" &&
      ctx.data.custom_id.startsWith("ma:")
    );
  }
  function match(ctx: Interaction) {
    const { message } = ctx.event;
    if (
      !record(message) ||
      !record(message.author) ||
      message.author.id !== app ||
      message.channel_id !== ctx.channel ||
      typeof message.flags !== "number" ||
      !(message.flags & 64)
    )
      return;
    const [, id, key, extra] = String(ctx.data.custom_id).split(":");
    if (!id || !key || extra !== undefined) return;
    const menu = sessions.get(id);
    const action = menu?.actions.get(key);
    if (!menu || !action?.kind || menu.actor !== ctx.actor || menu.channel !== ctx.channel) return;
    const input = action.input;
    let text = "";
    const values: string[] = [];
    if (ctx.event.type === 5) {
      const rows = ctx.data.components;
      const field = Array.isArray(rows) && rows.length === 1 && rows[0]?.components?.[0];
      if (
        !input ||
        field?.type !== 4 ||
        field.custom_id !== "text" ||
        typeof field.value !== "string" ||
        field.value.length > input.max
      )
        return;
      text = field.value.trim();
      if (!text) return;
    } else {
      if (ctx.data.component_type !== action.kind) return;
      if (action.kind !== 2) {
        const list = ctx.data.values;
        if (
          !Array.isArray(list) ||
          list.length < (action.min ?? 1) ||
          list.length > (action.max ?? 1) ||
          new Set(list).size !== list.length ||
          !list.every((v) => typeof v === "string" && action.values?.includes(v))
        )
          return;
        values.push(...list);
      }
    }
    // 同一个冷却菜单只有「自定义」选项需要弹窗。
    const modal =
      action.kind === 3 && ctx.event.type === 3 && values[0] !== "custom" ? undefined : input;
    return { id, key, menu, input: modal, text, values };
  }
  const reserved = new WeakMap<Interaction, NonNullable<ReturnType<typeof match>>>();
  function check(ctx: Interaction) {
    const m = match(ctx);
    if (!m)
      return { type: 4, data: { flags: 64, content: "操作已失效，请使用本人最新的设置面板。" } };
    if (!m.input || ctx.event.type !== 3) {
      sessions.delete(m.id);
      reserved.set(ctx, m);
      return;
    }
    const { title, label, max, multi } = m.input;
    return {
      type: 9,
      data: {
        custom_id: ctx.data.custom_id,
        title,
        components: [
          {
            type: 1,
            components: [
              {
                type: 4,
                custom_id: "text",
                label,
                style: multi ? 2 : 1,
                required: true,
                max_length: max,
              },
            ],
          },
        ],
      },
    };
  }
  function take(ctx: Interaction) {
    const m = reserved.get(ctx);
    reserved.delete(ctx);
    return m;
  }
  function save(id: string, s: Menu) {
    if (sessions.size >= 512) sessions.delete(sessions.keys().next().value ?? "");
    sessions.set(id, s);
  }
  return { component, check, take, save };
}
