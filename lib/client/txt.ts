"use client";

import type { Chapter } from "@/drizzle/schema";

/**
 * TXT encoding detection + chapter splitting, all in the browser (docs D15).
 * Chapter offsets are BYTE offsets in the stored file so M3 can Range-fetch
 * per chapter; conversion runs through forward byte scanners (O(n), no decode).
 */

export type TxtEncoding = "utf-8" | "utf-16le" | "utf-16be" | "gb18030";

export function detectEncoding(buf: Uint8Array): TxtEncoding {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return "utf-8";
  if (buf[0] === 0xff && buf[1] === 0xfe) return "utf-16le";
  if (buf[0] === 0xfe && buf[1] === 0xff) return "utf-16be";

  // UTF-16 without BOM: plenty of zero bytes in ASCII-heavy CJK text
  const sample = buf.subarray(0, Math.min(buf.length, 8192));
  let zeroEven = 0;
  let zeroOdd = 0;
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) {
      if (i % 2 === 0) zeroEven++;
      else zeroOdd++;
    }
  }
  const n = sample.length / 2;
  if (n > 0 && zeroOdd / n > 0.25) return "utf-16le";
  if (n > 0 && zeroEven / n > 0.25) return "utf-16be";

  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return "utf-8";
  } catch {
    return "gb18030"; // superset of GB2312/GBK — the common case for Chinese novels
  }
}

export function decodeText(buf: Uint8Array, enc: TxtEncoding): string {
  return new TextDecoder(enc).decode(buf);
}

/** Number of leading BOM bytes for the encoding (gb18030 has none). */
function bomLen(buf: Uint8Array, enc: TxtEncoding): number {
  if (enc === "utf-8" && buf[0] === 0xef) return 3;
  if (enc === "utf-16le" && buf[0] === 0xff) return 2;
  if (enc === "utf-16be" && buf[0] === 0xfe) return 2;
  return 0;
}

interface WalkStep {
  /** byte length of the character starting at position i */
  len: number;
  /** UTF-16 code units the character decodes to (1, or 2 for astral) */
  units: number;
}

function stepAt(buf: Uint8Array, i: number, enc: TxtEncoding): WalkStep {
  const b = buf[i];
  if (enc === "utf-8") {
    if (b < 0x80) return { len: 1, units: 1 };
    if (b >= 0xf0) return { len: 4, units: 2 }; // astral plane → surrogate pair
    if (b >= 0xe0) return { len: 3, units: 1 };
    if (b >= 0xc0) return { len: 2, units: 1 };
    return { len: 1, units: 1 }; // stray continuation byte
  }
  if (enc === "gb18030") {
    if (b < 0x80) return { len: 1, units: 1 };
    const b2 = buf[i + 1];
    if (b2 >= 0x30 && b2 <= 0x39) return { len: 4, units: 2 }; // 4-byte sequence
    return { len: 2, units: 1 };
  }
  // utf-16: surrogate pair = 2 units, 4 bytes
  if (b >= 0xd8 && b <= 0xdb) return { len: 4, units: 2 };
  return { len: 2, units: 1 };
}

/**
 * Maps sorted BYTE offsets to character (UTF-16 code unit) offsets.
 * `targets` must be sorted ascending and lie on character boundaries.
 */
export function bytesToCharOffsets(
  buf: Uint8Array,
  enc: TxtEncoding,
  targets: number[],
): number[] {
  const base = bomLen(buf, enc);
  const out: number[] = [];
  let ti = 0;
  let units = 0;
  let i = base;
  while (i < buf.length && ti < targets.length) {
    while (ti < targets.length && targets[ti] < i) {
      out.push(units); // target fell mid-character; clamp
      ti++;
    }
    if (ti >= targets.length) break;
    if (targets[ti] === i) {
      out.push(units);
      ti++;
    }
    const step = stepAt(buf, i, enc);
    i += step.len;
    units += step.units;
  }
  while (ti < targets.length) out.push(units);
  return out;
}

