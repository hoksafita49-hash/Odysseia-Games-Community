# 内嵌代码和补充来源

[返回第三方说明](../../THIRD_PARTY_NOTICES.md) · [全部锁定依赖](README.md)

同一发布包可以包含其他项目的代码。[网页](browser.txt)、[服务端](server.txt)、[工具](tools.txt)三份文本保留随包许可与通知，并补入以下独立来源。表中标明“参照”的版本用于定位原作者和条款。若宿主只标明仓库或作者，无法据此确定复制时的精确提交。

## 许可原文来自何处

223 个项目依赖中，193 个含顶层 LICENSE、LICENCE 或对应扩展名文件。其余 30 个按下表补齐。每个版本的 npm 发布包、许可字段和索引位置见[锁定依赖表](README.md)。

| 发布包 | 数量 | 补充依据 |
| --- | ---: | --- |
| @biomejs/cli-* | 10 | [同版 @biomejs/biome](https://registry.npmjs.org/@biomejs/biome/2.6.11) 的 LICENSE-APACHE、LICENSE-MIT 和 ROME-LICENSE-MIT |
| @rolldown/binding-* 的原生平台包 | 15 | [同版 rolldown](https://registry.npmjs.org/rolldown/1.5.1) 的 LICENSE 和 THIRD-PARTY-LICENSE。WASI 版本自带这两份声明，已计入 193 个包 |
| @tailwindcss/oxide-wasm32-wasi | 1 | [同版 @tailwindcss/oxide](https://registry.npmjs.org/@tailwindcss/oxide/4.3.5) 的 MIT 声明，同时保留包内嵌套许可 |
| @redis/client | 1 | npm 发布记录对应的 [node-redis 522bf7a 的 MIT 正文](https://github.com/redis/node-redis/blob/522bf7a9851651e877e932107106326587433756/LICENSE)。另见下文的 Apache 条款 |
| pg-types、pgpass | 2 | [pg-types 2.2.0](https://registry.npmjs.org/pg-types/2.2.0) 和 [pgpass 1.0.5](https://registry.npmjs.org/pgpass/1.0.5) 的归档 README 各自附有全文 |
| abstract-logging | 1 | [发布包](https://registry.npmjs.org/abstract-logging/2.0.1)的 README 指向 `jsumners.mit-license.org`。该页面未能直接读取，采用公开的[作者配置](https://github.com/remy/mit-license/blob/43a99d17cae0f066f92ad44ab3aaac46db6f11f5/users/jsumners.json)与 [MIT 模板](https://github.com/remy/mit-license/blob/43a99d17cae0f066f92ad44ab3aaac46db6f11f5/licenses/MIT.ejs)呈现。模板[按当年显示](https://github.com/remy/mit-license/blob/43a99d17cae0f066f92ad44ab3aaac46db6f11f5/lib/load-options.js)，未据此推定首次发表年 |

另有 pnpm 和 16 个平台包。pnpm 顶层许可取自[同版源仓](https://github.com/pnpm/pnpm/blob/v12.30.1/LICENSE)，与本版平台包所附许可一致。保留 Yarn 等组件的 THIRD-PARTY-NOTICES、归档中嵌套工具的许可和解压后的通知。第三方原文中的地址、作者和年份以对应文件为准。

## 网页、图标和 Socket.IO

[Vite](https://registry.npmjs.org/vite/8.4.4) 的模块预加载代码、[Rolldown](https://registry.npmjs.org/rolldown/1.5.1) 的运行辅助代码、[Vue 插件](https://registry.npmjs.org/@vitejs/plugin-vue/6.1.2) 的导出辅助代码分别注入网页。[Tailwind CSS](https://registry.npmjs.org/tailwindcss/4.3.5) 通过[入口样式](../../apps/web/src/entry.css)引入。浏览器保留这些组件自身的条款。完整工具包中的内嵌声明另收于 [tools.txt](tools.txt)。

[Lucide 0.468.0](https://registry.npmjs.org/lucide-static/0.468.0) 的 57 份 SVG 文件分布在网页组件与设计原型，按各目录中的文件计数，存在同名复用。逐份与该版本发布包内的同名文件比对。保留[该版本的 ISC 声明](https://github.com/lucide-icons/lucide/blob/0.468.0/LICENSE)和 [Feather 的 MIT 声明](https://github.com/feathericons/feather/blob/3dc050d97405062eba78aa57115c0a15c63abdaa/LICENSE)。[Lucide 当前许可页](https://lucide.dev/license)另列出 Feather 衍生图标。核对旧版时应保留对应文件的原署名。

| 宿主中的文件 | 许可与署名依据 |
| --- | --- |
| engine.io-client 的 contrib/has-cors.js | [component/has-cors](https://github.com/component/has-cors/tree/27e9b96726b669e9594350585cc1e97474d3f995) 标 MIT。保留作者 Nathan Rajlich 署名和其注释提及的 [Modernizr](https://github.com/Modernizr/Modernizr/blob/v3.13.1/LICENSE) |
| engine.io-client 的 contrib/parseqs.js、parseuri.js | [parseqs](https://registry.npmjs.org/parseqs/0.0.6) 与 [parseuri](https://registry.npmjs.org/parseuri/0.0.6) 的 Gal Koren 声明，另保留 parseuri 文件中的 Steven Levithan 署名 |
| engine.io-parser 的 contrib/base64-arraybuffer.js | [原项目许可](https://github.com/socketio/base64-arraybuffer/blob/master/LICENSE)，与 [base64-arraybuffer 1.0.2](https://registry.npmjs.org/base64-arraybuffer/1.0.2) 的 MIT 正文一致 |
| socket.io-client 的 contrib/backo2.js | 参照 [backo2 1.0.2](https://registry.npmjs.org/backo2/1.0.2) 及[上游许可文件](https://github.com/mokesmokes/backo/blob/280597dede9a7c97ff47a3fa01f3b412c1d94438/LICENSE)，保留 Mark Mokryn 和 TJ Holowaychuk 署名 |

## 服务端和随附客户端

[Socket.IO 4.8.4](https://registry.npmjs.org/socket.io/4.8.4) 还随包附带客户端代码。服务端声明也涵盖上表的相关条款。服务端依赖文件集合与[装配脚本](../../deploy/community/vps/production/release.py)的筛选条件核对，得到 85 个包中的 1,279 个文件。安装目录或筛选逻辑变化后应复核。

**许可标识有差异。** Socket.IO 的 dist/uws.js 标明 serveFile 来自 uwebsocket-serve。参照上游 1.0.8 的[包清单](https://github.com/kolodziejczak-sz/uwebsocket-serve/blob/2e0e6052caaa4e74f2036eca99b1e4b73287dfd3/package.json)和 [npm 记录](https://registry.npmjs.org/uwebsocket-serve/1.0.8)，许可为 ISC。[同一提交的 README](https://github.com/kolodziejczak-sz/uwebsocket-serve/blob/2e0e6052caaa4e74f2036eca99b1e4b73287dfd3/README.md) 写明 MIT，并提及 [uWebSockets.js 示例](https://github.com/uNetworking/uWebSockets.js)。发布包没有独立许可正文。当前保留来源及 [ISC](https://opensource.org/license/isc)、[MIT](https://opensource.org/license/mit) 两套标准条款。对外分发含这段代码的整包前，应请上游确认实际适用范围。此处未认定为可任选的双许可。

| 宿主中的文件 | 补充来源 |
| --- | --- |
| @redis/client 的 dist/lib/utils/calculate-slot.js | 文件头明示改编自 [cluster-key-slot 1.1.2](https://registry.npmjs.org/cluster-key-slot/1.1.2)，保留修改说明、原始作者及 [Apache-2.0 正文](https://www.apache.org/licenses/LICENSE-2.0) |
| @redis/client 的 dist/lib/client/tracing.js | 参数处理规则援引 [OpenTelemetry redis-common](https://github.com/open-telemetry/opentelemetry-js-contrib/blob/2c36c9eb7993b5ce3a35c92d5d0b8af9104e208a/packages/redis-common/src/index.ts)，按 Apache-2.0 保留署名和条款 |
| pg 的 lib/utils.js、pg-connection-string 的 index.js | 前者标明来自 [PostgreSQL 9.2.4](https://github.com/postgres/postgres/blob/REL9_2_4/COPYRIGHT)，后者另有 [Brian Carlson 的解析函数](https://registry.npmjs.org/pg-connection-string/2.14.1)署名 |
| fast-querystring 的 lib/internals/querystring.js | 源文件指向 [Node.js 内部模块](https://github.com/nodejs/node/blob/v24.14.0/lib/internal/querystring.js)。保留 [Node.js 及 Joyent 段落](https://github.com/nodejs/node/blob/v24.14.0/LICENSE) |
| Fastify 的 logger-pino、cookie、deepmerge | [pino-http](https://registry.npmjs.org/pino-http/11.0.0)、[cookie-signature](https://registry.npmjs.org/cookie-signature/1.2.2)、[deepmerge](https://registry.npmjs.org/deepmerge/4.3.1)。同时保留两个 Fastify 插件源文件中的原署名 |
| pino-std-serializers 的 err-helpers.js，light-my-request 的表单代码 | [pony-cause](https://registry.npmjs.org/pony-cause/2.1.11) 的 0BSD 和 [formdata-polyfill](https://registry.npmjs.org/formdata-polyfill/4.0.10) 的 MIT |
| engine.io 的 contrib 与 parser-v3 | [base64id](https://github.com/faeldt/base64id/blob/af13114809291393846a56eddbb1ac2035ae397c/LICENSE)、[DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped/blob/b83cf9ef8b044e69f05b2a00aa7c6cb767a9acd2/LICENSE)、[utf8 2.1.2](https://registry.npmjs.org/utf8/2.1.2)、[Punycode.js](https://registry.npmjs.org/punycode/2.3.1) |
| socket.io-adapter 的 yeast.js，ws 的 limiter.js 和 validation.js | [yeast](https://registry.npmjs.org/yeast/0.1.2)、[async-limiter](https://registry.npmjs.org/async-limiter/1.0.1)、[Markus Kuhn 的 UTF-8 检查代码](https://www.cl.cam.ac.uk/~mgk25/ucs/utf8_check.c)。最后一项按作者[短代码许可](https://www.cl.cam.ac.uk/~mgk25/short-license.html)列出的 MIT 条款保留 |

## 开发工具

- Playwright、TypeScript、Vite、Vitest、Rolldown 和 VS Code 协议库各自放入发布包的第三方通知、NOTICE 或汇编许可均收录在 [tools.txt](tools.txt)。
- [Tailwind WASI 包](https://registry.npmjs.org/@tailwindcss/oxide-wasm32-wasi/4.3.5)内还存在六个包。保留 @emnapi/core、@emnapi/runtime、@emnapi/wasi-threads 及 tslib 的内嵌许可，补录 [tslib 的 CopyrightNotice](https://registry.npmjs.org/tslib/2.8.1)、[NAPI-RS](https://github.com/napi-rs/napi-rs/blob/5b344c367eeed81d1917f7c4d8e65b1adc16de12/LICENSE)、[wasm-util](https://github.com/toyobayashi/wasm-util/blob/1186e65e485e1cc248a908eccd0fcfe868dc833a/LICENSE)、[Lodash](https://github.com/lodash/lodash/blob/4.17.15/LICENSE)及 Node.js 相关声明。
- Lightning CSS 和它的可选平台包标注 [MPL-2.0](https://www.mozilla.org/en-US/MPL/2.0/)，在此用于构建。若另行分发这些二进制，需按实际版本处理其源代码取得方式和原始许可通知。graceful-fs 采用 [Blue Oak Model License 1.0.0](https://blueoakcouncil.org/license/1.0.0)。
- 这里仅汇总可定位的发布包文件、声明和嵌入来源。静态链接依赖与归档内未附独立声明的片段，需按实际二进制和分发范围进一步核实。
