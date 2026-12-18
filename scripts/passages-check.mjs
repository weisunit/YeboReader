import { test } from "node:test";
import assert from "node:assert/strict";
import { matches } from "../components/reader/passages.ts";

test("search treats regex syntax literally and preserves original case", () => {
  const result = matches("📝 C++ [a.b] 和 c++", "c++", 4);
  assert.deepEqual(
    result.hits.map((h) => [h.unit, h.start, h.quote]),
    [
      [4, 3, "C++"],
      [4, 15, "c++"],
    ],
  );
  assert.equal(matches("axb a.b", "a.b", 1).count, 1);
});

test("large searches keep counting past the preview limit", () => {
  const { count, hits } = matches("山海".repeat(4000), "山", 1, 3);
  assert.equal(count, 4000);
  assert.equal(hits.length, 3);
  assert.equal(matches("书", "", 1).count, 0);
});

test("Chinese excerpts retain context on both sides", () => {
  const { hits } = matches("前".repeat(40) + "山间" + "后".repeat(60), "山间", 0);
  assert.equal(hits[0].excerpt, "前".repeat(28) + "山间" + "后".repeat(40));
});
