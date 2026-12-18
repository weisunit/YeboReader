export const PART_SIZE = 8 * 1024 * 1024;

export function partBytes(size: number, part: number) {
  return Math.min(PART_SIZE, size - (part - 1) * PART_SIZE);
}

// Hash bounded slices, then hash the ordered digest list. Avoid holding a whole book in RAM.
export async function fingerprint(file: Blob) {
  const digests = new Uint8Array(Math.ceil(file.size / PART_SIZE) * 32);
  for (let pos = 0; pos < file.size; pos += PART_SIZE) {
    const hash = await crypto.subtle.digest("SHA-256", await file.slice(pos, pos + PART_SIZE).arrayBuffer());
    digests.set(new Uint8Array(hash), (pos / PART_SIZE) * 32);
  }
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", digests)), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
}

export function remainingParts(size: number, done: number[]) {
  const uploaded = new Set(done);
  return Array.from({ length: Math.ceil(size / PART_SIZE) }, (_, i) => i + 1).filter((i) => !uploaded.has(i));
}
