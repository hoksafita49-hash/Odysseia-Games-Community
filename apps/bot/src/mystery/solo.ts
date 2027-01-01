export function soloResult(user: string, minutes: number, expires: number, nick?: string) {
  const second = Math.ceil(expires / 1000);
  const description = nick
    ? "<@" +
      user +
      "> 抽中了 **" +
      nick.replace(/([*_~|\\`])/gu, "\\$1") +
      "**。新名字已经焊上，扳手在你手里。\n电脑端在本服右键自己的头像，手机端点自己的头像，选择编辑服务器个人资料即可修改。"
    : "<@" +
      user +
      "> 领取了 **" +
      minutes +
      " 分钟**沉默体验卡。\n自动解除时间 <t:" +
      second +
      ":F>（<t:" +
      second +
      ":R>），请提前组织好下一句话。";
  return {
    embeds: [{ title: nick ? "🎭 取名字好麻烦" : "⏳ 自刎归天", description }],
    allowed_mentions: { parse: [] },
  };
}
