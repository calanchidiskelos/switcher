import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rmdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDevice, loginDevice } from './device.mjs';

const clientId = 'offlinepublicclientid01';
const json = (data, status = 200) => Response.json(data, { status });
const failed = reason => json({ message: reason }, 400);
const device = {
  device_code: 'test-device', user_code: 'TST3-42', interval: 2, expires_in: 60,
  verification_uri: 'https://www.twitch.tv/activate?device-code=TST3-42',
};
const token = n => json({ access_token: 'test-access-' + n, refresh_token: 'test-refresh-' + n, expires_in: 7200 });

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'streamturn-device-'));
  const sessionFile = join(dir, 'twitch.json');
  t.after(async () => {
    try { await unlink(sessionFile); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    await rmdir(dir);
  });
  let time = 1_800_000_000_000;
  const requests = [], waits = [], codes = [], overrides = {};
  const advance = ms => { time += ms; };
  const options = {
    sessionFile, now: () => time, wait: async ms => { waits.push(ms); advance(ms); },
    onCode: (...pair) => codes.push(pair),
    fetchImpl: async (target, init) => {
      const url = new URL(target);
      requests.push({ url, ...init });
      if (overrides[url.pathname]) return overrides[url.pathname](url, init);
      switch (url.pathname) {
        case '/oauth2/device': return json(device);
        case '/oauth2/token': return token(init.body.get('grant_type') === 'refresh_token' ? 2 : 1);
        case '/oauth2/validate': return json({ client_id: clientId, login: 'testlogin', expires_in: 7200 });
        case '/helix/games': return json({ data: [{ id: '42' }] });
        case '/helix/streams': return json({ data: [{ type: 'live', user_login: 'TestLive' }] });
        default: throw new Error('Unexpected test path.');
      }
    },
  };
  return {
    ...options, advance, dir, requests, waits, codes, overrides,
    login: () => loginDevice(clientId, options),
    api: createDevice(options),
    read: async () => JSON.parse(await readFile(sessionFile, 'utf8')),
    count: path => requests.filter(call => call.url.pathname === path).length,
  };
}

test('device sign-in without a secret handles pending and slow responses and saves privately', async t => {
  const f = await fixture(t);
  const answers = [failed('authorization_pending'), failed('slow_down'), token(1)];
  f.overrides['/oauth2/token'] = () => answers.shift();
  await f.login();
  assert.deepEqual(f.codes, [['https://www.twitch.tv/activate', device.user_code]]);
  assert.deepEqual(f.waits, [2000, 2000, 7000]);
  assert.deepEqual(Object.fromEntries(f.requests[0].body), { client_id: clientId, scopes: '' });
  assert.deepEqual(Object.fromEntries(f.requests[1].body), {
    client_id: clientId, device_code: device.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
  });
  for (const request of f.requests) {
    assert.equal(request.url.origin, 'https://id.twitch.tv');
    assert.equal(request.redirect, 'error');
    assert.equal(request.credentials, 'omit');
    assert.ok(request.signal instanceof AbortSignal);
  }
  assert.deepEqual(await readdir(f.dir), ['twitch.json']);
  if (process.getuid) assert.equal((await stat(f.sessionFile)).mode & 0o777, 0o600);
  assert.deepEqual(await f.read(), {
    clientId, accessToken: 'test-access-1', refreshToken: 'test-refresh-1', expiresAt: f.now() + 7200_000,
  });
});

test('missing sessions and invalid client IDs make no requests', async t => {
  const f = await fixture(t);
  await assert.rejects(f.api.live(['abc']), { code: 'TWITCH_AUTH_REQUIRED' });
  await assert.rejects(loginDevice('x', f), /Client ID/);
  assert.equal(f.requests.length, 0);
});

