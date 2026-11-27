import { afterAll, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers.js';

const t = createTestApp();
afterAll(() => t.close());

describe('environment smoke test', () => {
  it('connects Fastify to Postgres via /health', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });
});
