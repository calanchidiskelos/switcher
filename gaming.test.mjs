import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config, makeSlot, select, batch, selectForSlot } from './core.mjs';
import { Gaming, compareRewards } from './gaming.mjs';
import { discoverPauses } from './discover-pauses.mjs';

const start = Date.UTC(2026, 11, 13, 12);
const minute = 60_000;
const campaign = (game, reward, minutes = 30) => ({
  game, reward, kind: 'badge', autoClaim: true, minutes, until: start + 120 * minute, href: '/directory/category/' + game,
});
const first = campaign('Game A', 'Apex Sigil', 30);
const second = campaign('Game B', 'Gold Recap', 45);
const third = campaign('Game C', 'RuneScape Santa Hat', 60);
const inventory = (earned = [], progress = []) => ({ earned, progress });

// Mock the network and browser while using the real batch and selection logic.
function fixture(two = true) {
  const entries = [
    { platform: 'twitch', slot: 'twitch-1', channels: ['alpha', 'another'], fallback: '' },
    { platform: 'twitch', slot: 'twitch-2', channels: ['beta'], fallback: '' },
  ];
  const slots = config({ mode: 'watch', intervalSeconds: 60, slots: two ? entries : entries.slice(0, 1) })
    .slots.map(makeSlot);
  const state = {
    now: start, online: [], open: [], list: [first, second, third], inventory: inventory(),
    channels: new Map([[first.game, ['channel_a']], [second.game, ['channel_b']], [third.game, ['channel_c']]]),
    approved: new Set(['channel_a', 'channel_b', 'channel_c']),
  };
  const calls = { list: 0, inventory: 0, pages: 0, live: [], games: [], open: [], verify: [], targets: [] };
  const players = { async consult(work) { calls.pages++; return work({}); } };
  const gaming = new Gaming(players, {
    time: () => state.now,
    catalog: async () => { calls.list++; return state.list; },
    inventory: async () => {
      calls.inventory++;
      if (state.inventory instanceof Error) throw state.inventory;
      return state.inventory;
    },
    verify: async (_, game, names) => {
      calls.verify.push({ game, names });
      return names.filter(name => state.approved.has(name));
    },
  });
  async function cycle() {
    const api = batch(slots, { twitch: {
      async live(names) { calls.live.push(names); return names.filter(n => state.online.includes(n)); },
      async categories(category) { calls.open.push(category); return state.open; },
      async discover() { throw Error('Unexpected generic search'); },
    } });
    const badges = gaming.cycle(async game => {
      calls.games.push(game);
      return state.channels.get(game) ?? [];
    });
    const occupied = new Set(), decisions = [];
    try {
      for (const slot of slots) {
        const decision = await selectForSlot(slot, slots, api, badges, occupied, state.now, () => 0);
        // Resolve the selection before handing the stream to the player.
        calls.targets.push(decision.target);
        Object.assign(slot.status, decision);
        if (decision.target) occupied.add(decision.target);
        decisions.push(decision.target);
      }
      return decisions;
    } finally { badges.finish(); }
  }
  return { state, slots, calls, gaming, cycle };
}

test('Random Twitch searches use distinct channels and keep live streams', async () => {
  const {state,slots,cycle,calls} = fixture();
  state.list = [];
  state.open = ['alpha','beta','login','../bad','blocked','external','second'];
  for (const slot of slots) slot.cooldown.set('blocked', start+minute);
  assert.deepEqual(await cycle(),['external','second']);
  assert.deepEqual(slots.map(s=>s.status.source),['open','open']);
  assert.deepEqual(calls.open,['']);
  assert.equal(calls.verify.length,0);
  state.online = ['external','second'];
  state.open = ['third'];
  state.now += minute;
  assert.deepEqual(await cycle(),['external','second']);
  assert.deepEqual(calls.open,['']);
  state.online = ['second'];
  assert.deepEqual(await cycle(),['third','second']);
});

test('A gated Drop stream yields to a verified participant in the same campaign', async () => {
  const {state,slots,cycle,calls,gaming}=fixture();
  const pauses=discoverPauses(slots,null,()=>state.now);
  state.list=[first];
  state.channels.set(first.game,['channel_a','channel_b','unverified']);
  assert.deepEqual(await cycle(),['channel_a',null]);
  assert.equal(pauses.pause(slots[0],'Confirmation required in browser'),true);
  state.online=['channel_a','channel_b'];
  state.open=['channel_a','external'];
  state.now+=minute;
  assert.deepEqual(await cycle(),['channel_b','external']);
  assert.deepEqual(calls.verify.at(-1).names,['channel_b','unverified']);
  assert.equal(gaming.status.reward,first.reward);
});

