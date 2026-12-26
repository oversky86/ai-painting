import fs from 'node:fs';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

// Run the application modules unchanged. Only external services, request identity,
// time and the Prisma transport are replaced. No installed app dependencies needed.
export async function previewApi(t, {
  settings = null, savedEmail = '', failFirst = false, styleOverrides = {}, privateImages = new Map()
} = {}) {
  let now = Date.parse('2026-12-31T23:59:59Z');
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE "GenerationUsage" (
      "key" TEXT, "date" TEXT, "count" INTEGER, "shop" TEXT, "updatedAt" TEXT,
      PRIMARY KEY ("key", "date")
    )`);
  db.function('NOW', () => new Clock().toISOString());
  db.function('GREATEST', (a, b) => Math.max(a, b));
  // Execute the real ON CONFLICT ... WHERE ... RETURNING SQL in SQLite. This
  // checks atomic reservation logic, not PostgreSQL locking under real load.
  const sql = (parts, ...values) => ({
    statement: db.prepare(parts.join('?')),
    args: values.map(value => value instanceof Date ? value.toISOString() : value)
  });
  const session = async () => ({ email: savedEmail });
  const prisma = {
    flowSession: { findUnique: session, findFirst: session },
    shopRateLimit: { findUnique: async () => settings },
    $queryRaw: async ({ statement, args }) => statement.all(...args),
    $executeRaw: async ({ statement, args }) => statement.run(...args)
  };
  const jobs = [];
  const errors = [];
  const context = vm.createContext({ Date: Clock, Response, console: { error: (...args) => errors.push(args) } });
  const mocks = {
    '@prisma/client': { Prisma: { sql } },
    '../db.server': { default: prisma },
    './app-proxy-verify': {
      getShopFromProxy: req => req.headers.get('shop'),
      getCustomerIdFromProxy: req => req.headers.get('customer'),
      verifyAppProxySignature: () => true
    },
    '../utils/cors.server': { withCors: response => response, handleCorsPreflight: () => null },
    '../utils/supabase.server': { privateStoragePathFromUrl: url => privateImages.get(url), createPrivateImageUrl: () => '' },
    '../utils/style-prompts.server': { loadStylePromptOverrides: async () => styleOverrides },
    '../utils/job-store.server': { createJob: async job => {
      if (failFirst) { failFirst = false; throw Error('Job unavailable'); }
      jobs.push(job);
    } },
    nanoid: { nanoid: () => 'job-' + jobs.length }
  };
  mocks['../utils/app-proxy-verify'] = mocks['./app-proxy-verify'];
  function source(path) {
    return new vm.SourceTextModule(stripTypeScriptTypes(fs.readFileSync(path, 'utf8')), { identifier: path, context });
  }
  const quota = source('app/utils/rate-limit.ts');
  const prompts = source('app/utils/prompts.server.ts');
  const styleKeys = source('app/utils/style-keys.ts');
  const route = source('app/routes/api.generate-preview.tsx');
  await route.link(name => {
    if (name === '../utils/rate-limit') return quota;
    if (name === '../utils/prompts.server') return prompts;
    if (name === './style-keys') return styleKeys;
    const values = mocks[name];
    if (!values) throw Error('Unexpected preview dependency: ' + name);
    return new vm.SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value);
    }, { context });
  });
  await route.evaluate();
  function request(body, headers = {}) {
    return new Request('https://preview.example.test/', { method: 'POST', headers: { shop: 'test', ...headers },
      body: JSON.stringify({ visitor_key: 'guest:one', photo_url: 'source.jpg', style: 'oil', ...body }) });
  }
  const generate = (body, headers) => route.namespace.action({ request: request(body, headers) });
  return { generate, jobs, errors, quota: quota.namespace, request, midnight() { now += 1000; } };
}
