import { webcrypto } from "node:crypto";
const password = process.argv[2];
if (!password || password.length < 12) {
  console.error("Usage: node scripts/hash-password.mjs 'a-long-password-at-least-12-chars'");
  process.exit(1);
}
const enc = new TextEncoder();
const salt = webcrypto.getRandomValues(new Uint8Array(16));
const key = await webcrypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
const bits = await webcrypto.subtle.deriveBits({name:"PBKDF2",salt,iterations:310000,hash:"SHA-256"},key,256);
const b64url = bytes => Buffer.from(bytes).toString("base64url");
console.log(b64url(salt)+":"+b64url(bits));
