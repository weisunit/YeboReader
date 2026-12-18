"use client";

import { Book } from "epubjs";
import type { BookOptions } from "epubjs/types/book";

import { directoryOf, parseOpf, parseToc, resolvePath, rootfilePath } from "@/lib/client/opf";
import { normalizeCss } from "@/lib/client/reader-theme";
import { RemoteZip } from "@/lib/client/zip-reader";
import type { TocEntry } from "@/components/reader/types";

/**
 * EPUB loading for the reader. epub.js still does pagination and CFI
 * bookkeeping, but its network layer is replaced: chapters are read from the
 * remote zip over HTTP ranges (only what is displayed is downloaded), images
 * and stylesheets are rewritten to blob URLs before a chapter is serialized
 * into its iframe, and absolute px/pt sizes are normalized to rem so the
 * user's font size applies.
 *
 * If range loading is impossible (ZIP64, no DecompressionStream), the whole
 * file is downloaded and opened through epub.js' own archive loader instead.
 */

const STYLE_ID = "readers-style";
const SVG_NS = "http://www.w3.org/2000/svg";
/** Object URLs kept alive for images of already-visited chapters. */
const ASSET_URL_LIMIT = 64 * 1024 * 1024;
const DOC_CACHE_LIMIT = 12;
const XML_LIKE = /\.(x?html?|xml|opf|ncx|pls)$/i;
const URL_REF = /url\(\s*([^)]+?)\s*\)/gi;
const MIME_BY_EXT: Record<string, string> = {
  css: "text/css",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
};

type TocNode = { label: string; href: string; depth: number };

interface EpubSection {
  index: number;
  linear: boolean;
  href: string;
  load(request: (url: string) => Promise<unknown>): Promise<unknown>;
}

export class EpubSource {
  readonly book: Book;
  /** Flattened TOC pointing at spine indexes. */
  readonly toc: TocEntry[] = [];

  private booting = true;
  private themeCss = "";
  private opfDir = "";
  private mediaTypes: Record<string, string> = {};
  private docs = new Map<string, Document>();
  private urls = new Map<string, { url: string; bytes: number }>();
  private urlBytes = 0;
  private seq = 0;

  private constructor(
    private zip: RemoteZip | null,
    data?: ArrayBuffer,
  ) {
    this.book = zip
      ? new Book({ requestMethod: this.request as NonNullable<BookOptions["requestMethod"]> })
      : // ArrayBuffer opens the archive through epub.js' own unzipper (types only model URLs)
        (new Book(data as unknown as BookOptions) as Book);
  }

  static async open(url: string, renew: RenewUrl): Promise<EpubSource> {
    if (!url.startsWith("blob:"))
      try {
        const source = new EpubSource(await RemoteZip.open(url, renew));
        try {
          await source.boot();
          return source;
        } catch (err) {
          source.destroy();
          console.warn("EPUB range loading failed, falling back to a full download", err);
        }
      } catch (err) {
        // anything but "unsupported archive" is a real failure (offline, 404, …)
        if (!(err instanceof Error && err.name === "UnsupportedZipError")) throw err;
      }
    const source = new EpubSource(null, await (await fetch(url)).arrayBuffer());
    await source.boot();
    return source;
  }

  /** Number of spine items, linear or not — the denominator epub.js reports indexes against. */
  get spineLength(): number {
    return this.sections.length;
  }

  private get sections(): EpubSection[] {
    // spineItems exists at runtime but is absent from the bundled types
    return (this.book.spine as unknown as { spineItems: EpubSection[] }).spineItems;
  }

  /** Stylesheet for chapters rendered from now on; live ones are updated by the caller. */
  setTheme(css: string): void {
    this.themeCss = css;
  }

  /** Loads a chapter and its assets ahead of time, so turning to it is instant. Best effort. */
  async prefetch(index: number): Promise<void> {
    const section = this.sections[index];
    if (!this.zip || !section) return;
    try {
      await section.load(this.book.load.bind(this.book));
    } catch {
      // it will be requested again on display
    }
  }

