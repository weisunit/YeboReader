/**
 * Book file names carry download-site noise. These helpers recover a title
 * and, with luck, an author when a file has no usable embedded metadata.
 *
 *   "海边手记 (林舟) (books.example.org).epub"
 *     → title "海边手记", author "林舟"
 */

const SITE = /(?:https?:\/\/|www\.|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b)/i;
/** Parenthesized / bracketed group mentioning a URL or domain. */
const SITE_GROUP = new RegExp(`\\s*[(（[][^()（）[\\]]*?(?:${SITE.source})[^()（）[\\]]*?[)）\\]]`, "gi");
const GROUP = /\s*[(（[]\s*([^()（）[\]]{1,40}?)\s*[)）\]]/g;
/** Groups that describe an edition or a format, not a person. */
const NOT_AUTHOR =
  /^(?:上|中|下|全|第?[一二三四五六七八九十\d]+)?(?:册|卷|部|集|版|本)$|^精校|^精排|^插图|^文字版|^中文|^英文|^双语|^修订|^典藏|^完整|^未删减|^扫描|^epub|^mobi|^azw|^pdf|^txt/i;

/** Extension-less file name without site suffixes and author groups. */
export function cleanTitle(filename: string): string {
  let name = filename
    .replace(/\.[a-z0-9]{1,5}$/i, "")
    .replace(SITE_GROUP, "")
    .replace(/[._]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (authorFromFilename(name)) name = name.replace(GROUP, "").replace(/\s+/g, " ").trim();
  return name.replace(/^[\s\-–—:：,，]+|[\s\-–—:：,，]+$/g, "").slice(0, 200);
}

/** First parenthesized group that looks like an author: "(林舟)", "[Jane Austen]". */
export function authorFromFilename(stem: string): string | undefined {
  for (const match of stem.matchAll(GROUP)) {
    const inner = match[1].trim();
    if (!inner || NOT_AUTHOR.test(inner) || SITE.test(inner)) continue;
    return inner.slice(0, 100);
  }
  return undefined;
}
