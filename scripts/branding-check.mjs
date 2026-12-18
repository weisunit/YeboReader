import assert from "node:assert/strict";
import { test } from "node:test";
import { APP_NAME, BRAND } from "../lib/brand.ts";
import { cleanTitle, authorFromFilename } from "../lib/client/filename.ts";

test("the public package and app share the same brand", async () => {
  const { default: pkg } = await import("../package.json", { with: { type: "json" } });
  assert.equal(pkg.name, BRAND.toLowerCase());
  assert.equal(APP_NAME, "YeboReader · 页泊");
});

test("filename parsing removes domain tags without losing the author", () => {
  const name = "海边手记 (林舟) (books.example.org).epub";
  assert.equal(cleanTitle(name), "海边手记");
  assert.equal(authorFromFilename(name), "林舟");
  assert.equal(authorFromFilename("Notes [example.org].txt"), undefined);
  assert.equal(cleanTitle("My_Trip [Jane Austen].pdf"), "My Trip");
});
