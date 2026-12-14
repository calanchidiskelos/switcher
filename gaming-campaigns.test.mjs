import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {readGamingCampaigns} from './gaming-campaigns.mjs';

const range = 'lun 30 nov, 15:00 GMT-9 – dom 27 dic, 14:59 GMT-9';
const game = 'Old School RuneScape';
const auto = 'Questa campagna include uno stemma di Twitch come ricompensa, che verrà riscattato automaticamente.';
const reward = 'RuneScape Santa Hat';
const icon = 'https://static-cdn.jtvnw.net/rewards/hat.png';
const path = '/directory/category/old-school-runescape?tl=DropsEnabled&campaignID=123';
const base = 'https://www.twitch.tv';
const expected = {
  game, campaign:'OSRS Nostalgia Campaign', reward, minutes:60, until:Date.parse('2026-12-27T23:59:00Z'),
  href:base + path, icon,
};

// Small synthetic page. No browser, service or account required.
class Element {
  constructor(tag, text = '', attrs = {}) {
    Object.assign(this, {tag, text, attrs, children:[]}, attrs);
  }
  append(...children) {
    for (const child of children) { this.children.push(child); child.parentElement = this; }
    return this;
  }
  get textContent() { return [this.text,...this.children.map(c=>c.textContent)].join(' ').trim(); }
  get innerText() { return [this.text,...this.children.filter(c=>!c.hidden).map(c=>c.innerText)].join('\n').trim(); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  getClientRects() { return this.hidden ? [] : [{}]; }
  contains(el) { return el === this || this.children.some(c=>c.contains(el)); }
  matches(selector) {
    return selector.split(',').some(s => s === this.tag || s === 'a[href]' && this.tag === 'a' ||
      s === '[hidden]' && this.hidden || s.includes('[aria-expanded]') && this.attrs['aria-expanded'] != null);
  }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null; }
  querySelectorAll(selector) {
    return this.children.flatMap(c=>[...(c.matches(selector) ? [c] : []),...c.querySelectorAll(selector)]);
  }
  scrollIntoView() { this.scrolled = true; }
  click() { if (this.onClick) this.onClick(); else this.parentElement?.click(); }
}
const el = (...args) => new Element(...args);
function fixture(t, entries = [{}], past = [], options = {}) {
  t.mock.method(Date,'now',()=>Date.parse(options.now || '2026-12-13T21:40:00Z'));
  const clicks = [], urls = [], root = el('main');
  const closed = el('p', options.english ? 'Closed Campaigns' : 'Campagne Drop chiuse', {hidden: !!options.lazy});
  const scroller = {scrollTop:0, clientHeight:500, scrollHeight:1400};
  function card(spec) {
    const name = spec.game || game;
    const title = el(spec.plain ? 'div' : 'button', '', spec.plain ? {} : {
      'aria-expanded':String(!!spec.expanded), 'aria-label':spec.label || name,
    }).append(el('p',name), el('p').append(el('span',spec.publisher || 'Twitch Gaming')), el('p',spec.range || options.range || range));
    const details = el('div', '', {hidden:!spec.expanded}).append(
      el('p','OSRS Nostalgia Campaign'),el('p',spec.repeat ? (spec.range || options.range || range) : ''),el('p',spec.type || (options.english ? 'Watch to earn' : 'Guarda per riscattare')),
      el('p',options.english?'Rewards':'Ricompense'),el('img','',{src:spec.icon ?? icon, alt:reward}),el('p',reward),
      el('p',options.english?'How to Earn the Drop':'Come guadagnare il Drop'),
      el('a',spec.cta || 'Vai sui canali live partecipanti',{href:spec.href ?? path}),
      el('p',spec.task || 'Guarda per 1 ora e riscuoti la ricompensa ' + reward),
      el('p',options.english?'Progress & Redemption':'Progressi e riscossioni'),el('p',spec.notice ?? auto),
      el('p','Visualizza ulteriori dettagli forniti da').append(el('a',spec.publisher || 'Twitch Gaming')),
      el('button','Riscuoti',{onClick(){ clicks.push('RISCATTO'); }}),
    );
    title.onClick = () => {
      clicks.push(name);
      if (spec.stuck) return;
      title.attrs['aria-expanded'] = 'true';
      details.hidden = false;
    };
    return el('div','',{hidden:!!spec.hidden}).append(title,details);
  }
  if (!options.noOpen) root.append(el('p',options.english?'Open Campaigns':'Apri campagne Drop'));
  root.append(...entries.map(card));
  if (options.empty) root.append(el('p','Nessuna campagna aperta'));
  if (!options.noClosed) root.append(closed,...past.map(card));
  const document = {querySelector:()=>root, scrollingElement:scroller};
  return {
    clicks, urls, scroller, closed,
    async goto(url) { urls.push(url); return {ok:()=>true}; },
    async waitForTimeout() { if (scroller.scrollTop > 0) closed.hidden = false; },
    async evaluate(fn, params) {
      const location = {origin:options.origin || base, pathname:'/drops/campaigns'};
      return structuredClone(runInNewContext('(' + fn.toString() + ')(params)',
        {document, location, params, URL}, {timeout:1000}));
    },
  };
}

