import bcrypt from "bcryptjs";
import { stdin } from "node:process";
let value = "";
stdin.setEncoding("utf8");
stdin.on("data", chunk => value += chunk);
stdin.on("end", async () => {
  const password = value.trimEnd();
  if (password.length < 12) {
    console.error("Use a password with at least 12 characters.");
    process.exit(1);
  }
  console.log(await bcrypt.hash(password, 12));
});
