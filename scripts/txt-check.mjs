// Standalone checks for lib/client/txt.ts (pure functions, Node type-stripping).
import {
  detectEncoding,
  decodeText,
  buildChapters,
  chaptersToCharSpans,
} from "../lib/client/txt.ts";

const enc = new TextEncoder();
let failed = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` → got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`}`);
}

// 1. encoding detection
check("utf-8 detect", detectEncoding(enc.encode("你好世界")), "utf-8");
check("utf-16le BOM", detectEncoding(new Uint8Array([0xff, 0xfe, 0x60, 0x4f, 0x7d, 0x59])), "utf-16le");
check("utf-16be BOM", detectEncoding(new Uint8Array([0xfe, 0xff, 0x4f, 0x60, 0x59, 0x7d])), "utf-16be");
const gbkBytes = new Uint8Array([0xc4, 0xe3, 0xba, 0xc3]); // 你好 in GBK
check("gb18030 detect", detectEncoding(gbkBytes), "gb18030");
check("gb18030 decode", decodeText(gbkBytes, "gb18030"), "你好");

// 2. chapters + byte offsets (utf-8)
const novel = "序言内容\n第一章 开始\n正文第一段。\n第二章 继续\n正文第二段。\n第三章 结束\n完";
const buf8 = enc.encode(novel);
const ch8 = buildChapters(decodeText(buf8, "utf-8"), buf8, "utf-8");
check("utf-8 chapter count", ch8.length, 3);
check("utf-8 chapter titles", ch8.map((c) => c.title), ["第一章 开始", "第二章 继续", "第三章 结束"]);
const expectOffsets = [];
{
  const re = /第一章 开始|第二章 继续|第三章 结束/g;
  let m;
  while ((m = re.exec(novel)) !== null) expectOffsets.push(enc.encode(novel.slice(0, m.index)).length);
}
check("utf-8 byte offsets", ch8.map((c) => c.start), expectOffsets);
check("utf-8 last end = file size", ch8[2].end, buf8.length);

// roundtrip: byte spans → char spans must land back on the titles
const spans8 = chaptersToCharSpans(ch8, buf8, "utf-8");
check("utf-8 spans roundtrip", spans8.map((s) => novel.slice(s.charStart, s.charStart + 3)), ["第一章", "第二章", "第三章"]);

// 3. gb18030 layout: hand-built bytes (GBK codes)
// 第一章 开始\n = B5DA D2BB D5C2 20 BF AA CA BC 0A (11 bytes)
// abc\n = 61 62 63 0A (4 bytes) → 第二章 starts at byte 15
const g = new Uint8Array([
  0xb5, 0xda, 0xd2, 0xbb, 0xd5, 0xc2, 0x20, 0xbf, 0xaa, 0xca, 0xbc, 0x0a, // 第一章 开始\n
  0x61, 0x62, 0x63, 0x0a, // abc\n
  0xb5, 0xda, 0xb6, 0xfe, 0xd5, 0xc2, 0x20, 0xbc, 0xcc, 0xd0, 0xf8, 0x0a, // 第二章 继续\n
  0x64, 0x65, 0x66, // def
]);
const gText = decodeText(g, "gb18030");
check("gb18030 text", gText.slice(0, 4), "第一章 ");
const chG = buildChapters(gText, g, "gb18030");
check("gb18030 chapter count", chG.length, 2);
check("gb18030 byte offsets", chG.map((c) => c.start), [0, 16]);
const spansG = chaptersToCharSpans(chG, g, "gb18030");
check("gb18030 spans roundtrip", spansG.map((s) => gText.slice(s.charStart, s.charStart + 3)), ["第一章", "第二章"]);

// 4. no chapters → []
check("no chapters", buildChapters("随便写点没有标题的内容\n再来一段", enc.encode("随便写点没有标题的内容\n再来一段"), "utf-8"), []);

// 5. repeated calls (lastIndex leak regression); single heading → no index by design
const t1 = buildChapters("第一章 a\nx", enc.encode("第一章 a\nx"), "utf-8");
const t2 = buildChapters("第一章 b\ny\n第二章 c\nz", enc.encode("第一章 b\ny\n第二章 c\nz"), "utf-8");
check("repeat call 1", t1.length, 0);
check("repeat call 2", t2.length, 2);

// 6. keyword headings: standalone short lines count, sentences do not
const kw = buildChapters("楔子\n一些话\n尾声\n更多话", enc.encode("楔子\n一些话\n尾声\n更多话"), "utf-8");
check("keyword headings", kw.map((c) => c.title), ["楔子", "尾声"]);
const sentence = buildChapters(
  "尾声一般出现在结尾。\n正文",
  enc.encode("尾声一般出现在结尾。\n正文"),
  "utf-8",
);
check("keyword sentence not a heading", sentence.length, 0);

process.exit(failed ? 1 : 0);
