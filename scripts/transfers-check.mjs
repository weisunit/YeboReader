import assert from "node:assert/strict";
import { test } from "node:test";
import { PART_SIZE, fingerprint, partBytes, remainingParts } from "../lib/transfers.ts";

test("resume skips verified parts and counts the short final part exactly", () => {
  const size = 2 * PART_SIZE + 19;
  assert.deepEqual(remainingParts(size, [2, 1]), [3]);
  assert.deepEqual(remainingParts(size, [3, 1]), [2]);
  assert.equal(partBytes(size, 3), 19);
  assert.equal(partBytes(2 * PART_SIZE, 2), PART_SIZE);
  assert.deepEqual(remainingParts(2 * PART_SIZE, [1, 2]), []);
});

test("same bytes resume across renames but a changed tail cannot reuse an upload", async () => {
  const first = new Uint8Array(PART_SIZE);
  const digest = await fingerprint(new File([first, "a"], "book.txt"));
  assert.equal(await fingerprint(new File([first, "a"], "other.txt")), digest);
  assert.notEqual(await fingerprint(new File([first, "b"], "book.txt")), digest);
});
