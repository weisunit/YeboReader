import { eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { books, storageDefault, storageProfiles as profiles } from "@/drizzle/schema";
import { getDb } from "@/lib/server/db";
import { getAuthConfig, getStorageConfig } from "@/lib/server/env";
import { jsonError, sameOrigin } from "@/lib/server/http";
import { parseProfile, publicAddresses, seal } from "@/lib/server/storage-profile";
import { defaultId, storageFor } from "@/lib/server/storage-registry";

export async function GET() {
  const db = getDb();
  const [active, rows, counts] = await Promise.all([
    defaultId(),
    db
      .select({
        id: profiles.id,
        name: profiles.name,
        endpoint: profiles.endpoint,
        bucket: profiles.bucket,
        region: profiles.region,
        pathStyle: profiles.pathStyle,
      })
      .from(profiles)
      .orderBy(profiles.name),
    db
      .select({ id: books.storageId, count: sql<number>`count(*)::int` })
      .from(books)
      .groupBy(books.storageId),
  ]);
  let configured = false;
  try {
    const { endpoint, bucket, region } = getStorageConfig();
    rows.unshift({ id: "env", name: "部署环境存储", endpoint, bucket, region, pathStyle: true });
    configured = true;
  } catch {
    /* allow new installations to start without an environment bucket */
  }
  return NextResponse.json(
    {
      active: active ?? (configured ? "env" : null),
      rows: rows.map((row) => ({
        ...row,
        count: counts.find((c) => (c.id ?? "env") === row.id)?.count ?? 0,
      })),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(req: Request) {
  if (!sameOrigin(req) || !req.headers.get("content-type")?.startsWith("application/json"))
    return jsonError(403, "请求来源无效");
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return jsonError(400, "请求无效");
  const db = getDb();
  const { action, id } = body;
  const ok = () => NextResponse.json({ ok: true });
  if (action === "add" || action === "rotate") {
    const { accessKeyId, secretAccessKey } = body;
    if (![accessKeyId, secretAccessKey].every((key) => typeof key === "string" && /^[!-~]{1,512}$/.test(key)))
      return jsonError(400, "请填写完整密钥，不能包含空格");
    const keys = { accessKeyId, secretAccessKey };
    const secret = getAuthConfig().secret;
    if (action === "add") {
      let profile;
      try {
        profile = { ...parseProfile(body), id: crypto.randomUUID() };
      } catch {
        return jsonError(400, "请检查名称、HTTPS 服务地址、区域和桶名，地址不能包含路径或参数");
      }
      try {
        await publicAddresses(new URL(profile.endpoint).hostname);
      } catch {
        return jsonError(400, "服务地址必须解析到公网 IP");
      }
      await db.insert(profiles).values({ ...profile, credentials: seal(profile, keys, secret) });
      return ok();
    }
  }
  if (typeof id !== "string" || (id !== "env" && !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)))
    return jsonError(400, "存储编号无效");
  const profileId = id === "env" ? null : id;
  const [row] = profileId ? await db.select().from(profiles).where(eq(profiles.id, profileId)) : [];
  if (profileId && !row) return jsonError(404, "配置不存在");
  if (action === "test") {
    try {
      await (await storageFor(profileId)).check();
      return ok();
    } catch {
      return jsonError(400, "无法验证桶，请检查地址、区域、密钥和 HeadBucket 权限");
    }
  }
  if (action === "activate") {
    if (!profileId) {
      try {
        getStorageConfig();
      } catch {
        return jsonError(400, "未配置环境存储");
      }
    }
    await db
      .insert(storageDefault)
      .values({ key: "uploads", profileId })
      .onConflictDoUpdate({ target: storageDefault.key, set: { profileId } });
    return ok();
  }
  if (row && action === "rotate") {
    const credentials = seal(
      row,
      { accessKeyId: body.accessKeyId, secretAccessKey: body.secretAccessKey },
      getAuthConfig().secret,
    );
    await db.update(profiles).set({ credentials }).where(eq(profiles.id, id));
    return ok();
  }
  if (row && action === "remove") {
    try {
      await db.delete(profiles).where(eq(profiles.id, id));
    } catch {
      return jsonError(409, "请先切换默认存储，并确保没有关联书籍、回收站记录或未完成上传");
    }
    return ok();
  }
  return jsonError(400, "不支持此操作");
}
