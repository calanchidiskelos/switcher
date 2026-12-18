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
  groups: [{ title:'Demo', description, links: [...card('Alpha'), ...card('Beta'), ...card('alpha')] }],
};
const check = changes => eligibleKickChannels({ ...sample, ...changes }, category, ['alpha']);
const italian = 'Watch to redeem 18 nov 2026, 02:00 – 31 dic 2026, 15:00 Visualizza i dettagli drop';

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

test('Kick accepts 24-hour timestamps and mixed-language campaign labels', () => {
  const start = Date.UTC(2026,10,18,2), end = Date.UTC(2026,11,31,15);
  const checkAt = (localNow, description=italian) =>
    check({localNow, groups:[{description,links:['/alpha',...card('alpha')]}]});
  assert.deepEqual(checkAt(start-1),[]);
  assert.deepEqual(checkAt(start),['alpha']);
  assert.deepEqual(checkAt(end-1),['alpha']);
  assert.deepEqual(checkAt(end),[]);
  assert.deepEqual(checkAt(end,italian.replace('31 dic 2026, 15:00','1 gen 2027, 01:00')
    .replace('Watch to redeem','Guarda per riscattare')),['alpha']);
  assert.deepEqual(checkAt(start,italian.replace('Visualizza i dettagli drop','View Drops details')),['alpha']);
  assert.deepEqual(checkAt(sample.localNow,description.replace('View Drops details','Visualizza i dettagli Drop')),['alpha']);
  for (const invalid of ['31 nov 2026, 02:00','18 nov 2026, 24:00','18 nov 2026, 02:60','18 xyz 2026, 02:00']) {
    assert.deepEqual(checkAt(sample.localNow,italian.replace('18 nov 2026, 02:00',invalid)),[]);
  }
  for (const type of ['Abbonati per riscattare','Pay to redeem','Drops enabled']) {
    assert.deepEqual(checkAt(sample.localNow,italian.replace('Watch to redeem',type)),[]);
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

const inventory = 'https://kick.com/drops/campaigns';
const visibleOffer = (game=category,title='Demo',dates='Dec 8, 2026, 3:00 AM – Dec 18, 2026, 6:00 PM',state='35%') =>
  ['Drops & Rewards','Campaigns',game,'1 active drop','Watch to redeem',title,dates,
   'Participate','Available Rewards','Badge','Example',state,'More details'].join('\n');
function mockDirectory(snapshot, redirected = false) {
  const visits = [];
  return {
    visits,
    async goto(url) { visits.push(url); return { ok: () => true }; },
    async waitForTimeout() {},
    url() { return redirected ? 'https://kick.com/login' : visits.at(-1); },
    locator() {
      return {
        first: () => ({ waitFor: async () => {} }),
        evaluateAll: async () => [directory, directory + '/drops', '/alpha', '/category/../alpha', '//example.net/'],
      };
    },
    async evaluate() { return this.url()===inventory ? visibleOffer() : snapshot; },
  };
}

test('Kick visits only the directory and campaign page, skipping empty pools', async () => {
  const page = mockDirectory(sample);
  assert.deepEqual(await kickRewards(page, category, []), []);
  assert.deepEqual(page.visits, []);
  assert.deepEqual(await kickRewards(page, category, ['alpha']), ['alpha']);
  assert.deepEqual(page.visits, ['https://kick.com/category/special-events/drops',inventory]);
  const all = mockDirectory(sample);
  assert.deepEqual(await kickRewards(all, '', ['alpha']), ['alpha']);
  assert.deepEqual(all.visits, [inventory, 'https://kick.com/category/special-events/drops',inventory]);
  assert.deepEqual(await kickRewards(mockDirectory(sample, true), category, ['alpha']), []);
  assert.deepEqual(await kickRewards({ async goto() { throw new Error('offline'); } }, category, ['alpha']), []);
});

test('Kick waits for late cards and skips claimed campaigns without reloading', async () => {
  const name='Example Game (Demo)', dir='/category/example-game';
  const page=mockDirectory();
  let reads=0;
  const prompt = state=>visibleOffer(name,'Summer Drop','18 nov 2026, 02:00 - 31 dic 2026, 15:00',state);
  let state='25%';
  page.evaluate=async()=>page.url()===inventory?prompt(state):({
    heading:name, path:dir+'/drops',localNow:Date.UTC(2026,11,17,10),
    groups:++reads===1?[]:[{title:'Summer Drop',description:italian,links:['/alpha','/alpha','/alpha',dir]}]
  });
  assert.deepEqual(await kickRewards(page,name,['alpha','beta']),['alpha']);
  assert.equal(reads,2);
  assert.deepEqual(page.visits,['https://kick.com'+dir+'/drops',inventory]);
  state='Riscattato';
  assert.deepEqual(await kickRewards(page,name,['alpha']),[]);
  assert.deepEqual(await kickRewards(page,name,['beta']),[]);
  assert.ok(reads<=14);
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
  page.evaluate = fn => page.url()===inventory
    ? visibleOffer(category,'Demo',campaign.parentElement.innerText.includes('18 nov')?'18 nov 2026, 02:00 - 31 dic 2026, 15:00':undefined)
    : runInNewContext('(' + fn.toString() + ')()', {
    location: new URL(page.url()),
    document: { querySelector: () => heading, querySelectorAll: () => [campaign] },
    getComputedStyle: () => ({ visibility: 'visible' }),
    Date: class extends Date { constructor() { super(sample.localNow); } getTimezoneOffset() { return 0; } },
  });
  assert.deepEqual(await kickRewards(page, category, ['alpha']), ['alpha']);
  campaign.parentElement.innerText = 'Demo ' + italian;
  assert.deepEqual(await kickRewards(page, category, ['alpha']), ['alpha']);
  campaign.parentElement.innerText = 'Demo ' + italian.replace('Watch to redeem','Subscribe to redeem');
  assert.deepEqual(await kickRewards(page, category, ['alpha']), []);
  campaign.parentElement.innerText = 'Demo';
  assert.deepEqual(await kickRewards(page, category, ['alpha']), []);
});
