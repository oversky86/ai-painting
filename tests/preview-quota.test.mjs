import test from 'node:test';
import assert from 'node:assert/strict';
import { previewApi } from './helpers/preview-api.mjs';

const email = 'saved@example.test';
const verified = { contact_email: email };

test('first preview accepts a blank prompt; second requires a valid email and keeps the first usage', async t => {
  const api = await previewApi(t, { styleOverrides: { realism: 'Use soft brushstrokes.' } });
  const first = await api.generate({ style: 'realism', keywords: '' });
  assert.equal(first.status, 200);
  assert.equal(api.jobs[0].prompt, 'Use soft brushstrokes.');
  const blocked = await api.generate({ contact_email: 'invalid' });
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).code, 'EMAIL_REQUIRED_FOR_MORE_PREVIEWS');
  assert.equal(api.jobs.length, 1);
  const unlocked = await api.generate(verified);
  assert.equal(unlocked.status, 200);
  assert.equal((await unlocked.json()).remaining, 4);
});

test('first previews append the selected style to buyer instructions with one period', async t => {
  const api = await previewApi(t, { styleOverrides: { classic: 'Use warm lighting.' } });
  for (const keywords of ['Lighten the sky', 'Lighten the sky. ']) {
    const response = await api.generate({ ...verified, style: 'classic', keywords });
    assert.equal(response.status, 200);
    assert.equal(api.jobs.at(-1).prompt, 'Lighten the sky. Use warm lighting.');
    assert.equal(api.jobs.at(-1).resultUrl, 'source.jpg');
  }
});

test('a revision uses the prior painting and only the short style instruction', async t => {
  const previous = 'https://store.example.test/previous';
  const api = await previewApi(t, {
    privateImages: new Map([[previous, 'paintings/test/prior.jpg']]),
    styleOverrides: { classic: 'Use warm lighting.' }
  });
  const response = await api.generate({ ...verified, style: 'classic',
    source_preview_url: previous, keywords: 'Lighten the sky' });
  assert.equal(response.status, 200);
  assert.equal(api.jobs[0].resultUrl, previous);
  assert.equal(api.jobs[0].prompt, 'Lighten the sky. Keep the existing oil painting style');
});

test('a prior painting from another shop falls back to the original photo and full style', async t => {
  const previous = 'https://store.example.test/other';
  const api = await previewApi(t, {
    privateImages: new Map([[previous, 'paintings/other/prior.jpg']]),
    styleOverrides: { classic: 'Use warm lighting.' }
  });
  const response = await api.generate({ ...verified, style: 'classic',
    source_preview_url: previous, keywords: 'Lighten the sky' });
  assert.equal(response.status, 200);
  assert.equal(api.jobs[0].resultUrl, 'source.jpg');
  assert.equal(api.jobs[0].prompt, 'Lighten the sky. Use warm lighting.');
});

test('six previews per day, seventh rejected with UTC reset time, new allowance at midnight', async t => {
  const api = await previewApi(t, { savedEmail: email });
  for (let i = 1; i <= 6; i++) {
    const response = await api.generate();
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.limit, 6);
    assert.equal(body.remaining, 6 - i);
  }
  const rejected = await api.generate();
  assert.equal(rejected.status, 429);
  assert.equal((await rejected.json()).code, 'DAILY_PREVIEW_LIMIT_REACHED');
  assert.equal(rejected.headers.get('X-RateLimit-Reset'), '2027-01-01T00:00:00.000Z');
  assert.equal(api.jobs.length, 6);
  api.midnight();
  const next = await api.generate();
  assert.equal(next.status, 200);
  assert.equal((await next.json()).remaining, 5);
});

test('parallel requests for one visitor cannot create more than six jobs in the shared counter', async t => {
  const api = await previewApi(t);
  const responses = await Promise.all(Array.from({ length: 15 }, () => api.generate(verified)));
  assert.equal(responses.filter(r => r.status === 200).length, 6);
  assert.equal(responses.filter(r => r.status === 429).length, 9);
  assert.equal(api.jobs.length, 6);
});

test('unauthenticated tabs share one pre-email allowance even with a normalized visitor key', async t => {
  const api = await previewApi(t);
  const results = await Promise.all(['guest:one', 'one', ' one '].map(visitor_key => api.generate({ visitor_key })));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 403, 403]);
  assert.equal(api.jobs.length, 1);
});

test('saved shop limits for guests and logged-in customers override the default independently', async t => {
  const api = await previewApi(t, { settings: { dailyLimitLoggedIn: 3, dailyLimitAnonymous: 2 } });
  assert.equal((await (await api.generate(verified)).json()).remaining, 1);
  const customer = { customer: '123' };
  assert.equal((await (await api.generate({}, customer)).json()).remaining, 2);
  assert.equal((await (await api.generate({ visitor_key: 'guest:another' }, customer)).json()).remaining, 1);
});

test('quota is isolated by shop, visitor and fallback IP address', async t => {
  const api = await previewApi(t);
  assert.equal((await api.generate()).status, 200);
  assert.equal((await api.generate({}, { shop: 'second' })).status, 200);
  assert.equal((await api.generate({ visitor_key: 'guest:two' })).status, 200);
  const guest = { visitor_key: '' };
  assert.equal((await api.generate(guest, { 'X-Forwarded-For': '192.0.2.1, 192.0.2.2' })).status, 200);
  assert.equal((await api.generate(guest, { 'X-Forwarded-For': '192.0.2.1' })).status, 403);
  assert.equal((await api.generate(guest, { 'X-Forwarded-For': '192.0.2.3' })).status, 200);
});

test('missing photo or style does not use the free preview', async t => {
  const api = await previewApi(t);
  assert.equal((await api.generate({ photo_url: '' })).status, 400);
  assert.equal((await api.generate({ style: '' })).status, 400);
  assert.equal((await api.generate()).status, 200);
  assert.equal(api.jobs.length, 1);
});

test('job creation failure releases the reservation and allows one retry', async t => {
  const api = await previewApi(t, { failFirst: true });
  assert.equal((await api.generate()).status, 503);
  assert.equal(api.errors[0][1].message, 'Job unavailable');
  assert.equal((await api.generate()).status, 200);
  assert.equal((await api.generate()).status, 403);
  assert.equal(api.jobs.length, 1);
});

test('late release of yesterday’s reservation cannot restore today’s allowance', async t => {
  const api = await previewApi(t);
  const yesterday = await api.quota.checkDailyLimit(api.request(), 'guest:one');
  api.midnight();
  assert.equal((await api.generate()).status, 200);
  await api.quota.releaseDailyLimit(yesterday);
  assert.equal((await api.generate()).status, 403);
});

test('invalid daily settings fall back to six and large values respect the cap', async t => {
  const { quota } = await previewApi(t);
  for (const value of [undefined, 'bad', -1, 0]) assert.equal(quota.normalizeDailyPreviewLimit(value), 6);
  assert.equal(quota.normalizeDailyPreviewLimit('8'), 8);
  assert.equal(quota.normalizeDailyPreviewLimit(2_000_000), 1_000_000);
});
