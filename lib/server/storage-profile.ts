import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { lookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";

export interface Profile {
  name: string;
  endpoint: string;
  bucket: string;
  region: string;
  pathStyle: boolean;
}
export type Keys = { accessKeyId: string; secretAccessKey: string };

export function parseProfile(input: Profile): Profile {
  const { name, bucket, region, pathStyle } = input;
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 60 ||
    typeof region !== "string" ||
    !/^[a-z0-9-]{1,64}$/.test(region) ||
    typeof bucket !== "string" ||
    !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) ||
    bucket.includes("..") ||
    isIP(bucket) ||
    typeof pathStyle !== "boolean" ||
    typeof input.endpoint !== "string" ||
    input.endpoint.length > 300
  )
    throw Error("invalid profile");
  const url = new URL(input.endpoint);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    !url.hostname.includes(".") ||
    isIP(url.hostname) ||
    !/^[a-z0-9.-]+$/.test(url.hostname) ||
    url.hostname.endsWith(".local") ||
    url.hostname.endsWith(".localhost")
  )
    throw Error("invalid endpoint");
  return { name: name.trim(), bucket, region, pathStyle, endpoint: url.origin };
}

// Check the addresses at connection time as well as when registering a profile.
export async function publicAddresses(host: string) {
  const addresses = await lookup(host, { all: true });
  if (!addresses.length || addresses.some(({ address }) => ipaddr.process(address).range() !== "unicast"))
    throw Error("Non-public endpoint");
  return addresses;
}

type Binding = Profile & { id: string };
function binding(p: Binding) {
  return Buffer.from(JSON.stringify([p.id, p.endpoint, p.bucket, p.region, p.pathStyle]));
}
function derive(secret: string, id: string) {
  return hkdfSync("sha256", secret, id, "readers:s3:v1", 32);
}
export function seal(p: Binding, keys: Keys, secret: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", derive(secret, p.id), nonce);
  cipher.setAAD(binding(p));
  const data = Buffer.concat([cipher.update(JSON.stringify(keys)), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString("base64");
}
export function unseal(p: Binding & { credentials: string }, secret: string): Keys {
  const data = Buffer.from(p.credentials, "base64");
  const cipher = createDecipheriv("aes-256-gcm", derive(secret, p.id), data.subarray(0, 12));
  cipher.setAuthTag(data.subarray(12, 28));
  cipher.setAAD(binding(p));
  return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString());
}
