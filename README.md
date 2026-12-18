# YeboReader · 页泊

**书归自己，随处可读。**

[English](README.en.md) · [存储与离线阅读](docs/STORAGE.md) · [架构](docs/ARCHITECTURE.md) · [参与贡献](CONTRIBUTING.md) · [AGPL-3.0](LICENSE)

页泊是一款单用户、自托管的网页阅读器。你可以在电脑上导入 EPUB、PDF 或 TXT，在手机上接着读，也可以提前下载几本书，在没有网络的地方翻页和搜索。

[Vercel 一键部署（推荐）](#vercel) · [Docker 自托管](#docker) · [配置 Backblaze B2](#b2)

![页泊书架，显示继续阅读、书籍分组、收藏和阅读进度。书名与作者均为演示数据。](docs/images/bookshelf.png)

## 功能

- **整理书架**　拖放导入、分组、收藏、编辑封面、回收站，按书名、作者或文件名查找。
- **阅读和标注**　目录跳转、全文搜索、书签、划线与笔记，跨设备同步阅读位置。
- **离线阅读**　可安装为 PWA，按书保存正文与只读标注快照。联网后尝试同步进度。
- **自选存储**　可配置多个 S3 兼容的私有桶。切换默认存储不移动旧书。超过 8 MiB 的文件支持分片续传。

## 部署前先选一种方式

| 部署方式 | 应用运行在哪里 | 书架、进度和笔记 | 书籍文件 |
| --- | --- | --- | --- |
| [Vercel 一键部署（推荐）](#vercel) | Vercel | Neon PostgreSQL | Backblaze B2 或其他 S3 兼容桶 |
| [Docker 自托管](#docker) | 自己的电脑、NAS 或服务器 | Compose 自带 PostgreSQL | Backblaze B2 或其他 S3 兼容桶 |

两种方式都会自动建表，不用手写 SQL。先部署并登录，再[配置文件存储](#b2)。如果已有可用的 S3 兼容桶，可以跳过 B2 注册。

<a id="vercel"></a>

## 方式一：Vercel 一键部署（推荐）

### 第 1 步　注册 Neon，创建数据库

1. 打开 [Neon 控制台](https://console.neon.tech/)，注册或登录后点击 **New Project**。项目名可填 `yeboreader`。本仓库的 [Vercel 函数区域](vercel.json) 是新加坡，可优先选择附近的数据库区域。
2. 在项目首页点 **Connect**，选择同一个分支、数据库和角色，保留默认数据库名也可以。
3. 打开 **Connection pooling**，复制完整连接串备用。再关闭这个开关，复制第二条直连地址。两次都保留末尾的 SSL 参数。参见 [Neon 连接说明](https://neon.com/docs/connect/connect-from-any-app)。

| Vercel 变量 | 从 Neon 复制什么 | 用途 |
| --- | --- | --- |
| `DATABASE_URL` | 打开连接池时的地址，主机名通常含 `-pooler` | 日常读写书架、进度和笔记 |
| `DATABASE_URL_UNPOOLED` | 关闭连接池时的地址，主机名不含 `-pooler` | 部署时建表和升级数据库 |

连接串以 `postgresql://` 开头，包含数据库密码。只粘贴连接串，不要复制 `psql` 命令或外层引号，也不要把连接串写进 GitHub 仓库。

### 第 2 步　生成登录配置

在本机安装 [Node.js](https://nodejs.org/)（推荐 26），打开[密码生成脚本](scripts/hash-password.mjs)，在 GitHub 文件页点击 **Download raw file**，在脚本所在目录运行下面的命令。无需安装项目依赖。

```bash
node hash-password.mjs
```

如果已下载整个项目，在仓库根目录运行 `node scripts/hash-password.mjs`。输入自己设置的书架登录密码（至少 8 个字符，输入时不显示），保存输出的两行。

| Vercel 变量 | 复制哪部分 |
| --- | --- |
| `AUTH_PASSWORD_HASH` | 第一行第一个等号右侧的完整值，以 `scrypt:` 开头，保留末尾可能出现的等号 |
| `AUTH_SECRET` | 第二行第一个等号右侧的随机密钥，用于签名登录会话和保护存储凭据 |

登录时输入你记住的原始密码。请单独备份 `AUTH_SECRET`，升级和重新部署时保持不变。只想修改密码时，仅替换 `AUTH_PASSWORD_HASH`。

### 第 3 步　点击 Deploy，填入上面的四个值

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fweisunit%2FYeboReader&env=DATABASE_URL,DATABASE_URL_UNPOOLED,AUTH_PASSWORD_HASH,AUTH_SECRET&envLink=https%3A%2F%2Fgithub.com%2Fweisunit%2FYeboReader%23vercel&project-name=yeboreader&repository-name=yeboreader)

登录 [Vercel](https://vercel.com/signup)，按提示关联 GitHub，选择仓库名称，填好四项环境变量后点击 **Deploy**。使用项目默认构建命令 `pnpm build`，生产构建会自动执行迁移。此时不必填写 B2 密钥。

> 按钮指向 `weisunit/YeboReader`，该仓库公开后可用。若你使用自己的仓库，可从 [Vercel 新建项目](https://vercel.com/new) 导入，选择 Next.js，再手动添加相同的四个变量。预览部署不会自动迁移，请使用独立的测试数据库和桶。

### 第 4 步　登录并记下正式网址

打开 **Production** 对应的网址，用第 2 步设置的密码登录。复制浏览器地址中的来源，例如 `https://my-books.vercel.app`，不含路径和末尾斜杠。如果要绑定自定义域名，先绑定，再用最终域名[配置 B2](#b2)。

<a id="docker"></a>

## 方式二：Docker 自托管（应用 + PostgreSQL）

安装 [Docker Compose](https://docs.docker.com/compose/install/)，下载并解压项目，在包含 `compose.yaml` 的目录打开终端。Docker 自带数据库，无需注册 Neon。

**第 1 步　创建配置。** 首次安装时执行，已有 `.env` 的实例请保留原文件。以下命令适用于 macOS、Linux 和 WSL。

```bash
cp .env.docker.example .env
docker run --rm -it -v "$PWD/scripts:/scripts:ro" node:26-bookworm-slim node /scripts/hash-password.mjs --docker
```

如果本机已安装 Node.js，第二行可以改为 `node scripts/hash-password.mjs --docker`。按提示输入书架密码，把输出的 **三行完整配置** 替换到 `.env` 中对应的位置。前两项用于登录，第三项 `POSTGRES_PASSWORD` 是容器内的数据库密码。已有数据库卷时不要重新生成这三项。

**第 2 步　启动。**

```bash
docker compose up -d --build --wait
```

首次启动会拉取镜像、构建应用并自动建表。打开 [http://localhost:3000](http://localhost:3000)，登录后继续配置文件存储。端口被占用时修改 `.env` 的 `APP_PORT`。

**第 3 步　远程使用与维护。** 默认只监听宿主机的 `127.0.0.1`，数据库不对外开放。部署在 NAS 或服务器上时，用同机反向代理将 HTTPS 域名转发到该端口，并把这个 HTTPS 来源加入桶的跨域设置。

| 操作 | 命令 |
| --- | --- |
| 查看状态 | `docker compose ps` |
| 查看启动日志 | `docker compose logs --tail 100 app db` |
| 停止并保留数据库卷 | `docker compose down` |
| 在原目录更新代码后重新构建 | `docker compose up -d --build --wait` |

数据库保存在 `pgdata` 命名卷中。升级前请备份，避免使用会删除数据卷的 `docker compose down -v`。不要把 `.env` 上传到 GitHub。

<a id="b2"></a>

## 两种方式通用：注册 Backblaze B2，导入第一本书

**第 1 步　创建私有桶。** 在 [Backblaze](https://www.backblaze.com/cloud-storage) 注册并登录，进入 **B2 Cloud Storage → Buckets → Create a Bucket**。填写唯一桶名，文件访问选择 **Private**。创建后记下桶名和 **Endpoint**。[官方建桶说明](https://www.backblaze.com/docs/cloud-storage-create-and-manage-buckets)

**第 2 步　创建应用密钥。** 打开 **Application Keys → Add a New Application Key**，取名 `yeboreader`，限制为刚创建的桶，选择 **Read and Write**，文件名前缀留空。创建后立即保存 **keyID** 和 **applicationKey**，后者只显示一次。不要使用主密钥。[官方密钥说明](https://www.backblaze.com/docs/cloud-storage-create-and-manage-app-keys)

**第 3 步　允许浏览器访问该桶。** 回到 **Buckets → CORS Rules**，为 **S3 Compatible API** 配置书架的准确来源，例如 `https://my-books.vercel.app`，本机则填 `http://localhost:3000`。允许 GET、HEAD、PUT 和 Range 请求，暴露 Content-Range 等响应头。保持桶为私有。如果控制台选项不足，请按[详细配置与 B2 脚本](docs/STORAGE.md#桶的跨域设置)操作。换域名或端口后也要更新来源。

**第 4 步　在页泊里添加存储。** 登录书架，打开 **对象存储 → 添加存储**，模板选择 **Backblaze B2**。

| 页泊字段 | 填写内容 |
| --- | --- |
| 名称 | 自己取名，例如 `我的书库` |
| 服务地址 Endpoint | B2 桶页面的地址，补上 `https://`，例如 `https://s3.us-west-004.backblazeb2.com`，不要拼接桶名 |
| 区域 Region | 上例中是 `us-west-004`，按自己的 Endpoint 取值 |
| 桶名 Bucket | 第 1 步创建的完整桶名 |
| Access Key ID | 第 2 步的 `keyID` |
| Secret Access Key | 第 2 步的 `applicationKey` |
| 使用路径式寻址 | B2 保持勾选 |

点击 **保存配置 → 测试连接 → 设为默认**。回到书架导入一本小书，打开阅读，再试一次「保存到离线书库」。连接测试只检查桶的访问权限，实际导入和下载才能验证浏览器跨域设置。

## 本地开发与离线使用

准备 Node.js 26、pnpm 12.29.0 和 PostgreSQL。首次配置时运行以下命令，按 [.env.example](.env.example) 填好 `.env.local` 中的数据库和登录配置。

```bash
pnpm install --frozen-lockfile
cp .env.example .env.local
pnpm hash-password
# 填好 .env.local 后执行
pnpm db:migrate
pnpm dev
```

使用 Node.js 自托管时，迁移后运行 `pnpm build` 和 `pnpm start`。仅生产构建会注册 Service Worker。通过 HTTPS 或 localhost 访问「离线书库」，确认阅读器就绪。退出登录或删除云端书籍后本机副本仍可打开，共用设备请手动移除副本。

## 升级与备份

- 升级前备份 PostgreSQL、对象存储和环境密钥。检查迁移后再部署。
- 从原 Readers 版本升级时保留站点域名、原桶配置和 `AUTH_SECRET`。重命名无需重新导入书籍。
- 请只导入你有权使用的内容。示例截图使用虚构书籍。

## 参与项目

参见[贡献指南](CONTRIBUTING.md)、[安全报告](SECURITY.md)和[版本记录](CHANGELOG.md)。项目代码采用 [GNU Affero General Public License v3.0](LICENSE)。
