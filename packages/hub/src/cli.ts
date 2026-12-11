import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseConfig, type HubConfig } from "./config.js";
import { hashPassword, makeTotpSecret, totpSetupUri, encryptTotpSecret } from "./auth.js";

function prompt(question: string): Promise<string> {
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: process.stdout.isTTY,
  });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

function promptPassword(question: string): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    const isTty = process.stdout.isTTY;
    if (!isTty) {
      // Piped input: fall back to plain readline.
      resolve(prompt(question));
      return;
    }
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let password = "";
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          process.stdout.write("\n");
          stdin.removeListener("data", onData);
          stdin.setRawMode(false);
          stdin.pause();
          resolve(password);
          return;
        }
        if (char === "\u0003") {
          // Ctrl+C
          process.stdout.write("\n");
          stdin.removeListener("data", onData);
          stdin.setRawMode(false);
          stdin.pause();
          resolve("");
          return;
        }
        if (char === "\b" || char === "\u007f") {
          if (password.length > 0) {
            password = password.slice(0, -1);
            process.stdout.write("\b \b");
          }
        } else if (char >= " " && char <= "~") {
          password += char;
          process.stdout.write("*");
        }
      }
    };
    stdin.on("data", onData);
  });
}

export async function createAdmin(email: string): Promise<void> {
  const config = parseConfig(process.env);
  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    connectionTimeoutMillis: 1000,
  });
  try {
    const password = await promptPassword("Password: ");
    if (!password) throw new Error("Password is required");
    const passwordHash = await hashPassword(password);
    const totpSecret = makeTotpSecret();
    const totpSecretEnc = await encryptTotpSecret(totpSecret);
    const operatorId = randomUUID();
    await pool.query(
      `INSERT INTO operators (id, email, password_hash, totp_secret_enc, role)
       VALUES ($1, $2, $3, $4, 'admin')`,
      [operatorId, email, passwordHash, totpSecretEnc]
    );
    console.log(totpSetupUri(email, totpSecret));
  } finally {
    await pool.end();
  }
}

async function main(argv: string[]): Promise<void> {
  const [, , command] = argv;
  if (command === "create-admin") {
    let email = "";
    for (let i = 3; i < argv.length; i += 1) {
      if (argv[i] === "--email") {
        const next = argv[i + 1];
        if (next !== undefined) {
          email = next;
          i += 1;
        }
      }
    }
    if (!email) throw new Error("Usage: node dist/cli.js create-admin --email <email>");
    await createAdmin(email);
    return;
  }
  throw new Error(`Unknown command: ${command ?? "none"}. Usage: node dist/cli.js create-admin --email <email>`);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main(process.argv).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}

export type { HubConfig };
