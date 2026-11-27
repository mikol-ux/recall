import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export { createDb } from '@recall/db';

/** Loads the repo-root .env (if present). Real env vars always win. */
export function loadEnvForApi(): void {
  const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
  if (existsSync(envPath)) process.loadEnvFile(envPath);
}
