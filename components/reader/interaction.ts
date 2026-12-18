"use client";

import type { TapZone } from "@/components/reader/types";

const NEXT_KEYS = new Set(["ArrowRight", "PageDown", " "]);
const PREV_KEYS = new Set(["ArrowLeft", "PageUp"]);

/** Keyboard → tap zone; null when the key is not a page turn. */
export function keyToZone(key: string, vertical = false): TapZone | null {
  if (vertical && key === "ArrowDown") return "right";
  if (vertical && key === "ArrowUp") return "left";
  if (NEXT_KEYS.has(key)) return "right";
  if (PREV_KEYS.has(key)) return "left";
  return null;
}

/** Links and form controls keep their own behaviour instead of turning the page. */
export function isInteractiveTarget(target: EventTarget | null): boolean {
  const el = target as Element | null;
  return Boolean(el?.closest?.("a, button, input, textarea, select, label, [contenteditable]"));
}

/**
 * Distinguishes taps from drags (text selection), long-presses (selection
 * handle) and horizontal swipes, for mouse and touch alike.
 */
export class TapTracker {
  private press: { x: number; y: number; t: number } | null = null;

  start(x: number, y: number): void {
    this.press = { x, y, t: performance.now() };
  }

  cancel(): void {
    this.press = null;
  }

  /** Horizontal swipe that ends at (x, y), or null. */
  swipe(x: number, y: number): TapZone | null {
    const p = this.press;
    if (!p) return null;
    const dx = x - p.x;
    const dy = y - p.y;
    if (Math.abs(dx) > 48 && Math.abs(dx) > 2 * Math.abs(dy) && performance.now() - p.t < 600) {
      this.press = null; // the synthesized click must not turn a second page
      return dx < 0 ? "right" : "left";
    }
    return null;
  }

  /** Zone of a tap that ends at (x, y) within a `width`-wide area, or null. */
  tap(x: number, y: number, width: number): TapZone | null {
    const p = this.press;
    this.press = null;
    if (!p) return null;
    if (performance.now() - p.t > 450 || Math.hypot(x - p.x, y - p.y) > 12) return null;
    const ratio = x / Math.max(1, width);
    return ratio < 0.3 ? "left" : ratio > 0.7 ? "right" : "center";
  }
}
