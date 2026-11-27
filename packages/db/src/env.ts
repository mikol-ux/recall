import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Loads the repo-root .env file (if present) using Node's built-in loader. */
export function loadEnv(): void {
  const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
  if (existsSync(envPath)) process.loadEnvFile(envPath);
  process.env.DATABASE_URL ??= 'postgres://recall:recall@localhost:5432/recall';
}
