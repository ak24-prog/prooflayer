import { webcrypto } from "node:crypto";
import { stdin, stdout } from "node:process";
const enc = new TextEncoder();
const b64url = bytes => Buffer.from(bytes).toString("base64url");
stdout.write("Enter a password (minimum 12 characters): ");
stdin.setRawMode?.(true);
stdin.resume();
let password = "";
stdin.on("data", async chunk => {
  const text = chunk.toString("utf8");
  if (text === "\u0003") process.exit(130);
  if (text === "\r" || text === "\n") {
    stdin.setRawMode?.(false);
    stdin.pause();
    stdout.write("\n");
    if (password.length < 12) {
      stdout.write("Password must be at least 12 characters.\n");
      process.exit(1);
    }
    const salt = webcrypto.getRandomValues(new Uint8Array(16));
    const key = await webcrypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await webcrypto.subtle.deriveBits({name:"PBKDF2",salt,iterations:310000,hash:"SHA-256"},key,256);
    stdout.write(b64url(salt)+":"+b64url(bits)+"\n");
    process.exit(0);
  }
  if (text === "\u007f" || text === "\b") { password = password.slice(0,-1); return; }
  password += text;
});
