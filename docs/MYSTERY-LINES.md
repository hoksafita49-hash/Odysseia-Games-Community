# 神秘小游戏文案与彩蛋

五款游戏共用[本地选择器](../apps/bot/src/mystery/flavor.ts)。每种事件独立抽取，结果和操作提示由游戏本身生成。彩蛋跟在同一条消息里，不改变胜负、惩罚、计时或战绩，不另发消息。

| 游戏及源文件 | 事件池 | 原创短句 |
|---|---:|---:|
| [自刎归天](../apps/bot/src/mystery/lines/mute.ts) | 7 | 44 |
| [取名字好麻烦](../apps/bot/src/mystery/lines/name.ts) | 7 | 44 |
| [死斗](../apps/bot/src/mystery/lines/duel.ts) | 26 | 135 |
| [恶魔轮盘](../apps/bot/src/mystery/lines/devil.ts) | 39 | 227 |
| [加压轮盘](../apps/bot/src/mystery/lines/pressure.ts) | 38 | 243 |
| [通用特殊事件及彩蛋](../apps/bot/src/mystery/lines/extra.ts) | 9 | 53 |
| 合计 | 126 | 746 |

每条模板只计一次。时间替换、彩蛋组合、表情与格式变化均不增加计数。恶魔轮盘含 4 条仅本人可见的情报复盘。

## 选择和重试

- [单人](../apps/bot/src/mystery/solo.ts)看实际执行结果。多人由[回合反馈](../apps/bot/src/mystery/turn-display.ts)和[操作面板](../apps/bot/src/mystery/game-panels.ts)从已公开事件选出本次重点。多个条件同时成立时只展示一条主文案。
- 使用独立的 `node:crypto.randomInt`，不消耗玩法随机数或调用外部服务。单人按玩家、多人按频道，在上次使用后 15 分钟内参考最近 24 条。对局另记最近 64 条。优先从未出现的模板里随机抽取，小池用完再轮换。
- 同一个版本的重试和刷新沿用首次抽签结果。多人随房间状态保存当前文案与轮换记录，旧存档缺字段时从空记录开始。进程内另有最多 2,048 个重试键和 2,048 个近期记录。单人消息不跨重启保存缓存。
- 事件键由代码指定，文案不接收玩家自定义内容。私密复盘走单独的 `privateLine`，不进入公开面板或公屏轮换记录。

## 条件彩蛋

| 游戏 | 触发条件 |
|---|---|
| 自刎归天 | 11、22、33、44、55 分钟走叠数彩蛋。60 分钟走顶格彩蛋。常规分 5、6～15、16～30、31～59 分钟四档。执行失败单独提示。 |
| 取名字好麻烦 | 同一人 30 分钟内再次成功抽名，或抽中含图形表情的昵称。普通名字按不超过 2 字、3～9 字、至少 10 字分池。 |
| 死斗 | 连续平拳达到 3 轮或 5 轮，打满七轮未决，全局只用同一手势取胜，从 0 比 1 翻盘，第七轮决胜。 |
| 恶魔轮盘 | 连续空弹、连续对自己开出空弹、无伤取胜、绝境翻盘、偷用手锯制胜、过期药致自己出局、逆转器改出的同一发制胜。已探明当前弹位却用实弹打自己或用空弹打对手时，单独给本人复盘。 |
| 加压轮盘 | 第一枪中弹、满六格遇哑弹、加压者被反击淘汰、蓄力至少两层、退弹仍中弹、赎罪成功或中弹折算、和局投票出现反对、满员局冠军。 |
| 通用 | 双人对局在同一频道 30 分钟内遇到上一局的同一对手。普通结局满足至少三连胜或三连败时有专属反馈，优先保留已经触发的特殊赛果文案。 |

普通事件有 1% 机会附上带「剧场彩蛋」标记的模拟播报、工单、评审或快讯。失败、取消、拒绝、无人应战、默认裁决、空昵称库和私人情报不附加。满弹巢遇哑弹时有 20% 机会附好运短句，首枪出局或退弹仍中弹时有 20% 机会附坏运短句。两种加句不会同时出现。

## 各事件池条数

### 自刎归天

`short` 10、`medium` 6、`long` 6、`longer` 6、`max` 6、`failed` 5、`special` 5。

### 取名字好麻烦

`draw` 15、`repeat` 6、`short` 5、`long` 5、`special` 5、`failed` 4、`empty` 4。

### 死斗

`invite` 10、`open` 10、`accepted` 6、`decline` 4、`expired` 4、`turn` 10、`stone` 6、`scissors` 6、`paper` 6、`draw` 12、`draw3` 4、`draw5` 3、`timeout` 5、`bothTimeout` 3、`point` 10、`sweep` 4、`comeback` 4、`seventh` 3、`cancelled` 3、`mono` 3、`end` 4、`nickname` 3、`blocked` 3、`mute` 3、`default` 3、`cancel` 3。

### 恶魔轮盘

`invite` 10、`open` 10、`accepted` 6、`decline` 4、`expired` 4、`turn` 10、`blank` 14、`hit` 12、`selfHit` 8、`blanks` 5、`selfSafe` 6、`one` 5、`perfect` 4、`comeback` 4、`reload` 10、`lens` 6、`phone` 6、`saw` 7、`cuffs` 6、`beer` 6、`invert` 6、`steal` 6、`smoke` 4、`heal` 6、`harm` 4、`stealWin` 3、`double` 4、`pillDeath` 3、`surrender` 8、`timeout` 5、`invertWin` 3、`intelMistake` 4、`end` 10、`nickname` 3、`blocked` 3、`mute` 3、`default` 3、`capped` 3、`cancel` 3。

### 加压轮盘

`invite` 12、`expired` 6、`turn` 6、`first` 10、`firstHit` 5、`blank` 15、`blanks` 10、`dud` 12、`hit` 14、`eject` 8、`ejectHit` 5、`pass` 12、`again` 10、`charge` 5、`add` 12、`full` 5、`forced` 5、`counter` 7、`counterWin` 5、`flee` 6、`clown` 4、`redemption` 4、`redeemed` 4、`converted` 4、`refill` 5、`vote` 6、`oppose` 5、`survivor` 5、`high` 4、`champion` 4、`fullDud` 4、`draw` 4、`timeout` 5、`end` 3、`blocked` 3、`cancel` 3、`accepted` 3、`decline` 3。

### 通用特殊事件及彩蛋

`notice` 7、`ticket` 7、`jury` 7、`bulletin` 7、`rematch` 5、`streak` 5、`losses` 5、`lucky` 5、`unlucky` 5。

## 扩充与检查

在对应游戏的 `lines/*.ts` 事件数组里增加独立短句，每个池至少保留两种说法。新增事件时同时接入公开结果判断。涉及未公开的信息只允许按本人视角处理。改动后同步上表，并运行以下检查。

```sh
pnpm exec vitest run apps/bot/test/mystery-lines.test.ts apps/bot/test/mystery-flavor.test.ts apps/bot/test/mystery-game-panels.test.ts
```
