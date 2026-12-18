/**
 * Minimal EPUB packaging parsing, shared by upload-time metadata extraction
 * and the reader so both agree on where the cover and the TOC live.
 *
 * Documents may come from an XML parser or (for not-well-formed books) an
 * HTML parser, so everything is matched on local names only.
 */

export interface OpfMeta {
  title: string | null;
  authors: string[];
  language: string | null;
  /** Archive path of the cover image; null when the book has none. */
  coverPath: string | null;
  /** Archive paths of the EPUB3 navigation document and the EPUB2 NCX. */
  navPath: string | null;
  ncxPath: string | null;
  /** Manifest media types keyed by archive path. */
  mediaTypes: Record<string, string>;
}

export interface TocNode {
  label: string;
  /** Relative to the navigation document; "" for headings without a link. */
  href: string;
  /** 1-based nesting level. */
  depth: number;
}

interface ManifestItem {
  id: string;
  href: string;
  type: string;
  properties: string[];
}

const MAX_TOC_ENTRIES = 5000;
const MAX_TOC_DEPTH = 20;
const IMAGE_TYPES = /^image\//;

/** Rootfile path declared in META-INF/container.xml. */
export function rootfilePath(container: Document | null): string | null {
  if (!container) return null;
  const el = elements(container, "rootfile")[0];
  const full = el?.getAttribute("full-path");
  return full ? resolvePath("", full) : null;
}

export function parseOpf(doc: Document, opfPath: string): OpfMeta {
  const items = manifest(doc);
  const dir = directoryOf(opfPath);
  const nav = items.find((i) => i.properties.includes("nav"));
  const ncx = ncxItem(doc, items);
  const mediaTypes: Record<string, string> = {};
  for (const item of items) {
    const path = resolvePath(dir, item.href);
    if (item.type && path && !mediaTypes[path]) mediaTypes[path] = item.type;
  }
  return {
    title: text(doc, "title"),
    authors: texts(doc, "creator"),
    language: text(doc, "language"),
    coverPath: resolve(dir, coverItem(doc, items)?.href ?? null),
    navPath: resolve(dir, nav?.href ?? null),
    ncxPath: resolve(dir, ncx?.href ?? null),
    mediaTypes,
  };
}

/** TOC from an EPUB3 navigation document or an EPUB2 NCX. */
export function parseToc(doc: Document): TocNode[] {
  const out: TocNode[] = [];
  const navMap = elements(doc, "navMap")[0];
  if (navMap) {
    for (const point of directChildren(navMap, "navPoint")) ncxWalk(point, 1, out);
    return out;
  }
  const nav = tocNav(doc);
  if (!nav) return out;
  for (const list of directChildren(nav, "ol")) {
    for (const li of directChildren(list, "li")) navWalk(li, 1, out);
  }
  return out;
}

/**
 * Decodes an XML/XHTML/CSS byte buffer: by BOM, then the XML declaration's
 * encoding, then UTF-8. Non-UTF-8 EPUBs are off-spec but common.
 */
export function decodeXml(bytes: Uint8Array): string {
  let encoding = "utf-8";
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) encoding = "utf-8";
  else if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = "utf-16le";
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = "utf-16be";
  else if (/[<\s]/.test(String.fromCharCode(bytes[0]))) {
    const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
    const declared = /<\?xml[^>]*?encoding\s*=\s*["']([\w.:-]+)["']/i.exec(head)?.[1];
    if (declared) {
      try {
        new TextDecoder(declared); // normalize aliases (gb2312 → gbk)
        encoding = declared;
      } catch {
        // unknown label: fall through to UTF-8
      }
    }
  }
  return new TextDecoder(encoding).decode(bytes);
}

/** Directory part of an archive path, with trailing slash ("" at the root). */
export function directoryOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i + 1);
}

