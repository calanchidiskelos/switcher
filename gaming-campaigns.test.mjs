import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {readGamingCampaigns} from './gaming-campaigns.mjs';

const range = 'lun 30 nov, 15:00 GMT-9 – dom 27 dic, 14:59 GMT-9';
const game = 'Old School RuneScape';
const auto = 'Questa campagna include uno stemma di Twitch come ricompensa, che verrà riscattato automaticamente.';
const enRange='Mon, Nov 30, 3:00 PM GMT-9 – Sun, Dec 27, 2:59 PM GMT-9';
const campaign = 'OSRS Nostalgia Campaign';
const campaignKey = (name = game, period = range) => [name, period, campaign].join('\n');
const reward = 'RuneScape Santa Hat';
const icon = 'https://static-cdn.jtvnw.net/rewards/hat.png';
const path = '/directory/category/old-school-runescape?tl=DropsEnabled&campaignID=123';
const base = 'https://www.twitch.tv';
const expected = {
  game, campaign, campaignKey:campaignKey(), kind:'badge', autoClaim:true, reward, minutes:60, until:Date.parse('2026-12-27T23:59:00Z'),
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
    const rewards = spec.rewards || [reward];
    const title = el(spec.plain ? 'div' : 'button', '', spec.plain ? {} : {
      'aria-expanded':String(!!spec.expanded), 'aria-label':spec.label || name,
    }).append(el('p',name), el('p').append(el('span',spec.publisher || 'Twitch Gaming')), el('p',spec.range || options.range || range));
    const details = spec.group ? spec.group() : el('div', '', {hidden:!spec.expanded}).append(
      el('p',spec.campaign || campaign),el('p',spec.repeat ? (spec.range || options.range || range) : ''),el('p',spec.type || (options.english ? 'Watch to earn' : 'Guarda per riscattare')),
      el('p',options.english?'Rewards':'Ricompense'),...rewards.flatMap(label => [el('img','',{src:spec.icon ?? icon, alt:label}),el('p',label)]),
      el('p',spec.description || ''),
      el('p',options.english?'How to Earn the Drop':'Come guadagnare il Drop'),
      el('a',spec.cta || 'Vai sui canali live partecipanti',{href:spec.href ?? path}),
      el('p',spec.task || 'Guarda per 1 ora e riscuoti la ricompensa ' + reward),
      el('p',options.english?'Progress & Redemption':'Progressi e riscossioni'),el('p',spec.notice ?? auto),
      el('p',options.english?'View more details provided by':'Visualizza ulteriori dettagli forniti da').append(el('a',spec.publisher || 'Twitch Gaming')),
      el('button',options.english?'Claim':'Riscuoti',{onClick(){ clicks.push('CLAIM'); }}),
    );
    details.hidden=!spec.expanded;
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
  ], [], {english:true, range:enRange});
  assert.deepEqual(await readGamingCampaigns(page), [{...expected,campaignKey:campaignKey(game,enRange),minutes:75}]);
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

const enEmote={
  rewards:['HelloWave'],notice:'This campaign includes a Twitch emote as a reward, which will be automatically claimed.',
  cta:'Go to participating live channels',task:'Watch for 15 minutes and claim the reward HelloWave'
};

test('English Twitch emotes may be automatic or claimed from inventory', async t=>{
  const page=fixture(t,[
    enEmote,
    {...enEmote,game:'Second',notice:'This campaign includes a Twitch chat emote as a reward. Claim it in your inventory.'},
    {...enEmote,game:'Other publisher',publisher:'Other'}
  ],[],{english:true,range:enRange});
  const emote={...expected,campaignKey:campaignKey(game,enRange),minutes:15,reward:'HelloWave',kind:'emote'};
  assert.deepEqual(await readGamingCampaigns(page),[emote,
    {...emote,game:'Second',campaignKey:campaignKey('Second',enRange),autoClaim:false}]);
  assert.deepEqual(page.clicks,[game,'Second']);
  assert.deepEqual(page.urls,[base+'/drops/campaigns']);
});

