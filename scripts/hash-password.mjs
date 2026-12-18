// Generates AUTH_PASSWORD_HASH from a password argument or interactive prompt.
// Run interactively with pnpm hash-password. Use --docker for a database password too.
import { randomBytes, scryptSync } from "node:crypto";
import readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { Writable } from "node:stream";

const N = 16384, r = 8, p = 1, KEYLEN = 64;

const docker = process.argv[2] === "--docker";
let password = docker ? undefined : process.argv[2];
if (!password) {
  const silent = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const rl = readline.createInterface({ input: stdin, output: silent, terminal: !!stdin.isTTY });
  stdout.write("Password (hidden): ");
  try {
    password = await rl.question("");
  } finally {
    rl.close();
    stdout.write("\n");
  }
}
if (password.length < 8) {
  console.error("Password must be at least 8 characters");
  process.exit(1);
}

const salt = randomBytes(16);
const hash = scryptSync(password, salt, KEYLEN, { N, r, p });
// ":" as the separator: a `$` in an .env value would be eaten by dotenv expansion
console.log(`AUTH_PASSWORD_HASH=scrypt:${N}:${r}:${p}:${salt.toString("base64")}:${hash.toString("base64")}`);
console.log(`AUTH_SECRET=${randomBytes(48).toString("base64url")}`);
if (docker) console.log(`POSTGRES_PASSWORD=${randomBytes(32).toString("hex")}`);