test('A content gate in the other slot during verification frees the campaign choice',async()=>{
  const {state,slots,cycle,gaming}=fixture();
  const pauses=discoverPauses(slots,null,()=>state.now);
  Object.assign(slots[1].status,{source:'open',target:'channel_a'});
  state.list=[first,second];
  state.open=['channel_a'];
  const verify=gaming.verify;
  gaming.verify=async(...args)=>{
    if(args[1]===first.game) pauses.pause(slots[1],'Confirmation required in browser');
    return verify(...args);
  };
  assert.deepEqual(await cycle(),['channel_b',null]);
  assert.equal(gaming.status.reward,second.reward);
});

test('A random stream yields to the other list, then badges, then local priorities', async () => {
  const {state,slots,cycle,calls} = fixture();
  slots[1].spec.channels = ['beta','gamma'];
  state.list = [first];
  state.inventory = inventory([first.reward]);
  state.open = ['no_drop'];
  state.online = ['beta'];
  assert.deepEqual(await cycle(),['no_drop','beta']);
  state.online.push('gamma','no_drop');
  assert.deepEqual(await cycle(),['gamma','beta']);
  state.inventory = inventory();
  assert.deepEqual(await cycle(),['channel_a','beta']);
  state.online.push('alpha');
  assert.deepEqual(await cycle(),['alpha','beta']);
  assert.deepEqual(calls.open,['']);
  assert.equal(calls.inventory,3);
});

test('A single external stream is not duplicated and disabling Discover stops random selection', async () => {
  const {state,slots,cycle,calls} = fixture();
  state.list = [];
  state.open = ['external'];
  assert.deepEqual(await cycle(),['external',null]);
  slots[0].spec.fallback = slots[1].spec.fallback = null;
  state.online = ['external'];
  assert.deepEqual(await cycle(),[null,null]);
  assert.deepEqual(calls.open,['']);
});

test('The first Twitch slot borrows from the second after Discover and respects its top priority', async () => {
  const {state,slots,cycle,calls} = fixture();
  slots[1].spec.channels = ['beta','gamma','delta'];
  state.online = ['delta','gamma','beta'];
  state.list = [first];
  assert.deepEqual(await cycle(), ['channel_a','beta']);
  state.inventory = inventory([first.reward]);
  state.now += minute;
  assert.deepEqual(await cycle(), ['gamma','beta']);
  assert.deepEqual(slots.map(s=>s.status.source), ['shared','priority']);
  assert.deepEqual(slots[0].status.live, []);
  assert.deepEqual(slots[1].spec.channels, ['beta','gamma','delta']);
  assert.equal(calls.live.length,2);
  state.online = ['delta','gamma'];
  state.now += minute;
  assert.deepEqual(await cycle(), ['delta','gamma']);
  state.online = ['gamma'];
  assert.deepEqual(await cycle(), [null,'gamma']);
});

test('The second Twitch slot borrows from the first and returns to Discover and its own priorities', async () => {
  const {state,slots,cycle,calls} = fixture();
  state.online = ['another','alpha'];
  state.list = [first];
  state.channels.set(first.game, ['another']);
  state.approved.add('another');
  assert.deepEqual(await cycle(), ['alpha','another']);
  assert.equal(slots[1].status.source,'shared');
  state.now += 4*minute;
  state.channels.set(first.game, ['channel_a']);
  assert.deepEqual(await cycle(), ['alpha','channel_a']);
  assert.equal(slots[1].status.source,'fallback');
  state.online.push('beta');
  assert.deepEqual(await cycle(), ['alpha','beta']);
  assert.equal(calls.inventory,2);
  assert.equal(slots[1].status.source,'priority');
});

test('Fallback respects both cooldowns and avoids duplicates', async () => {
  const {state,slots,cycle} = fixture();
  state.list = [];
  slots[1].spec.channels = ['beta','gamma','delta','epsilon'];
  state.online = [...slots[1].spec.channels];
  slots[1].cooldown.set('beta',start+minute);
  slots[0].cooldown.set('delta',start+minute);
  assert.deepEqual(await cycle(), ['epsilon','gamma']);
  state.now += minute;
  assert.deepEqual(await cycle(), ['gamma','beta']);
});

