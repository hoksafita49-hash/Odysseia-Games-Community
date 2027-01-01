// 只使用 Discord 原生表情和短标题。保留清晰的文字标签，颜色不会单独表示状态。
export const palette = {
  rose: 0xe778a0,
  jade: 0x24a58a,
  iris: 0x8872d9,
  amber: 0xe6a03e,
  coral: 0xe07466,
  blue: 0x558bcf,
} as const;

export const brand = "✦ 𝑶𝒅𝒚𝒔𝒔𝒆𝒊𝒂 𝑮𝒂𝒎𝒆𝒔 ✦";

const notices = {
  done: ["✅", "操作完成", palette.jade],
  invite: ["💌", "邀请已发送", palette.rose],
  declined: ["✉️", "已谢绝邀请", palette.iris],
  expired: ["⌛", "入口已失效", palette.amber],
  denied: ["🔒", "暂时无法使用", palette.amber],
  busy: ["⏳", "请稍等", palette.iris],
  invalid: ["🧭", "找不到这个区域", palette.amber],
  failed: ["⚠️", "操作结果待确认", palette.coral],
} as const;

export function notice(kind: keyof typeof notices, description: string) {
  const [icon, title, color] = notices[kind];
  return { embeds: [{ title: `${icon}  ${title}`, color, description }] };
}
