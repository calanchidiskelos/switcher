import { test } from 'node:test';
import assert from 'node:assert/strict';
import { batch, config, makeSlot, select, selectForSlot, validName } from './core.mjs';

const twitch = { slot: 'twitch-1', platform: 'twitch', channels: ['alpha', 'beta'] };
const kick = { slot: 'kick', platform: 'kick', channels: ['demo-tv'] };
const options = { mode: 'watch', intervalSeconds: 60, slots: [twitch, kick] };
const slotsOf = (...slots) => config({ ...options, slots }).slots.map(makeSlot);
const mockApi = (online, candidates) => ({
  async live() { return new Set(online); },
  async discover() {
    assert.ok(candidates, 'No fallback search expected.');
    return candidates;
  },
});

test('Three slots keep separate identities, priorities and histories', () => {
  const [first, second, third] = slotsOf(
    { ...twitch, channels: [' Alpha ', 'Beta', 'ALPHA'], points: true, declineCookies: true },
    { ...twitch, slot: 'twitch-2', channels: ['beta', 'alpha'], fallback: ' Chess ' },
    { ...kick, points: true, declineCookies: true, fallback: ' ' },
  );
  assert.deepEqual([first, second, third].map(s => s.status.id), ['twitch-1','twitch-2','kick']);
  assert.equal(first.spec.enabled, true);
  assert.equal(first.spec.declineCookies, true);
  assert.equal(second.spec.declineCookies, false);
  assert.equal(third.spec.declineCookies, false);
  assert.deepEqual(first.spec.channels, ['alpha', 'beta']);
  assert.deepEqual(second.spec.channels, ['beta', 'alpha']);
  assert.equal(first.spec.points, true);
  assert.equal(third.spec.points, false);
  assert.equal(first.spec.fallback, null);
  assert.equal(second.spec.fallback, 'Chess');
  assert.equal(third.spec.fallback, '');
  first.cooldown.set('beta', 100);
  first.recent.set('alpha', 0);
  assert.equal(second.cooldown.size, 0);
  assert.equal(second.recent.size, 0);
});

test('Only supported slots with matching platforms are accepted', () => {
  assert.throws(() => slotsOf(twitch, twitch));
  assert.throws(() => slotsOf({ ...kick, slot: 'twitch-2' }));
  assert.throws(() => slotsOf({ ...twitch, slot: 'kick' }));
  assert.doesNotThrow(() => slotsOf({ ...twitch, slot: 'twitch-2', channels: [] }));
  for (const slot of ['../test', 'A B', 'WithCapitals', 'twitch-3', 3, undefined]) {
    assert.throws(() => slotsOf({ ...twitch, slot }));
  }
});

test('Invalid modes, intervals and settings fail before any request', () => {
  assert.doesNotThrow(() => config({ ...options, mode: 'watch', intervalSeconds: 600 }));
  for (const bad of [{ mode: 'other' }, { slots: [] }, ...[59, 601, 60.5, '60'].map(intervalSeconds => ({ intervalSeconds }))]) {
    assert.throws(() => config({ ...options, ...bad }));
  }
  for (const bad of [
    { enabled: 1 }, { declineCookies: 'true' }, { platform: 'toString' }, { channels: 'alpha' },
    { channels: ['https://kick.com/alpha'] }, { channels: ['@alpha'] },
    { fallback: 'x'.repeat(81) }, { fallback: false }, { points: 'true' },
  ]) assert.throws(() => slotsOf({ ...twitch, ...bad }));
});

test('Channel names follow platform rules', () => {
  assert.equal(validName('kick', 'demo-tv'), true);
  assert.equal(validName('twitch', 'demo-tv'), false);
  assert.equal(validName('twitch', 'a_b'), true);
  assert.equal(validName('twitch', 'ab'), false);
  for (const platform of ['twitch', 'kick']) {
    for (const name of ['', 'settings', 'login', 'foo/bar', 'bar?x', 'abc#x', 'x'.repeat(26), null]) {
      assert.equal(validName(platform, name), false);
    }
  }
});

test('One check per platform includes the current fallback stream', async () => {
  const slots = slotsOf(twitch, { ...twitch, slot: 'twitch-2', channels: ['beta', 'third'] }, kick);
  slots[0].status.target = 'extra';
  const calls = [];
  const client = { async live(names) { calls.push(names); return names; } };
  const api = batch(slots, { twitch: client, kick: client });
  const [a, b, c] = await Promise.all([api.live('twitch'), api.live('twitch'), api.live('kick')]);
  assert.equal(calls.length, 2);
  assert.deepEqual(a, new Set(['alpha', 'beta', 'third', 'extra']));
  assert.deepEqual(c, new Set(['demo-tv']));
  a.clear();
  assert.equal(b.size, 4);
  assert.deepEqual(await batch(slotsOf({ ...kick, channels: [] }), {}).live('kick'), new Set());
});

