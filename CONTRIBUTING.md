# Contributing to YeboReader · 参与贡献

欢迎使用中文或英文提交问题与改动。Issues and pull requests are welcome in Chinese or English.

1. 按 [README](README.md) 或 [English setup](README.en.md) 安装，使用独立测试库和测试桶。Use isolated test data.
2. 每个 PR 聚焦一个改动。涉及界面的改动请附脱敏截图，涉及阅读进度或离线行为的改动请描述刷新、重连和升级时的表现。
3. 如果修改数据库结构，同时提交 Drizzle 迁移和快照。运行 `pnpm db:generate` 后检查 SQL，再对测试库执行 `pnpm db:migrate`。
4. 在提交前执行以下检查。Run these checks before opening a PR.

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

开发时使用 `pnpm dev`。测试 PWA 请使用生产构建和独立的浏览器配置，避免旧 Service Worker 干扰结果。初次构建会生成 PDF Worker 和离线脚本。

Use synthetic books or content you may redistribute. Keep credentials, signed URLs, private book titles, personal notes and production data out of commits and issue reports. See [SECURITY.md](SECURITY.md) for private reporting.
