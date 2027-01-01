# 锁定依赖和声明索引

[第三方说明](../../THIRD_PARTY_NOTICES.md) · [网页声明](browser.txt) · [服务端声明](server.txt) · [工具及其他声明](tools.txt) · [嵌入代码与补充来源](SOURCES.md)

## 怎么读这张表

每一行对应 [pnpm-lock.yaml](../../pnpm-lock.yaml) 的一个包名和版本组合。锁文件有两份 YAML 文档。第一份是 pnpm 和 16 个平台包，第二份是 18 项直接依赖和 205 项传递依赖。包管理器与可选平台包都列出，具体环境按平台安装。直接与传递同时出现时按直接列出，每个版本分别记录。

表中包名链接至该版本的 npm 官方记录。清单声明按已校验发布包中 package.json 的 license 字段照录。各包原有许可、作者、NOTICE 和内嵌条款分别保留。相同正文合列，仅整理换行、行尾空白和文件边界。声明位置按用途编排，可多选，各列不能直接求和。

| 声明位置 | 包含范围 |
| --- | --- |
| 网页脚本 | 六款正式入口生成代码中的 9 个 npm 包，共 32 个有输出的 JavaScript 模块 |
| 网页辅助 | Vue 入口、Tailwind CSS、Vite、Rolldown、Vue 插件。覆盖样式和构建注入的辅助代码 |
| 服务端 | 由服务端与数据库工作区的运行依赖递归得到的 85 个包，包含类型包和可选依赖。另保留 Socket.IO 随包客户端的声明 |
| 工具及其他 | 其他锁定包及完整构建工具通知。包括仅安装或编译时需要的包和未进入正式网页脚本的依赖 |

项目依赖中，182 项标 MIT，12 项标 MPL-2.0，11 项标 MIT OR Apache-2.0，6 项标 Apache-2.0，BSD-3-Clause、ISC 各 5 项，BSD-2-Clause、BlueOak-1.0.0 各 1 项。管理器和平台包 17 项均标 MIT。内嵌文件还可能适用其他条款，核对时应同时查看[补充来源](SOURCES.md)。

本次核验读取 240 个 npm 发布包，逐一比对锁文件 SHA-512、包名、版本和清单许可，未安装或运行跨平台二进制。六款网页使用 Vite 的内存构建结果，服务端对照已安装依赖的文件清单。安装图、输出模块与上游代码的独立来源分别记录。工具中的静态链接库、浏览器二进制、操作系统镜像和外置服务需按实际转交内容另核。

## 更新与复核

在仓库根目录运行以下命令。

~~~sh
node scripts/licenses/check.mjs
~~~

该命令离线核对已审阅的锁文件、工作区依赖声明、下表、第三方声明和两套图标。变更版本、增加依赖、替换图标或更新许可时，先核实变更的包、授权和嵌入来源，再同步更新声明、索引和审阅摘要。CI 不从网络取包，也不会重写审阅摘要。

已按锁文件安装并完成工作区构建后，运行以下命令可对照本机安装清单与六款网页输出。

~~~sh
node scripts/licenses/check.mjs --installed --browser
~~~

可选的在线复核使用 Python 3.10 或更高版本的标准库，按锁文件中的完整性值读取 npm 官方发布包。首次完整复核约下载 1 GB。命令不运行包内程序，不写入 node_modules。发布包中的文件路径和正文会与当前声明比对。

~~~sh
python scripts/licenses/registry.py
~~~

## 项目直接依赖