/**
 * Maps sorted CHARACTER offsets to BYTE offsets in the stored bytes.
 */
export function charToByteOffsets(
  text: string,
  buf: Uint8Array,
  enc: TxtEncoding,
  targets: number[],
): number[] {
  const base = bomLen(buf, enc);
  if (enc === "utf-16le" || enc === "utf-16be") {
    return targets.map((c) => base + c * 2);
  }
  if (enc === "utf-8") {
    // incremental UTF-8 encoding between targets: O(n) total
    const encoder = new TextEncoder();
    const out: number[] = [];
    let bytes = base;
    let prev = 0;
    for (const t of targets) {
      if (t > prev) {
        bytes += encoder.encode(text.slice(prev, t)).length;
        prev = t;
      }
      out.push(bytes);
    }
    return out;
  }
  // gb18030: forward byte-walk counting code units
  const out: number[] = [];
  let ti = 0;
  let units = 0;
  let i = base;
  while (i < buf.length && ti < targets.length) {
    if (units >= targets[ti]) {
      out.push(i);
      ti++;
      continue;
    }
    const step = stepAt(buf, i, enc);
    i += step.len;
    units += step.units;
  }
  while (ti < targets.length) out.push(buf.length);
  return out;
}

// Numbered headings ("第X章 …") may carry a longer title; standalone keywords
// (楔子/序章/…) only count when the rest of the line is tiny — otherwise body
// sentences starting with e.g. "尾声一般…" would be misread as headings.
const CHAPTER_RE_SOURCE =
  "^[ \\t\\u3000]*(?:(?:第[0-9〇零一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟]{1,12}[章节卷回部集][^\\n]{0,80})|(?:楔子|序章|序言|引子|尾声|后记|番外)(?:[ \\t\\u3000：:][^\\n]{0,12})?)$";

/** Chapter start character offsets from the decoded text. */
export function findChapterCharStarts(text: string): { title: string; char: number }[] {
  // fresh regex per call: a module-level /g regex would leak lastIndex
  const re = new RegExp(CHAPTER_RE_SOURCE, "gm");
  const found: { title: string; char: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    found.push({ title: m[0].trim().slice(0, 100), char: m.index });
    if (found.length >= 20000) break; // pathological files
  }
  return found;
}

/**
 * Full chapter index with byte offsets for the stored file.
 * Returns [] when fewer than 2 chapter headings were found.
 */
export function buildChapters(text: string, buf: Uint8Array, enc: TxtEncoding): Chapter[] {
  const starts = findChapterCharStarts(text);
  if (starts.length < 2) return [];
  const byteOffsets = charToByteOffsets(
    text,
    buf,
    enc,
    starts.map((s) => s.char),
  );
  const chapters: Chapter[] = [];
  for (let i = 0; i < starts.length; i++) {
    const start = byteOffsets[i];
    const end = i + 1 < starts.length ? byteOffsets[i + 1] : buf.length;
    if (end > start) chapters.push({ title: starts[i].title, start, end });
  }
  return chapters;
}

/** Converts stored byte-offset chapters to char spans for rendering. */
export function chaptersToCharSpans(
  chapters: Chapter[],
  buf: Uint8Array,
  enc: TxtEncoding,
): { title: string; charStart: number; charEnd: number }[] {
  const spans = bytesToCharOffsets(
    buf,
    enc,
    chapters.map((c) => c.start),
  );
  const totalUnits = textUnitCount(buf, enc);
  return chapters.map((c, i) => ({
    title: c.title,
    charStart: spans[i],
    charEnd: i + 1 < chapters.length ? spans[i + 1] : totalUnits,
  }));
}

function textUnitCount(buf: Uint8Array, enc: TxtEncoding): number {
  const base = bomLen(buf, enc);
  if (enc === "utf-16le" || enc === "utf-16be") return (buf.length - base) / 2;
  let units = 0;
  for (let i = base; i < buf.length; ) {
    const step = stepAt(buf, i, enc);
    i += step.len;
    units += step.units;
  }
  return units;
}
