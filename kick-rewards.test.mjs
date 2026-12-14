import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { eligibleKickChannels, kickRewards } from './kick-rewards.mjs';

const category = 'Special Events';
const directory = '/category/special-events';
const description = 'Watch to redeem Dec 8, 2026, 3:00 AM – Dec 18, 2026, 6:00 PM View Drops details';
const card = name => ['/' + name, '/' + name, directory];
const sample = {
  path: directory + '/drops', heading: category, localNow: Date.UTC(2026, 11, 12),
  groups: [{ description, links: [...card('Alpha'), ...card('Beta'), ...card('alpha')] }],
};
const check = changes => eligibleKickChannels({ ...sample, ...changes }, category, ['alpha']);

test('Kick Drops matches campaign cards to live candidates and removes duplicates', () => {
  assert.deepEqual(check({}), ['alpha']);
  assert.deepEqual(eligibleKickChannels(sample, '', ['alpha', 'beta', 'gamma']), ['alpha', 'beta']);
  assert.deepEqual(check({ groups: [] }), []);
  assert.deepEqual(check({ heading: 'Other' }), []);
  assert.deepEqual(check({ path: directory }), []);
});

test('Kick Drops rejects future campaigns, expired campaigns and unreadable dates', () => {
  const start = Date.UTC(2026, 11, 8, 3);
  const end = Date.UTC(2026, 11, 18, 18);
  assert.deepEqual(check({ localNow: start - 1 }), []);
  assert.deepEqual(check({ localNow: start }), ['alpha']);
  assert.deepEqual(check({ localNow: end - 1 }), ['alpha']);
  assert.deepEqual(check({ localNow: end }), []);
  for (const bad of [description.replace('Dec 8', 'Nov 31'), description.replace('Dec', '???')]) {
    assert.deepEqual(check({ groups: [{ description: bad, links: card('alpha') }] }), []);
  }
});

test('Kick Drops ignores titles, generic badges, channel text and ambiguous cards', () => {
  for (const bad of ['Drops', 'Verified', 'DROPS ENABLED 24/7', 'Badge', 'LIVE ' + description, 'Watch to redeem']) {
    assert.deepEqual(check({ groups: [{ description: bad, links: card('alpha') }] }), []);
  }
  for (const links of [
    ['/alpha'], ['/alpha', '/other', directory], ['/alpha', '/alpha', '/category/other'],
    ['/alpha', '/alpha', '/category/special-events/clips'], ['https://example.net/alpha', '/alpha', directory],
  ]) assert.deepEqual(check({ groups: [{ description, links }] }), []);
  assert.deepEqual(check({ groups: [
    { description, links: card('beta') },
    { description: description.replace('2026, 6:00 PM', '2025, 6:00 PM'), links: card('alpha') },
  ] }), []);
});

function mockDirectory(snapshot, redirected = false) {
  const visits = [];
  return {
    visits,
    async goto(url) { visits.push(url); return { ok: () => true }; },
    url() { return redirected ? 'https://kick.com/login' : visits.at(-1); },
    locator() {
      return {
        first: () => ({ waitFor: async () => {} }),
        evaluateAll: async () => [directory, directory + '/drops', '/alpha', '/category/../alpha', '//example.net/'],
      };
    },
    async evaluate() { return snapshot; },
  };
}

test('Kick Drops visits only directories and skips navigation when there are no candidates', async () => {
  const page = mockDirectory(sample);
  assert.deepEqual(await kickRewards(page, category, []), []);
  assert.deepEqual(page.visits, []);
  assert.deepEqual(await kickRewards(page, category, ['alpha']), ['alpha']);
  assert.deepEqual(page.visits, ['https://kick.com/category/special-events/drops']);
  const all = mockDirectory(sample);
  assert.deepEqual(await kickRewards(all, '', ['alpha']), ['alpha']);
  assert.deepEqual(all.visits, ['https://kick.com/drops/campaigns', 'https://kick.com/category/special-events/drops']);
  assert.deepEqual(await kickRewards(mockDirectory(sample, true), category, ['alpha']), []);
  assert.deepEqual(await kickRewards({ async goto() { throw new Error('offline'); } }, category, ['alpha']), []);
});

test('Kick Drops reads the campaign header separately from stream titles', async () => {
  const page = mockDirectory();
  const element = { closest: () => null, getClientRects: () => [1], querySelector: () => null };
  const heading = { ...element, innerText: category };
  const campaign = { ...element, innerText: 'Demo' };
  const links = card('alpha').map(pathname => ({ ...element, pathname, origin: 'https://kick.com' }));
  const box = {
    ...element, innerText: 'Demo ' + description, querySelectorAll: selector => selector === 'h2' ? [campaign] : links,
  };
  campaign.parentElement = {
    ...element, parentElement: box, innerText: 'Demo ' + description,
    querySelectorAll: selector => selector === 'h2' ? [campaign] : [],
  };
  page.evaluate = fn => runInNewContext('(' + fn.toString() + ')()', {
    location: new URL(page.url()),
    document: { querySelector: () => heading, querySelectorAll: () => [campaign] },
    getComputedStyle: () => ({ visibility: 'visible' }),
    Date: class extends Date { constructor() { super(sample.localNow); } getTimezoneOffset() { return 0; } },
  });
  assert.deepEqual(await kickRewards(page, category, ['alpha']), ['alpha']);
  campaign.parentElement.innerText = 'Demo';
  assert.deepEqual(await kickRewards(page, category, ['alpha']), []);
});