| npm 包与版本 | 关系 | 清单声明 | 声明位置 | 主许可来源 |
| --- | --- | --- | --- | --- |
| [@biomejs/biome@2.6.11](https://registry.npmjs.org/@biomejs/biome/2.6.11) | 直接 | MIT OR Apache-2.0 | [工具及其他](tools.txt) | 包内原文 |
| [@fastify/cookie@11.1.6](https://registry.npmjs.org/@fastify/cookie/11.1.6) | 直接 | MIT | [服务端](server.txt) | 包内原文 |
| [@playwright/test@1.66.1](https://registry.npmjs.org/@playwright/test/1.66.1) | 直接 | Apache-2.0 | [工具及其他](tools.txt) | 包内原文 |
| [@redis/client@6.4.0](https://registry.npmjs.org/@redis/client/6.4.0) | 直接 | MIT | [服务端](server.txt) | node-redis 同提交、内嵌来源 |
| [@tailwindcss/vite@4.3.5](https://registry.npmjs.org/@tailwindcss/vite/4.3.5) | 直接 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@types/node@24.19.5](https://registry.npmjs.org/@types/node/24.19.5) | 直接 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@types/pg@8.23.1](https://registry.npmjs.org/@types/pg/8.23.1) | 直接 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@vitejs/plugin-vue@6.1.2](https://registry.npmjs.org/@vitejs/plugin-vue/6.1.2) | 直接 | MIT | [网页辅助](browser.txt) | 包内原文 |
| [fastify@5.12.10](https://registry.npmjs.org/fastify/5.12.10) | 直接 | MIT | [服务端](server.txt) | 包内原文 |
| [pg@8.23.1](https://registry.npmjs.org/pg/8.23.1) | 直接 | MIT | [服务端](server.txt) | 包内原文 |
| [socket.io-client@4.8.4](https://registry.npmjs.org/socket.io-client/4.8.4) | 直接 | MIT | [网页脚本](browser.txt) | 包内原文 |
| [socket.io@4.8.4](https://registry.npmjs.org/socket.io/4.8.4) | 直接 | MIT | [服务端](server.txt) | 包内原文 |
| [tailwindcss@4.3.5](https://registry.npmjs.org/tailwindcss/4.3.5) | 直接 | MIT | [网页辅助](browser.txt) | 包内原文 |
| [typescript@6.0.3](https://registry.npmjs.org/typescript/6.0.3) | 直接 | Apache-2.0 | [工具及其他](tools.txt) | 包内原文 |
| [vite@8.4.4](https://registry.npmjs.org/vite/8.4.4) | 直接 | MIT | [网页辅助](browser.txt)、[工具及其他](tools.txt) | 包内原文 |
| [vitest@5.1.2](https://registry.npmjs.org/vitest/5.1.2) | 直接 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [vue-tsc@3.4.3](https://registry.npmjs.org/vue-tsc/3.4.3) | 直接 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [vue@3.5.48](https://registry.npmjs.org/vue/3.5.48) | 直接 | MIT | [网页辅助](browser.txt) | 包内原文 |

## 项目传递依赖

| npm 包与版本 | 关系 | 清单声明 | 声明位置 | 主许可来源 |
| --- | --- | --- | --- | --- |
| [@babel/helper-string-parser@7.29.20](https://registry.npmjs.org/@babel/helper-string-parser/7.29.20) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@babel/helper-validator-identifier@7.29.20](https://registry.npmjs.org/@babel/helper-validator-identifier/7.29.20) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@babel/parser@7.29.20](https://registry.npmjs.org/@babel/parser/7.29.20) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@babel/types@7.29.20](https://registry.npmjs.org/@babel/types/7.29.20) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@biomejs/cli-android-arm64@2.6.11](https://registry.npmjs.org/@biomejs/cli-android-arm64/2.6.11) | 传递 | MIT OR Apache-2.0 | [工具及其他](tools.txt) | 同版 @biomejs/biome |
| [@biomejs/cli-android-x64@2.6.11](https://registry.npmjs.org/@biomejs/cli-android-x64/2.6.11) | 传递 | MIT OR Apache-2.0 | [工具及其他](tools.txt) | 同版 @biomejs/biome |
| [@biomejs/cli-darwin-arm64@2.6.11](https://registry.npmjs.org/@biomejs/cli-darwin-arm64/2.6.11) | 传递 | MIT OR Apache-2.0 | [工具及其他](tools.txt) | 同版 @biomejs/biome |
| [@biomejs/cli-darwin-x64@2.6.11](https://registry.npmjs.org/@biomejs/cli-darwin-x64/2.6.11) | 传递 | MIT OR Apache-2.0 | [工具及其他](tools.txt) | 同版 @biomejs/biome |
| [@biomejs/cli-linux-arm64-musl@2.6.11](https://registry.npmjs.org/@biomejs/cli-linux-arm64-musl/2.6.11) | 传递 | MIT OR Apache-2.0 | [工具及其他](tools.txt) | 同版 @biomejs/biome |
| [@biomejs/cli-linux-arm64@2.6.11](https://registry.npmjs.org/@biomejs/cli-linux-arm64/2.6.11) | 传递 | MIT OR Apache-2.0 | [工具及其他](tools.txt) | 同版 @biomejs/biome |
| [@biomejs/cli-linux-x64-musl@2.6.11](https://registry.npmjs.org/@biomejs/cli-linux-x64-musl/2.6.11) | 传递 | MIT OR Apache-2.0 | [工具及其他](tools.txt) | 同版 @biomejs/biome |
| [@biomejs/cli-linux-x64@2.6.11](https://registry.npmjs.org/@biomejs/cli-linux-x64/2.6.11) | 传递 | MIT OR Apache-2.0 | [工具及其他](tools.txt) | 同版 @biomejs/biome |
| [@biomejs/cli-win32-arm64@2.6.11](https://registry.npmjs.org/@biomejs/cli-win32-arm64/2.6.11) | 传递 | MIT OR Apache-2.0 | [工具及其他](tools.txt) | 同版 @biomejs/biome |
| [@biomejs/cli-win32-x64@2.6.11](https://registry.npmjs.org/@biomejs/cli-win32-x64/2.6.11) | 传递 | MIT OR Apache-2.0 | [工具及其他](tools.txt) | 同版 @biomejs/biome |
| [@fastify/ajv-compiler@4.0.9](https://registry.npmjs.org/@fastify/ajv-compiler/4.0.9) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [@fastify/deepmerge@3.2.4](https://registry.npmjs.org/@fastify/deepmerge/3.2.4) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [@fastify/error@4.3.0](https://registry.npmjs.org/@fastify/error/4.3.0) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [@fastify/fast-json-stringify-compiler@5.2.0](https://registry.npmjs.org/@fastify/fast-json-stringify-compiler/5.2.0) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [@fastify/forwarded@3.1.2](https://registry.npmjs.org/@fastify/forwarded/3.1.2) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [@fastify/merge-json-schemas@0.2.2](https://registry.npmjs.org/@fastify/merge-json-schemas/0.2.2) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [@fastify/proxy-addr@5.1.3](https://registry.npmjs.org/@fastify/proxy-addr/5.1.3) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [@jridgewell/gen-mapping@0.3.13](https://registry.npmjs.org/@jridgewell/gen-mapping/0.3.13) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@jridgewell/remapping@2.3.5](https://registry.npmjs.org/@jridgewell/remapping/2.3.5) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@jridgewell/resolve-uri@3.1.3](https://registry.npmjs.org/@jridgewell/resolve-uri/3.1.3) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@jridgewell/sourcemap-codec@1.6.0](https://registry.npmjs.org/@jridgewell/sourcemap-codec/1.6.0) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@jridgewell/trace-mapping@0.3.31](https://registry.npmjs.org/@jridgewell/trace-mapping/0.3.31) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@oxc-project/types@0.163.0](https://registry.npmjs.org/@oxc-project/types/0.163.0) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@pinojs/redact@0.4.0](https://registry.npmjs.org/@pinojs/redact/0.4.0) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [@rolldown/binding-android-arm-eabi@1.5.1](https://registry.npmjs.org/@rolldown/binding-android-arm-eabi/1.5.1) | 传递 | MIT | [工具及其他](tools.txt) | 同版 rolldown |
| [@rolldown/binding-android-arm64@1.5.1](https://registry.npmjs.org/@rolldown/binding-android-arm64/1.5.1) | 传递 | MIT | [工具及其他](tools.txt) | 同版 rolldown |
| [@rolldown/binding-darwin-arm64@1.5.1](https://registry.npmjs.org/@rolldown/binding-darwin-arm64/1.5.1) | 传递 | MIT | [工具及其他](tools.txt) | 同版 rolldown |
| [@rolldown/binding-darwin-x64@1.5.1](https://registry.npmjs.org/@rolldown/binding-darwin-x64/1.5.1) | 传递 | MIT | [工具及其他](tools.txt) | 同版 rolldown |
| [@rolldown/binding-freebsd-x64@1.5.1](https://registry.npmjs.org/@rolldown/binding-freebsd-x64/1.5.1) | 传递 | MIT | [工具及其他](tools.txt) | 同版 rolldown |
| [@rolldown/binding-linux-arm-gnueabihf@1.5.1](https://registry.npmjs.org/@rolldown/binding-linux-arm-gnueabihf/1.5.1) | 传递 | MIT | [工具及其他](tools.txt) | 同版 rolldown |
| [@rolldown/binding-linux-arm64-gnu@1.5.1](https://registry.npmjs.org/@rolldown/binding-linux-arm64-gnu/1.5.1) | 传递 | MIT | [工具及其他](tools.txt) | 同版 rolldown |
| [@rolldown/binding-linux-arm64-musl@1.5.1](https://registry.npmjs.org/@rolldown/binding-linux-arm64-musl/1.5.1) | 传递 | MIT | [工具及其他](tools.txt) | 同版 rolldown |
| [@rolldown/binding-linux-ppc64-gnu@1.5.1](https://registry.npmjs.org/@rolldown/binding-linux-ppc64-gnu/1.5.1) | 传递 | MIT | [工具及其他](tools.txt) | 同版 rolldown |
| [@rolldown/binding-linux-s390x-gnu@1.5.1](https://registry.npmjs.org/@rolldown/binding-linux-s390x-gnu/1.5.1) | 传递 | MIT | [工具及其他](tools.txt) | 同版 rolldown |
| [@rolldown/binding-linux-x64-gnu@1.5.1](https://registry.npmjs.org/@rolldown/binding-linux-x64-gnu/1.5.1) | 传递 | MIT | [工具及其他](tools.txt) | 同版 rolldown |
| [@rolldown/binding-linux-x64-musl@1.5.1](https://registry.npmjs.org/@rolldown/binding-linux-x64-musl/1.5.1) | 传递 | MIT | [工具及其他](tools.txt) | 同版 rolldown |
| [@rolldown/binding-openharmony-arm64@1.5.1](https://registry.npmjs.org/@rolldown/binding-openharmony-arm64/1.5.1) | 传递 | MIT | [工具及其他](tools.txt) | 同版 rolldown |
| [@rolldown/binding-wasm32-wasi@1.5.1](https://registry.npmjs.org/@rolldown/binding-wasm32-wasi/1.5.1) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@rolldown/binding-win32-arm64-msvc@1.5.1](https://registry.npmjs.org/@rolldown/binding-win32-arm64-msvc/1.5.1) | 传递 | MIT | [工具及其他](tools.txt) | 同版 rolldown |
| [@rolldown/binding-win32-x64-msvc@1.5.1](https://registry.npmjs.org/@rolldown/binding-win32-x64-msvc/1.5.1) | 传递 | MIT | [工具及其他](tools.txt) | 同版 rolldown |
| [@rolldown/pluginutils@1.1.2](https://registry.npmjs.org/@rolldown/pluginutils/1.1.2) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@socket.io/component-emitter@3.1.2](https://registry.npmjs.org/@socket.io/component-emitter/3.1.2) | 传递 | MIT | [网页脚本](browser.txt)、[服务端](server.txt) | 包内原文 |
| [@tailwindcss/node@4.3.5](https://registry.npmjs.org/@tailwindcss/node/4.3.5) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@tailwindcss/oxide-android-arm64@4.3.5](https://registry.npmjs.org/@tailwindcss/oxide-android-arm64/4.3.5) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@tailwindcss/oxide-darwin-arm64@4.3.5](https://registry.npmjs.org/@tailwindcss/oxide-darwin-arm64/4.3.5) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@tailwindcss/oxide-darwin-x64@4.3.5](https://registry.npmjs.org/@tailwindcss/oxide-darwin-x64/4.3.5) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@tailwindcss/oxide-freebsd-x64@4.3.5](https://registry.npmjs.org/@tailwindcss/oxide-freebsd-x64/4.3.5) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@tailwindcss/oxide-linux-arm-gnueabihf@4.3.5](https://registry.npmjs.org/@tailwindcss/oxide-linux-arm-gnueabihf/4.3.5) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@tailwindcss/oxide-linux-arm64-gnu@4.3.5](https://registry.npmjs.org/@tailwindcss/oxide-linux-arm64-gnu/4.3.5) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@tailwindcss/oxide-linux-arm64-musl@4.3.5](https://registry.npmjs.org/@tailwindcss/oxide-linux-arm64-musl/4.3.5) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@tailwindcss/oxide-linux-x64-gnu@4.3.5](https://registry.npmjs.org/@tailwindcss/oxide-linux-x64-gnu/4.3.5) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@tailwindcss/oxide-linux-x64-musl@4.3.5](https://registry.npmjs.org/@tailwindcss/oxide-linux-x64-musl/4.3.5) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@tailwindcss/oxide-wasm32-wasi@4.3.5](https://registry.npmjs.org/@tailwindcss/oxide-wasm32-wasi/4.3.5) | 传递 | MIT | [工具及其他](tools.txt) | 同版 @tailwindcss/oxide、内嵌文件 |
| [@tailwindcss/oxide-win32-arm64-msvc@4.3.5](https://registry.npmjs.org/@tailwindcss/oxide-win32-arm64-msvc/4.3.5) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@tailwindcss/oxide-win32-x64-msvc@4.3.5](https://registry.npmjs.org/@tailwindcss/oxide-win32-x64-msvc/4.3.5) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@tailwindcss/oxide@4.3.5](https://registry.npmjs.org/@tailwindcss/oxide/4.3.5) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@types/chai@5.2.3](https://registry.npmjs.org/@types/chai/5.2.3) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@types/cors@2.8.19](https://registry.npmjs.org/@types/cors/2.8.19) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [@types/deep-eql@4.0.2](https://registry.npmjs.org/@types/deep-eql/4.0.2) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@types/estree@1.0.11](https://registry.npmjs.org/@types/estree/1.0.11) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@types/node@26.6.12](https://registry.npmjs.org/@types/node/26.6.12) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [@types/ws@8.18.2](https://registry.npmjs.org/@types/ws/8.18.2) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [@vitest/mocker@5.1.2](https://registry.npmjs.org/@vitest/mocker/5.1.2) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@vitest/spy@5.1.2](https://registry.npmjs.org/@vitest/spy/5.1.2) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@volar/language-core@2.4.34](https://registry.npmjs.org/@volar/language-core/2.4.34) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@volar/language-service@2.4.34](https://registry.npmjs.org/@volar/language-service/2.4.34) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@volar/source-map@2.4.34](https://registry.npmjs.org/@volar/source-map/2.4.34) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@volar/typescript@2.4.34](https://registry.npmjs.org/@volar/typescript/2.4.34) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@vue/compiler-core@3.5.48](https://registry.npmjs.org/@vue/compiler-core/3.5.48) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@vue/compiler-dom@3.5.48](https://registry.npmjs.org/@vue/compiler-dom/3.5.48) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@vue/compiler-sfc@3.5.48](https://registry.npmjs.org/@vue/compiler-sfc/3.5.48) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@vue/compiler-ssr@3.5.48](https://registry.npmjs.org/@vue/compiler-ssr/3.5.48) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@vue/language-core@3.4.3](https://registry.npmjs.org/@vue/language-core/3.4.3) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@vue/reactivity@3.5.48](https://registry.npmjs.org/@vue/reactivity/3.5.48) | 传递 | MIT | [网页脚本](browser.txt) | 包内原文 |
| [@vue/runtime-core@3.5.48](https://registry.npmjs.org/@vue/runtime-core/3.5.48) | 传递 | MIT | [网页脚本](browser.txt) | 包内原文 |
| [@vue/runtime-dom@3.5.48](https://registry.npmjs.org/@vue/runtime-dom/3.5.48) | 传递 | MIT | [网页脚本](browser.txt) | 包内原文 |
| [@vue/server-renderer@3.5.48](https://registry.npmjs.org/@vue/server-renderer/3.5.48) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@vue/shared@3.5.48](https://registry.npmjs.org/@vue/shared/3.5.48) | 传递 | MIT | [网页脚本](browser.txt) | 包内原文 |
| [abstract-logging@2.0.1](https://registry.npmjs.org/abstract-logging/2.0.1) | 传递 | MIT | [服务端](server.txt) | README 指向的作者页模板 |
| [accepts@1.3.9](https://registry.npmjs.org/accepts/1.3.9) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [ajv-formats@3.0.1](https://registry.npmjs.org/ajv-formats/3.0.1) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [ajv@8.20.0](https://registry.npmjs.org/ajv/8.20.0) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [alien-signals@3.2.1](https://registry.npmjs.org/alien-signals/3.2.1) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [assertion-error@2.0.1](https://registry.npmjs.org/assertion-error/2.0.1) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [atomic-sleep@1.0.0](https://registry.npmjs.org/atomic-sleep/1.0.0) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [avvio@9.3.1](https://registry.npmjs.org/avvio/9.3.1) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [chai@6.3.0](https://registry.npmjs.org/chai/6.3.0) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [cookie@0.7.2](https://registry.npmjs.org/cookie/0.7.2) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [cookie@2.0.2](https://registry.npmjs.org/cookie/2.0.2) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [cors@2.8.6](https://registry.npmjs.org/cors/2.8.6) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [csstype@3.2.4](https://registry.npmjs.org/csstype/3.2.4) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [debug@4.4.3](https://registry.npmjs.org/debug/4.4.3) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [dequal@2.0.3](https://registry.npmjs.org/dequal/2.0.3) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [detect-libc@2.1.2](https://registry.npmjs.org/detect-libc/2.1.2) | 传递 | Apache-2.0 | [工具及其他](tools.txt) | 包内原文 |
| [engine.io-client@6.6.9](https://registry.npmjs.org/engine.io-client/6.6.9) | 传递 | MIT | [网页脚本](browser.txt) | 包内原文 |
| [engine.io-parser@5.2.3](https://registry.npmjs.org/engine.io-parser/5.2.3) | 传递 | MIT | [网页脚本](browser.txt)、[服务端](server.txt) | 包内原文 |
| [engine.io@6.6.13](https://registry.npmjs.org/engine.io/6.6.13) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [enhanced-resolve@5.27.3](https://registry.npmjs.org/enhanced-resolve/5.27.3) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [entities@7.0.1](https://registry.npmjs.org/entities/7.0.1) | 传递 | BSD-2-Clause | [工具及其他](tools.txt) | 包内原文 |
| [es-module-lexer@2.3.2](https://registry.npmjs.org/es-module-lexer/2.3.2) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [estree-walker@2.0.2](https://registry.npmjs.org/estree-walker/2.0.2) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [estree-walker@3.0.3](https://registry.npmjs.org/estree-walker/3.0.3) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [expect-type@1.4.0](https://registry.npmjs.org/expect-type/1.4.0) | 传递 | Apache-2.0 | [工具及其他](tools.txt) | 包内原文 |
| [fast-decode-uri-component@1.0.1](https://registry.npmjs.org/fast-decode-uri-component/1.0.1) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [fast-deep-equal@3.1.3](https://registry.npmjs.org/fast-deep-equal/3.1.3) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [fast-json-stringify@7.4.2](https://registry.npmjs.org/fast-json-stringify/7.4.2) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [fast-querystring@1.1.2](https://registry.npmjs.org/fast-querystring/1.1.2) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [fast-uri@3.1.9](https://registry.npmjs.org/fast-uri/3.1.9) | 传递 | BSD-3-Clause | [服务端](server.txt) | 包内原文 |
| [fast-uri@4.2.4](https://registry.npmjs.org/fast-uri/4.2.4) | 传递 | BSD-3-Clause | [服务端](server.txt) | 包内原文 |
| [fastify-plugin@6.0.1](https://registry.npmjs.org/fastify-plugin/6.0.1) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [fastq@1.20.5](https://registry.npmjs.org/fastq/1.20.5) | 传递 | ISC | [服务端](server.txt) | 包内原文 |
| [fdir@6.5.0](https://registry.npmjs.org/fdir/6.5.0) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [find-my-way@9.10.2](https://registry.npmjs.org/find-my-way/9.10.2) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [fsevents@2.3.3](https://registry.npmjs.org/fsevents/2.3.3) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [graceful-fs@4.2.12](https://registry.npmjs.org/graceful-fs/4.2.12) | 传递 | BlueOak-1.0.0 | [工具及其他](tools.txt) | 包内原文 |
| [ipaddr.js@2.5.0](https://registry.npmjs.org/ipaddr.js/2.5.0) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [jiti@2.7.0](https://registry.npmjs.org/jiti/2.7.0) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [json-schema-ref-resolver@3.0.1](https://registry.npmjs.org/json-schema-ref-resolver/3.0.1) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [json-schema-traverse@1.0.0](https://registry.npmjs.org/json-schema-traverse/1.0.0) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [light-my-request@6.8.4](https://registry.npmjs.org/light-my-request/6.8.4) | 传递 | BSD-3-Clause | [服务端](server.txt) | 包内原文 |
| [lightningcss-android-arm64@1.33.0](https://registry.npmjs.org/lightningcss-android-arm64/1.33.0) | 传递 | MPL-2.0 | [工具及其他](tools.txt) | 包内原文 |
| [lightningcss-darwin-arm64@1.33.0](https://registry.npmjs.org/lightningcss-darwin-arm64/1.33.0) | 传递 | MPL-2.0 | [工具及其他](tools.txt) | 包内原文 |
| [lightningcss-darwin-x64@1.33.0](https://registry.npmjs.org/lightningcss-darwin-x64/1.33.0) | 传递 | MPL-2.0 | [工具及其他](tools.txt) | 包内原文 |
| [lightningcss-freebsd-x64@1.33.0](https://registry.npmjs.org/lightningcss-freebsd-x64/1.33.0) | 传递 | MPL-2.0 | [工具及其他](tools.txt) | 包内原文 |
| [lightningcss-linux-arm-gnueabihf@1.33.0](https://registry.npmjs.org/lightningcss-linux-arm-gnueabihf/1.33.0) | 传递 | MPL-2.0 | [工具及其他](tools.txt) | 包内原文 |
| [lightningcss-linux-arm64-gnu@1.33.0](https://registry.npmjs.org/lightningcss-linux-arm64-gnu/1.33.0) | 传递 | MPL-2.0 | [工具及其他](tools.txt) | 包内原文 |
| [lightningcss-linux-arm64-musl@1.33.0](https://registry.npmjs.org/lightningcss-linux-arm64-musl/1.33.0) | 传递 | MPL-2.0 | [工具及其他](tools.txt) | 包内原文 |
| [lightningcss-linux-x64-gnu@1.33.0](https://registry.npmjs.org/lightningcss-linux-x64-gnu/1.33.0) | 传递 | MPL-2.0 | [工具及其他](tools.txt) | 包内原文 |
| [lightningcss-linux-x64-musl@1.33.0](https://registry.npmjs.org/lightningcss-linux-x64-musl/1.33.0) | 传递 | MPL-2.0 | [工具及其他](tools.txt) | 包内原文 |
| [lightningcss-win32-arm64-msvc@1.33.0](https://registry.npmjs.org/lightningcss-win32-arm64-msvc/1.33.0) | 传递 | MPL-2.0 | [工具及其他](tools.txt) | 包内原文 |
| [lightningcss-win32-x64-msvc@1.33.0](https://registry.npmjs.org/lightningcss-win32-x64-msvc/1.33.0) | 传递 | MPL-2.0 | [工具及其他](tools.txt) | 包内原文 |
| [lightningcss@1.33.0](https://registry.npmjs.org/lightningcss/1.33.0) | 传递 | MPL-2.0 | [工具及其他](tools.txt) | 包内原文 |
| [magic-string@0.30.21](https://registry.npmjs.org/magic-string/0.30.21) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [magic-string@1.5.1](https://registry.npmjs.org/magic-string/1.5.1) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [mime-db@1.52.0](https://registry.npmjs.org/mime-db/1.52.0) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [mime-types@2.1.35](https://registry.npmjs.org/mime-types/2.1.35) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [ms@2.1.3](https://registry.npmjs.org/ms/2.1.3) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [muggle-string@0.4.1](https://registry.npmjs.org/muggle-string/0.4.1) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [nanoid@3.3.20](https://registry.npmjs.org/nanoid/3.3.20) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [napi-windows-process-start-time@0.1.0](https://registry.npmjs.org/napi-windows-process-start-time/0.1.0) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [negotiator@0.6.5](https://registry.npmjs.org/negotiator/0.6.5) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [object-assign@4.1.1](https://registry.npmjs.org/object-assign/4.1.1) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [obug@3.0.0](https://registry.npmjs.org/obug/3.0.0) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [on-exit-leak-free@2.1.2](https://registry.npmjs.org/on-exit-leak-free/2.1.2) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [path-browserify@1.0.1](https://registry.npmjs.org/path-browserify/1.0.1) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [pg-cloudflare@1.4.1](https://registry.npmjs.org/pg-cloudflare/1.4.1) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [pg-connection-string@2.14.1](https://registry.npmjs.org/pg-connection-string/2.14.1) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [pg-int8@1.0.1](https://registry.npmjs.org/pg-int8/1.0.1) | 传递 | ISC | [服务端](server.txt) | 包内原文 |
| [pg-pool@3.14.0](https://registry.npmjs.org/pg-pool/3.14.0) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [pg-protocol@1.16.1](https://registry.npmjs.org/pg-protocol/1.16.1) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [pg-types@2.2.0](https://registry.npmjs.org/pg-types/2.2.0) | 传递 | MIT | [服务端](server.txt) | README 原文 |
| [pgpass@1.0.5](https://registry.npmjs.org/pgpass/1.0.5) | 传递 | MIT | [服务端](server.txt) | README 原文 |
| [picocolors@1.1.1](https://registry.npmjs.org/picocolors/1.1.1) | 传递 | ISC | [工具及其他](tools.txt) | 包内原文 |
| [picomatch@4.0.7](https://registry.npmjs.org/picomatch/4.0.7) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [pino-abstract-transport@3.0.0](https://registry.npmjs.org/pino-abstract-transport/3.0.0) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [pino-std-serializers@7.1.0](https://registry.npmjs.org/pino-std-serializers/7.1.0) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [pino@10.4.0](https://registry.npmjs.org/pino/10.4.0) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [playwright-core@1.66.1](https://registry.npmjs.org/playwright-core/1.66.1) | 传递 | Apache-2.0 | [工具及其他](tools.txt) | 包内原文 |
| [playwright@1.66.1](https://registry.npmjs.org/playwright/1.66.1) | 传递 | Apache-2.0 | [工具及其他](tools.txt) | 包内原文 |
| [postcss@8.5.35](https://registry.npmjs.org/postcss/8.5.35) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [postgres-array@2.0.0](https://registry.npmjs.org/postgres-array/2.0.0) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [postgres-bytea@1.0.1](https://registry.npmjs.org/postgres-bytea/1.0.1) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [postgres-date@1.0.7](https://registry.npmjs.org/postgres-date/1.0.7) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [postgres-interval@1.2.0](https://registry.npmjs.org/postgres-interval/1.2.0) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [process-warning@5.1.1](https://registry.npmjs.org/process-warning/5.1.1) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [quick-format-unescaped@4.0.4](https://registry.npmjs.org/quick-format-unescaped/4.0.4) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [real-require@1.0.0](https://registry.npmjs.org/real-require/1.0.0) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [require-from-string@2.0.2](https://registry.npmjs.org/require-from-string/2.0.2) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [ret@0.5.1](https://registry.npmjs.org/ret/0.5.1) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [reusify@1.1.0](https://registry.npmjs.org/reusify/1.1.0) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [rfdc@1.4.1](https://registry.npmjs.org/rfdc/1.4.1) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [rolldown@1.5.1](https://registry.npmjs.org/rolldown/1.5.1) | 传递 | MIT | [网页辅助](browser.txt)、[工具及其他](tools.txt) | 包内原文 |
| [safe-regex2@5.1.2](https://registry.npmjs.org/safe-regex2/5.1.2) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [safe-stable-stringify@2.5.0](https://registry.npmjs.org/safe-stable-stringify/2.5.0) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [secure-json-parse@4.1.1](https://registry.npmjs.org/secure-json-parse/4.1.1) | 传递 | BSD-3-Clause | [服务端](server.txt) | 包内原文 |
| [semver@7.8.6](https://registry.npmjs.org/semver/7.8.6) | 传递 | ISC | [服务端](server.txt) | 包内原文 |
| [set-cookie-parser@4.1.0](https://registry.npmjs.org/set-cookie-parser/4.1.0) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [socket.io-adapter@2.5.9](https://registry.npmjs.org/socket.io-adapter/2.5.9) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [socket.io-parser@4.2.7](https://registry.npmjs.org/socket.io-parser/4.2.7) | 传递 | MIT | [网页脚本](browser.txt)、[服务端](server.txt) | 包内原文 |
| [sonic-boom@4.2.1](https://registry.npmjs.org/sonic-boom/4.2.1) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [source-map-js@1.3.0](https://registry.npmjs.org/source-map-js/1.3.0) | 传递 | BSD-3-Clause | [工具及其他](tools.txt) | 包内原文 |
| [split2@4.2.0](https://registry.npmjs.org/split2/4.2.0) | 传递 | ISC | [服务端](server.txt) | 包内原文 |
| [std-env@4.3.0](https://registry.npmjs.org/std-env/4.3.0) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [tapable@2.3.6](https://registry.npmjs.org/tapable/2.3.6) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [thread-stream@4.2.1](https://registry.npmjs.org/thread-stream/4.2.1) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [tinybench@6.2.5](https://registry.npmjs.org/tinybench/6.2.5) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [tinyexec@1.5.1](https://registry.npmjs.org/tinyexec/1.5.1) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [tinyglobby@0.2.17](https://registry.npmjs.org/tinyglobby/0.2.17) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [toad-cache@3.7.4](https://registry.npmjs.org/toad-cache/3.7.4) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [undici-types@7.24.6](https://registry.npmjs.org/undici-types/7.24.6) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [undici-types@8.9.0](https://registry.npmjs.org/undici-types/8.9.0) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [vary@1.1.2](https://registry.npmjs.org/vary/1.1.2) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [vscode-jsonrpc@10.0.2](https://registry.npmjs.org/vscode-jsonrpc/10.0.2) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [vscode-languageserver-protocol@3.18.7](https://registry.npmjs.org/vscode-languageserver-protocol/3.18.7) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [vscode-languageserver-textdocument@1.0.16](https://registry.npmjs.org/vscode-languageserver-textdocument/1.0.16) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [vscode-languageserver-types@3.18.6](https://registry.npmjs.org/vscode-languageserver-types/3.18.6) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [vscode-uri@3.2.0](https://registry.npmjs.org/vscode-uri/3.2.0) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [why-is-node-running@3.2.1](https://registry.npmjs.org/why-is-node-running/3.2.1) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [ws@8.23.3](https://registry.npmjs.org/ws/8.23.3) | 传递 | MIT | [服务端](server.txt) | 包内原文 |
| [xmlhttprequest-ssl@2.1.3](https://registry.npmjs.org/xmlhttprequest-ssl/2.1.3) | 传递 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [xtend@4.0.2](https://registry.npmjs.org/xtend/4.0.2) | 传递 | MIT | [服务端](server.txt) | 包内原文 |

## 构建环境的包管理器

| npm 包与版本 | 关系 | 清单声明 | 声明位置 | 主许可来源 |
| --- | --- | --- | --- | --- |
| [@pnpm/exe.android-arm64@12.30.1](https://registry.npmjs.org/@pnpm/exe.android-arm64/12.30.1) | 管理器平台包 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@pnpm/exe.android-x64@12.30.1](https://registry.npmjs.org/@pnpm/exe.android-x64/12.30.1) | 管理器平台包 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@pnpm/exe.darwin-arm64@12.30.1](https://registry.npmjs.org/@pnpm/exe.darwin-arm64/12.30.1) | 管理器平台包 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@pnpm/exe.darwin-x64@12.30.1](https://registry.npmjs.org/@pnpm/exe.darwin-x64/12.30.1) | 管理器平台包 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@pnpm/exe.freebsd-x64@12.30.1](https://registry.npmjs.org/@pnpm/exe.freebsd-x64/12.30.1) | 管理器平台包 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@pnpm/exe.linux-arm64-musl@12.30.1](https://registry.npmjs.org/@pnpm/exe.linux-arm64-musl/12.30.1) | 管理器平台包 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@pnpm/exe.linux-arm64@12.30.1](https://registry.npmjs.org/@pnpm/exe.linux-arm64/12.30.1) | 管理器平台包 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@pnpm/exe.linux-loong64@12.30.1](https://registry.npmjs.org/@pnpm/exe.linux-loong64/12.30.1) | 管理器平台包 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@pnpm/exe.linux-ppc64@12.30.1](https://registry.npmjs.org/@pnpm/exe.linux-ppc64/12.30.1) | 管理器平台包 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@pnpm/exe.linux-riscv64@12.30.1](https://registry.npmjs.org/@pnpm/exe.linux-riscv64/12.30.1) | 管理器平台包 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@pnpm/exe.linux-s390x@12.30.1](https://registry.npmjs.org/@pnpm/exe.linux-s390x/12.30.1) | 管理器平台包 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@pnpm/exe.linux-x64-musl@12.30.1](https://registry.npmjs.org/@pnpm/exe.linux-x64-musl/12.30.1) | 管理器平台包 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@pnpm/exe.linux-x64@12.30.1](https://registry.npmjs.org/@pnpm/exe.linux-x64/12.30.1) | 管理器平台包 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@pnpm/exe.netbsd-x64@12.30.1](https://registry.npmjs.org/@pnpm/exe.netbsd-x64/12.30.1) | 管理器平台包 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@pnpm/exe.win32-arm64@12.30.1](https://registry.npmjs.org/@pnpm/exe.win32-arm64/12.30.1) | 管理器平台包 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [@pnpm/exe.win32-x64@12.30.1](https://registry.npmjs.org/@pnpm/exe.win32-x64/12.30.1) | 管理器平台包 | MIT | [工具及其他](tools.txt) | 包内原文 |
| [pnpm@12.30.1](https://registry.npmjs.org/pnpm/12.30.1) | 管理器 | MIT | [工具及其他](tools.txt) | 同版 pnpm 许可、包内通知 |