  destroy(): void {
    this.zip?.close();
    for (const { url } of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
    this.docs.clear();
    this.book.destroy();
  }

  /* ------------------------------ boot -------------------------------- */

  private async boot(): Promise<void> {
    const book = this.book;
    book.spine.hooks.content.register(this.contentHook);

    if (this.zip) {
      const container = await this.zip.readXml("META-INF/container.xml");
      const opfPath = rootfilePath(container);
      if (!opfPath) throw new Error("EPUB 缺少 OPF 文件");
      const meta = parseOpf(await this.zip.readXml(opfPath), opfPath);
      this.opfDir = directoryOf(opfPath);
      this.mediaTypes = meta.mediaTypes;
      await book.open(`/${opfPath}`, "opf");
      await book.ready;
      const navPath = meta.navPath ?? meta.ncxPath;
      const nav = navPath ? await this.zip.readXml(navPath).catch(() => null) : null;
      this.booting = false;
      if (nav) this.buildToc(parseToc(nav), directoryOf(navPath as string));
      return;
    }

    // full-archive mode: epub.js resolves and replaces all resources itself
    await book.opened;
    await book.ready;
    const navPath = book.packaging?.navPath || book.packaging?.ncxPath || "";
    this.opfDir = directoryOf(
      (book.container as unknown as { packagePath?: string } | undefined)?.packagePath ?? "",
    );
    this.buildToc(flattenNav(book.navigation?.toc), directoryOf(navPath));
  }

  /** Maps navigation links (relative to their document) onto spine indexes. */
  private buildToc(nodes: TocNode[], navDir: string): void {
    const spineByPath = new Map<string, number>();
    for (const section of this.sections) {
      const path = resolvePath(this.opfDir, section.href ?? "");
      if (!spineByPath.has(path)) spineByPath.set(path, section.index);
    }
    for (const node of nodes) {
      const [href, fragment] = splitHash(node.href);
      const index = spineByPath.get(resolvePath(navDir, href));
      if (index === undefined) continue; // a link to something outside the spine
      this.toc.push(
        fragment
          ? { title: node.label, depth: node.depth, index, fragment }
          : { title: node.label, depth: node.depth, index },
      );
    }
  }

  /* --------------------------- epub.js glue --------------------------- */

  private request = (input: string): Promise<object> => {
    const path = archivePathOf(input);
    const zip = this.zip;
    if (!zip) return Promise.reject(new Error("EPUB archive is unavailable"));
    if (XML_LIKE.test(path)) return this.document(path);
    if (!zip.has(path)) {
      return this.booting
        ? Promise.resolve(emptyDocument())
        : Promise.reject(new Error(`EPUB 资源缺失：${path}`));
    }
    return zip.readText(path) as unknown as Promise<object>;
  };

  private async document(path: string): Promise<Document> {
    const hit = this.docs.get(path);
    if (hit) return hit;
    const zip = this.zip;
    if (!zip) throw new Error("EPUB archive is unavailable");
    if (!zip.has(path)) {
      // epub.js waits on its navigation load forever: never leave it hanging
      if (this.booting) return emptyDocument();
      throw new Error(`EPUB 资源缺失：${path}`);
    }
    const doc = await zip.readXml(path);
    this.docs.set(path, doc);
    if (this.docs.size > DOC_CACHE_LIMIT) {
      const oldest = this.docs.keys().next().value;
      if (oldest !== undefined) this.docs.delete(oldest);
    }
    return doc;
  }

  /** Runs on every chapter before it is serialized: theme, local assets, size normalization. */
  private contentHook = (doc: Document, section: { href?: string }): Promise<unknown> | undefined => {
    this.injectStyle(doc);
    const zip = this.zip;
    if (!zip) return undefined; // archive mode: epub.js already replaced asset URLs

    const dir = directoryOf(resolvePath(this.opfDir, section.href ?? ""));
    const jobs: Promise<unknown>[] = [];
    const rewrite = (el: Element, attr: string) => {
      const raw = el.getAttribute(attr);
      if (!raw || !isRelative(raw)) return;
      const target = resolvePath(dir, raw);
      if (!zip.has(target)) return;
      jobs.push(
        this.assetUrl(target).then(
          (url) => void el.setAttribute(attr, url),
          () => void 0,
        ),
      );
    };
    /** Replaces url(...) references with placeholders, then swaps in blob URLs once loaded. */
    const rewriteCss = (css: string | null, apply: (next: string) => void) => {
      if (!css) return;
      const targets = new Map<string, string>();
      const next = normalizeCss(css).replace(URL_REF, (match, ref: string) => {
        const clean = ref.trim().replace(/^["']|["']$/g, "");
        if (!isRelative(clean)) return match;
        const target = resolvePath(dir, clean);
        if (!zip.has(target)) return match;
        const token = `__readers_asset_${this.seq++}__`;
        targets.set(token, target);
        return `url(${token})`;
      });
      if (targets.size === 0) {
        if (next !== css) apply(next);
        return;
      }
      jobs.push(
        Promise.all([...targets.values()].map((t) => this.assetUrl(t).catch(() => ""))).then((urls) => {
          const resolved = new Map([...targets.keys()].map((token, i) => [token, urls[i]]));
          apply(next.replace(/__readers_asset_\d+__/g, (token) => resolved.get(token) || token));
        }),
      );
    };

    // raster / media elements
    doc
      .querySelectorAll(
        "img[src], source[src], video[src], video[poster], audio[src], track[src], input[src]",
      )
      .forEach((el) => {
        for (const attr of ["src", "poster"]) if (el.hasAttribute(attr)) rewrite(el, attr);
        if (el.localName === "img") el.removeAttribute("srcset");
      });
    doc.querySelectorAll("object[data], embed[src]").forEach((el) => {
      rewrite(el, el.hasAttribute("data") ? "data" : "src");
    });
    // SVG <image> keeps its reference in xlink:href when written with a prefix
    Array.from(doc.getElementsByTagNameNS(SVG_NS, "image")).forEach((el) => {
      rewrite(el, el.hasAttribute("xlink:href") ? "xlink:href" : "href");
    });
    // stylesheets: inline them from the archive (normalized), drop remote ones
    doc.querySelectorAll("link[href]").forEach((link) => {
      const rel = (link.getAttribute("rel") ?? "").toLowerCase();
      const raw = link.getAttribute("href") ?? "";
      if (rel.includes("stylesheet")) {
        if (!isRelative(raw)) return link.remove();
        const target = resolvePath(dir, raw);
        if (!zip.has(target)) return;
        jobs.push(
          zip
            .readText(target)
            .then((css) => {
              const style = doc.createElement("style");
              style.textContent = normalizeCss(css);
              const media = link.getAttribute("media");
              if (media) style.setAttribute("media", media);
              link.replaceWith(style);
            })
            .catch(() => void 0),
        );
      } else if (rel.includes("icon")) {
        link.remove();
      }
    });
    doc.querySelectorAll("style").forEach((style) => {
      if (style.getAttribute("id") === STYLE_ID) return;
      rewriteCss(style.textContent, (next) => void (style.textContent = next));
    });
    doc.querySelectorAll("[style]").forEach((el) => {
      rewriteCss(el.getAttribute("style"), (next) => void el.setAttribute("style", next));
    });

    return Promise.all(jobs).then(() => undefined);
  };

  private injectStyle(doc: Document): void {
    const head = doc.getElementsByTagName("head")[0];
    if (!head) return;
    let style: Element | undefined;
    for (const el of Array.from(head.children)) {
      if (el.getAttribute("id") === STYLE_ID) {
        style = el;
        break;
      }
    }
    if (!style) {
      style = doc.createElement("style");
      style.setAttribute("id", STYLE_ID);
      head.appendChild(style);
    }
    style.textContent = this.themeCss;
  }

  private async assetUrl(path: string): Promise<string> {
    const hit = this.urls.get(path);
    if (hit) return hit.url;
    const zip = this.zip;
    if (!zip) throw new Error("EPUB archive is unavailable");
    const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
    const blob = await zip.readBlob(path, this.mediaTypes[path] ?? MIME_BY_EXT[ext]);
    const url = URL.createObjectURL(blob);
    this.urls.set(path, { url, bytes: blob.size });
    this.urlBytes += blob.size;
    while (this.urlBytes > ASSET_URL_LIMIT && this.urls.size > 1) {
      const oldest = this.urls.entries().next().value as [string, { url: string; bytes: number }] | undefined;
      if (!oldest) break;
      URL.revokeObjectURL(oldest[1].url);
      this.urls.delete(oldest[0]);
      this.urlBytes -= oldest[1].bytes;
    }
    return url;
  }
}

export type RenewUrl = () => Promise<string>;

/* ------------------------------ helpers ------------------------------- */

function archivePathOf(input: string): string {
  let path = input;
  if (path.includes("://")) path = new URL(path).pathname;
  const cut = path.search(/[?#]/);
  if (cut >= 0) path = path.slice(0, cut);
  try {
    path = decodeURIComponent(path);
  } catch {
    // keep the raw path
  }
  return path.replace(/^\/+/, "");
}

function isRelative(ref: string): boolean {
  return ref !== "" && !/^[a-z][a-z0-9+.-]*:/i.test(ref) && !ref.startsWith("//");
}

function splitHash(href: string): [string, string] {
  const i = href.indexOf("#");
  return i < 0 ? [href, ""] : [href.slice(0, i), href.slice(i + 1)];
}

function emptyDocument(): Document {
  return document.implementation.createDocument(null, "", null);
}

/** epub.js' nested navigation tree (full-archive mode) → flat nodes. */
function flattenNav(items: unknown, depth = 1, out: TocNode[] = []): TocNode[] {
  if (!Array.isArray(items)) return out;
  for (const item of items as { label?: string; href?: string; subitems?: unknown }[]) {
    if (item.label && item.href !== undefined) out.push({ label: item.label, href: item.href, depth });
    flattenNav(item.subitems, depth + 1, out);
  }
  return out;
}
