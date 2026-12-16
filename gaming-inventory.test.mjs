import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { readGamingInventory } from './gaming-inventory.mjs';

const expected = 'https://www.twitch.tv/drops/inventory';
const header = 'Drop e ricompense\nInventario\nTutte le campagne\nStemma social media\nDrop\nIn avanzamento';
const history = 'Riscosso\nSaranno visibili solo le ricompense Drop riscattate entro gli ultimi sei mesi.';
const english = { heading: 'Drops & Rewards\nInventory\nAll Campaigns\nIn Progress', history: 'Claimed' };
const visible = { closest: () => null, getClientRects: () => [1] };
const claimed = name => ({ text: '10 giorni fa\n1\n' + name });

// Synthetic documents only. No account, controls or network are available.
function fixture(cards, options = {}) {
  const visits = [];
  let time = 0;
  const area = { scrollTop: 0, scrollHeight: options.height ?? 480, clientHeight: 480,
    getBoundingClientRect: () => ({ bottom: 480 }) };
  const page = {
    async goto(url) { visits.push(url); return { ok: () => !options.failed }; },
    async waitForTimeout(ms) { time += ms; },
    async evaluate(fn) {
      const current = typeof cards === 'function' ? cards(area.scrollTop, time) : cards;
      const other = { ...visible, innerText: 'Altre ricompense',
        getBoundingClientRect: () => ({ top: 910 - area.scrollTop }) };
      const active = x => x.active ?? x.text.includes('%');
      const main = {
        ...visible, parentElement: area,
        innerText: [options.heading ?? header, ...current.filter(active).map(x => x.text),
          options.history ?? history, ...current.filter(x => !active(x) && !x.other).map(x => x.text),
          ...(options.other ? [other.innerText, ...current.filter(x => x.other).map(x => x.text)] : [])].join('\n'),
        querySelectorAll: selector => selector === 'img' ? images :
          selector.startsWith('h1') ? [other] : options.busy ? [visible] : [],
      };
      const images = current.map(({ text, hidden, check, extra, disabled }) => {
        const image = { ...visible, getClientRects: () => hidden ? [] : [1] };
        const wrap = { innerText: text, parentElement: main, querySelectorAll: selector =>
          selector === 'img' ? (extra ? [image, image] : [image]) :
          (selector.startsWith('button:disabled') ? disabled : check) ? [visible] : [] };
        image.parentElement = wrap;
        return image;
      });
      const document = {
        body: main, scrollingElement: area, querySelector: () => main,
        querySelectorAll: () => options.login ? [visible] : [],
      };
      const location = new URL(options.redirect ?? expected);
      return runInNewContext('(' + fn.toString() + ')()', {
        document, location, innerHeight: 480, getComputedStyle: () => ({ overflowY: 'auto' }),
      });
    },
  };
  return { page, area, visits };
}

test('English inventory distinguishes claimed items, progress, and pending actions', async () => {
  const { page } = fixture([
    {text:'10 days ago\n1\nWatch badge'}, {text:'Chat Badge\nWinter\nClaimed'},
    {text:'Summer\n100%\nClaim Now'}, {text:'1 minute ago\n1\nAutumn\nClaim'},
  ], english);
  assert.deepEqual(await readGamingInventory(page), {
    earned:['Watch badge','Winter'],progress:[{reward:'Summer',percent:100}]
  });
});

test('English emotes require claim evidence in the claimed section', async () => {
  const { page, visits } = fixture([
    { text: 'Twitch Chat Emote\nBlueCat', check: true }, { text: 'Emote\nGreenCat\nClaimed' },
    { text: 'An hour ago\nTwitch Emote\nPurpleCat' }, { text: 'Yesterday\n1\nPinkCat\nEMOTICON' },
    { text: 'Emote\nUnchecked' }, { text: 'Emote\nProgressOnly\nEarned', active: true },
    { text: 'Emote\nPending\nClaim Now', check: true }, { text: 'Today\nEmote\nUnlinked\nConnect account' },
    { text: 'In-game emote\nOther\nClaimed' },
  ], english);
  assert.deepEqual(await readGamingInventory(page), {
    earned: ['BlueCat', 'GreenCat', 'PurpleCat', 'PinkCat'], progress: [],
  });
  assert.deepEqual(visits,[expected]);
});

test('Claim-ready emotes remain at 100% without claiming or replacing explicit progress', async () => {
  const { page } = fixture([
    { text: 'Chat Badge\nWinter\nClaimed' },
    { text: 'EMOTE\nWave\nClaim Now', active: true },
    { text: 'Chat Emote\nSmile\nReady to claim', active: true },
    { text: 'Dance\n100% of 1 hour\nClaim' },
    { text: 'Emote\nWink\n45% of 2 hours\nClaim', disabled: true },
    { text: 'Emote\nLocked\nClaim', active: true, disabled: true },
    { text: 'Emote\nUnlinked\nClaim\nLink account', active: true },
    { text: 'Emote\nPaid\nClaim with a subscription', active: true },
  ], english);
  assert.deepEqual(await readGamingInventory(page,['Winter','Wave','Smile','Dance','Wink']), {
    earned: ['Winter'], progress: [
      { reward: 'Wave', percent: 100 }, { reward: 'Smile', percent: 100 },
      { reward: 'Dance', percent: 100 }, { reward: 'Wink', percent: 45 },
    ],
  });
});

