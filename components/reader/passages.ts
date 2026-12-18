import type { Passage } from "@/drizzle/schema";

// Offsets refer to the concatenated text nodes of one chapter, page or TXT block.
export function passageRange(root: Element, passage: Passage) {
  const text = root.textContent ?? "";
  let start = passage.start;
  if (!text.startsWith(passage.quote, start)) {
    start = text.indexOf(passage.quote);
    if (start < 0 || text.indexOf(passage.quote, start + 1) >= 0) return null;
  }
  const doc = root.ownerDocument;
  const nodes = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  let pos = 0;
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    const end = pos + (node.nodeValue?.length ?? 0);
    if (pos <= start && start < end) range.setStart(node, start - pos);
    if (end >= start + passage.quote.length) {
      range.setEnd(node, start + passage.quote.length - pos);
      return range;
    }
    pos = end;
  }
  return null;
}

export function selectionAt(doc: Document): Passage | null {
  const selection = doc.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const el =
    range.startContainer.nodeType === 1
      ? (range.startContainer as Element)
      : range.startContainer.parentElement;
  const root = el?.closest<HTMLElement>("[data-unit]");
  if (!root || !root.contains(range.endContainer)) return null;
  const before = doc.createRange();
  before.selectNodeContents(root);
  before.setEnd(range.startContainer, range.startOffset);
  const quote = range.toString();
  if (!quote.trim()) return null;
  return { unit: Number(root.dataset.unit), start: before.toString().length, quote };
}

export async function centerPassage(root: HTMLElement, p: Passage) {
  for (let i = 0; i < 60; i++) {
    if (!root.isConnected) return;
    const unit = root.querySelector(`[data-unit="${p.unit}"]`);
    const range = unit && passageRange(unit, p);
    if (range) {
      await new Promise(requestAnimationFrame);
      const rect = range.getBoundingClientRect(),
        box = root.getBoundingClientRect();
      root.scrollBy({
        top: Math.max(0, rect.top - box.top - box.height / 3),
        left: rect.left - box.left - box.width / 3,
      });
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error("无法定位选中文字");
}

export function matches(text: string, query: string, unit: number, limit = 2000) {
  const hits: (Passage & { excerpt: string })[] = [];
  let count = 0;
  if (!query) return { hits, count };
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  for (const match of text.matchAll(pattern)) {
    if (++count > limit) continue;
    const start = match.index;
    hits.push({
      unit,
      start,
      quote: match[0],
      excerpt: text.slice(Math.max(0, start - 28), start + query.length + 40),
    });
  }
  return { hits, count };
}
