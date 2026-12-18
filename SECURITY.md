# Security · 安全报告

Please report sensitive issues privately using **Security → Report a vulnerability** if available. If private reporting is unavailable, ask the maintainer for a private contact channel without disclosing details. Do not post sensitive details in a public issue.

如发现安全问题，请优先使用仓库的私密报告入口。如入口尚未开放，请先联系维护者获取私密渠道，避免在公开讨论中披露细节。

Include the affected version or commit, deployment type, impact and a minimal example using synthetic data. Remove secrets, cookies, database connection strings, storage keys, signed URLs, book contents and personal notes.

## Deployment checklist

- Each instance has a single shared library. A signed-in device can manage storage and delete books.
- Use HTTPS, private buckets, scoped credentials and explicit browser origins. Keep the database, bucket and environment backups separate from the public repository.
- Treat `AUTH_SECRET` as persistent key material. Rotating it requires re-entering custom storage keys.
- Offline copies remain available after sign-out. Remove them on shared devices before handing over access.
- Test migrations and new storage settings against isolated data first.
