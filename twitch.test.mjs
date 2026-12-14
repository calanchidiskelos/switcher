import test from 'node:test';
import assert from 'node:assert/strict';
import { createTwitch } from './twitch.mjs';

const row = user_login => ({ type: 'live', user_login });
const rows = (...data) => Response.json({ data });
const login = { clientId: 'offline-client', clientSecret: 'fake+test&value' };

// This local mock handles every request.
function fixture(helix, oauth = {}) {
  const calls = [];
  let tokens = 0;
  const api = createTwitch({
    ...login,
    fetchImpl: async (target, options) => {
      const url = new URL(target);
      calls.push({ url, options });
      if (url.pathname === '/oauth2/token') {
        tokens++;
        return oauth.issue?.() ?? Response.json({ access_token: `test${tokens}`, expires_in: 7200 });
      }
      if (url.pathname === '/oauth2/validate') {
        return oauth.check?.() ?? Response.json({ client_id: login.clientId });
      }
      return helix(url, options);
    },
  });
  return { ...api, calls, paths: () => calls.map(({ url }) => url.pathname) };
}

test('live filters duplicates and preserves priority even for three-character names', async () => {
  const api = fixture(() => rows(row('later'), row('nope'), row('ABC'), row('abc'),
    { type: 'offline', user_login: 'gone' }));
  assert.deepEqual(await api.live([' abc ', 'Gone', 'Later', 'AbC']), ['abc', 'later']);
  const [issue, check, streams] = api.calls;
  assert.equal(issue.url.href, 'https://id.twitch.tv/oauth2/token');
  assert.equal(issue.options.method, 'POST');
  assert.equal(issue.options.body.get('client_secret'), login.clientSecret);
  assert.equal(issue.options.body.get('grant_type'), 'client_credentials');
  assert.equal(check.options.headers.Authorization, 'OAuth test1');
  assert.equal(streams.url.origin, 'https://api.twitch.tv');
  assert.deepEqual(streams.url.searchParams.getAll('user_login'), ['abc', 'gone', 'later']);
  assert.equal(streams.options.headers.Authorization, 'Bearer test1');
  assert.equal(streams.options.headers['Client-Id'], login.clientId);
  for (const { options } of api.calls) {
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.redirect, 'error');
  }
});

test('more than 100 names use separate requests and share a token across concurrent calls', async () => {
  const api = fixture(url => rows(...url.searchParams.getAll('user_login').map(row)));
  const names = Array.from({ length: 106 }, (_, i) => `player_${i}`);
  assert.deepEqual(await Promise.all([api.live(names), api.live(['foo'])]), [names, ['foo']]);
  assert.deepEqual(api.paths(), ['/oauth2/token', '/oauth2/validate', ...Array(3).fill('/helix/streams')]);
  const sizes = api.calls.slice(2).map(c => c.url.searchParams.getAll('user_login').length);
  assert.deepEqual(sizes.sort((a, b) => a - b), [1, 6, 100]);
});

test('discover matches the exact name, removes duplicates and rejects invalid logins', async () => {
  const api = fixture(url => url.pathname === '/helix/games'
    ? rows({ name: 'A & B', id: '42' })
    : rows(row('MonDay'), row('MONDAY'), row('foo/bar'), row('ab'), row(null)));
  assert.deepEqual(await api.discover('A & B'), ['monday']);
  assert.equal(api.calls[2].url.searchParams.get('name'), 'A & B');
  assert.equal(api.calls[3].url.searchParams.get('game_id'), '42');
  assert.deepEqual(await api.discover(''), ['monday']);
  assert.equal(api.calls[4].url.searchParams.has('game_id'), false);
  assert.equal(api.calls[4].url.searchParams.get('first'), '100');
  await api.discover('A & B');
  assert.equal(api.calls[5].url.searchParams.get('game_id'), '42');
});

test('unknown categories never trigger an unfiltered search', async () => {
  const api = fixture(() => rows());
  assert.deepEqual(await api.discover('unknown category'), []);
  assert.deepEqual(api.paths(), ['/oauth2/token', '/oauth2/validate', '/helix/games']);
});

test('empty and invalid lists make no requests', async () => {
  const api = fixture(() => rows());
  assert.deepEqual(await api.live([]), []);
  for (const name of ['', 'ab', 'x'.repeat(26), 'aa?bb', 'Drops', 'inventory', 123, null]) {
    await assert.rejects(api.live(['foo', name]), /channel name/);
  }
  assert.equal(api.calls.length, 0);
});

test('respects Ratelimit-Reset after a 429', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let first = true;
  const api = fixture(() => {
    if (!first) return rows(row('abc'));
    first = false;
    return new Response('limit', { status: 429, headers: { 'Ratelimit-Reset': Math.ceil(now / 1000) + 90 } });
  });
  await assert.rejects(api.live(['abc']), { status: 429 });
  now += 80_000;
  await assert.rejects(api.live(['abc']), { status: 429 });
  assert.equal(api.calls.length, 3);
  now += 11_000;
  assert.deepEqual(await api.live(['abc']), ['abc']);
});

test('renews the token after the first 401 and limits retries', async () => {
  const denied = () => new Response('sensitive', { status: 401 });
  const api = fixture((url, options) => options.headers.Authorization === 'Bearer test1' ? denied() : rows(row('abc')));
  assert.deepEqual(await api.live(['abc']), ['abc']);
  assert.equal(api.calls.length, 6);
  const broken = fixture(denied);
  await assert.rejects(broken.discover(''), { message: 'Twitch HTTP 401', status: 401 });
  assert.equal(broken.calls.length, 6);
});

test('checks the token periodically and replaces it on expiry', async t => {
  const api = fixture(() => rows());
  const start = Date.now();
  let now = start;
  t.mock.method(Date, 'now', () => now);
  await api.discover();
  now += 56 * 60_000;
  await api.discover();
  now = start + 7200_000;
  await api.discover();
  assert.deepEqual(api.paths(), [
    '/oauth2/token', '/oauth2/validate', '/helix/streams',
    '/oauth2/validate', '/helix/streams',
    '/oauth2/token', '/oauth2/validate', '/helix/streams',
  ]);
});

test('authentication, network and format errors remain distinct from empty lists', async () => {
  const badAuth = fixture(() => rows(), { issue: () => Response.json({}) });
  await assert.rejects(badAuth.live(['abc']), /Twitch token/);
  const wrongApp = fixture(() => rows(), { check: () => Response.json({ client_id: 'other' }) });
  await assert.rejects(wrongApp.discover(), /Client ID/);
  for (const fail of [
    () => new Response(login.clientSecret, { status: 429 }),
    () => new Response(login.clientSecret),
    () => Response.json({ error: login.clientSecret }),
    () => { throw new Error(login.clientSecret); },
  ]) {
    const api = fixture(fail);
    await assert.rejects(api.live(['foo']), err => !String(err).includes(login.clientSecret));
  }
});
