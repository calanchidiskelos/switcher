import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createKick } from './kick.mjs';

const credentials = { clientId: 'offline', clientSecret: 'fake&secret' };
const token = { access_token: 'fake-token', token_type: 'Bearer', expires_in: 3600 };
const channel = (slug, is_live = true) => ({ slug, stream: { is_live } });
const stream = (slug, id = 23) => ({ channel: { slug }, category: { id } });

function fixture(...answers) {
  const calls = [];
  const api = createKick({
    ...credentials,
    async fetchImpl(input, options) {
      calls.push({ url: new URL(input), ...options });
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return answer instanceof Response ? answer : Response.json(answer);
    },
  });
  return { ...api, calls };
}

test('Kick setup only verifies the app and never returns its access token', async () => {
  const api = fixture(token);
  assert.equal(await api.verifyCredentials(), undefined);
  assert.deepEqual(api.calls.map(call => call.url.href), ['https://id.kick.com/oauth/token']);
  await assert.rejects(fixture({}).verifyCredentials(), /Invalid/);
});

test('Kick uses app OAuth, preserves priority and batches 50 names per request', async () => {
  const names = Array.from({ length: 51 }, (_, n) => `stream-${n}`);
  const api = fixture(token, { data: [channel('STREAM-8'), channel('stream-0', false), channel('stream-1')] },
    { data: [channel('stream-50')] });
  assert.deepEqual(await api.live([...names, 'STREAM-8']), ['stream-1', 'stream-8', 'stream-50']);
  const [auth, first, second] = api.calls;
  assert.equal(auth.url.href, 'https://id.kick.com/oauth/token');
  assert.equal(auth.method, 'POST');
  assert.deepEqual(Object.fromEntries(auth.body), {
    grant_type: 'client_credentials', client_id: credentials.clientId, client_secret: credentials.clientSecret,
  });
  assert.equal(first.url.origin + first.url.pathname, 'https://api.kick.com/public/v1/channels');
  assert.deepEqual(first.url.searchParams.getAll('slug'), names.slice(0, 50));
  assert.deepEqual(second.url.searchParams.getAll('slug'), names.slice(50));
  assert.equal(second.headers.Authorization, 'Bearer fake-token');
  assert.equal(api.calls.length, 3);
  for (const call of api.calls) {
    assert.ok(call.signal instanceof AbortSignal);
    assert.equal(call.redirect, 'error');
    assert.equal(call.url.href.includes('secret'), false);
  }
});

test('Kick rejects paths and invalid names before any request', async () => {
  const api = fixture();
  assert.deepEqual(await api.live([]), []);
  for (const name of ['', '../other', 'account', 'API', 'a'.repeat(26), 5, null, 'x&slug=y']) {
    await assert.rejects(api.live(['valid', name]), TypeError);
  }
  await assert.rejects(api.discover('z'.repeat(101)), TypeError);
  assert.equal(api.calls.length, 0);
});

test('Kick filters by exact category, follows cursors and removes duplicates', async () => {
  const api = fixture(token,
    { data: [{ id: 2, name: 'Chess 2' }], pagination: { next_cursor: 'abcd' } },
    { data: [{ id: 23, name: 'CHESS' }] },
    { data: [stream('wrong', 10), stream('login'), stream('../test'), stream('Valid'), stream('valid')] },
    { data: [stream('other')] });
  assert.deepEqual(await api.discover(' Chess '), ['valid']);
  assert.equal(api.calls[1].url.pathname, '/public/v2/categories');
  assert.equal(api.calls[1].url.searchParams.get('name'), 'Chess');
  assert.equal(api.calls[2].url.searchParams.get('cursor'), 'abcd');
  assert.equal(api.calls[3].url.pathname, '/public/v2/livestreams');
  assert.equal(api.calls[3].url.searchParams.get('category_id'), '23');
  assert.deepEqual(await api.discover('chess'), ['other']);
  assert.equal(api.calls.length, 5);
});

test('Kick stops on repeated cursors and never broadens the search for unknown categories', async () => {
  const page = { data: [], pagination: { next_cursor: 'same' } };
  const api = fixture(token, page, page);
  assert.deepEqual(await api.discover('Go'), []);
  assert.equal(api.calls[1].url.searchParams.has('name'), false);
  assert.equal(api.calls.length, 3);
});

test('Kick shares a token across concurrent calls even without a category filter', async () => {
  const api = fixture(token, { data: [] }, { data: [stream('Demo')] });
  assert.deepEqual(await Promise.all([api.live(['abc']), api.discover('')]), [[], ['demo']]);
  assert.equal(api.calls.length, 3);
  assert.equal(api.calls[2].url.searchParams.has('category_id'), false);
});

test('Kick renews the token only once after a 401', async () => {
  const api = fixture(token, new Response(null, { status: 401 }),
    { ...token, access_token: 'new-token' }, new Response(null, { status: 401 }));
  await assert.rejects(api.live(['one']), { status: 401 });
  assert.equal(api.calls.length, 4);
  assert.equal(api.calls.at(-1).headers.Authorization, 'Bearer new-token');
});

test('Kick respects Retry-After and keeps the error body private', async () => {
  const api = fixture(token, new Response('fake&secret', { status: 429, headers: { 'Retry-After': '60' } }));
  await assert.rejects(api.live(['one']), e => e.status === 429 && !e.message.includes('secret'));
  await assert.rejects(api.live(['one']), /rate limit/);
  assert.equal(api.calls.length, 2);
});

test('Kick distinguishes network errors and invalid data from offline channels', async () => {
  for (const failure of [
    new Error('fake&secret'), new DOMException('fake&secret', 'TimeoutError'),
    { data: [channel('other')] }, { data: [{ slug: 'one' }] }, { data: {} }, new Response('fake&secret'),
  ]) {
    const api = fixture(token, failure);
    await assert.rejects(api.live(['one']), e => !e.message.includes('secret'));
  }
  await assert.rejects(fixture({}).live(['one']), /Invalid/);
});
