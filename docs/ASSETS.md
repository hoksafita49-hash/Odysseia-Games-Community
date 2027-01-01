# 美术、声音与截图

[返回项目首页](../README.md) · [项目许可](../LICENSE) · [第三方声明](../THIRD_PARTY_NOTICES.md)

本项目的插画、纹理与表情采用 [AGPL-3.0-only](../LICENSE)。登录与大厅直接读取项目所有者确认可按同一许可分发的原始版画图集。其余可编辑的图形源放在 [scripts/art](../scripts/art/)。这些程序绘图，用路径、几何形状、渐变和固定种子的纹理绘制。生成过程不读取旧图、网络图库、字体轮廓或外部模型。第三方图标保留各自的许可和署名。

[交互原型](design/d/index.html)仅供本地界面回归，包含虚构余额、榜单和早期派对规则。实际功能请以六款游戏构建和[规则说明](GAMES.md)为准。

## 视觉设计保护

未经项目所有者本人明确同意，任何开发者、协作窗口或自动化任务都不得改变定稿美术、配色、风格与布局。登录、游戏封面、牌桌、角色、牌面、棋子、表情、图标和 Bot 面板等均适用。开源、授权核查、重构、性能优化和移动适配不能作为换画依据。发现问题时保留原件，提交依据和方案供所有者决定。保持既定视觉的遮挡、错位、显示或响应式修复可以继续。美术变更 PR 必须附前后对比图，并经所有者本人明确确认才可合并。

《烽火三国》以交付的 101 件美术和五人、八人牌桌设计为基准，包括武将、卡牌、身份、牌背和五个战场。转码和适配须保持内容、画质与实际观感，检查详情全图与牌桌取景，避免拉伸和不当裁切。

## 图集与绘图源

[绘图工具](../scripts/art/draw.mjs)提供路径、裁切、画笔与排版函数。[渲染脚本](../scripts/art/render.mjs)把同一组绘图源输出为 3 张 PNG、6 张 WebP 和 22 张 SVG，另行校验登录与大厅共用的原始 WebP。下表中网页文件的起点是 [apps/web/src](../apps/web/src/)。

| 界面 | 绘图源 | 输出与排布 |
| --- | --- | --- |
| Bot 组队面板 | [横幅和标题描线](../scripts/art/banner.mjs) | [panel-banner.png](../apps/bot/assets/panel-banner.png)，1280 × 360 |
| 网页登录与大厅 | [项目原始版画图集](../apps/web/src/prints.webp) | 1774 × 887，639038 字节。两列三排，依次为骗子酒馆、炸弹猫、斗地主、中国象棋、大众麻将、四川麻将。登录三张扑克牌取自同一文件，禁止从原型重建 |
| 设计原型 | [原型插画与头像](../scripts/art/posters.mjs) | [print-covers.png](design/lobby/print-covers.png) 为 2700 × 1350，[stage-art.png](design/lobby/stage-art.png) 横排六位桌友。仅供原型使用 |
| 棋桌与牌桌 | [湖、竹、毡面与木纹](../scripts/art/land.mjs)、[亭台和海港](../scripts/art/scenes.mjs) | [landscape](../apps/web/src/landscape/) 下的 `lake.webp`、`bamboo.webp`、`felt.svg`，以及 `xiangqi-v2-walnut.svg`、`xiangqi-v2-pines.svg` |
| 麻将动作 | [十六种光纹](../scripts/art/mahjong.mjs) | `landscape/art0.webp` 至 `art3.webp`，每张图按左上、右上、左下、右下切为四格。游戏另绘中文题字 |
| 骗子酒馆 | [港景](../scripts/art/scenes.mjs)、[角色](../scripts/art/portraits.mjs)、[牌面](../scripts/art/cards.mjs) | [fog-harbor](../apps/web/src/fog-harbor/) 下的 `harbor.svg`、`portraits.svg`、`cards.svg`。牌面依次为日、月、星、魔术师和牌背 |
| 房间表情 | [航海小狐](../scripts/art/emoji.mjs) | [E01 至 E16](../apps/web/src/social/emoji/temporary/)，每枚 64 × 64，编号与[房间短语及表情表](../packages/core/src/room-social.ts)对应 |

## 派对游戏的画面分层

