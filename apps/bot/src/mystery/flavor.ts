import { defaultParameters, type Parameters } from "./parameters.js";
import type { Room } from "./store.js";

export type FlavorEvent =
  "invite" | "accepted" | "decline" | "expired" | "turn" | "end" | "nickname" | "blocked";
type Lines = readonly [string, string, ...string[]];

const quips: Record<Room["game"], Record<FlavorEvent, Lines>> = {
  duel: {
    invite: [
      "🥊 拳谱只有三页，敢不敢来考个满分？",
      "🧠 读心术报名处，学费是面子。",
      "🪨 三个选项，总有一个是你看走眼的。",
    ],
    accepted: ["🤝 友情暂存，赛后凭截图赎回。", "🥁 二位落座，裁判开始数手指。"],
    decline: ["🍵 这套避战身法，连裁判都没看清。", "📜 兵法翻到最后一页，写着改天。"],
    expired: ["🍂 擂台长草了，拳谱先借给隔壁。", "🦗 蝉鸣响了三轮，没人接下战书。"],
    turn: [
      "🎭 他猜到你猜到他猜到了吗？",
      "🧠 读心进度九成九，最后一点靠蒙。",
      "✋ 桌子底下的手，比脸上的表情诚实。",
      "📝 本轮战略会议决定相信直觉。",
    ],
    end: ["📜 今日拳谱，明天就会被对手背下来。", "🥊 裁判已经收摊，复盘群刚刚成立。"],
    nickname: ["✍️ 三个手势，竟然还能拼出一个新名字。", "🪪 起名权从拳头转到了笔尖。"],
    blocked: ["🛡️ 裁判的印章没墨了，比分照旧。", "🪄 这回擂台结界比拳头硬。"],
  },
  devil: {
    invite: ["📞 铃响了。接起来，听听运气开什么价。", "🧰 工具箱开张，诚招一位试用员。"],
    accepted: ["🎩 两位都说自己会算，账本先收起来。", "📦 道具已就位，售后请找运气。"],
    decline: ["🚪 门口只留下一张写着下次的便签。", "📵 对方婉拒了这通命运来电。"],
    expired: ["🕯️ 烛芯烧短了一截，对面那把椅子还是空的。", "📞 您拨打的对手暂时无人接听。"],
    turn: [
      "🧮 算盘打得响，命运听不听另说。",
      "🔎 猜之前叫直觉，猜完才叫分析。",
      "📚 理论课满分，实操课还没交卷。",
      "🃏 牌桌外最不缺的就是事后诸葛亮。",
    ],
    end: ["🧾 运气的账单送到了，概不找零。", "📕 本场教学结束，课后作业是解释刚才发生了什么。"],
    nickname: ["🖋️ 工具箱的最后一格，原来装着一支笔。", "🎭 昵称也上了轮盘，节目效果拉满。"],
    blocked: ["🛡️ 神秘力量拦住了裁决，账单原路退回。", "🧿 命运盖了章，执行窗口却挂起了休息牌。"],
  },
  pressure: {
    invite: ["🎪 缺几位敢把下一棒交给朋友的勇士。", "🪑 椅子备了六张，胆量请自带。"],
    accepted: ["🎡 座次归命运管，表情管理请自理。", "🥁 鼓声一响，全桌突然开始相信概率。"],
    decline: ["🍵 有人选择在观众席研究概率。", "🧳 这趟压力之旅少了一件行李。"],
    expired: ["🎟️ 人没凑齐，压力原封退回。", "🫧 招募气球漏气了，大家下次再聚。"],
    turn: [
      "🧮 一桌概率学家，没一个肯签字。",
      "🎡 接力赛最考验的，果然是友情。",
      "🥁 这一桌的心跳，很难统一节拍。",
      "🫖 茶可以凉，场面不能冷。",
    ],
    end: ["🎪 散场了，请各位认领自己的心跳。", "📊 复盘会开到最后，结论还是运气。"],
    nickname: ["🤡 今天的礼帽换成了红鼻头。", "🎭 换个造型，下一桌还能认出你吗？"],
    blocked: ["🛡️ 压力表还在，执行器先歇菜了。", "⚙️ 轮盘转完了，神秘力量卡住了最后一齿。"],
  },
};

