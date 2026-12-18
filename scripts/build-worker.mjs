import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

// Include lazy reader engines, even if this device has never opened the format.
const chunks = readdirSync(join(process.argv[2], "static"), { recursive: true })
  .map((name) => name.replaceAll("\\", "/"))
  .filter((name) => /^(?:immutable\/)?chunks\/.*\.(css|js|wasm)$/.test(name))
  .map((name) => "/_next/static/" + name);
if (!chunks.length) throw new Error("No client chunks found for offline reading");
const files = [
  "/offline",
  "/manifest.webmanifest",
  "/readers-192.png",
  "/readers-512.png",
  "/pdfjs/pdf.worker.min.mjs",
  ...chunks,
];
const worker = readFileSync("scripts/worker.js", "utf8");
const build = randomUUID();
writeFileSync(
  "public/sw.js",
  `const VERSION = "readers-shell-${build}";\nconst FILES = ${JSON.stringify(files)};\n` + worker,
);