test('untrusted URLs, expired codes and access denial never create a session', async t => {
  const f = await fixture(t);
  f.overrides['/oauth2/device'] = () => json({ ...device, verification_uri: 'https://www.twitch.tv.invalid/activate' });
  await assert.rejects(f.login(), /Invalid/);
  assert.equal(f.codes.length, 0);
  f.overrides['/oauth2/device'] = () => json({ ...device, expires_in: 1 });
  await assert.rejects(f.login(), /expired/);
  assert.equal(f.count('/oauth2/token'), 0);
  delete f.overrides['/oauth2/device'];
  f.overrides['/oauth2/token'] = () => failed('access_denied');
  await assert.rejects(f.login(), /not completed/);
  assert.deepEqual(await readdir(f.dir), []);
});

test('an unverified sign-in preserves the previous session', async t => {
  const f = await fixture(t);
  await f.login();
  const original = await f.read();
  f.overrides['/oauth2/token'] = () => token(2);
  f.overrides['/oauth2/validate'] = () => json({ client_id: 'another', login: 'other', expires_in: 3600 });
  await assert.rejects(f.login(), { code: 'TWITCH_AUTH_REQUIRED' });
  assert.deepEqual(await f.read(), original);
});

test('concurrent requests share one token renewal before Helix checks streams and categories', async t => {
  const f = await fixture(t);
  await f.login();
  f.advance(7200_000);
  assert.deepEqual(await Promise.all([f.api.live(['abc', 'TestLive']), f.api.discover('A & B')]),
    [['testlive'], ['testlive']]);
  const renewal = f.requests.filter(x => x.body?.get('grant_type') === 'refresh_token');
  assert.equal(renewal.length, 1);
  assert.equal(renewal[0].body.get('refresh_token'), 'test-refresh-1');
  assert.equal((await f.read()).refreshToken, 'test-refresh-2');
  assert.ok(f.requests.some(x => x.url.searchParams.get('game_id') === '42'));
  for (const r of f.requests.filter(x => x.url.pathname.startsWith('/helix/'))) {
    assert.equal(r.headers.Authorization, 'Bearer test-access-2');
    assert.equal(r.headers['Client-Id'], clientId);
  }
  f.advance(56 * 60_000);
  await f.api.discover();
  assert.equal(f.count('/oauth2/validate'), 3);
});

test('saves the replacement token even if validation fails temporarily', async t => {
  const f = await fixture(t);
  await f.login();
  f.advance(7200_000);
  f.overrides['/oauth2/validate'] = () => json({}, 503);
  await assert.rejects(f.api.discover(), /temporarily/);
  assert.equal((await f.read()).refreshToken, 'test-refresh-2');
  delete f.overrides['/oauth2/validate'];
  assert.deepEqual(await f.api.discover(), ['testlive']);
  assert.equal(f.count('/oauth2/token'), 2);
});

test('revocation requires a new sign-in and prevents silent token renewal', async t => {
  const f = await fixture(t);
  await f.login();
  f.overrides['/helix/streams'] = () => json({ error: 'test-access-1' }, 401);
  await assert.rejects(f.api.discover(), { code: 'TWITCH_AUTH_REQUIRED' });
  await assert.rejects(f.api.discover(), /node device.mjs LOGIN/);
  assert.equal(f.count('/helix/streams'), 1);
  assert.equal(f.count('/oauth2/token'), 1);
  delete f.overrides['/helix/streams'];
  f.overrides['/oauth2/token'] = () => token(3);
  await f.login();
  assert.deepEqual(await f.api.discover(), ['testlive']);
});

test('failed renewal keeps tokens private and avoids repeated attempts on every check', async t => {
  const f = await fixture(t);
  await f.login();
  f.advance(7200_000);
  f.overrides['/oauth2/token'] = () => failed('test-refresh-1');
  for (let i = 0; i < 2; i++) {
    await assert.rejects(f.api.live(['abc']), e => e.code === 'TWITCH_AUTH_REQUIRED' && !e.message.includes('test-refresh-1'));
  }
  assert.equal(f.count('/oauth2/token'), 2);
});