test('Inventory failures allow shared and random streams without claiming badge eligibility', async () => {
  const {state,slots,cycle,gaming} = fixture();
  slots[1].spec.channels.push('gamma');
  state.online = ['beta','gamma'];
  state.open = ['external'];
  state.inventory = new Error('test');
  assert.deepEqual(await cycle(),['gamma','beta']);
  assert.equal(slots[0].status.source,'shared');
  state.online = ['beta'];
  assert.deepEqual(await cycle(),['external','beta']);
  assert.equal(slots[0].status.source,'open');
  assert.match(gaming.status.message,/Unable to verify Twitch inventory/);
  assert.equal(gaming.status.remaining,null);
  state.inventory = inventory();
  assert.deepEqual(await cycle(),['channel_a','beta']);
});

test('Only Twitch slots can share channels when Discover is off', async () => {
  const slots = config({mode:'watch', intervalSeconds:60, slots:[
    {platform:'twitch',slot:'twitch-1',channels:[],fallback:null},
    {platform:'twitch',slot:'twitch-2',channels:['beta','gamma'],fallback:null},
    {platform:'kick',slot:'kick',channels:['other'],fallback:null}
  ]}).slots.map(makeSlot);
  assert.deepEqual(slots.map(s=>s.spec.id), ['twitch-1','twitch-2','kick']);
  const live = async names=>names;
  const api = batch(slots,{twitch:{live},kick:{live}});
  const pick = s=>selectForSlot(s,slots,api,null,new Set(),start).then(d=>d.target);
  assert.deepEqual(await Promise.all(slots.map(pick)),['gamma','beta','other']);
  slots[1].spec.channels = [];
  assert.equal(await pick(slots[0]),null);
});

test('Badges earned on multiple games or channels count once', () => {
  const list = [first, { ...second, reward: ' APEX\u200b  SIGIL ' }, second, third,
    { ...third, reward: 'Expired', until: start - minute }, { ...third, reward: 'Invalid', minutes: 0 }];
  const summary = compareRewards(list, inventory(['apex sigil', 'RUNEscape santa hat', 'Other'],
    [{ reward: 'Gold Recap', percent: 45 }]), start);
  assert.equal(summary.total, 3);
  assert.equal(summary.earned, 2);
  assert.equal(summary.remaining, 1);
  assert.deepEqual(summary.missing.map(c => [c.reward, c.percent]), [['Gold Recap', 45]]);
});

test('Discover selects emotes and badges while preserving badge-only alerts', async () => {
  const {state,cycle,calls,gaming} = fixture();
  const emote = {...first,kind:'emote',reward:'Wave'};
  state.list = [emote,second,{...third,kind:'game'},{...third,kind:undefined}];
  state.inventory = inventory([], [{reward:emote.reward,percent:65}]);
  assert.deepEqual(await cycle(),['channel_a','channel_b']);
  const g=gaming.status;
  assert.deepEqual(calls.games,[first.game,second.game]);
  assert.deepEqual([g.total,g.earned,g.remaining,g.reward,g.game,g.slot],[1,0,1,second.reward,second.game,'twitch-2']);
  const r=g.rewards;
  assert.deepEqual([r.total,r.earned,r.remaining,r.kind,r.reward,r.progress,r.slot],[2,0,2,'emote','Wave',65,'twitch-1']);
  state.inventory=inventory(['wave',second.reward]);
  state.now+=minute;
  assert.deepEqual(await cycle(),[null,null]);
  assert.equal(g.rewards.earned,2);
  assert.equal(g.earned,1);
  assert.equal(g.reward,null);
  assert.equal(g.rewards.kind,undefined);
  state.online=['alpha','beta'];
  assert.deepEqual(await cycle(),['alpha','beta']);
  assert.equal(g.rewards,null);
});

test('An emote at 100% waits for a manual claim without selecting another stream for it', async () => {
  const {state,cycle,calls,gaming}=fixture(false);
  state.list=[{...first,kind:'emote',autoClaim:false}];
  assert.deepEqual(await cycle(),['channel_a']);
  assert.match(gaming.status.message,/inventory/i);
  assert.doesNotMatch(gaming.status.message,/automatic/i);
  assert.equal(gaming.status.reward,null);
  assert.equal(gaming.status.total,0);
  state.inventory=inventory([],[{reward:first.reward,percent:100}]);
  assert.deepEqual(await cycle(),[null]);
  assert.deepEqual(gaming.status.rewards.pending,[first.reward]);
  assert.equal(gaming.status.rewards.earned,0);
  assert.equal(calls.games.length,1);
  state.inventory=inventory([first.reward]);
  assert.deepEqual(await cycle(),[null]);
  assert.deepEqual(gaming.status.rewards.pending,[]);
  assert.equal(gaming.status.rewards.earned,1);
  state.inventory=new Error();
  await cycle();
  assert.equal(gaming.status.rewards,null);
});

