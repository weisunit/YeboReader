"use client";

import type { Locator } from "@/drizzle/schema";

/** Human-friendly device label derived from the UA, used in progress rows. */
export function deviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/i.test(ua)) return "iPhone";
  if (/iPad/i.test(ua)) return "iPad";
  if (/Android/i.test(ua)) return /Mobile/i.test(ua) ? "Android 手机" : "Android 平板";
  if (/Macintosh/i.test(ua)) return "Mac";
  if (/Windows/i.test(ua)) return "Windows";
  if (/Linux/i.test(ua)) return "Linux";
  return "浏览器";
}

type Position = { locator: Locator; percent: number; label: string };
type Write = Position & { base: string | null; revision: string; previous?: string };
export type SyncState = "pending" | "saved" | "offline" | "conflict";

export class ProgressSyncer {
  private pending: Write | null = null;
  private inFlight?: string;
  private sending: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private active = false;
  private conflict = false;
  private failures = 0;
  private readonly key: string;

  private readonly bookId: string;
  private base: string | null;
  private readonly notify: (state: SyncState) => void;

  constructor(bookId: string, base: string | null, notify: (state: SyncState) => void) {
    this.bookId = bookId;
    this.base = base;
    this.notify = notify;
    this.key = "readers:pending:" + bookId;
  }

  private flushNow = () => {
    void this.flush();
  };
  private onVisibility = () => {
    if (document.visibilityState === "hidden") this.flushNow();
  };

  start(): Locator | undefined {
    this.active = true;
    window.addEventListener("pagehide", this.flushNow);
    window.addEventListener("online", this.flushNow);
    document.addEventListener("visibilitychange", this.onVisibility);
    try {
      const saved: Write | null = JSON.parse(localStorage.getItem(this.key) ?? "null");
      if (saved?.locator && (saved.base === this.base || saved.previous === this.base) && saved.revision) {
        this.pending = { ...saved, base: this.base };
        this.schedule(500);
        return saved.locator;
      }
    } catch {
      /* storage unavailable */
    }
  }

  private schedule(ms: number) {
    if (this.active && !this.timer && !this.conflict) {
      this.timer = setTimeout(this.flushNow, ms);
    }
  }

  private persist() {
    try {
      localStorage.setItem(this.key, JSON.stringify(this.pending));
    } catch {
      /* cloud sync still works in private browsing */
    }
  }

  update(locator: Locator, percent: number, label: string) {
    if (!this.active || this.conflict) return;
    this.pending = {
      locator,
      percent,
      label,
      base: this.base,
      revision: crypto.randomUUID(),
      previous: this.inFlight,
    };
    this.persist();
    this.notify("pending");
    this.schedule(5000);
  }

  private async send(write: Write) {
    try {
      const response = await fetch("/api/progress", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...write, bookId: this.bookId, device: deviceName() }),
        keepalive: true,
        signal: AbortSignal.timeout(10000),
      });
      if (response.status === 409) {
        this.conflict = true;
        this.notify("conflict");
        return;
      }
      if (!response.ok) throw new Error("save failed");
      this.failures = 0;
      const result: { revision: string } = await response.json();
      this.base = result.revision;
      try {
        const key = "readers:synced:" + this.bookId;
        if (localStorage.getItem(key))
          localStorage.setItem(
            key,
            JSON.stringify({ revision: this.base, locator: write.locator, percent: write.percent }),
          );
      } catch {
        /* private storage unavailable */
      }
      if (this.pending === write) {
        this.pending = null;
        try {
          const stored = JSON.parse(localStorage.getItem(this.key) ?? "null");
          if (stored?.revision === write.revision) localStorage.removeItem(this.key);
        } catch {
          /* storage unavailable */
        }
        this.notify("saved");
      } else if (this.pending) {
        this.pending.base = this.base;
        this.persist();
      }
    } catch {
      this.notify("offline");
      this.schedule(Math.min(60000, 2000 * 2 ** this.failures++));
    }
  }

  async flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.sending) await this.sending;
    if (!this.pending || this.conflict || this.sending) return;
    if (navigator.onLine === false) {
      this.notify("offline");
      return;
    }
    this.inFlight = this.pending.revision;
    this.sending = this.send(this.pending).finally(() => {
      this.sending = null;
      this.inFlight = undefined;
    });
    await this.sending;
  }

  dispose() {
    this.active = false;
    window.removeEventListener("pagehide", this.flushNow);
    window.removeEventListener("online", this.flushNow);
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.flushNow();
  }
}
