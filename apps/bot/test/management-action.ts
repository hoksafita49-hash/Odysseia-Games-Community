import { expect } from "vitest";

export function managementAction(
  read: () => Record<string, unknown>,
  dispatch: (
    type: number,
    data: Record<string, unknown>,
    message: unknown,
    id?: string,
  ) => Promise<unknown>,
  channel = "30",
) {
  return async function click(key: string, values?: string[], text?: string, id?: string) {
    const last = read();
    const message = { ...last, author: { id: "10" }, channel_id: channel, flags: 64 };
    const rows = last.components as { components: { custom_id: string }[] }[];
    const custom_id = rows
      ?.flatMap((r) => r.components)
      .find((c) => c.custom_id?.endsWith(`:${key}`))?.custom_id;
    if (!custom_id) throw Error(`面板缺少操作 ${key} ${JSON.stringify(last)}`);
    await dispatch(
      3,
      { custom_id, component_type: values ? 3 : 2, ...(values ? { values } : {}) },
      message,
    );
    if (text !== undefined) {
      expect(read()).toMatchObject({ type: 9, data: { custom_id } });
      await dispatch(
        5,
        {
          custom_id,
          components: [{ type: 1, components: [{ type: 4, custom_id: "text", value: text }] }],
        },
        message,
        id,
      );
    }
    return JSON.stringify(read());
  };
}
