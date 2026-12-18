# YeboReader · 页泊

**Your books. Your storage. Anywhere.**

[简体中文](README.md) · [Architecture (中文)](docs/ARCHITECTURE.md) · [Contributing](CONTRIBUTING.md) · [License](LICENSE)

YeboReader is a self-hosted, single-user web reader for EPUB, PDF and TXT. Import a book on your computer, continue on your phone, or save a copy before you go offline. The interface is currently in Simplified Chinese.

[Deploy to Vercel (recommended)](#vercel) · [Docker Compose](#docker) · [Backblaze B2](#b2)

![YeboReader showing a bookshelf with six fictional books and a reading progress indicator](docs/images/bookshelf.png)

## Features

- Organize your shelf with collections, favorites, cover editing and a recycle bin.
- Search inside books, add bookmarks, highlight text and take notes.
- Install the PWA and save selected books for offline reading and search. Saved annotations are read-only snapshots. Reading progress syncs on reconnect.
- Use multiple private S3-compatible buckets. Switching the default affects new imports. Resume interrupted uploads over 8 MiB by selecting the original file again.

## Deployment options

| Option | Application | Library metadata | Book files |
| --- | --- | --- | --- |
| [Vercel (recommended)](#vercel) | Vercel | Neon PostgreSQL | Backblaze B2 or another S3-compatible bucket |
| [Docker Compose](#docker) | Your server | Included PostgreSQL | Backblaze B2 or another S3-compatible bucket |

Both paths apply migrations automatically. Configure [storage](#b2) after signing in.

<a id="vercel"></a>

## Option 1 · Deploy to Vercel

**1. Create a Neon project.** Sign up at the [Neon console](https://console.neon.tech/) and create a project. Pick a region close to your Vercel functions (Singapore in [vercel.json](vercel.json)). Open **Connect**. For the same branch, database and role, copy the connection string once with **Connection pooling** enabled and once with it disabled. Keep the SSL parameters. See [Neon's connection guide](https://neon.com/docs/connect/connect-from-any-app).

**2. Generate your login credentials.** Save [hash-password.mjs](scripts/hash-password.mjs) locally and run `node hash-password.mjs` with Node.js 26, or run `node scripts/hash-password.mjs` from a checkout. No dependencies are required. Enter a password of at least eight characters. Keep that password for signing in and back up the two generated values.

**3. Click Deploy.** Connect your GitHub account to [Vercel](https://vercel.com/signup), select a repository name and fill in these four variables. For the script output, copy everything after the first equals sign on each line.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fweisunit%2FYeboReader&env=DATABASE_URL,DATABASE_URL_UNPOOLED,AUTH_PASSWORD_HASH,AUTH_SECRET&envLink=https%3A%2F%2Fgithub.com%2Fweisunit%2FYeboReader%2Fblob%2Fmain%2FREADME.en.md%23vercel&project-name=yeboreader&repository-name=yeboreader)

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Pooled Neon URL, usually containing `-pooler` |
| `DATABASE_URL_UNPOOLED` | Direct Neon URL for migrations |
| `AUTH_PASSWORD_HASH` | Complete generated value starting with `scrypt:` |
| `AUTH_SECRET` | Random signing and credential encryption key. Keep it stable across deployments |

The button requires a public `weisunit/YeboReader` repository. To deploy your own copy, [import your repository](https://vercel.com/new) and set the same variables. Use the project's `pnpm build` command. Production builds run migrations automatically. Isolate preview data and migrate preview databases separately.

**4. Sign in** at your production URL using your original password. Keep the final site origin handy for bucket CORS.

<a id="docker"></a>

## Option 2 · Docker Compose

Install [Docker Compose](https://docs.docker.com/compose/install/) and open the project directory. There is no need to create a Neon account. For a new installation on macOS, Linux or WSL, run the following.

```sh
cp .env.docker.example .env
docker run --rm -it -v "$PWD/scripts:/scripts:ro" node:26-bookworm-slim node /scripts/hash-password.mjs --docker
```

Alternatively, use `node scripts/hash-password.mjs --docker` for the second command. Enter a login password and replace the three matching lines in `.env` with the generated lines, including `POSTGRES_PASSWORD`. Keep this file private. Preserve the same values on subsequent starts.

```sh
docker compose up -d --build --wait
```

Visit [localhost:3000](http://localhost:3000) or change `APP_PORT` in `.env`. The app binds to loopback. For remote access, put an HTTPS reverse proxy on the same host. Check `docker compose ps` and `docker compose logs --tail 100 app db` for status. Use `docker compose down` to stop without removing the database volume. Back up before upgrades and avoid `down -v`.

<a id="b2"></a>

## Configure Backblaze B2 or another S3 provider

1. [Sign up for B2](https://www.backblaze.com/cloud-storage). Under **Buckets**, [create a private bucket](https://www.backblaze.com/docs/cloud-storage-create-and-manage-buckets). Copy the bucket name and endpoint.
2. Under **Application Keys**, [create a read/write key](https://www.backblaze.com/docs/cloud-storage-create-and-manage-app-keys) scoped to this bucket without a prefix. Save the key ID and the one-time application key.
3. Configure **CORS Rules** for the S3-compatible API. Allow the exact origin of your site, such as `https://books.example.org` or `http://localhost:3000`. Allow GET, PUT and HEAD with Range and Content-Type headers. Expose Content-Range, Accept-Ranges, Content-Length and ETag. See the [CORS example](docs/STORAGE.md#桶的跨域设置).
4. In YeboReader, open **对象存储** (Storage) → **添加存储** (Add). Select Backblaze B2. Use your HTTPS endpoint without a bucket path, e.g. `https://s3.us-west-004.backblazeb2.com`. The region in this example is `us-west-004`. Enter the bucket name, `keyID` as Access Key ID and `applicationKey` as Secret Access Key. Keep path-style addressing for B2.
5. Save, test the connection and set it as default. Import a small book and save an offline copy to check browser access. A successful HeadBucket check alone does not exercise CORS.

## Local development

Use Node.js 26, pnpm 12.29.0 and PostgreSQL. Run `pnpm install --frozen-lockfile`, copy `.env.example` to `.env.local`, then run `pnpm hash-password`. Fill in the database and login variables. Run `pnpm db:migrate` followed by `pnpm dev`. For a Node.js production server, run `pnpm build` and `pnpm start` after migration.

The service worker runs in production builds on HTTPS or localhost. Check **离线书库** (Offline library) for readiness. On the shelf, select **••• → 保存到离线书库** to download a book. Signing out or deleting a cloud copy leaves local copies readable. Remove them manually on shared devices.

## Upgrades

Back up PostgreSQL, object storage and secrets before upgrading. Keep the original storage environment variables for existing books. When upgrading from Readers, keep the original web origin to retain access to browser-local data.

See the [security policy](SECURITY.md) and [GNU AGPL v3 license](LICENSE).
