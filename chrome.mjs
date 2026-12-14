import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {Players, channelAt} from './browser.mjs';

const dashboard = 'http://127.0.0.1:17842/';
export const prefix = dashboard + 'slot/';
const offline = 'Chrome is not connected.';
const missing = 'Open exactly one tab in Chrome at ' + dashboard + ' to connect.';
const unavailable = 'Background pages are unavailable. Try Visible tabs.';
const failure = message => Object.assign(new Error(message), {local:true});
const ignore = async task => { try { await task(); } catch { /* Session already closed. */ } };

async function connectChrome() {
  const {chromium} = await import('playwright-core');
  return chromium.connectOverCDP('remote-debugging://chrome', {noDefaults:true, timeout:85000});
}

function dashboardOpen(s) {
  return s.browser.isConnected() && !s.host.isClosed() && s.host.url() === dashboard;
}

async function targetOf(ctx, page) {
  const cd = await ctx.newCDPSession(page);
  try { return (await cd.send('Target.getTargetInfo')).targetInfo; }
  finally { await ignore(() => cd.detach()); }
}

// Leave tabs open if the user has navigated to another site.
function releasable(page, spec) {
  const url = page.url();
  if (url === 'about:blank') return true;
  if (spec) return Boolean(channelAt(spec.platform, url));
  return /^https:\/\/(?:www\.twitch\.tv\/(?:directory\/|drops\/(?:campaigns|inventory)(?:[?#/]|$))|kick\.com\/(?:category|browse|drops)\/)/.test(url);
}

async function release(s, page) {
  const record = s.owned.get(page);
  if (!record) return;
  s.owned.delete(page);
  if (page.isClosed()) return;
  if (s.hidden) await ignore(() => s.root.send('Target.closeTarget', {targetId:record.id}));
  else if (releasable(page, record.spec)) await ignore(() => page.close());
}

async function dispose(s, lost = false) {
  if (!s?.browser) return;
  if (s.host) {
    s.host.off('close', s.onLoss);
    s.host.off('framenavigated', s.onNavigation);
  }
  s.browser.off('disconnected', s.onDisconnect);
  if (!lost) await Promise.allSettled([...s.owned.keys()].map(page => release(s, page)));
  s.owned.clear();
  if (s.root) await ignore(() => s.root.detach());
  if (s.monitor) await ignore(() => s.monitor.detach());
  // For a CDP connection, this disconnects the client and leaves Chrome open.
  if (!lost) await ignore(() => s.browser.close());
}

// Playwright support for experimental "other" targets is global.
// Enable it for one page at a time and always verify the target ID.
let creating = Promise.resolve();
function hiddenPage(s, active) {
  const next = creating.then(async () => {
    active();
    const marker = prefix + randomUUID();
    const before = new Set(s.ctx.pages());
    const old = process.env.PW_CHROMIUM_ATTACH_TO_OTHER;
    let id, verified = false;
    try {
      process.env.PW_CHROMIUM_ATTACH_TO_OTHER = '1';
      const {targetId} = await s.root.send('Target.createTarget', {
        url:marker, hidden:true, background:true, browserContextId:s.contextId,
      });
      if (!targetId || targetId === s.hostId) throw failure(unavailable);
      id = targetId;
      const {targetInfo} = await s.root.send('Target.getTargetInfo', {targetId});
      if (targetInfo.targetId !== id || targetInfo.browserContextId !== s.contextId) throw failure(unavailable);
      if (targetInfo.type !== 'other') {
        if (targetInfo.type !== 'page') throw failure(unavailable);
        const win = await s.root.send('Browser.getWindowForTarget', {targetId}).catch(() => null);
        if (win) throw failure(unavailable);
      }
      const deadline = Date.now() + 8500;
      while (Date.now() < deadline) {
        active();
        const candidates = s.ctx.pages().filter(p => !before.has(p) && p.url() === marker);
        if (candidates.length > 1) throw failure(unavailable);
        if (!candidates.length) { await delay(100); continue; }
        const page = candidates[0];
        if (page.context() !== s.ctx || page.isClosed()) throw failure(unavailable);
        const info = await targetOf(s.ctx, page);
        active();
        if (info.targetId !== id || info.browserContextId !== s.contextId ||
            info.url !== marker || page.url() !== marker) throw failure(unavailable);
        verified = true;
        return {page, id};
      }
      throw failure(unavailable);
    } finally {
      if (old === undefined) delete process.env.PW_CHROMIUM_ATTACH_TO_OTHER;
      else process.env.PW_CHROMIUM_ATTACH_TO_OTHER = old;
      if (id && !verified) await ignore(() => s.root.send('Target.closeTarget', {targetId:id}));
    }
  });
  creating = next.catch(() => {});
  return next;
}

export class ChromePlayers extends Players {
  constructor({events = () => {}, connect = connectChrome} = {}) {
    super();
    this.events = events;
    this.connect = connect;
    this.session = null;
    this.phase = 'standby';
    this.panelOnly = true;
    this.message = 'Open the dashboard in Chrome and connect.';
  }

  async start(specs, panelOnly = false) {
    if (this.session) throw failure('A session is already active.');
    const s = {
      hidden:Boolean(panelOnly), owned:new Map(), pending:new Map(),
      specs:new Map(specs.map(spec => [spec.id, spec])), queue:Promise.resolve(),
    };
    if (s.specs.size !== specs.length || specs.some(x => !['twitch','kick'].includes(x.platform)))
      throw failure('Invalid tab configuration.');
    this.session = s;
    this.panelOnly = s.hidden;
    this.phase = 'connecting';
    this.message = 'Approve the request in Chrome within 85 seconds.';
    try {
      s.browser = await this.connect();
      if (this.session !== s) {
        await ignore(() => s.browser.close());
        throw failure(offline);
      }
      s.onDisconnect = () => this.stop(s, 'disconnected', 'Chrome disconnected. Reconnect from the dashboard.', true);
      s.onLoss = () => this.stop(s, 'disconnected', 'Dashboard closed. Open it again to reconnect.');
      s.onNavigation = frame => {
        if (frame === s.host.mainFrame() && !dashboardOpen(s)) s.onLoss();
      };
      s.browser.once('disconnected', s.onDisconnect);
      const panels = s.browser.contexts().flatMap(c => c.pages()).filter(p => !p.isClosed() && p.url() === dashboard);
      if (panels.length !== 1) throw failure(missing);
      s.host = panels[0];
      s.ctx = s.host.context();
      s.host.once('close', s.onLoss);
      s.host.on('framenavigated', s.onNavigation);
      s.monitor = await s.ctx.newCDPSession(s.host);
      const {targetInfo} = await s.monitor.send('Target.getTargetInfo');
      if (!targetInfo?.browserContextId || !targetInfo.targetId || targetInfo.url !== dashboard ||
          (targetInfo.type && targetInfo.type !== 'page')) throw failure(missing);
      s.contextId = targetInfo.browserContextId;
      s.hostId = targetInfo.targetId;
      this.requireSession(s);
      if (s.hidden) s.root = await s.browser.newBrowserCDPSession();
      for (const spec of specs) await this.openPage(s, spec);
      this.requireSession(s);
      this.phase = 'linked';
      this.message = s.hidden ? 'Chrome connected. Streams are running in the background.' : 'Chrome connected. Stream tabs are visible.';
      this.events();
    } catch (error) {
      const message = error?.local ? error.message :
        s.contextId && s.hidden ? unavailable : 'Check that Chrome is open and allows local connections.';
      if (this.session === s) await this.stop(s, 'error', message);
      throw failure(message);
    }
  }

  requireSession(s) {
    if (!s || this.session !== s || !dashboardOpen(s)) throw failure(offline);
  }

  async openPage(s, spec) {
    this.requireSession(s);
    let page, id;
    if (s.hidden) {
      ({page, id} = await hiddenPage(s, () => this.requireSession(s)));
    } else {
      const before = new Set(s.ctx.pages());
      page = spec ? await s.ctx.newPage() : await s.ctx.newPage({background:true});
      // Never reuse an existing tab, even a blank one.
      if (before.has(page) || page === s.host || page.context() !== s.ctx || page.url() !== 'about:blank')
        throw failure('Chrome did not confirm a new tab.');
    }
    s.owned.set(page, {spec, id});
    page.once('close', () => s.owned.delete(page));
    try {
      this.requireSession(s);
      if (s.hidden) {
        await page.setViewportSize({width:1280, height:800});
        this.requireSession(s);
        await page.goto('about:blank', {timeout:6000});
      } else {
        const info = await targetOf(s.ctx, page);
        if (info.browserContextId !== s.contextId || !info.targetId || info.targetId === s.hostId ||
            info.url !== 'about:blank') throw failure('Could not verify the context of the new tab.');
      }
      this.requireSession(s);
      if (page.isClosed() || page.url() !== 'about:blank') throw failure('Tab unavailable.');
      if (spec) {
        this.pages.set(spec.id, page);
        this.health.delete(spec.id);
        page.once('crash', () => release(s, page));
      }
      return page;
    } catch (error) {
      await release(s, page);
      throw error;
    }
  }

  async pageFor(spec) {
    const s = this.session;
    if (this.phase !== 'linked') throw failure(offline);
    this.requireSession(s);
    const known = s.specs.get(spec.id);
    if (!known || known.platform !== spec.platform) throw failure('Unknown tab.');
    const page = this.pages.get(spec.id);
    if (page && !page.isClosed() && s.owned.has(page)) return page;
    if (!s.pending.has(spec.id)) {
      const pending = this.openPage(s, known).finally(() => s.pending.delete(spec.id));
      s.pending.set(spec.id, pending);
    }
    return s.pending.get(spec.id);
  }

  async consult(read, language = 'en-US,en;q=0.9') {
    const s = this.session;
    if (!s || this.phase !== 'linked') throw failure(offline);
    const task = async () => {
      const page = await this.openPage(s);
      try {
        await page.setExtraHTTPHeaders({'Accept-Language':language});
        this.requireSession(s);
        if (page.url() !== 'about:blank') throw failure('This tab is in use.');
        return await read(page);
      } finally { await release(s, page); }
    };
    s.queue = s.queue.then(task, task);
    return s.queue;
  }

  async verify(platform, category, names) {
    if (!names.length) return [];
    if (!['twitch','kick'].includes(platform)) throw failure('Invalid platform.');
    const check = platform === 'kick' ? (await import('./kick-rewards.mjs')).kickRewards
      : (await import('./twitch-rewards.mjs')).twitchRewards;
    return this.consult(page => check(page, category, names), 'en-US,en;q=0.9');
  }

  async stop(s, phase, message, lost = false) {
    if (s !== this.session) return;
    this.session = null;
    this.phase = phase;
    this.message = message;
    this.pages.clear();
    this.health.clear();
    if (s) await dispose(s, lost);
    if (!this.session && phase !== 'standby') this.events();
  }

  async close() {
    await this.stop(this.session, 'standby', 'Automation paused. Chrome and your other tabs remain open.');
  }
}
