"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/client/api";
import type { Profile } from "@/lib/server/storage-profile";

type Row = Profile & { id: string; count: number };
type Data = { active: string | null; rows: Row[] };
const button =
  "cursor-pointer rounded-full border border-current/20 px-4 py-2 text-sm hover:bg-current/5 disabled:opacity-40 disabled:cursor-default";
const primary =
  "rounded-full bg-emerald-900 px-5 py-2 text-sm text-white hover:bg-emerald-800 disabled:opacity-50";
const presets = [
  ["自定义 S3", "", ""],
  ["Amazon S3", "https://s3.us-east-1.amazonaws.com", "us-east-1"],
  ["Cloudflare R2", "", "auto"],
  ["Backblaze B2", "", ""],
  ["MinIO", "", "us-east-1"],
];
export default function Storage() {
  const [data, setData] = useState<Data>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<Row | null | "new">(null);
  const [preset, setPreset] = useState(0);
  const load = () => api<Data>("/api/storage", { cache: "no-store" }).then(setData);
  useEffect(() => {
    void load().catch(() => setMessage("配置读取失败，请重新登录后刷新"));
  }, []);
  async function run(action: string, id?: string, fields?: Record<string, unknown>) {
    if (busy) return;
    if (action === "remove" && !confirm("移除这项配置？不会删除桶内文件。")) return;
    setBusy(true);
    setMessage("");
    try {
      await api("/api/storage", { method: "POST", body: JSON.stringify({ ...fields, action, id }) });
      setEdit(null);
      setMessage(
        (
          {
            test: "桶连接成功。上传、跨域和分片权限需另行验证。",
            add: "配置已保存，请测试连接后设为默认。",
            activate: "默认存储已更新，已有书籍不受影响。",
            rotate: "密钥已更新。",
            remove: "配置已移除。",
          } as Record<string, string>
        )[action],
      );
      await load();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="mx-auto max-w-3xl px-5 py-8">
      <Link href="/" className="text-sm opacity-75 hover:underline">
        ← 返回书架
      </Link>
      <div className="mt-7 flex items-center justify-between gap-2">
        <h1 className="font-serif text-2xl font-semibold">对象存储</h1>
        {!edit && (
          <button
            className={primary}
            disabled={busy}
            onClick={() => {
              setPreset(0);
              setEdit("new");
              setMessage("");
            }}
          >
            ＋ 添加存储
          </button>
        )}
      </div>
      <p className="mt-3 text-sm leading-6 opacity-75">
        默认存储只用于新书。已有书籍、封面和未完成的上传仍使用原来的桶。数量包含回收站中的书籍。
      </p>
      <div role="status" className="my-4 text-sm">
        {busy ? "正在处理…" : message}
      </div>
      {edit ? (
        <form
          className="rounded-2xl border border-current/15 p-5"
          onSubmit={(event) => {
            event.preventDefault();
            const values = Object.fromEntries(new FormData(event.currentTarget));
            void run(edit === "new" ? "add" : "rotate", edit === "new" ? undefined : edit.id, {
              ...values,
              pathStyle: values.pathStyle === "on",
            });
          }}
        >
          <fieldset
            disabled={busy}
            className="grid gap-4 text-sm [&_input:not([type=checkbox])]:mt-1 [&_input:not([type=checkbox])]:w-full [&_input]:rounded-lg [&_input]:border [&_input]:border-current/20 [&_input]:p-3"
          >
            {edit === "new" ? (
              <>
                <label>
                  服务模板
                  <select
                    className="ml-3 rounded-lg border border-current/20 p-2"
                    value={preset}
                    onChange={(e) => setPreset(Number(e.target.value))}
                  >
                    {presets.map(([name], i) => (
                      <option key={name} value={i}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  名称
                  <input name="name" maxLength={60} required placeholder="例如，个人书库" />
                </label>
                <label>
                  服务地址（Endpoint）
                  <input
                    key={"e" + preset}
                    name="endpoint"
                    type="url"
                    required
                    defaultValue={presets[preset][1]}
                    placeholder={
                      preset === 2 ? "https://账户编号.r2.cloudflarestorage.com" : "https://s3.example.com"
                    }
                  />
                </label>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label>
                    区域（Region）
                    <input key={"r" + preset} name="region" required defaultValue={presets[preset][2]} />
                  </label>
                  <label>
                    桶名（Bucket）
                    <input name="bucket" required />
                  </label>
                </div>
                <label>
                  <input key={preset} type="checkbox" name="pathStyle" defaultChecked={preset !== 1} />{" "}
                  使用路径式寻址（取消后使用桶子域名）
                </label>
              </>
            ) : (
              <h2>
                更换「{edit.name}」的密钥 · {edit.bucket}
              </h2>
            )}
            <label>
              Access Key ID
              <input autoComplete="off" name="accessKeyId" required />
            </label>
            <label>
              Secret Access Key
              <input autoComplete="new-password" type="password" name="secretAccessKey" required />
            </label>
            <p className="text-xs leading-5 opacity-75">
              密钥在服务端加密保存。请使用专用密钥，仅授权所需的桶。地址和桶保存后不可更改，如需切换请添加新配置。
            </p>
            <div className="flex gap-3">
              <button className={primary}>保存配置</button>
              <button
                type="button"
                className={button}
                onClick={() => {
                  setEdit(null);
                  setMessage("");
                }}
              >
                取消
              </button>
            </div>
          </fieldset>
        </form>
      ) : (
        data?.rows.map((row) => (
          <article key={row.id} className="mb-4 rounded-2xl border border-current/15 p-5">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="break-all font-serif text-lg font-semibold">{row.name}</h2>
              {data.active === row.id && (
                <span className="rounded-full bg-emerald-700/10 px-3 py-1 text-xs text-emerald-700 dark:text-emerald-300">
                  默认存储
                </span>
              )}
              <span className="ml-auto text-sm opacity-75">{row.count} 本</span>
            </div>
            <p className="mt-2 break-all text-sm leading-6 opacity-75">
              {row.endpoint}
              <br />
              {row.bucket} · {row.region} · {row.pathStyle ? "路径式" : "桶子域名"}
            </p>
            <fieldset disabled={busy} className="mt-4 flex flex-wrap gap-2">
              <button className={button} onClick={() => void run("test", row.id)}>
                测试连接
              </button>
              {data.active !== row.id && (
                <button className={primary} onClick={() => void run("activate", row.id)}>
                  设为默认
                </button>
              )}
              {row.id !== "env" && (
                <>
                  <button
                    className={button}
                    onClick={() => {
                      setEdit(row);
                      setMessage("");
                    }}
                  >
                    更换密钥
                  </button>
                  <button
                    disabled={!!row.count || data.active === row.id}
                    className={button}
                    onClick={() => void run("remove", row.id)}
                  >
                    移除
                  </button>
                </>
              )}
            </fieldset>
          </article>
        ))
      )}
      <details className="mt-6 text-sm leading-6 opacity-80">
        <summary className="cursor-pointer">如何配置权限和跨域访问？</summary>
        <p className="mt-2">
          填写公网 HTTPS
          服务地址，省略桶名和路径。桶应保持私有，允许密钥读写、删除对象和管理分片上传。连接测试使用
          HeadBucket。
        </p>
        <p>
          在桶的 CORS 设置中允许书架所在站点发起 GET、HEAD、PUT，请求头允许 Range 和 Content-Type，暴露
          Content-Range、Accept-Ranges 和 Content-Length。
        </p>
      </details>
    </main>
  );
}
