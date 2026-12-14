import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {ChromePlayers, prefix} from './chrome.mjs';

const dashboard = 'http://127.0.0.1:17842/';
const specs = [{platform:'twitch',id:'a'},{platform:'kick',id:'b'}];

// Local Chrome and CDP mocks. No external connections.
function fixture({panels = 1, mismatch, newPageIsOld = false} = {}) {
  const browser = new EventEmitter();
  const created = [], old = [], detached = [], hiddenCalls = [];
  let connected = true;
  const tabs = new Map();
  const ctx = {
    pages: () => [...tabs.values()].filter(p => !p.isClosed()),
    newPage: async () => newPageIsOld ? old[0] : add('about:blank', created),
    newCDPSession: async page => {
      if (old.includes(page)) throw Error('Unauthorized tab.');
      return {
        async send(method) {
          assert.equal(method, 'Target.getTargetInfo');
          return {targetInfo:{
            targetId:page.id, type:page.type, url:page.url(),
            browserContextId:page.type === 'other' && mismatch === 'target' ? 'wrong' : 'active',
          }};
        },
        async detach() { detached.push(page.id); },
      };
    },
  };
  function add(url, group, type = 'page') {
    const id = 'id-' + tabs.size;
    let closed = false;
    const page = Object.assign(new EventEmitter(), {
      id, type, touches:0,
      url:() => url, isClosed:() => closed, context:() => ctx, mainFrame:() => page,
      async close() { page.touches++; closed = true; page.emit('close'); },
      async goto(next) { page.touches++; page.move(next); },
      move(next) { url = next; page.emit('framenavigated', page); },
      async setViewportSize(size) { page.touches++; assert.deepEqual(size, {width:1280, height:800}); },
      async setExtraHTTPHeaders(headers) { page.touches++; assert.ok(headers['Accept-Language']); },
    });
    tabs.set(id,page);
    group.push(page);
    return page;
  }
  for (const url of ['about:blank','http://localhost:17842/',dashboard+'?other',prefix+'old','https://example.org/']) add(url, old);
  const hosts = [];
  for (let i=0; i<panels; i++) add(dashboard, hosts);
  browser.isConnected = () => connected;
  browser.contexts = () => [ctx];
  browser.close = async () => { connected = false; browser.emit('disconnected'); };
  browser.newBrowserCDPSession = async () => ({
    async send(method, params) {
      if (method === 'Target.createTarget') {
        hiddenCalls.push(params);
        assert.deepEqual(params, {url:params.url, hidden:true, background:true, browserContextId:'active'});
        assert.ok(params.url.startsWith(prefix));
        if (mismatch === 'rejected') throw Error('unrelated context');
        return {targetId:add(params.url, created, 'other').id};
      }
      if (method === 'Target.getTargetInfo') return {targetInfo:{
        targetId:params.targetId, type:mismatch === 'window' ? 'page' : 'other',
        browserContextId:mismatch === 'context' ? 'wrong' : 'active',
      }};
      if (method === 'Browser.getWindowForTarget') return {windowId:3};
      if (method === 'Target.closeTarget') {
        const page = tabs.get(params.targetId);
        assert.ok(created.includes(page));
        return page.close();
      }
      throw Error('Unexpected method.');
    },
    async detach() { detached.push('root'); },
  });
  const players = new ChromePlayers({connect:async () => browser});
  const untouched = () => assert.ok([...old,...hosts].every(page => !page.touches));
  return {players, browser, hosts, old, created, detached, hiddenCalls, untouched};
}

for (const hidden of [false, true]) {
  const mode = hidden ? 'dashboard only' : 'visible tabs';
  test(mode + ' · requires exactly one tab with the exact dashboard URL', async () => {
    for (const panels of [0,2]) {
      const {players, created, browser, untouched} = fixture({panels});
      await assert.rejects(players.start(specs, hidden), /exactly one tab/);
      assert.equal(players.phase,'error');
      assert.equal(created.length,0);
      assert.equal(browser.isConnected(),false);
      untouched();
    }
  });
  test(mode + ' · creates only the requested tabs, replaces closed tabs and releases temporary ones', async () => {
    const {players, created, detached, hiddenCalls, hosts, untouched} = fixture();
    await players.start(specs, hidden);
    assert.equal(players.phase,'linked');
    assert.equal(players.panelOnly,hidden);
    assert.equal(hiddenCalls.length,hidden ? 2 : 0);
    assert.equal(await players.pageFor(specs[0]),created[0]);
    await created[0].close();
    const two = await Promise.all([players.pageFor(specs[0]),players.pageFor(specs[0])]);
    assert.equal(two[0],two[1]);
    assert.equal(created.length,3);
    const failing = players.consult(async page => {
      await page.goto('https://www.twitch.tv/drops/campaigns');
      throw Error('offline');
    });
    const next = players.consult(async () => created[3].isClosed());
    await assert.rejects(failing,/offline/);
    assert.equal(await next,true);
    assert.equal(created.length,5);
    await players.close();
    assert.ok(created.every(page => page.isClosed()));
    assert.equal(players.phase,'standby');
    assert.ok(detached.includes(hosts[0].id));
    assert.equal(detached.includes('root'),hidden);
    untouched();
  });
}

test('dashboard only · no fallback when target verification fails', async () => {
  const old = process.env.PW_CHROMIUM_ATTACH_TO_OTHER;
  for (const mismatch of ['context','target','window','rejected']) {
    const {players, created, detached, untouched} = fixture({mismatch});
    await assert.rejects(players.start(specs,true), /Visible tabs/);
    assert.ok(created.every(p => p.type === 'other' && p.isClosed()));
    assert.ok(detached.includes('root'));
    assert.equal(process.env.PW_CHROMIUM_ATTACH_TO_OTHER,old);
    untouched();
  }
});

test('never reuses an existing tab, even a blank one', async () => {
  const {players, untouched} = fixture({newPageIsOld:true});
  await assert.rejects(players.start(specs,false),/new tab/);
  untouched();
});

test('leaves repurposed tabs open and stops when the dashboard navigates away', async () => {
  const {players, hosts, created, untouched} = fixture();
  await players.start(specs,false);
  created[0].move('https://example.org/');
  await players.consult(async p => p.move('https://example.org/'));
  hosts[0].move('https://example.org/');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(players.phase,'disconnected');
  assert.equal(created[0].isClosed(),false);
  assert.equal(created[1].isClosed(),true);
  assert.equal(created[2].isClosed(),false);
  await assert.rejects(players.pageFor(specs[0]));
  untouched();
});

test('browser disconnection stops checks without automatic reconnection', async () => {
  const {players, browser, created, untouched} = fixture();
  await players.start(specs,false);
  await browser.close();
  assert.equal(players.phase,'disconnected');
  await assert.rejects(players.consult(async () => {}));
  assert.equal(created.length,2);
  assert.ok(created.every(page => !page.isClosed()));
  untouched();
});

test('late approval after cancellation opens no tabs', async () => {
  const {players, browser, created, untouched} = fixture();
  const request = Promise.withResolvers();
  players.connect = () => request.promise;
  const started = players.start(specs,false);
  await players.close();
  request.resolve(browser);
  await assert.rejects(started);
  assert.equal(created.length,0);
  assert.equal(browser.isConnected(),false);
  assert.equal(players.phase,'standby');
  untouched();
});