function lines(room: Room, event: FlavorEvent, streak: number): Lines {
  const base = quips[room.game][event];
  if (event !== "turn" && event !== "end") return base;
  const m = room.match;
  if (!m) return base;
  const headline = m.text.split("\n", 1)[0] ?? "";
  if (m.cancelled)
    return ["⏳ 裁判举牌，两边都没等到决定性的一拳。", "🥊 这页拳谱留白，下回再写。"];
  if (m.surrendered) return ["🏳️ 识时务也是一种战术。", "🧳 对局还热乎，撤退路线已经很熟了。"];
  if (m.text.includes("逆转获胜"))
    return ["🍾 谁把香槟开早了？瓶塞都飞回来了。", "🎢 领先只是序章，结尾另有作者。"];
  if (m.text.includes("平拳")) return ["📡 两边脑电波又撞频了。", "🪞 这桌对面坐的是镜子吗？"];
  if (headline.includes("超时"))
    return ["⏳ 灵魂还在加载，时钟先走一步。", "🐌 思路很长，倒计时很短。"];
  if (room.game === "pressure") {
    if (m.text.includes("赎罪结算"))
      return ["🤡 赎罪作业交齐了，化妆间请往这边走。", "🎭 鼻头的下班申请，已经递上去了。"];
    if (headline.includes("平局"))
      return ["🕊️ 轮盘退休，全桌和气生财。", "🍵 和平协议已签，茶水费另算。"];
    if (headline.includes("退出"))
      return ["🤡 退场通道直通化妆间。", "🎪 别人传枪，这位直接传送到后台。"];
    if (headline.includes("中弹"))
      return ["💥 胆量交卷，轮盘负责批改。", "🥁 鼓声停了，观众这才想起呼吸。"];
  }
  if (room.game === "devil" && m.text.includes("胜者剩余 1 点生命"))
    return ["🧵 最后一丝血，把胜负线缝上了。", "📏 血条就剩一小格，刚好够写一个赢。"];
  if (room.game === "devil" && headline.includes("逆转器"))
    return ["🔄 剧本翻了个面，编剧表示不知情。", "🌀 之前的算盘，麻烦再拨一遍。"];
  if (event === "end" && m.winner && streak >= 2)
    return ["🔥 还在赢？主持人快把台词念熟了。", "🧯 连胜的火气有点大，先让记分牌散散热。"];
  return base;
}

// 相同消息的重试保留同一句彩蛋，滚动更新时轮换。只取公开事件和开局分配的房间号。
export function flavor(room: Room, event: FlavorEvent, streak = 0): string {
  const choices = lines(room, event, streak);
  let seed = 0;
  for (const c of room.id + event) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
  return choices[(seed + room.revision) % choices.length] ?? choices[0];
}

export function gameRules(room: Room, current: Parameters = defaultParameters): string {
  const p = room.match ? (room.match.parameters ?? defaultParameters) : current;
  const rules: Record<Room["game"], string> = {
    duel: [
      "🥊 死斗 · 双人，招募 60 秒",
      `每轮 ${p.duelTurn} 秒，各自秘密出拳，提交后不可更改。石头胜剪刀，剪刀胜布，布胜石头。双方出拳后同时揭晓，平拳只算轮数。`,
      "先得 2 分获胜。单方超时对手得 1 分。双方都超时或打满 7 轮仍无人获胜，整局取消，不计战绩，不执行惩罚。",
      `胜者有 30 秒选择禁言败者 ${p.duelMute} 分钟或改名 ${p.duelNick} 分钟，未选默认禁言。选择改名后有 60 秒输入昵称。`,
    ].join("\n"),
    devil: [
      "🎲 恶魔轮盘 · 双人，招募 120 秒",
      `各 4 点生命，每回合 ${p.devilTurn} 秒，超时自动向对方开火。每次装入 5～8 发。实弹扣 1 点，空弹打自己可继续行动。打空后换弹，轮换先手。`,
      "开局和换弹各补 2～3 件道具，每人最多持有 4 件。用「道具说明」查看九种效果，探查结果仅自己能从「我的情报」查看。",
      `生命归零判负。至少 3 点生命时可主动认输。胜者有 60 秒选择禁言或改名，正常失败为 ${p.devilMute} 或 ${p.devilNick} 分钟，主动认输为 ${p.surrenderMute} 或 ${p.surrenderNick} 分钟。未选默认禁言 ${p.devilMute} 分钟。`,
    ].join("\n"),
    pressure: [
      "🎡 加压轮盘 · 3～6 人，招募 3 分钟",
      `顺序随机，六格弹巢。每批 9 发含 1～3 发哑弹，开局装 1 发。打空自动补 1 发，不加压力。最后一名存活者获胜。弹药用尽投票 ${p.pressureVote} 秒，超时同意和局，任一存活者反对就续局。`,
      "空枪或哑弹可传枪、再开蓄力、加压或在有资格时反击加压者。加压装入 1 + 蓄力层数，受空位和库存限制，蓄力至少 2 层可要求下家连开两枪。",
      "每人可退弹一次，少一发后重转并开枪，再自动传枪。强制连开只剩最后一枪时退弹可跳过这枪。被反击时不得退弹或退出。",
      `初始限时 ${p.pressureTurn} 秒，个人累计超时后降至 ${p.pressureShort}、${p.pressureFast} 秒。超时自动开火或传枪。中弹禁言 ${p.pressureMute} 分钟，每手动加压一发加 ${p.pressureStep} 秒，退弹不减。`,
      `主动退出锁定 🤡 昵称，结算后按退出时压力向上取整，至少 ${p.pressureClown} 分钟，总计最多 1 小时。带标记参赛不能再退出，完成对局可摘除。中弹会将剩余时长向上取整到分钟并加入禁言。`,
    ].join("\n"),
  };
  return rules[room.game];
}
