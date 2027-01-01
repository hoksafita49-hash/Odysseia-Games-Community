import { cardFaces, otherArt, roster } from "@odysseia/fenghuo-sanguo/catalog";
import type { FenghuoPlayer, FenghuoRole, FenghuoView } from "@odysseia/fenghuo-sanguo/protocol";

export type PlayingCard = FenghuoView["table"][number];
export type Hero = (typeof roster)[number];
export type Face = (typeof cardFaces)[number];

export const heroes = new Map<string, Hero>(roster.map((h) => [h.artId, h]));
export const faces = new Map<string, Face>(cardFaces.map((c) => [c.artId, c]));
const other = new Map<string, string>(otherArt.map((a) => [a.artId, a.name]));
export function title(id: string | null) {
  return id ? (heroes.get(id)?.name ?? faces.get(id)?.name ?? other.get(id) ?? "未知") : "待选将";
}
export function faceName(id: string) {
  return id === "C01" ? "杀" : title(id);
}
export const factions = { 魏: "#233f78", 蜀: "#922318", 吴: "#1c5645", 群: "#58365e" };
export const goals: Record<FenghuoRole, string> = {
  R01: "主公存活，消灭全部反贼与内奸。主公的初始体力和上限各加一点。",
  R02: "保护主公，消灭全部反贼与内奸。即使阵亡，也按全局阵营胜负结算。",
  R03: "使主公阵亡，且不能让内奸成为唯一幸存者。阵亡的反贼也共享胜负。",
  R04: "先消灭主公以外的其他角色，最后击败主公，独自存活。",
};
export function identity(role: FenghuoRole | null) {
  return role ? title(role) : "身份未知";
}