test('Reject game items, names posing as chat rewards, paid or extra requirements and unsafe headers',async t=>{
  const bad=[
    {game:'Name only',rewards:['Twitch Emote'],task:'Watch for 15 minutes and claim the reward Twitch Emote',notice:''},
    {game:'Title only',campaign:enEmote.notice,notice:''},
    {game:'Game item',description:'IN-GAME ITEM'},
    {game:'Only in game',notice:'This campaign includes an in-game emote.'},
    {game:'Subscription',type:'Subscribe to earn'},
    {game:'Payment',notice:enEmote.notice+' Purchase a subscription.'},
    {game:'Bundled',task:enEmote.task+' and send a message.'},
    {game:'Gift required',notice:enEmote.notice+' Gift a subscription.'},
    {game:'Bits',notice:enEmote.notice+' Spend 100 Bits.'},
    {game:'Account',notice:enEmote.notice+' Link your account.'},
    {game:'Restricted',cta:'Only on selected channels'},
    {game:'Wrong reward',task:'Watch for 15 minutes and claim the reward Winter'},
    {game:'No duration',task:'Watch for 0 minutes and claim the reward HelloWave'},
    {game:'Unsafe',label:'Claim your reward'}
  ];
  const page=fixture(t,bad.map(s=>({...enEmote,...s,expanded:s.game!=='Unsafe'})),[],{english:true,range:enRange});
  assert.deepEqual(await readGamingCampaigns(page),[]);
  assert.deepEqual(page.clicks,[]);
});

test('Only explicitly identified emote tiers may share a campaign',async t=>{
  const valid={...enEmote,rewards:['HelloWave','Smile'],
    notice:'This campaign includes two Twitch emotes as rewards, which will automatically be claimed.',
    task:enEmote.task+'. Watch for 1 hour and claim the reward Smile'};
  const page=fixture(t,[valid,{...valid,game:'Unclear',notice:enEmote.notice},
    {...valid,game:'Repeated',task:valid.task.replace('Smile','HelloWave')}],[],{english:true,range:enRange});
  const rewards=await readGamingCampaigns(page);
  assert.deepEqual(rewards.map(s=>[s.kind,s.reward,s.autoClaim,s.minutes,s.campaignKey]),[
    ['emote','HelloWave',true,15,campaignKey(game,enRange)],['emote','Smile',true,60,campaignKey(game,enRange)]]);
});

test('Italian Twitch emotes accept watch-only tasks and reject in-game items and paid tasks',async t=>{
  const notice='Questa campagna include un’emote di Twitch come ricompensa, che verrà riscattata automaticamente.';
  const page=fixture(t,[{notice},{game:'Paid',notice:notice+' Regala un abbonamento.'},
    {game:'Only in game',notice:'Questa campagna include un’emote di gioco come ricompensa.'}]);
  assert.deepEqual(await readGamingCampaigns(page),[{...expected,kind:'emote'}]);
});

test('Italian grouped offers keep only the 15-minute WoTSteve Twitch emote', async t => {
  const period='ven 4 dic, 18:00 - ven 18 dic, 16:59 CET';
  const url='/directory/category/world-of-tanks?filter=drops';
  const group=()=>{
    const offer=(title,name,kind,type,task,link,when=period)=>el('div').append(el('div').append(
      el('div').append(el('p',title),el('p',type+' per riscattare'),el('p',when)),
      el('div').append(el('p','Ricompense'),el('p',name),el('img','',{src:icon,alt:name}),el('p',kind)),
      el('div').append(el('strong','Come guadagnare il Drop'),
        el('a','Vai sui canali live partecipanti',{href:link}),
        el('p',task+name),el('a','Informazioni su questo Drop',{href:'/help'}))));
    const watch='Guarda per 15 minuti e riscuoti la ricompensa ';
    return el('div').append(
      offer('Token','5x Festive Tokens','ELEMENTO DI GIOCO','Guarda',watch,'/directory/category/altro'),
      offer('Abbonati','Paid','EMOTICON','Abbonati','Acquista 1 abbonamento per riscattare ','/altro'),
      offer('WoT Holiday Ops 2027','WoTSteve','EMOTICON','Guarda',watch,url,'ven 4 dic, 18:00 - ven 1 gen, 17:59 CET'),
      offer('Scaduta','Festa','EMOTICON','Guarda',watch,url,'ven 4 dic, 18:00 - sab 5 dic, 17:59 CET'),
      offer('Etichetta diversa','Titolo','BADGE','Guarda',watch,url),
      el('div').append(el('p','Progressi e riscossioni'),
        el('p',"Questa campagna include un'emoticon di Twitch come ricompensa, che verrà riscattata automaticamente. Puoi usare le emoticon tramite il selettore emoticon nella chat.")));
  };
  const page=fixture(t,[{game:'World of Tanks',range:period,group}]);
  const rows=await readGamingCampaigns(page);
  assert.deepEqual(rows.map(({reward,kind,autoClaim,minutes,href,until})=>[reward,kind,autoClaim,minutes,href,until]),
    [['WoTSteve','emote',true,15,base+url,Date.parse('2026-12-18T15:59:00Z')]]);
  assert.deepEqual(page.clicks,['World of Tanks']);
});