test('Disabled slots neither issue requests nor lend or reserve channels', async () => {
  const slots = slotsOf({ ...twitch, channels: [] }, { ...twitch, slot: 'twitch-2', enabled: false });
  const [active, disabled] = slots;
  disabled.status.target = 'extra';
  const api = batch(slots, { twitch: { live: () => assert.fail('Unexpected request for a disabled slot') } });
  const empty = { target:null, source:null, live:[] };
  assert.deepEqual(await selectForSlot(disabled, slots, {}, {}, new Set()), empty);
  assert.deepEqual(await api.live('twitch'), new Set());
  assert.deepEqual(await selectForSlot(active, slots, mockApi(['alpha','beta']), null, new Set()), empty);
  active.spec.fallback = '';
  assert.equal((await selectForSlot(active, slots, mockApi([], ['alpha']), null, new Set())).target, 'alpha');
});

test('Fallback searches are shared only within the same platform, category and cycle', async () => {
  const calls = [];
  const client = { async discover(category) { calls.push(category); return ['third']; } };
  const clients = { twitch: client, kick: client };
  const api = batch([], clients);
  await Promise.all([api.discover('twitch', 'Chess'), api.discover('twitch', 'Chess'),
    api.discover('kick', 'Chess'), api.discover('kick', '')]);
  await batch([], clients).discover('kick', '');
  assert.deepEqual(calls, ['Chess', 'Chess', '', '']);
});

test('Each slot respects its own priority list when a cooldown expires', async () => {
  const [first, second] = slotsOf(twitch, { ...twitch, slot: 'twitch-2', channels: ['beta', 'alpha'] });
  const api = mockApi(['beta', 'alpha']);
  assert.deepEqual(await select(first, api, 1), { target: 'alpha', source: 'priority', live: ['alpha', 'beta'] });
  assert.equal((await select(second, api, 1)).target, 'beta');
  first.cooldown.set('alpha', 100);
  assert.equal((await select(first, api, 99)).target, 'beta');
  assert.equal((await select(first, api, 100)).target, 'alpha');
  assert.equal(first.cooldown.size, 0);
  assert.deepEqual(await select(first, mockApi([])), { target: null, source: null, live: [] });
});

test('A fallback stream stays selected until a priority channel returns', async () => {
  const [slot] = slotsOf({ ...twitch, fallback: 'Chess' });
  Object.assign(slot.status, { target: 'extra', source: 'fallback' });
  assert.deepEqual(await select(slot, mockApi(['extra'],['extra','newlive'])), { target: 'extra', source: 'fallback', live: [] });
  assert.equal((await select(slot, mockApi(['extra'],[]))).target,null);
  assert.equal((await select(slot, mockApi(['extra', 'beta']))).target, 'beta');
});

test('Exclude reserved routes, paused channels and offline priorities, avoiding recent visits when possible', async () => {
  const [slot] = slotsOf({ ...kick, fallback: '' });
  slot.cooldown.set('skip', 200);
  slot.recent.set('seen', 50);
  const api = mockApi([], ['skip', 'login', 'demo-tv', '../bad', 'seen', 'fresh', 'last']);
  assert.deepEqual(await select(slot, api, 100, () => 0.9), { target: 'last', source: 'fallback', live: [] });
  assert.equal((await select(slot, api, 101, () => 0)).target, 'fresh');
  assert.equal((await select(slot, api, 102, () => 0)).target, 'seen');
  assert.equal((await select(slot, mockApi([], []), 103)).target, null);
});

test('Fallback history holds up to fifty channels for one day', async () => {
  const [slot] = slotsOf({ ...twitch, fallback: 'Chess' });
  for (let n = 0; n < 51; n++) await select(slot, mockApi([], ['demo_channel' + n]), n);
  assert.equal(slot.recent.size, 50);
  assert.equal(slot.recent.has('demo_channel0'), false);
  await select(slot, mockApi(['alpha']), 86_400_050);
  assert.equal(slot.recent.size, 0);
});

test('API errors leave the current selection unchanged', async () => {
  const slots = slotsOf({ ...twitch, fallback: '' });
  const [slot] = slots;
  Object.assign(slot.status, { target: 'beta', source: 'priority' });
  const error = new Error('offline test');
  const failed = batch(slots, { twitch: { async live() { throw error; } } });
  await assert.rejects(select(slot, failed), error);
  assert.equal(slot.status.target, 'beta');
  assert.equal((await select(slot, mockApi(['alpha']))).target, 'alpha');
});

