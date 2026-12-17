# 本地开发

[English](#development)

以下命令在仓库根目录运行。安装和更新工作台请看[三步上手](../README.md#三步上手)。

```bash
npm ci                         # 按锁文件安装依赖
npm test                       # 运行测试
npm run watch                  # 监听 client/ 并重新打包
scripts/dev-sandbox.sh          # 使用独立的 DSH_HOME 运行网页版
node scripts/mock-llm.mjs       # 模拟文字和生图模型
npm pack                       # 构建并生成可安装的 tgz
```

测试导入流程时，可以把 `scripts/mock-monid.mjs` 包装为名为 `monid` 的可执行文件，仅在测试终端中将它所在的目录放到 `PATH` 最前面。它会返回模拟内容。

## 维护插件索引

发布 GitHub 版本时，在 [index.json](../index.json) 中填写版本号、发布时间和兼容范围。保持 `source.type` 为 `git`，将 `source.commit` 固定到对应分发分支的完整提交哈希。分发提交必须包含构建好的 `dist/client.js`。旧的 `npm run index` 命令读取的是包注册表，请勿用它生成 Git 分发索引。

发布前用独立的 Harness 配置测试安装和覆盖升级。发布后核对主索引和备用镜像的版本号及提交哈希。

## Development

Run these commands from the repository root. For installation and updates, see [Get started](../README.en.md#get-started).

```bash
npm ci                         # Install locked dependencies
npm test                       # Run tests
npm run watch                  # Rebuild when client/ changes
scripts/dev-sandbox.sh          # Run the web app with an isolated DSH_HOME
node scripts/mock-llm.mjs       # Mock text and image models
npm pack                       # Build the installable archive
```

To test imports with synthetic data, wrap `scripts/mock-monid.mjs` in an executable called `monid` and put its directory first on `PATH` in the test shell only.

For GitHub releases, update the version, timestamp and compatibility range in [index.json](../index.json). Keep `source.type` set to `git` and pin `source.commit` to the full distribution commit containing the built `dist/client.js`. The legacy `npm run index` command reads the package registry. Skip it for Git distributions.

Verify installation and upgrades in an isolated Harness profile. After publication, check that the primary and mirror indexes serve the same version and commit.