export const states: Record<string, string> = {
  天义胜: "本回合出杀不限距离，不改变武器的基础攻击范围。",
  连环: "受到火焰或雷电伤害时，属性伤害会传给其他处于连环的角色。传导后解除连环。",
  翻面: "下一次轮到此角色时翻回正面并跳过该回合。",
  濒死: "体力已降至零或以下，正在按顺序求救。回复到至少一点才脱离濒死。",
  阵亡: "身份已公开，不能继续操作。本局结束后自动结算。",
  离线: "座位仍保留，具体进度与截止时间以当前牌桌为准。",
  已离桌: "本局不能重新入席。",
};
export function statuses(player: FenghuoPlayer) {
  const badges = [
    player.dead && "阵亡",
    player.dying && "濒死",
    player.chained && "连环",
    player.flipped && "翻面",
    player.left ? "已离桌" : player.offline && "离线",
    ...player.marks,
  ];
  return [...new Set(badges.filter((v): v is string => !!v))];
}
export const slots = ["武器", "防具", "进攻马", "防御马"] as const;
export const suits = { heart: "♥", diamond: "♦", club: "♣", spade: "♠" };
const ranks = ["", "A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
export function rank(card: PlayingCard) {
  return ranks[card.rank] ?? String(card.rank);
}
export function pip(card: PlayingCard) {
  return suits[card.suit] + rank(card);
}
export function red(card: PlayingCard) {
  return card.suit === "heart" || card.suit === "diamond";
}
export function slotEffect(face: Face) {
  if ("range" in face) return `武器 · 攻击范围 ${face.range}`;
  if (face.subtype === "进攻马") return "进攻马 · 你到其他角色的距离 −1";
  if (face.subtype === "防御马") return "防御马 · 其他角色到你的距离 +1";
  return face.subtype;
}

// 图鉴介绍仅说明各将的玩法特点，不能由武将或势力推断本局身份。
export const introductions: Record<Hero["artId"], string> = {
  H01: "魏军统帅，善于收拢来袭兵器，为己所用。",
  H02: "魏国谋士，擅长把握判定时机，扭转局势。",
  H03: "魏军猛将，受伤时仍有机会令对手付出代价。",
  H04: "善于突袭的魏将，能从对方手中夺取补给。",
  H05: "魏军力士，宁可暂缓补给，也要加强攻势。",
  H06: "魏国谋士，能把受伤与判定转为筹措手牌的机会。",
  H07: "善用黑色牌的魏将，洛神与倾国兼顾补给与自保。",
  H08: "擅长据守的魏将，以暂时休整换取手牌。",
  H09: "重视行军速度的魏将，能越过通常的距离限制发起进攻。",
  H10: "魏国谋士，以拼点策动攻势，也能为同伴补牌。",
  H11: "敢于近身强攻的魏将，能以武器或体力发起突击。",
  H12: "擅长截断粮道的魏将，能将黑色牌转为兵粮寸断。",
  H13: "蜀军统帅，擅长把手牌交给需要的同伴。",
  H14: "蜀军猛将，能以红色牌代替杀，灵活把握进攻机会。",
  H15: "蜀军猛将，手中有杀便可接连出击。",
  H16: "蜀国军师，善于安排牌序，也能以空城守身。",
  H17: "攻守兼备的蜀将，手中的杀与闪可以相互转化。",
  H18: "蜀军骑将，能以铁骑突阵，压制敌军防守。",
  H19: "善用锦囊的蜀将，可借出谋划策补充手牌。",
  H20: "蜀军老将，能根据对方手牌多寡把握强攻时机。",
  H21: "擅长近身作战的蜀将，在进攻中恢复体力。",
  H22: "蜀国谋士，长于连环布局，危急时可借涅槃重整。",
  H23: "善用南蛮入侵的蜀将，受伤后可争取更多补给。",
  H24: "蜀军女将，能收取南蛮入侵，并在命中后与对方拼点。",
  H25: "吴军统帅，能通过制衡更换手中的资源。",
  H26: "擅长奇袭的吴将，可用黑色牌破坏对手的布置。",
  H27: "善于隐忍的吴将，能在暂缓攻势时保留手牌。",
  H28: "敢于冒险的吴将，可以体力换取新的补给。",
  H29: "吴国都督，擅长扩充手牌，并以花色与对手周旋。",
  H30: "吴军女将，善于用国色与流离限制对手、化解来袭。",
  H31: "吴国谋将，善于避开部分锦囊，在手牌耗尽时接续补给。",
  H32: "吴军女将，擅长协力疗伤，也能从装备变动中获益。",
  H33: "擅长红桃转化的吴将，能用天香改变伤害的去向。",
  H34: "吴军将领，受伤后可用英魂调动他人手牌。",
  H35: "吴军斗将，拼点胜利后可发起更大范围的进攻。",
  H36: "吴军勇将，危急时有机会借不屈留在战场。",
  H37: "精于医术的群雄，擅长施救与主动治疗。",
  H38: "长于单挑的猛将，对手需要连续应对其攻势。",
  H39: "善于离间的群雄，能令两名男性角色展开决斗。",
  H40: "善用雷电与判定的群雄，防守之际仍可发动雷击。",
  H41: "群雄统帅，可将同花色手牌化作漫天箭雨。",
  H42: "体力充沛的群雄，须留意对手以红色杀命中的收益。",
  H43: "擅长骑战的群雄，射击时可令目标弃牌。",
  H44: "两将并肩共占一席，借判定颜色把手牌化作决斗。",
  H45: "擅长虚实变化的群雄，可暗扣手牌，引人质疑。",
  H46: "群雄谋士，擅控救援时机，亦可发动一次乱武。",
  H47: "善以悲歌援助伤者，阵亡时也能影响击杀者的技能。",
  H48: "体力上限很高的群雄，需权衡酒池的收益和崩坏的代价。",
};

const use: Record<string, [string, string]> = {
  C01: ["出牌阶段，指定攻击范围内的角色。也可在要求打出杀时响应。", "目标可打出闪。"],
  C02: ["出牌阶段，指定攻击范围内的角色。也可作为杀响应。", "目标可打出闪。"],
  C03: ["出牌阶段，指定攻击范围内的角色。也可作为杀响应。", "目标可打出闪。"],
  C04: ["遭遇杀或万箭齐发，轮到你响应时。", "打出后抵消这一次攻击。"],
  C05: ["出牌阶段用于自己，或在濒死救援时用于求救者。", "按求救顺序交桃，不能以无懈可击抵消。"],
  C06: ["出牌阶段用于自己，或自己濒死时自救。", "强化后的杀仍可用闪应对。"],
  C07: ["出牌阶段，目标为自己。", "无懈可击。"],
  C08: ["出牌阶段，指定区域内有牌的另一人。", "无懈可击。"],
  C09: ["出牌阶段，指定距离不超过一且区域内有牌的另一人。", "无懈可击。"],
  C10: ["出牌阶段，指定另一人。", "无懈可击，或从对方开始轮流打出杀。"],
  C11: ["出牌阶段，先选持武器者，再选其攻击范围内的角色。", "无懈可击，或持武器者按要求使用杀。"],
  C12: ["出牌阶段，指定一名有手牌的角色。", "无懈可击，或展示一张手牌。"],
  C13: ["出牌阶段，指定一至两名角色。也可不指定目标而重铸。", "指定目标时可以无懈可击分别抵消。"],
  C14: ["出牌阶段，其他存活角色依次结算。", "无懈可击或打出杀。"],
  C15: ["出牌阶段，其他存活角色依次结算。", "无懈可击或打出闪。"],
  C16: ["出牌阶段，对所有存活且受伤角色生效。", "无懈可击，按目标分别抵消。"],
  C17: ["出牌阶段，从自己起轮流选牌。", "无懈可击，或从已亮出的牌里选一张。"],
  C18: ["锦囊对当前角色生效前，也可响应另一张无懈可击。", "可再用无懈可击反制。"],
  C19: ["出牌阶段，放入另一人的判定区。", "无懈可击，判定时可用符合条件的改判技能。"],
  C20: ["出牌阶段，放入距离不超过一的另一人的判定区。", "无懈可击，判定时可用符合条件的改判技能。"],
  C21: ["出牌阶段，放入自己的判定区。", "无懈可击，判定时可用符合条件的改判技能。"],
};
export function guide(face: Face) {
  const [timing, response] = use[face.artId] ?? [
    "出牌阶段，装入自己的相应装备栏。更换时移去原装备。",
    "装备本身不受无懈可击影响。",
  ];
  return { timing, response };
}
