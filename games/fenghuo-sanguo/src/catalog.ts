// 武将、卡牌与技能图鉴。牌数不是牌序，图鉴不含任何对局数据。
export const roster = [
  {
    artId: "H01",
    name: "曹操",
    faction: "魏",
    baseHp: 4,
    skills: [
      {
        name: "奸雄",
        summary: "受到伤害后，可拿走造成这次伤害的牌。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "护驾",
        summary: "需要【闪】时，可请其他魏将代打。",
        lordOnly: true,
        limited: false,
      },
    ],
  },
  {
    artId: "H02",
    name: "司马懿",
    faction: "魏",
    baseHp: 3,
    skills: [
      {
        name: "反馈",
        summary: "受到伤害后，可拿走伤害来源的一张牌。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "鬼才",
        summary: "任意判定生效前，可用一张手牌替换判定牌。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H03",
    name: "夏侯惇",
    faction: "魏",
    baseHp: 4,
    skills: [
      {
        name: "刚烈",
        summary: "受伤后可判定。若不是红桃，伤害来源须弃两张手牌或受到 1 点伤害。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H04",
    name: "张辽",
    faction: "魏",
    baseHp: 4,
    skills: [
      {
        name: "突袭",
        summary: "摸牌阶段可放弃正常摸牌，改从一至两名其他角色手里各随机拿一张牌。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H05",
    name: "许褚",
    faction: "魏",
    baseHp: 4,
    skills: [
      {
        name: "裸衣",
        summary: "摸牌阶段可少摸一张。本回合用【杀】或【决斗】造成的伤害增加 1 点。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H06",
    name: "郭嘉",
    faction: "魏",
    baseHp: 3,
    skills: [
      {
        name: "天妒",
        summary: "自己的判定牌生效后，可收为手牌。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "遗计",
        summary: "每受 1 点伤害，可看牌堆顶两张牌，自行分给任意角色。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H07",
    name: "甄姬",
    faction: "魏",
    baseHp: 3,
    skills: [
      {
        name: "倾国",
        summary: "可把黑色手牌当【闪】。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "洛神",
        summary: "准备阶段可反复判定，黑色牌归你。出现红色或主动停止时结束。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H08",
    name: "曹仁",
    faction: "魏",
    baseHp: 4,
    skills: [
      {
        name: "据守",
        summary: "结束阶段可翻面并摸四张牌，再选一张手牌弃掉。如果选的是装备，则改为使用。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H09",
    name: "夏侯渊",
    faction: "魏",
    baseHp: 4,
    skills: [
      {
        name: "神速",
        summary:
          "以下每项各能换一次无视距离的【杀】。跳过判定和摸牌，弃一张装备牌跳过出牌，翻面跳过弃牌。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H10",
    name: "荀彧",
    faction: "魏",
    baseHp: 3,
    skills: [
      {
        name: "驱虎",
        summary:
          "出牌阶段限一次。拼点赢，让对方对其攻击范围内的另一人造成 1 点伤害。没赢则由对方伤你 1 点。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "节命",
        summary: "每受 1 点伤害，可让一人把手牌补到其体力上限，最多补到五张。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H11",
    name: "典韦",
    faction: "魏",
    baseHp: 4,
    skills: [
      {
        name: "强袭",
        summary:
          "出牌阶段限两次。失去 1 点体力或弃一张武器牌，对一名其他角色造成 1 点伤害。同一回合不能重复指定同一人。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H12",
    name: "徐晃",
    faction: "魏",
    baseHp: 4,
    skills: [
      {
        name: "断粮",
        summary: "黑色基本牌或黑色装备牌可当【兵粮寸断】。目标手牌数不少于你时，无视距离。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H13",
    name: "刘备",
    faction: "蜀",
    baseHp: 4,
    skills: [
      {
        name: "仁德",
        summary: "出牌阶段可把手牌交给别人。累计给出第二张时，回复 1 点体力。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "激将",
        summary: "需要使用或打出【杀】时，可请其他蜀将代出。",
        lordOnly: true,
        limited: false,
      },
    ],
  },
  {
    artId: "H14",
    name: "关羽",
    faction: "蜀",
    baseHp: 4,
    skills: [
      {
        name: "武圣",
        summary: "可把任意一张红色牌当【杀】使用或打出。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H15",
    name: "张飞",
    faction: "蜀",
    baseHp: 4,
    skills: [
      {
        name: "咆哮",
        summary: "出牌阶段使用【杀】没有次数限制。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H16",
    name: "诸葛亮",
    faction: "蜀",
    baseHp: 3,
    skills: [
      {
        name: "观星",
        summary:
          "准备阶段可看牌堆顶五张牌，自行排序，分别放回牌堆顶或底。五人、八人局都不因减员而少看。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "空城",
        summary: "没有手牌时，不能成为【杀】或【决斗】的目标。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H17",
    name: "赵云",
    faction: "蜀",
    baseHp: 4,
    skills: [
      {
        name: "龙胆",
        summary: "可把【杀】当【闪】，也能把【闪】当【杀】。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H18",
    name: "马超",
    faction: "蜀",
    baseHp: 4,
    skills: [
      {
        name: "马术",
        summary: "计算你到其他角色的距离时，距离减 1。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "铁骑",
        summary: "用【杀】指定目标后可判定。若为红色，目标不能用【闪】抵消这张【杀】。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H19",
    name: "黄月英",
    faction: "蜀",
    baseHp: 3,
    skills: [
      {
        name: "集智",
        summary: "每用一张非延时锦囊，可摸一张牌。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "奇才",
        summary: "使用锦囊牌时无视距离。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H20",
    name: "黄忠",
    faction: "蜀",
    baseHp: 4,
    skills: [
      {
        name: "烈弓",
        summary:
          "出牌阶段用【杀】时，若目标手牌数不小于你的当前体力，或不大于你的攻击范围，可使此【杀】无法被抵消。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H21",
    name: "魏延",
    faction: "蜀",
    baseHp: 4,
    skills: [
      {
        name: "狂骨",
        summary: "对距离 1 以内的角色每造成 1 点伤害，可回复 1 点体力或摸一张牌。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H22",
    name: "庞统",
    faction: "蜀",
    baseHp: 3,
    skills: [
      {
        name: "连环",
        summary: "可把梅花手牌当【铁索连环】使用，也可将它重铸，弃掉后摸一张新牌。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "涅槃",
        summary: "濒死时可弃掉所有手牌、装备和判定区的牌，重置武将、摸三张牌并回到 3 点体力。",
        lordOnly: false,
        limited: true,
      },
    ],
  },
  {
    artId: "H23",
    name: "孟获",
    faction: "蜀",
    baseHp: 4,
    skills: [
      {
        name: "祸首",
        summary: "【南蛮入侵】对你无效。无论谁出这张牌，造成的伤害都算你的。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "再起",
        summary:
          "受伤时可放弃正常摸牌，改亮出 X＋1 张牌，X 为已失体力。每张红桃回 1 点体力并弃掉，其余归你。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H24",
    name: "祝融",
    faction: "蜀",
    baseHp: 4,
    skills: [
      {
        name: "巨象",
        summary: "【南蛮入侵】对你无效。别人用的【南蛮入侵】结算后进入弃牌堆时归你。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "烈刃",
        summary: "用【杀】造成伤害后，可与受伤者拼点，赢了就拿走对方一张牌。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H25",
    name: "孙权",
    faction: "吴",
    baseHp: 4,
    skills: [
      {
        name: "制衡",
        summary: "出牌阶段限一次。可弃任意数量的手牌和装备，再摸相同数量的牌。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "救援",
        summary: "其他吴将对你用【桃】时，多回复 1 点体力。",
        lordOnly: true,
        limited: false,
      },
    ],
  },
  {
    artId: "H26",
    name: "甘宁",
    faction: "吴",
    baseHp: 4,
    skills: [
      {
        name: "奇袭",
        summary: "可把一张黑色牌当【过河拆桥】。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H27",
    name: "吕蒙",
    faction: "吴",
    baseHp: 4,
    skills: [
      {
        name: "克己",
        summary: "本回合没使用或打出过【杀】，可以跳过弃牌阶段，把手牌留到下回合。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H28",
    name: "黄盖",
    faction: "吴",
    baseHp: 4,
    skills: [
      {
        name: "苦肉",
        summary: "出牌阶段可主动失去 1 点体力，换取两张牌。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H29",
    name: "周瑜",
    faction: "吴",
    baseHp: 3,
    skills: [
      {
        name: "反间",
        summary: "出牌阶段限一次。让一人先猜花色，再随机拿你一张手牌。猜错则受到 1 点伤害。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "英姿",
        summary: "摸牌阶段可以多摸一张牌。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H30",
    name: "大乔",
    faction: "吴",
    baseHp: 3,
    skills: [
      {
        name: "国色",
        summary: "可把一张方块牌当【乐不思蜀】。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "流离",
        summary: "成为【杀】的目标时，可弃一张牌，转给自己攻击范围内、除出杀者以外的另一人。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H31",
    name: "陆逊",
    faction: "吴",
    baseHp: 3,
    skills: [
      {
        name: "谦逊",
        summary: "不会成为【顺手牵羊】或【乐不思蜀】的目标。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "连营",
        summary: "失去最后一张手牌时，可再摸一张。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H32",
    name: "孙尚香",
    faction: "吴",
    baseHp: 3,
    skills: [
      {
        name: "结姻",
        summary: "出牌阶段限一次。弃两张手牌，让自己和一名受伤的男性角色各回复 1 点体力。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "枭姬",
        summary: "装备区每失去一张牌，可摸两张牌。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H33",
    name: "小乔",
    faction: "吴",
    baseHp: 3,
    skills: [
      {
        name: "天香",
        summary:
          "受伤前可弃一张红桃手牌免伤。你让另一人承受原伤害，再按其所失体力摸牌，最多五张。也可改让其失去 1 点体力并拿走弃牌。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "红颜",
        summary: "你的黑桃牌都视为红桃牌。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H34",
    name: "孙坚",
    faction: "吴",
    baseHp: 4,
    skills: [
      {
        name: "英魂",
        summary:
          "准备阶段若已受伤，你可让另一人摸 X 弃一，或摸一弃 X。X 等于你已失去的体力，由你选方案。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H35",
    name: "太史慈",
    faction: "吴",
    baseHp: 4,
    skills: [
      {
        name: "天义",
        summary:
          "出牌阶段限一次。拼点赢，本回合攻击范围无限，可多出一张【杀】，每张【杀】可多选一个目标。没赢则本回合不能再用【杀】。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H36",
    name: "周泰",
    faction: "吴",
    baseHp: 4,
    skills: [
      {
        name: "不屈",
        summary:
          "濒死时亮出牌堆顶一张牌作为「创」。若点数和已有的「创」都不同，回复至 1 点体力。若重复，则移去新牌。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H37",
    name: "华佗",
    faction: "群",
    baseHp: 3,
    skills: [
      {
        name: "急救",
        summary: "自己回合外，可把一张红色牌当【桃】。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "青囊",
        summary: "出牌阶段限一次。弃一张手牌，让一人回复 1 点体力。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H38",
    name: "吕布",
    faction: "群",
    baseHp: 4,
    skills: [
      {
        name: "无双",
        summary: "你的【杀】需要两张【闪】才能抵消。与你【决斗】的人每次需连出两张【杀】。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H39",
    name: "貂蝉",
    faction: "群",
    baseHp: 3,
    skills: [
      {
        name: "离间",
        summary: "出牌阶段限一次。弃一张牌，让一名男性角色向另一名男性角色发起【决斗】。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "闭月",
        summary: "结束阶段可摸一张牌。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H40",
    name: "张角",
    faction: "群",
    baseHp: 3,
    skills: [
      {
        name: "雷击",
        summary:
          "使用或打出【闪】时，可让另一人判定。黑桃时对其造成 2 点雷电伤害。梅花时你回 1 点体力，再对其造成 1 点雷电伤害。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "鬼道",
        summary: "判定生效前，可用一张黑色牌替换判定牌。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "黄天",
        summary: "其他群将各可在自己的出牌阶段交给你一张【闪】或【闪电】，每人每回合一次。",
        lordOnly: true,
        limited: false,
      },
    ],
  },
  {
    artId: "H41",
    name: "袁绍",
    faction: "群",
    baseHp: 4,
    skills: [
      {
        name: "乱击",
        summary: "可把两张花色相同的手牌当【万箭齐发】使用。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H42",
    name: "华雄",
    faction: "群",
    baseHp: 6,
    skills: [
      {
        name: "耀武",
        summary: "别人用红色【杀】伤到你后，攻击者可选择回复 1 点体力或摸一张牌。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H43",
    name: "庞德",
    faction: "群",
    baseHp: 4,
    skills: [
      {
        name: "马术",
        summary: "计算你到其他角色的距离时，距离减 1。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "鞬出",
        summary:
          "用【杀】指定目标后，可令其弃一张牌。弃装备牌则不能出【闪】，弃其他牌则收下此【杀】且不受其效果。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H44",
    name: "颜良文丑",
    faction: "群",
    baseHp: 4,
    skills: [
      {
        name: "双雄",
        summary: "放弃正常摸牌，改为判定并拿走判定牌。本回合可把与判定牌颜色相反的手牌当【决斗】。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H45",
    name: "于吉",
    faction: "群",
    baseHp: 3,
    skills: [
      {
        name: "蛊惑",
        summary:
          "每回合限一次。扣一张手牌，声称是某张基本牌。没人质疑就生效。若被质疑，真牌生效且质疑者失去 1 点体力，假牌作废并归质疑者。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H46",
    name: "贾诩",
    faction: "群",
    baseHp: 3,
    skills: [
      {
        name: "完杀",
        summary: "你的回合里，只有你和濒死者本人能使用【桃】。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "乱武",
        summary: "出牌阶段，让其余人依次对距离最近的人用【杀】，做不到就失去 1 点体力。",
        lordOnly: false,
        limited: true,
      },
      {
        name: "帷幕",
        summary: "不能成为黑色锦囊的目标。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H47",
    name: "蔡文姬",
    faction: "群",
    baseHp: 3,
    skills: [
      {
        name: "悲歌",
        summary:
          "有人被【杀】打伤后，可弃一张牌让伤者判定。红桃让伤者回 1 点体力，方块让伤者摸两张，梅花让伤害来源弃两张，黑桃让伤害来源翻面。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "断肠",
        summary: "击杀你的人失去全部武将技能，装备仍有效。",
        lordOnly: false,
        limited: false,
      },
    ],
  },
  {
    artId: "H48",
    name: "董卓",
    faction: "群",
    baseHp: 8,
    skills: [
      {
        name: "酒池",
        summary: "可把黑桃手牌当【酒】。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "肉林",
        summary: "你与女性角色互相用【杀】时，目标须连出两张【闪】才能抵消。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "崩坏",
        summary: "结束阶段若体力不是全场最低，须失去 1 点体力或减 1 点体力上限。",
        lordOnly: false,
        limited: false,
      },
      {
        name: "暴虐",
        summary: "其他群将造成伤害后，你可判定，黑桃时回复 1 点体力。",
        lordOnly: true,
        limited: false,
      },
    ],
  },
] as const;
export const cardFaces = [
  {
    artId: "C01",
    name: "普通杀",
    category: "基本牌",
    subtype: "杀",
    quantity: 30,
    summary: "对攻击范围内的一人使用。对方可以出【闪】抵消，否则受到 1 点普通伤害。",
  },
  {
    artId: "C02",
    name: "火杀",
    category: "基本牌",
    subtype: "杀",
    quantity: 5,
    summary:
      "和普通杀一样可以被【闪】抵消。命中造成 1 点火焰伤害，能通过连环传导。穿【藤甲】的目标会多受 1 点火焰伤害。",
  },
  {
    artId: "C03",
    name: "雷杀",
    category: "基本牌",
    subtype: "杀",
    quantity: 9,
    summary: "命中造成 1 点雷电伤害，能通过连环传导。【藤甲】无法抵挡雷杀。",
  },
  {
    artId: "C04",
    name: "闪",
    category: "基本牌",
    subtype: "闪",
    quantity: 24,
    summary: "抵消对你使用的一次【杀】，也能躲开【万箭齐发】对你的这次攻击。",
  },
  {
    artId: "C05",
    name: "桃",
    category: "基本牌",
    subtype: "桃",
    quantity: 12,
    summary:
      "出牌阶段可给受伤的自己回复 1 点体力。有人濒死时，也可给濒死者回复 1 点体力，包括自己。",
  },
  {
    artId: "C06",
    name: "酒",
    category: "基本牌",
    subtype: "酒",
    quantity: 5,
    summary:
      "每回合可用一次，使本回合下一张【杀】伤害加 1。自己濒死时还可用来回复 1 点体力，自救不占这次机会。",
  },
  {
    artId: "C07",
    name: "无中生有",
    category: "锦囊牌",
    subtype: "锦囊",
    quantity: 4,
    summary: "自己摸两张牌。",
  },
  {
    artId: "C08",
    name: "过河拆桥",
    category: "锦囊牌",
    subtype: "锦囊",
    quantity: 6,
    summary: "选一名其他角色，弃掉对方区域内的一张牌。没有距离限制。",
  },
  {
    artId: "C09",
    name: "顺手牵羊",
    category: "锦囊牌",
    subtype: "锦囊",
    quantity: 5,
    summary: "选一名距离 1 以内的其他角色，把对方区域内的一张牌拿到自己手里。",
  },
  {
    artId: "C10",
    name: "决斗",
    category: "锦囊牌",
    subtype: "锦囊",
    quantity: 3,
    summary: "目标先出【杀】，然后双方轮流出【杀】。谁先不出，谁就受到 1 点伤害。",
  },
  {
    artId: "C11",
    name: "借刀杀人",
    category: "锦囊牌",
    subtype: "锦囊",
    quantity: 2,
    summary:
      "指定一名装备武器的其他角色，让其对你选定的、在其攻击范围内的另一人出【杀】。如果不出，你获得那把武器。",
  },
  {
    artId: "C12",
    name: "火攻",
    category: "锦囊牌",
    subtype: "锦囊",
    quantity: 3,
    summary:
      "让一名有手牌的角色展示一张手牌。你可以弃掉一张相同花色的手牌，对其造成 1 点火焰伤害。",
  },
  {
    artId: "C13",
    name: "铁索连环",
    category: "锦囊牌",
    subtype: "锦囊",
    quantity: 6,
    summary:
      "选一至两人，分别切换其连环状态。火焰或雷电伤害会传给其他连环角色，随后解除连环。也可直接重铸，弃掉这张牌再摸一张。",
  },
  {
    artId: "C14",
    name: "南蛮入侵",
    category: "锦囊牌",
    subtype: "锦囊",
    quantity: 3,
    summary: "其他存活角色依次出【杀】，没出的人各受 1 点伤害。",
  },
  {
    artId: "C15",
    name: "万箭齐发",
    category: "锦囊牌",
    subtype: "锦囊",
    quantity: 1,
    summary: "其他存活角色依次出【闪】，没出的人各受 1 点伤害。",
  },
  {
    artId: "C16",
    name: "桃园结义",
    category: "锦囊牌",
    subtype: "锦囊",
    quantity: 1,
    summary: "所有受伤且存活的角色各回复 1 点体力，包括你自己。",
  },
  {
    artId: "C17",
    name: "五谷丰登",
    category: "锦囊牌",
    subtype: "锦囊",
    quantity: 2,
    summary: "亮出与存活人数相同数量的牌。从你开始，每人依次挑一张。",
  },
  {
    artId: "C18",
    name: "无懈可击",
    category: "锦囊牌",
    subtype: "响应锦囊",
    quantity: 7,
    summary: "抵消锦囊对当前目标的这一次效果。也能抵消另一张【无懈可击】。多人锦囊按目标分别结算。",
  },
  {
    artId: "C19",
    name: "乐不思蜀",
    category: "锦囊牌",
    subtype: "延时锦囊",
    quantity: 3,
    summary: "放到另一人面前。判定牌不是红桃时，该角色跳过当回合的出牌阶段。",
  },
  {
    artId: "C20",
    name: "兵粮寸断",
    category: "锦囊牌",
    subtype: "延时锦囊",
    quantity: 2,
    summary: "放到距离 1 以内的另一人面前。判定牌不是梅花时，该角色跳过当回合的摸牌阶段。",
  },
  {
    artId: "C21",
    name: "闪电",
    category: "锦囊牌",
    subtype: "延时锦囊",
    quantity: 2,
    summary:
      "先放到自己面前。若判定为黑桃 2 至 9，承受 3 点雷电伤害，否则传给下一位能放置【闪电】的角色。",
  },
  {
    artId: "C22",
    name: "诸葛连弩",
    category: "装备牌",
    subtype: "武器",
    quantity: 2,
    summary: "出牌阶段使用【杀】没有次数限制。攻击范围仍是 1。",
    range: 1,
  },
  {
    artId: "C23",
    name: "青釭剑",
    category: "装备牌",
    subtype: "武器",
    quantity: 1,
    summary: "用【杀】攻击时，无视目标的防具效果。对方仍然可以正常打出【闪】。",
    range: 2,
  },
  {
    artId: "C24",
    name: "雌雄双股剑",
    category: "装备牌",
    subtype: "武器",
    quantity: 1,
    summary: "用【杀】指定异性武将时，可让对方二选一。对方弃一张手牌，或让你摸一张。",
    range: 2,
  },
  {
    artId: "C25",
    name: "寒冰剑",
    category: "装备牌",
    subtype: "武器",
    quantity: 1,
    summary: "【杀】即将造成伤害时，可以放弃这次伤害，改为依次弃掉对方的两张牌，可选手牌或装备。",
    range: 2,
  },
  {
    artId: "C26",
    name: "古锭刀",
    category: "装备牌",
    subtype: "武器",
    quantity: 1,
    summary: "【杀】造成伤害时，如果目标没有手牌，这次伤害增加 1 点。",
    range: 2,
  },
  {
    artId: "C27",
    name: "贯石斧",
    category: "装备牌",
    subtype: "武器",
    quantity: 1,
    summary: "对方出【闪】抵消你的【杀】时，你可以弃两张牌，让这次攻击仍然命中。",
    range: 3,
  },
  {
    artId: "C28",
    name: "青龙偃月刀",
    category: "装备牌",
    subtype: "武器",
    quantity: 1,
    summary:
      "你的【杀】被【闪】抵消后，可以立即对同一目标再出一张【杀】。如果又被闪避，还能继续追击。",
    range: 3,
  },
  {
    artId: "C29",
    name: "丈八蛇矛",
    category: "装备牌",
    subtype: "武器",
    quantity: 1,
    summary: "可以把任意两张手牌合起来，当一张【杀】使用或打出。",
    range: 3,
  },
  {
    artId: "C30",
    name: "方天画戟",
    category: "装备牌",
    subtype: "武器",
    quantity: 1,
    summary: "如果使用的【杀】是最后一张手牌，可以额外指定最多两名目标，合计最多攻击三人。",
    range: 4,
  },
  {
    artId: "C31",
    name: "朱雀羽扇",
    category: "装备牌",
    subtype: "武器",
    quantity: 1,
    summary: "可以把普通【杀】转成【火杀】，能触发火焰增伤和连环传导。",
    range: 4,
  },
  {
    artId: "C32",
    name: "麒麟弓",
    category: "装备牌",
    subtype: "武器",
    quantity: 1,
    summary: "用【杀】造成伤害时，还可以弃掉目标装备的一匹坐骑。进攻马和防御马都能选。",
    range: 5,
  },
  {
    artId: "C33",
    name: "八卦阵",
    category: "装备牌",
    subtype: "防具",
    quantity: 2,
    summary: "需要出【闪】时可以判定。红色视为出了一张【闪】，黑色仍可自己出【闪】。",
  },
  {
    artId: "C34",
    name: "仁王盾",
    category: "装备牌",
    subtype: "防具",
    quantity: 1,
    summary: "黑色的【杀】对你无效。这副牌里 9 张【雷杀】都是黑色。",
  },
  {
    artId: "C35",
    name: "藤甲",
    category: "装备牌",
    subtype: "防具",
    quantity: 2,
    summary: "普通【杀】、【南蛮入侵】和【万箭齐发】对你无效。受到火焰伤害时，伤害增加 1 点。",
  },
  {
    artId: "C36",
    name: "白银狮子",
    category: "装备牌",
    subtype: "防具",
    quantity: 1,
    summary: "单次受到的伤害超过 1 点时，减至 1 点。失去装备区的这件防具后，回复 1 点体力。",
  },
  {
    artId: "C37",
    name: "赤兔",
    category: "装备牌",
    subtype: "进攻马",
    quantity: 1,
    summary: "进攻马。计算你到其他角色的距离时减 1，更容易攻击远处的目标。",
  },
  {
    artId: "C38",
    name: "紫骍",
    category: "装备牌",
    subtype: "进攻马",
    quantity: 1,
    summary: "进攻马。计算你到其他角色的距离时减 1，更容易攻击远处的目标。",
  },
  {
    artId: "C39",
    name: "大宛",
    category: "装备牌",
    subtype: "进攻马",
    quantity: 1,
    summary: "进攻马。计算你到其他角色的距离时减 1，更容易攻击远处的目标。",
  },
  {
    artId: "C40",
    name: "的卢",
    category: "装备牌",
    subtype: "防御马",
    quantity: 1,
    summary: "防御马。计算其他角色到你的距离时加 1，别人更难攻击到你。",
  },
  {
    artId: "C41",
    name: "绝影",
    category: "装备牌",
    subtype: "防御马",
    quantity: 1,
    summary: "防御马。计算其他角色到你的距离时加 1，别人更难攻击到你。",
  },
  {
    artId: "C42",
    name: "爪黄飞电",
    category: "装备牌",
    subtype: "防御马",
    quantity: 1,
    summary: "防御马。计算其他角色到你的距离时加 1，别人更难攻击到你。",
  },
  {
    artId: "C43",
    name: "骅骝",
    category: "装备牌",
    subtype: "防御马",
    quantity: 1,
    summary: "防御马。计算其他角色到你的距离时加 1，别人更难攻击到你。",
  },
] as const;
export const otherArt = [
  {
    artId: "R01",
    name: "主公",
  },
  {
    artId: "R02",
    name: "忠臣",
  },
  {
    artId: "R03",
    name: "反贼",
  },
  {
    artId: "R04",
    name: "内奸",
  },
  {
    artId: "B01",
    name: "通用牌背",
  },
  {
    artId: "S01",
    name: "虎牢关之战",
  },
  {
    artId: "S02",
    name: "赤壁之战",
  },
  {
    artId: "S03",
    name: "官渡之战",
  },
  {
    artId: "S04",
    name: "长坂坡之战",
  },
  {
    artId: "S05",
    name: "夷陵之战",
  },
] as const;