test('English cards require a watch-only task and an explicit automatic badge', async t => {
  const valid = {
    notice: 'This campaign includes a Twitch Badge as a reward, which will be claimed automatically.',
    cta: 'Go to participating live channels',
    task: 'Watch for 1 hour and 15 minutes and claim the reward ' + reward
  };
  const page = fixture(t, [valid,
    {...valid, game:'Paid', type:'Subscribe to earn'},
    {...valid, game:'Manual', notice:'Claim in your inventory.'},
    {...valid, game:'Restricted', task:'Follow the streamer and ' + valid.task},
    {...valid, game:'Expired', range:'Mon, Nov 30, 12:00 AM GMT-9 – Thu, Dec 3, 2:59 PM GMT-9'},
  ], [], {english:true, range:'Mon, Nov 30, 3:00 PM GMT-9 – Sun, Dec 27, 2:59 PM GMT-9'});
  assert.deepEqual(await readGamingCampaigns(page), [{...expected,minutes:75}]);
  assert.deepEqual(page.clicks,[game,'Paid','Manual','Restricted']);
});

test('Only Twitch Gaming in the open section, Italian labels and scrolling', async t => {
  const page = fixture(t, [{publisher:'Twitch Gaming Italia',game:'Altro'}, {},
    {publisher:'twitch gaming',game:'Minuscolo'},{game:'Nascosta', hidden:true}],
    [{game:'Chiusa'}], {lazy:true});
  assert.deepEqual(await readGamingCampaigns(page), [expected]);
  assert.deepEqual(page.urls,[base + '/drops/campaigns']);
  assert.deepEqual(page.clicks,[game]);
  assert.ok(page.scroller.scrollTop > 0 && page.closed.scrolled);
});

test('Exclude purchases, subscriptions, manual claims and channel restrictions', async t => {
  const page = fixture(t, [
    {game:'Acquisto',type:'Acquista per riscattare'}, {game:'Abbonati',expanded:true,type:'Abbonati per riscattare'},
    {game:'Anche altro',notice:auto + ' È richiesto un abbonamento.'},
    {game:'Manuale', notice:'Vai nel tuo inventario e riscatta lo stemma.'},
    {game:'Singolo', cta:'Solo su canali specifici', href:'/abc'},
    {game:'Bonus', task:'Segui questo streamer e guarda per 1 ora e riscuoti la ricompensa ' + reward},
  ].map(item=>({...item, expanded:true})));
  assert.deepEqual(await readGamingCampaigns(page),[]);
  assert.deepEqual(page.clicks,[]);
});

test('Expanded cards, mixed duration, unknown time zone and external assets', async t => {
  const page = fixture(t, [{expanded:true,range:range.replaceAll('GMT-9','CET'),
    icon:'https://example.com/image.jpg',href:'https://www.twitch.tv.invalid/directory/test',
    task:'Guarda per 1 ora e 30 minuti e riscuoti la ricompensa ' + reward}]);
  assert.deepEqual(await readGamingCampaigns(page),[{...expected,minutes:90,until:null,href:'',icon:''}]);
  assert.deepEqual(page.clicks,[]);
});

test('Detect expired, upcoming and year-end campaigns with minutes', async t => {
  const page = fixture(t, [
    {game:'Scaduta',range:'lun 30 nov, 15:00 GMT-9 – gio 3 dic, 14:59 GMT-9'},
    {game:'Futura',range:'lun 21 dic, 15:00 GMT-9 – gio 31 dic, 14:59 GMT-9'},
    {plain:true,range:'lun 30 nov, 15:00 GMT-9 – dom 3 gen, 14:59 GMT+1',
      task:'Guarda per 45 minuti e riscuoti la ricompensa ' + reward},
  ]);
  assert.deepEqual(await readGamingCampaigns(page),[
    {...expected,minutes:45,until:Date.parse('2027-01-03T13:59:00Z')},
  ]);
  assert.deepEqual(page.clicks,[game]);
});

test('Ignore an unrecognized row and tolerate repeated publisher and date labels', async t => {
  const page = fixture(t, [{game:'Nuova riga',range:'Formato cambiato'}, {repeat:true,expanded:true},
    {game:'Riga con azione non valida',label:'Riscuoti un premio'}, {game:'Seconda',repeat:true}]);
  assert.deepEqual(await readGamingCampaigns(page),[expected,{...expected,game:'Seconda'}]);
  assert.deepEqual(page.clicks,['Seconda']);
});
test('Ignore campaigns from other publishers', async t => {
  const other = fixture(t, [{publisher:'Twitch Gaming Plus'}]);
  assert.deepEqual(await readGamingCampaigns(other),[]);
  assert.deepEqual(other.clicks,[]);
});
test('An explicitly empty list is valid', async t => {
  const empty = fixture(t, [], [{game:'Passata'}], {empty:true});
  assert.deepEqual(await readGamingCampaigns(empty),[]);
  assert.deepEqual(empty.clicks,[]);
});
test('Do not click ambiguous claim controls', async t => {
  const page = fixture(t, [{label:'Riscuoti la ricompensa'}]);
  await assert.rejects(readGamingCampaigns(page), /Unable to verify/);
  assert.deepEqual(page.clicks,[]);
});
test('Unverified markup and network failures return a generic error', async t => {
  const page = fixture(t, [{}], [], {noClosed:true});
  for (const p of [page, {goto:async()=>{throw Error('private sample');}}, {goto:async()=>({ok:()=>false})}]) {
    await assert.rejects(readGamingCampaigns(p), error => error.message.includes('Unable to verify') &&
      !error.message.includes('private sample'));
  }
  assert.deepEqual(page.clicks,[]);
});
