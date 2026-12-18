"use client";

/** Small JSON API wrapper; surfaces the server's `error` message. */
export async function api<T>(input: string, init?: RequestInit): Promise<T> {
  const res = await fetch(input, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `请求失败（${res.status}）`);
  }
  return (await res.json()) as T;
}