test('English grouped offers keep only the 15-minute WoTSteve Twitch emote', async t => {
  const period='Fri, Dec 4, 6:00 PM - Fri, Dec 18, 4:59 PM CET';
  const url='/directory/category/world-of-tanks?filter=drops';
  const group=()=>{
    const offer=(title,name,kind,type,task,link,when=period)=>el('div').append(el('div').append(
      el('div').append(el('p',title),el('p',type+' to earn'),el('p',when)),
      el('div').append(el('p','Rewards'),el('p',name),el('img','',{src:icon,alt:name}),el('p',kind)),
      el('div').append(el('strong','How to earn this Drop'),
        el('a','Go to participating live channels',{href:link}),
        el('p',task+name),el('a','About this Drop',{href:'/help'}))));
    const watch='Watch for 15 minutes and claim the reward ';
    return el('div').append(
      offer('Token','5x Festive Tokens','IN-GAME ITEM','Watch',watch,'/directory/category/other'),
      offer('Subscription','Paid','EMOTE','Subscribe','Purchase one subscription to claim ','/other'),
      offer('WoT Holiday Ops 2027','WoTSteve','EMOTE','Watch',watch,url,'Fri, Dec 4, 6:00 PM - Fri, Jan 1, 5:59 PM CET'),
      offer('Expired','Party','EMOTE','Watch',watch,url,'Fri, Dec 4, 6:00 PM - Sat, Dec 5, 5:59 PM CET'),
      offer('Other type','Other','BADGE','Watch',watch,url),
      el('div').append(el('p','Progress & Redemption'),
        el('p',"This campaign includes a Twitch emote as a reward, which will be claimed automatically.")));
  };
  const page=fixture(t,[{game:'World of Tanks',range:period,group}],[],{english:true});
  const rows=await readGamingCampaigns(page);
  assert.deepEqual(rows.map(({reward,kind,autoClaim,minutes,href,until})=>[reward,kind,autoClaim,minutes,href,until]),
    [['WoTSteve','emote',true,15,base+url,Date.parse('2026-12-18T15:59:00Z')]]);
  assert.deepEqual(page.clicks,['World of Tanks']);
});

test('Expanded cards, mixed duration, CET and external assets', async t => {
  const page = fixture(t, [{expanded:true,range:range.replaceAll('GMT-9','CET'),
    icon:'https://example.com/image.jpg',href:'https://www.twitch.tv.invalid/directory/test',
    task:'Guarda per 1 ora e 30 minuti e riscuoti la ricompensa ' + reward}]);
  assert.deepEqual(await readGamingCampaigns(page),[{...expected,campaignKey:campaignKey(game,range.replaceAll('GMT-9','CET')),minutes:90,until:Date.parse('2026-12-27T13:59:00Z'),href:'',icon:''}]);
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
    {...expected,campaignKey:campaignKey(game,'lun 30 nov, 15:00 GMT-9 – dom 3 gen, 14:59 GMT+1'),minutes:45,until:Date.parse('2027-01-03T13:59:00Z')},
  ]);
  assert.deepEqual(page.clicks,[game]);
});

test('Ignore an unrecognized row and tolerate repeated publisher and date labels', async t => {
  const page = fixture(t, [{game:'Nuova riga',range:'Formato cambiato'}, {repeat:true,expanded:true},
    {game:'Riga con azione non valida',label:'Riscuoti un premio'}, {game:'Seconda',repeat:true}]);
  assert.deepEqual(await readGamingCampaigns(page),[expected,{...expected,game:'Seconda',campaignKey:campaignKey('Seconda')}]);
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