test('Kick checks the list, unclaimed Drops, category, then all streams and reuses category results',async()=>{
  const slots=slotsOf({...kick,fallback:'Example Game'});
  const [slot]=slots, calls=[];
  let live=[], local=[], eligible=[], global=['elsewhere'];
  const client={
    live:async()=>live,
    categories:async category=>{calls.push(category);return category?local:global;},
    verify:async()=>eligible
  };
  const check=async (occupied=[])=>{
    const result=await selectForSlot(slot,slots,batch(slots,{kick:client}),null,new Set(occupied),100,()=>0);
    Object.assign(slot.status,result);
    return [result.target,result.source];
  };
  assert.deepEqual(await check(),['elsewhere','open']);
  assert.deepEqual(calls.splice(0),['Example Game','']);
  local=['ordinary','reward'];
  assert.deepEqual(await check(),['ordinary','category']);
  assert.deepEqual(calls.splice(0),['Example Game']);
  local.reverse();
  live=['ordinary','reward'];
  assert.deepEqual(await check(),['ordinary','category']);
  eligible=['unknown','reward'];
  assert.deepEqual(await check(),['reward','fallback']);
  eligible=[];
  assert.deepEqual(await check(),['reward','category']);
  live=['demo-tv'];
  calls.length=0;
  assert.deepEqual(await check(),['demo-tv','priority']);
  assert.deepEqual(calls,[]);
  live=[];
  slot.cooldown.set('reward',101);
  local.push('login','demo-tv','../no');
  assert.deepEqual(await check(['ordinary']),['elsewhere','open']);
  global=[];
  const empty=await selectForSlot(slot,slots,batch(slots,{kick:client}),null,new Set(['ordinary']),100);
  assert.equal(empty.target,null);
  assert.match(empty.error,/Kick/);
  slot.spec.fallback=null;
  calls.length=0;
  const off=await selectForSlot(slot,slots,batch(slots,{kick:client}),null,new Set(),100);
  assert.deepEqual(off,{target:null,source:null,live:[]});
  assert.deepEqual(calls,[]);
});

test('A direct offline check overrides Kick Drops, category and global results',async()=>{
  for(const [eligible,local,global,target,source] of [
    [['ended','other'],['ended','other'],[],'other','fallback'],
    [['ended'],['ended','other'],[],'other','category'],
    [[],['ended','other'],[],'other','category'],
    [[],['ended'],['ended','other'],'other','open'],
    [['ended'],['ended'],['ended'],null,null],
  ]) {
    const slots=slotsOf({...kick,channels:[],fallback:'Example Game'}), [slot]=slots;
    Object.assign(slot.status,{target:'ended',source:'category'});
    const calls=[];
    const api=batch(slots,{kick:{
      live:async names=>{calls.push(names);return [];},
      categories:async category=>category?local:global,
      verify:async()=>eligible,
    }});
    const result=await selectForSlot(slot,slots,api,null,new Set(),100,()=>0);
    assert.deepEqual([result.target,result.source],[target,source]);
    assert.deepEqual(calls,[['ended']]);
    if(!target) assert.match(result.error,/Kick/);
  }
});

test('Kick rechecks stale directory entries and accepts them once live again',async()=>{
  const slots=slotsOf({...kick,channels:[],fallback:'Example Game'}), [slot]=slots;
  Object.assign(slot.status,{target:'ended',source:'fallback'});
  const check=async online=>{
    const api=batch(slots,{kick:{
      live:async names=>names.filter(name=>online.includes(name)),
      categories:async()=>['ended','other'],
      verify:async()=>['ended'],
    }});
    const result=await selectForSlot(slot,slots,api,null,new Set(),100,()=>0);
    Object.assign(slot.status,result);
    return [result.target,result.source];
  };
  assert.deepEqual(await check([]),['other','category']);
  assert.deepEqual(await check(['other']),['other','category']);
  assert.deepEqual(await check(['other','ended']),['ended','fallback']);
});

test('Kick does not mask a category API failure with a global search',async()=>{
  const slots=slotsOf({...kick,fallback:'Example Game'});
  const api=batch(slots,{kick:{live:async()=>[],verify:async()=>[],
    categories:async category=>{if(category) throw Error('Network failed');return ['elsewhere'];}}});
  await assert.rejects(selectForSlot(slots[0],slots,api,null,new Set()),/Network failed/);
});
