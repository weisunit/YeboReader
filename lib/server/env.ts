import { randomBytes } from "node:crypto";

/**
 * Environment access, validated lazily at request time so that `next build`
 * never needs real credentials.
 */

export interface DbConfig {
  url: string;
  /** 'neon' → serverless HTTP driver; 'postgres' → postgres-js (Docker/local) */
  driver: "neon" | "postgres";
}

export function getDbConfig(): DbConfig {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("Missing DATABASE_URL");
  }
  const explicit = process.env.DB_DRIVER?.trim().toLowerCase();
  let driver: DbConfig["driver"];
  if (explicit === "neon" || explicit === "postgres") {
    driver = explicit;
  } else {
    // Auto-detect: Neon hosts end with .neon.tech
    driver = /(?:^|\.)neon\.tech(?::\d+)?$/i.test(new URL(url).hostname)
      ? "neon"
      : "postgres";
  }
  return { url, driver };
}

/** Direct (unpooled) connection for schema migrations; falls back to DATABASE_URL. */
export function getMigrateDbUrl(): string {
  return process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL || "";
}

export interface AuthConfig {
  passwordHash: string;
  secret: string;
}

export function getAuthConfig(): AuthConfig {
  const passwordHash = process.env.AUTH_PASSWORD_HASH;
  const secret = process.env.AUTH_SECRET;
  if (!passwordHash || !secret) {
    throw new Error(
      "Missing AUTH_PASSWORD_HASH or AUTH_SECRET (generate the hash with: pnpm hash-password)",
    );
  }
  if (secret.length < 32) {
    throw new Error("AUTH_SECRET must be at least 32 characters");
  }
  return { passwordHash, secret };
}

export interface StorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/** Tolerate endpoints written without the scheme (e.g. "s3.us-west-004.backblazeb2.com"). */
function normalizeEndpoint(raw: string): string {
  return /^https?:\/\//.test(raw) ? raw.replace(/\/+$/, "") : `https://${raw.replace(/\/+$/, "")}`;
}

export function getStorageConfig(): StorageConfig {
  const { S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY } =
    process.env;
  if (!S3_ENDPOINT || !S3_REGION || !S3_BUCKET || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY) {
    throw new Error(
      "Missing S3 storage config (S3_ENDPOINT / S3_REGION / S3_BUCKET / S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY)",
    );
  }
  return {
    endpoint: normalizeEndpoint(S3_ENDPOINT),
    region: S3_REGION,
    bucket: S3_BUCKET,
    accessKeyId: S3_ACCESS_KEY_ID,
    secretAccessKey: S3_SECRET_ACCESS_KEY,
  };
}

export const PRESIGN_GET_TTL_S = Number(process.env.S3_PRESIGN_GET_TTL || 3600);
// 1h: cross-border home-bandwidth uplinks can be as slow as ~300KB/s
export const PRESIGN_PUT_TTL_S = Number(process.env.S3_PRESIGN_PUT_TTL || 3600);

/** Generate a random secret for AUTH_SECRET. */
export function generateSecret(): string {
  return randomBytes(48).toString("base64url");
}
