# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目定位

dsh-media-desk 是一个 DeepSeek Harness（DSH）插件：记灵感 → 一键生成口播脚本/标题/封面/配图/分镜 → 排期 → 复盘。同一个 npm 包提供两个半片：

- **host 半片**（`src/`，Node 侧）：`src/host.js` 是唯一组装点，把所有 HTTP 挂在 `/media-desk/*` 前缀下，通过 `ctx.webServer.register({kind:'prefix', ...})` 注册。
- **client 半片**（`client/`，浏览器侧）：React（宿主提供，external），esbuild 打成 `dist/client.js`，用 `window.__ModuleLoader__.load(...)` 的 lazy CJS 协议被 DSH 加载。
- 两半通过 `/media-desk/*` HTTP 通信；数据落在 `$DSH_HOME/media-desk/state.json`。

**详细架构图、模块地图、接口全表、安全模型：读 `dev-docs/ARCHITECTURE.md`**（行号会漂移，模块结构长期有效）。常见改动怎么做：`dev-docs/RECIPES.md`。二开需求文档体系：`dev-docs/requirements/`（规则见其 README.md；本仓库 AGENTS.md 有硬约束）。

## 常用命令

```bash
npm run build        # esbuild 打包 client/ → dist/client.js
npm run watch        # 增量重打包（改 client/** 后刷新 DSH 页面即生效）
npm test             # node --test test/*.test.js（不起真服务器，直接调 src 模块）
npm run index        # 生成/更新插件市场索引 index.json
npm run assets       # python3 重新生成宣传图
```

- 装进 DSH（link 模式，一次即可）：`dsh plugin --profile desktop add "link:D:/File/ZhangYi/dsh-plugins/dsh-media-desk"`。pwsh 里跑交互式 CLI 会挂起——带全参数一次跑完。
- **生效规则**：改 `client/**` → watch + 刷新页面；改 `src/**` → 完全退出并重启 DSH（无热重载）；改 `assets/**`、`cordis.patch.yml`、`package.json` → 重启 DSH。
- 隔离沙箱（不污染真实 profile）：`scripts/dev-sandbox.sh [端口]`，独立 DSH_HOME + `--profile web`。
- 本地 mock（不花钱）：`scripts/mock-llm.mjs`（OpenAI 兼容，端口 4399，按 system 提示词关键词返回不同 JSON；文案故意含 `<script>` 测 XSS）、`scripts/mock-monid.mjs`。设置里把 baseUrl 指到 `http://127.0.0.1:4399`。

### 测试基线（Windows）

`npm test` 共 126 用例，**124 过、2 个失败是 Windows 特有**（chmod 0600 断言、路径分隔符正则），上游代码自带问题，不要试图「修好」。改码后不低于 124 即为通过。单测：`node --test test/host.test.js`。改接口先看 `test/host.test.js` 里同路由的已有用例。

### Windows 注意

pwsh 默认 GBK 输出，读 UTF-8 文件用 `Get-Content -Encoding UTF8`；源码路径统一 `node:path` join，不写死 `\` 或 `/`。

## 三条铁律（违背 = 静默故障，不报错）

1. **所有写操作走 `src/ops.js` 白名单**。op 类型 + 字段白名单（`ITEM_FIELDS`/`PERSON_FIELDS`/…，ops.js:16-25）。新字段不同步 `*_FIELDS` = 写进去读回来没有；新 op 没有 handler = 静默丢弃。
2. **文案即 key**。代码里写中文，`src/en.js`（host）和 `client/en/`（浏览器，按主题进 core/pages/studio）各补英文条目。漏了不报错，英文界面显示中文。host 侧用 `tr('中文')`，请求级语言走 `withLang`（AsyncLocalStorage）；后台任务必须在 withLang 语境，否则回落中文。
3. **前端唯一 fetch 出口是 `client/desk.js`**。新接口在 desk.js 加函数（自动带 `x-media-desk-lang` 头）；长任务轮询照抄 `watchProduction` 模式（返回停止函数，useEffect 挂载/卸载），不做全局定时刷新。

## 架构速记（细节见 dev-docs/ARCHITECTURE.md）

- **数据流**：client `desk.js`（唯一 fetch）→ host `host.js route()`（路由分发）→ `store.js`（state.json 持久化：mtime 重读 + 串行 queue + 三方合并撤销，undo 栈 ≤30）→ `ops.js applyOps`（唯一写入口，产出回执）。
- **一键成稿流水线**：`produce.js` Producer 在 Host 里跑（关页面不中断）：planPrompts 策划案 → normalizePlan 截断 → 并发 3 worker 写文 + 画图，每张图落盘一次。target 格式 `cover` / `image:N` / `shot:N`。
- **生图**：`images.js` 三协议（openai/bailian/wan）+ `image-tool.js` 订阅工具模式（DSH 软依赖）。两者失败都必须被上层容忍。
- **软依赖**：`monid.js`（外部 CLI 抓六平台账号数据，全程无 ctx.*）、`image-tool.js`——null/失败不能崩。
- **模型对话**：`ai.js` callModel → extractJson 得 `{reply, ops, revise, actions}`；模型挂了自动落 `intents.js localIntent` 本地规则兜底。
- **状态机**：item.status = idea|outline|draft|ready|published；production.status = running|done|failed|cancelled；资产 = idle→pending→running→done|failed（skipped=未配置生图）。
- **安全模型**：每个请求自查鉴权（`connection.requestRejection` 缺失即 403）+ POST 拒跨站（sec-fetch-site）；SSRF 防护 `harvest.js assertPublicUrl`（被 images/monid/harvest 三处共用，改动需全链路评估）；renderMarkdown 先转义再解析；settings.json mode 600，apiKey 永不回传浏览器。

## 收尾检查（每次改动）

1. 新文案：`src/en.js` + `client/en/` 各补一条（铁律 2）。
2. 新字段/op/协议/平台：对照 ARCHITECTURE.md §4「二开最常碰的点」列，同步所有白名单位置。
3. 改了内置预设（style-presets.js）：`PRESET_VERSION` +1 并在 `migratePresets` 追加迁移分支，只改数组老用户不生效。
4. `npm test` 不低于 124 基线。

## fork 维护

上游 woniuniuniu/dsh-media-desk（remote: upstream）。同步：`git fetch upstream && git merge upstream/main`。冲突高发区：host.js（路由 switch）、ops.js（白名单）、en.js / client/en（词典）、styles.css（尾部追加）——本地改动尽量加在自己文件/文件尾部分区。fork 不发布 npm 的话，`src/version.js` 的 VERSION_URLS 查不到包，版本自检会永远 failed。`dev-docs/` 已 gitignore，不随仓库提交。