/** Resolves a relative href against a directory; result is a normalized archive path. */
export function resolvePath(base: string, rel: string): string {
  const clean = decodeSafe(rel.split(/[?#]/)[0]).replace(/\\/g, "/");
  const segments = (clean.startsWith("/") ? clean.slice(1) : `${base}${clean}`).split("/");
  const out: string[] = [];
  for (const seg of segments) {
    if (!seg || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return out.join("/");
}

/* ------------------------------ internals ----------------------------- */

function resolve(dir: string, href: string | null): string | null {
  if (!href) return null;
  const path = resolvePath(dir, href);
  return path || null;
}

/** All elements with one of the given local names, any namespace. */
function elements(doc: Document, ...localNames: string[]): Element[] {
  const names = localNames.map((n) => n.toLowerCase());
  const out: Element[] = [];
  const all = doc.getElementsByTagName("*");
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    const name = (el.localName || el.nodeName.split(":").pop() || "").toLowerCase();
    if (names.includes(name)) out.push(el);
  }
  return out;
}

function directChildren(parent: Element, localName: string): Element[] {
  const wanted = localName.toLowerCase();
  const out: Element[] = [];
  for (let el = parent.firstElementChild; el; el = el.nextElementSibling) {
    if ((el.localName || el.nodeName.split(":").pop() || "").toLowerCase() === wanted) out.push(el);
  }
  return out;
}

function text(doc: Document, localName: string): string | null {
  const value = texts(doc, localName)[0];
  return value ?? null;
}

function texts(doc: Document, localName: string): string[] {
  const out: string[] = [];
  for (const el of elements(doc, localName)) {
    const value = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    if (value && !out.includes(value)) out.push(value);
    if (out.length >= 8) break;
  }
  return out;
}

function manifest(doc: Document): ManifestItem[] {
  return elements(doc, "item")
    .filter((el) => el.hasAttribute("href"))
    .map((el) => ({
      id: el.getAttribute("id") ?? "",
      href: el.getAttribute("href") ?? "",
      type: el.getAttribute("media-type") ?? "",
      properties: (el.getAttribute("properties") ?? "").toLowerCase().split(/\s+/),
    }));
}

function ncxItem(doc: Document, items: ManifestItem[]): ManifestItem | null {
  const tocId = elements(doc, "spine")[0]?.getAttribute("toc");
  const byId = tocId ? items.find((i) => i.id === tocId) : undefined;
  return byId ?? items.find((i) => i.type === "application/x-dtbncx+xml") ?? null;
}

/** Cover via <meta name="cover">, then the cover-image property, then conventional ids/names. */
function coverItem(doc: Document, items: ManifestItem[]): ManifestItem | null {
  const byId = new Map(items.map((i) => [i.id, i]));
  for (const meta of elements(doc, "meta")) {
    if ((meta.getAttribute("name") ?? "").toLowerCase() !== "cover") continue;
    const item = byId.get(meta.getAttribute("content") ?? "");
    if (item && IMAGE_TYPES.test(item.type)) return item;
  }
  const candidates = [
    items.find((i) => i.properties.includes("cover-image")),
    items.find((i) => /^(cover|cover-image|coverimg|coverimg-1)$/i.test(i.id) && IMAGE_TYPES.test(i.type)),
    items.find((i) => IMAGE_TYPES.test(i.type) && /(^|\/)(cover|front)[^/]*\.(jpe?g|png|webp|gif)$/i.test(i.href)),
  ];
  return candidates.find(Boolean) ?? null;
}

function tocNav(doc: Document): Element | null {
  const navs = elements(doc, "nav");
  const isToc = (el: Element) =>
    /(^|\s)toc(\s|$)/i.test(el.getAttribute("epub:type") ?? el.getAttribute("type") ?? "");
  return navs.find(isToc) ?? navs[0] ?? null;
}

function navWalk(li: Element, depth: number, out: TocNode[]): void {
  if (out.length >= MAX_TOC_ENTRIES) return;
  let link: Element | null = null;
  const nested: Element[] = [];
  for (let el = li.firstElementChild; el; el = el.nextElementSibling) {
    const name = (el.localName || el.nodeName.split(":").pop() || "").toLowerCase();
    if ((name === "a" || name === "span") && !link) link = el;
    if (name === "ol") nested.push(el);
  }
  if (link) {
    const label = (link.textContent ?? "").replace(/\s+/g, " ").trim() || link.getAttribute("title") || "";
    if (label) out.push({ label, href: link.getAttribute("href") ?? "", depth });
  }
  if (depth < MAX_TOC_DEPTH) {
    for (const list of nested) {
      for (const child of directChildren(list, "li")) navWalk(child, depth + 1, out);
    }
  }
}

function ncxWalk(point: Element, depth: number, out: TocNode[]): void {
  if (out.length >= MAX_TOC_ENTRIES) return;
  const labelEl = directChildren(point, "navLabel")[0];
  const label = (labelEl?.textContent ?? "").replace(/\s+/g, " ").trim();
  const href = directChildren(point, "content")[0]?.getAttribute("src") ?? "";
  if (label && href) out.push({ label, href, depth });
  if (depth < MAX_TOC_DEPTH) {
    for (const child of directChildren(point, "navPoint")) ncxWalk(child, depth + 1, out);
  }
}

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