| 游戏 | 场景与角色 | 手牌和交互 |
| --- | --- | --- |
| 炸弹猫 | [桌面样式](../apps/web/src/fuse-workshop.css)用渐变、边框与阴影绘制蓝紫色桌面、星轨和星光。[座位组件](../apps/web/src/TableSeat.vue)使用玩家头像，缺图时取昵称或席位名的首字 | [道具图形](../apps/web/src/FuseGlyph.vue)在组件里绘制。猫耳炸弹、望远镜、雷达、船锚和转派信封均使用内联 SVG 绘制。航海仪表见 [FuseWorkshop](../apps/web/src/FuseWorkshop.vue)。颜色与牌名见[牌面表](../apps/web/src/fuse-view.ts) |
| 骗子酒馆 | [酒馆样式](../apps/web/src/fog-harbor/harbor.css)叠放海港、牌桌和三位牌客。背景按舷窗宽高比调整月亮、灯塔和挂灯。角色图依次为赤狐领航员、猞猁船长与獾先生 | [桌面组件](../apps/web/src/fog-harbor/FogHarbor.vue)从五格牌图取面，装置和导线由 [FuseBomb](../apps/web/src/fog-harbor/FuseBomb.vue) 绘制 |

## 组件、图标与声音

- 棋子、麻将、扑克和道具的部分图形直接保存在组件中，可从 [XiangqiWood](../apps/web/src/XiangqiWood.vue)、[TileFace](../apps/web/src/TileFace.vue)、[PokerCard](../apps/web/src/PokerCard.vue)、[FuseGlyph](../apps/web/src/FuseGlyph.vue) 查看。组件用 SVG、CSS 和 Canvas 表现动效。[麻将绘图](../apps/web/src/mahjong-art.ts)在减少动态效果时仅保留题字。
- 界面通过系统字体回退显示中文和符号。仓库不附带字体文件。用户头像由运行环境提供，演示截图使用合成席位和昵称。
- 57 份 Lucide 图标含源自 Feather 的图形。[网页组件](../packages/ui/src/icons/)保留 [ISC](../packages/ui/src/icons/LICENSE) 和 [MIT](../packages/ui/src/icons/LICENSE-Feather) 声明，[设计原型](design/d/icons/)也保留 [ISC](design/d/icons/LICENSE) 和 [MIT](design/d/icons/LICENSE-Feather) 声明。版本及核对方法见[来源记录](licenses/SOURCES.md)。
- [网页音效](../apps/web/src/sound.ts)用 Web Audio 在设备上合成短提示音。[交互原型的音频脚本](design/d/audio.js)另含程序合成音效与默认关闭的循环配乐，语音播报使用浏览器提供的本地声音。仓库不附带录音、音色库、视频或动画媒体文件。

## 登录与大厅实装对照

| 视口 | 登录改前 | 登录恢复后 | 恢复后的大厅 |
| --- | --- | --- | --- |
| 桌面 | [旧图](images/before-login-desktop.png) | [登录](images/login-desktop.png) | [大厅](images/lobby-desktop.png) |
| 手机 | [旧图](images/before-login-mobile.png) | [登录](images/login-mobile.png) | [大厅](images/lobby-mobile.png) |

使用合成数据，保留现有登录交互、游戏顺序和响应式布局。原型使用独立图集。

## 本地生成与检查

按[项目首页](../README.md)安装依赖，在仓库根目录准备工作区构建产物和 Playwright 的 Chromium。机器上需要能显示简体中文的字体。

```sh
pnpm exec tsc -b
pnpm exec playwright install chromium
node scripts/art/render.mjs --check
node scripts/screenshots.mjs --check
```

运行 `node scripts/art/render.mjs --write` 只在 `.cache/art-review/` 生成 31 份候选预览，不覆盖仓库中的正式资源。两种模式均按 SHA-256 核对登录与大厅图集，CI 同时检查 Git 索引中的文件。它会检查图像能否解码、是否完全透明，以及 Web 构建是否仍按预期内联小图。美术检查按字节比对本机渲染结果，Chromium 版本、图像编码器和平台差异都可能影响输出。

[截图脚本](../scripts/screenshots.mjs)在内存中打包[演示入口](../scripts/art/gallery.mjs)，只用本地页面和合成样本。大厅展示示例人数，四款棋桌与牌桌采用 [TableDemo](../apps/web/test/TableDemo.vue) 场景，炸弹猫和骗子酒馆取本地引擎生成的本人视图。无需登录、开服或连接 Discord。

截图检查会实际点击或触控控件，检查四种视口的页面边界和选择状态，并在六款游戏中验证手机横竖屏切换、转回与撤选。它不比较像素或写入截图。运行 `node scripts/screenshots.mjs --write` 可更新 [14 张界面截图](images/)，文件名中的 `desktop` 表示 1440 × 900，`mobile` 表示 390 × 844。另两种视口 844 × 390 和 320 × 568 只用于检查。

## 烽火三国

[独立试玩](FENGHUO.md)使用项目提供并授权按 AGPL-3.0-only 分发的 [101 张 WebP 插画](../apps/web/src/fenghuo/art/)与[图鉴文案](../games/fenghuo-sanguo/src/catalog.ts)。其中 H 为 48 名武将，C 为 43 种牌面，R 为 4 种身份，S 为 5 个战场，B 为牌背。它们独立存放，不由六款游戏的绘图脚本生成。
