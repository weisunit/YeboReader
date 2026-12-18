// Copies the pdf.js worker from node_modules into public/ so the deployed
// app always serves a worker matching the installed pdfjs-dist version.
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const src = require.resolve("pdfjs-dist/build/pdf.worker.min.mjs");
const destDir = path.join(process.cwd(), "public", "pdfjs");
mkdirSync(destDir, { recursive: true });
copyFileSync(src, path.join(destDir, "pdf.worker.min.mjs"));
console.log("pdf worker copied to public/pdfjs/");
