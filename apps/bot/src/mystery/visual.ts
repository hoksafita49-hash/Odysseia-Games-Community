/** Discord 原生卡片共用语义色。所有状态同时提供中文标签。 */
export const palette = {
  invite: 0x7868ec,
  action: 0xf28a35,
  success: 0x36b879,
  info: 0x5096ee,
  blank: 0x18b890,
  hit: 0xde4058,
  dud: 0x9299a8,
  pressure: 0xec582f,
  charge: 0xa365df,
  eject: 0x19b6c1,
  counter: 0xb02849,
  flee: 0xe9be49,
  verdict: 0xf3aa30,
  gold: 0xeab645,
  draw: 0x788faa,
  cancel: 0x646c7a,
  purple: 0x9664d9,
  rose: 0xe468a1,
  mute: 0x906fbe,
} as const;
export function bar(value: number, max: number, size = 10) {
  const filled = max > 0 ? Math.round(Math.max(0, Math.min(1, value / max)) * size) : 0;
  return "█".repeat(filled) + "░".repeat(size - filled);
}
export const stamp = (timestampMs: number) => `<t:${Math.ceil(timestampMs / 1000)}:R>`;
export const member = (id: string) => `<@${id}>`;