test('An automatic emote at 100% yields to the next campaign without a manual claim prompt',async()=>{
  const {state,cycle,calls,gaming}=fixture(false);
  state.list=[{...first,kind:'emote'},second];
  state.inventory=inventory([],[{reward:first.reward,percent:100}]);
  assert.deepEqual(await cycle(),['channel_b']);
  assert.deepEqual(calls.games,[second.game]);
  assert.deepEqual(gaming.status.rewards.pending,[]);
  assert.equal(gaming.status.rewards.remaining,2);
  assert.equal(gaming.status.remaining,1);
  assert.equal(gaming.status.rewards.kind,'badge');
});

test('Multiple emote tiers in one campaign occupy just one slot', async () => {
  const {state,cycle,gaming}=fixture();
  const emote={...first,kind:'emote',campaignKey:'campaign'};
  state.list=[emote,{...emote,reward:'Second tier',minutes:60},third];
  state.channels.set(first.game,['channel_a','channel_b']);
  assert.deepEqual(await cycle(),['channel_a','channel_c']);
  state.online=['channel_a','channel_c'];
  state.inventory=inventory([first.reward]);
  assert.deepEqual(await cycle(),['channel_a','channel_c']);
  assert.equal(gaming.status.rewards.reward,'Second tier');
  assert.equal(gaming.status.rewards.earned,1);
});

test('Live priorities skip campaigns, inventory and directory checks', async () => {
  const { state, calls, slots, cycle } = fixture();
  state.online = ['beta', 'another', 'alpha'];
  assert.deepEqual(await cycle(), ['alpha', 'beta']);
  state.now += minute;
  state.online = ['beta', 'another'];
  assert.deepEqual(await cycle(), ['another', 'beta']);
  assert.deepEqual(slots.map(s => s.status.source), ['priority', 'priority']);
  assert.equal(calls.live.length, 2);
  assert.equal(calls.pages + calls.list + calls.inventory + calls.verify.length + calls.games.length, 0);
});

test('Each slot stops Discover when a priority returns', async () => {
  const { state, cycle, slots, calls, gaming } = fixture();
  state.channels.set(first.game, ['alpha', 'beta', 'channel_a']);
  state.approved.add('alpha').add('beta');
  state.online = ['beta'];
  assert.deepEqual(await cycle(), ['channel_a', 'beta']);
  assert.deepEqual(calls.verify[0].names, ['channel_a']);
  assert.deepEqual(slots.map(s => s.status.source), ['fallback', 'priority']);
  state.now += minute;
  state.online = ['alpha', 'channel_a'];
  assert.deepEqual(await cycle(), ['alpha', 'channel_a']);
  assert.deepEqual(slots.map(s => s.status.source), ['priority', 'fallback']);
  state.online.push('beta');
  assert.deepEqual(await cycle(), ['alpha', 'beta']);
  assert.equal(calls.inventory, 2);
  assert.equal(gaming.status.reward, null);
});

test('Two slots select distinct badges and streams with one inventory read per cycle', async () => {
  const { state, cycle, calls, gaming } = fixture();
  state.list = [first, { ...first, game: 'Alternative' }, second];
  state.channels.set(second.game, ['channel_a', 'channel_b']);
  assert.deepEqual(await cycle(), ['channel_a', 'channel_b']);
  assert.deepEqual(calls.games, [first.game, second.game]);
  assert.equal(gaming.status.total, 2);
  assert.equal(gaming.status.remaining, 2);
  assert.equal(calls.inventory, 1);
  assert.equal(calls.list, 1);
  state.now += minute;
  state.online = ['channel_a', 'channel_b'];
  assert.deepEqual(await cycle(), ['channel_a', 'channel_b']);
  assert.equal(calls.live.length, 2);
  assert.equal(calls.list, 1);
  assert.equal(calls.inventory, 2);
  state.now += 15 * minute;
  await cycle();
  assert.equal(calls.list, 2);
  assert.equal(calls.inventory, 3);
});

test('One missing badge cannot be selected twice across streams', async () => {
  const { state, cycle, gaming } = fixture();
  state.inventory = inventory([second.reward, third.reward]);
  state.channels.set(first.game, ['channel_a', 'channel_b']);
  assert.deepEqual(await cycle(), ['channel_a', null]);
  assert.equal(gaming.status.reward, first.reward);
  assert.equal(gaming.status.earned, 2);
});