test('Italian Twitch emotes support dated, confirmed, pending and partial rewards', async () => {
  const { page } = fixture([
    { text: 'EMOTICON\nWoTSteve\nRiscossa' }, { text: 'Ieri\nEmote di Twitch\nWave' },
    { text: 'Emote Twitch\nSmile\nRiscuoti ora', active: true },
    { text: 'Emoticon di Twitch\nWink\n12,5% di 1 ora' },
    { text: 'Emote\nUnlinked\nRiscatta\nCollega account', active: true },
    { text: 'Emote\nLocked\nRiscuoti', active: true, disabled: true },
  ]);
  assert.deepEqual(await readGamingInventory(page), {
    earned: ['WoTSteve', 'Wave'], progress: [
      { reward: 'Smile', percent: 100 }, { reward: 'Wink', percent: 12.5 },
    ],
  });
});

test('Italian inventory labels and quantities do not duplicate rewards', async () => {
  const { page, visits } = fixture([
    claimed('RuneScape Santa Hat'), { text: '10 giorni fa\n2\nRuneScape Quest Icon' },
    claimed('RuneScape Santa Hat'), { text: 'BADGE\nSample 2026', check: true },
    { text: 'Un’ora fa\n1\nOther icon' }, { text: 'l’altro ieri\n1\nGold Recap' },
    { text: '7 ore fa\n1\nExtraction_in' },
  ]);
  assert.deepEqual(await readGamingInventory(page), {
    earned: ['RuneScape Santa Hat', 'RuneScape Quest Icon', 'Sample 2026', 'Other icon', 'Gold Recap', 'Extraction_in'], progress: [],
  });
  assert.deepEqual(visits, [expected]);
});

test('The inventory separates progress from claims, including at 100%', async () => {
  const { page } = fixture([
    { text: 'Common\n10% di 1 ora' }, { text: 'Rare\n5% di 2 ore' }, { text: 'Second icon\n100%\nRiscatta' },
    { text: 'Third icon\n0,5 %' }, { text: 'Out of range\n101%' },
    { text: 'Unchecked\nBADGE' }, { text: 'CODICE\nPremio\nRiscatta' },
    { text: '5 giorni fa\n2\nPending reward\nRiscatta' },
    { ...claimed('Hidden'), hidden: true }, { ...claimed('Ambiguous group'), extra: true },
  ]);
  assert.deepEqual(await readGamingInventory(page), {
    earned: [],
    progress: [{ reward: 'Common', percent: 10 }, { reward: 'Rare', percent: 5 }, { reward: 'Second icon', percent: 100 },
      { reward: 'Third icon', percent: 0.5 }],
  });
});

test('Stop before unrelated rewards even if their cards look valid', async () => {
  const { page, area } = fixture([claimed('Apex Sigil'), { ...claimed('Other reward'), other: true }],
    { other: true, height: 3000 });
  assert.deepEqual((await readGamingInventory(page)).earned, ['Apex Sigil']);
  assert.equal(area.scrollTop, 430);
});

test('Scrolling waits for content and keeps earlier cards', async () => {
  const { page, area } = fixture((scroll, time) => {
    if (scroll < 500) return [claimed('First')];
    if (time < 1300) return [];
    return [claimed('Second')];
  }, { height: 1650 });
  assert.deepEqual((await readGamingInventory(page)).earned, ['First', 'Second']);
  assert.ok(area.scrollTop >= 1000);
});

test('Stop early only when all requested rewards are claimed', async () => {
  const {page,area}=fixture([claimed('First'),claimed('Second')],{height:60000});
  assert.deepEqual((await readGamingInventory(page,['first','Second'])).earned,['First','Second']);
  assert.ok(area.scrollTop<500);
  await assert.rejects(readGamingInventory(fixture([claimed('First'),{text:'Second\n100%'}],
    {height:60000}).page,['First','Second']),/Unable to verify/);
});

test('Unverified pages and private errors are rejected', async () => {
  const invalid = [{ redirect: 'https://example.net/drops/inventory' }, { login: true }, { failed: true },
    { heading: 'Inventario' }, { busy: true }];
  for (const bad of invalid) {
    await assert.rejects(readGamingInventory(fixture([claimed('Sample')], bad).page), /Unable to verify/);
  }
  await assert.rejects(readGamingInventory(fixture([]).page), /Unable to verify/);
  await assert.rejects(readGamingInventory({ goto() { throw Error('private-test-value'); } }),
    e => e.message.includes('Unable to verify') && !e.message.includes('private-test-value'));
});
