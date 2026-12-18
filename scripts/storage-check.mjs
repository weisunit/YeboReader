import { test } from "node:test";
import assert from "node:assert/strict";
import { parseProfile, seal, unseal, publicAddresses } from "../lib/server/storage-profile.ts";

const profile = {
  id: crypto.randomUUID(),
  name: "Personal",
  endpoint: "https://s3.example.org",
  bucket: "my-reader",
  region: "auto",
  pathStyle: true,
};
const keys = { accessKeyId: "fixture-id", secretAccessKey: "fixture-secret" };
const secret = crypto.randomUUID();

test("storage form only accepts HTTPS service origins and strips unrecognized fields", () => {
  const parsed = parseProfile({ ...profile, ...keys, endpoint: profile.endpoint + "/" });
  assert.equal(parsed.endpoint, profile.endpoint);
  assert.equal(parsed.secretAccessKey, undefined);
  for (const endpoint of [
    "http://s3.example.org",
    "https://127.0.0.1",
    "https://user@s3.example.org",
    "https://s3.example.org/path",
    "https://s3.example.org/?debug=true",
  ]) {
    assert.throws(() => parseProfile({ ...profile, endpoint }));
  }
});

test("non-public addresses are rejected at lookup", async () => {
  for (const ip of ["::1", "127.0.0.1", "10.1.2.3", "::ffff:192.168.1.2", "169.254.1.2"]) {
    await assert.rejects(publicAddresses(ip));
  }
});

test("encrypted credentials cannot be reused with another endpoint or bucket", () => {
  const credentials = seal(profile, keys, secret);
  const saved = { ...profile, credentials };
  assert.notEqual(credentials, seal(profile, keys, secret));
  assert.deepEqual(unseal(saved, secret), keys);
  assert.throws(() => unseal(saved, crypto.randomUUID()));
  for (const change of [
    { id: crypto.randomUUID() },
    { endpoint: "https://example.org" },
    { bucket: "other" },
    { region: "other" },
    { pathStyle: false },
  ]) {
    assert.throws(() => unseal({ ...saved, ...change }, secret));
  }
});