test('A claimed badge changes the campaign even when the original stream stays live', async () => {
  const { state, calls, cycle, gaming } = fixture(false);
  state.inventory = inventory([third.reward], [{ reward: second.reward, percent: 42 }]);
  assert.deepEqual(await cycle(), ['channel_b']);
  assert.equal(gaming.status.progress, 42);
  state.online = ['channel_b'];
  state.now += minute;
  state.inventory = inventory([second.reward, third.reward]);
  assert.deepEqual(await cycle(), ['channel_a']);
  assert.equal(gaming.status.reward, first.reward);
  state.online.push('channel_a');
  state.now += minute;
  state.inventory = inventory([first.reward, second.reward, third.reward]);
  assert.deepEqual(await cycle(), [null]);
  assert.equal(gaming.status.remaining, 0);
  assert.equal(gaming.status.reward, null);
  assert.deepEqual(calls.games, [second.game, first.game]);
});

test('100% progress is not a claim and needs no additional stream', async () => {
  const { state, calls, cycle, gaming } = fixture(false);
  state.list = [first];
  state.inventory = inventory([], [{ reward: first.reward, percent: 100 }]);
  assert.deepEqual(await cycle(), [null]);
  assert.equal(gaming.status.earned, 0);
  assert.equal(gaming.status.remaining, 1);
  assert.equal(calls.games.length, 0);
  assert.match(gaming.status.message, /waiting/i);
  state.now += minute;
  state.inventory = inventory([first.reward]);
  assert.deepEqual(await cycle(), [null]);
  assert.equal(gaming.status.earned, 1);
  assert.equal(gaming.status.remaining, 0);
});

test('An unreliable inventory invalidates previous badge selections', async () => {
  for (const bad of [null, { earned: [] }, new Error('private details')]) {
    const { state, calls, cycle, gaming } = fixture(false);
    assert.deepEqual(await cycle(), ['channel_a']);
    state.now += minute;
    state.online = ['channel_a'];
    state.inventory = bad;
    assert.deepEqual(await cycle(),[null]);
    assert.match(gaming.status.message,/twitch inventory/i);
    assert.doesNotMatch(gaming.status.message,/private/);
    assert.deepEqual(calls.targets, ['channel_a',null]);
    assert.equal(calls.verify.length, 1);
    assert.equal(gaming.status.reward, null);
    assert.equal(gaming.status.remaining, null);
    state.now += minute;
    state.inventory = inventory([first.reward]);
    assert.deepEqual(await cycle(), ['channel_b']);
  }
});

test('An ongoing broadcast still requires channel verification', async () => {
  const { state, cycle } = fixture(false);
  state.list = [first];
  assert.deepEqual(await cycle(), ['channel_a']);
  state.now += minute;
  state.online = ['channel_a'];
  state.approved.clear();
  assert.deepEqual(await cycle(), [null]);
});

test('A second game can offer the same badge when the first has no verified channels', async () => {
  const { state, cycle, gaming, calls } = fixture();
  state.list = [first, campaign(second.game, first.reward, 40)];
  state.approved.delete('channel_a');
  assert.deepEqual(await cycle(), ['channel_b', null]);
  assert.deepEqual(calls.games, [first.game, second.game]);
  assert.equal(gaming.status.total, 1);
  assert.equal(gaming.status.game, second.game);
  state.inventory = inventory([first.reward]);
  state.now += minute;
  assert.deepEqual(await cycle(), [null, null]);
  assert.equal(gaming.status.earned, 1);
  assert.equal(calls.games.length, 2);
});

test('Progress alone cannot verify the claimed badge inventory', async () => {
  const { slots } = fixture(false);
  const page = {
    goto: async () => ({ ok: () => true }),
    evaluate: async () => ({
      observed: true, end: true, height: 900, busy: false, earned: [],
      progress: [{ reward: first.reward, percent: 35 }],
    }),
    waitForTimeout: async () => {},
  };
  const players = { consult: work => work(page) };
  const gaming = new Gaming(players, { catalog: async () => [first], time: () => start });
  let queries = 0;
  const cycle = gaming.cycle(async () => { queries++; return ['channel_a']; });
  const api = batch(slots, { twitch: { live: async () => [] } });
  await assert.rejects(select(slots[0], cycle.forSlot(slots[0], api, new Set()), start), /twitch inventory/i);
  assert.equal(queries, 0);
  assert.equal(gaming.status.checkedAt, null);
});

test('A pending check cannot select a channel after disconnecting', async () => {
  const { cycle, gaming } = fixture(false);
  const entered = Promise.withResolvers(), decision = Promise.withResolvers();
  gaming.verify = async () => { entered.resolve(); return decision.promise; };
  const pending = cycle();
  await entered.promise;
  gaming.reset();
  decision.resolve(['channel_a']);
  assert.deepEqual(await pending, [null]);
  assert.equal(gaming.status.reward, null);
  assert.equal(gaming.status.total, null);
});
