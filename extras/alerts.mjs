// Embedded in the n8n Code node. Never forward URLs, site messages or raw
// errors. Showing validated public channel names requires a separate opt-in.
export function alerts(input, memory, now = Date.now(), includeChannels = false, delivery = null) {
  if (input?.demo === true) return '';
  memory.confirmationsSince ??= now;
  const minute = 60_000;
  const messages = [];
  const issues = memory.issues;
  const stamp = s => typeof s === 'string' ? Date.parse(s) : NaN;
  const fresh = (s, limit) => now - stamp(s) >= -minute && now - stamp(s) <= limit;
  const finish = () => [...new Set(messages)].join('\n\n').slice(0, 3500);

  // Only accept channel slugs from the selected target or a structured skip.
  // Never use the activity log, lists, account data or arbitrary page text.
  const twitchName = value => typeof value === 'string' && /^[a-z0-9_]{3,25}$/.test(value);
  function channel(platform, value) {
    const valid = platform === 'twitch' ? twitchName(value) : typeof value === 'string' && /^[a-z0-9_-]{1,25}$/.test(value);
    if (!valid ||
        /(?:token|secret|password|bearer|apikey|api_key|https?|www)/.test(value) ||
        /^(?:login|logout|settings|drops|inventory|directory|search|videos|browse|dashboard|downloads|account|auth|api|signup|subscriptions|wallet|privacy|oauth|clips|following|categories|rewards|payments|register)$/.test(value)) return '';
    return value;
  }
  // A monitor reset is silent, whereas a verified recovery is a new alert.
  // Pass only structured changes to the optional delivery queue.
  if (delivery) delivery.channel = (platform,value) => includeChannels === true ? channel(platform,value) : '';
  function report(key, message, event) {
    messages.push(message);
    if (delivery) delivery.changes[key] = event;
  }
  function forget(key) {
    delete issues[key];
    if (delivery) delivery.changes[key] = null;
  }

  // An unknown sample never signals recovery. Count distinct samples of the
  // same problem before reporting a transient condition.
  function check(key, issue, message, recovery, confirmations = 1, sample = now, name = '') {
    const previous = issues[key];
    if (issue === null) {
      if (!previous?.active) delete issues[key];
      return;
    }
    if (!issue) {
      if (previous?.active) report(key, recovery, {active:false, resumed:name});
      delete issues[key];
      return;
    }
    if (previous?.active || previous?.sample === sample) return;
    const count = previous?.issue === issue ? previous.count + 1 : 1;
    if (count < confirmations) issues[key] = { issue, count, sample };
    else {
      issues[key] = { active: true };
      report(key, message, {active:true, cause:issue, name});
    }
  }
  const valid = input && !input.error && Array.isArray(input.slots) &&
    Number.isFinite(input.intervalSeconds) && input.intervalSeconds > 0;
  const tolerance = valid ? Math.max(3 * minute, input.intervalSeconds * 3000) : 0;
  const unavailable = !valid || !fresh(input.updatedAt, tolerance);
  check('service', unavailable, 'StreamTurn · Status updates have stopped. Check the local service.',
    'StreamTurn · Status updates have resumed.', 2);
  if (unavailable) return finish();

  // Hourly measurements are optional. Ignore them if never configured.
  const h = input.health;
  const measured = fresh(h?.sampledAt, 90 * minute);
  if (measured) memory.healthAt = stamp(h.sampledAt);
  if (measured || h?.sampledAt || now - memory.healthAt > 90 * minute) {
    check('maintenance', !measured, 'System · Hourly measurements are overdue.',
      'System · Hourly measurements are up to date again.', 2);
  }
  if (measured) {
    const percent = n => Number.isFinite(n) && n >= 0 && n <= 100;
    const high = (n, limit) => percent(n) ? n >= limit : null;
    const {cpuPercent:cpu, memoryPercent:ram, availableMB:mb, diskPercent:disk, pressure} = h;
    const validMB = Number.isFinite(mb) && mb >= 0;
    const low = high(ram, 90) || (validMB && mb < 256);
    check('cpu', high(cpu,90), 'System · CPU usage was at least 90% in the latest sample.',
      'System · CPU usage has returned to normal.');
    check('ram', low ? true : percent(ram) && validMB ? false : null,
      'System · Available memory is low.', 'System · Available memory has returned to normal.');
    check('disk', high(disk,90), 'System · Disk usage has reached 90% or more.',
      'System · Disk usage has returned to normal.');
    check('pressure', high(pressure,5), 'System · Memory pressure is high.',
      'System · Memory pressure has returned to normal.');
  }

  const labels = {'twitch-1':'Twitch 1', 'twitch-2':'Twitch 2', kick:'Kick'};
  const active = [];
  for (const id of Object.keys(labels)) {
    const slot = input.slots.find(s => s?.id === id && s.platform === (id === 'kick' ? 'kick' : 'twitch'));
    if (input.armed !== false && slot?.enabled === true && slot.managed === true && slot.armed !== false)
      active.push(slot);
    else {
      forget(id);
      if (id !== 'kick') forget('switch-' + id);
      delete memory.switches?.[id];
    }
  }
  const phase = input.browserState;
  const connecting = phase === 'connecting';
  const disconnected = phase === 'disconnected' || phase === 'error';
  const watching = !input.standby && phase === 'linked' && active.length > 0;
  const armed = input.armed !== false && input.slots.some(s => s?.enabled === true && s.armed !== false);
  if (armed) {
    check('browser', disconnected || connecting ? phase : watching ? false : null,
      connecting ? 'StreamTurn · Chrome is still connecting. Check the permission prompt.' :
        'StreamTurn · Chrome is disconnected. Check the dashboard.',
      'StreamTurn · Chrome is connected again.', connecting ? 3 : 1);
  } else forget('browser');
  if (!watching) {
    for (const id of Object.keys(labels)) {
      forget(id);
      if (id !== 'kick') forget('switch-' + id);
    }
    delete memory.switches;
    forget('inventory');
    forget('remaining');
    return finish();
  }

  // A skip and its replacement can both occur between two polls. Group
  // consecutive skips and retain only the last timestamp and outcome.
  function reportSwitch(slot, current, playing) {
    const {id, target, playback} = slot;
    const previous = memory.switches?.[id];
    const events = (Array.isArray(slot.confirmations) ? slot.confirmations : []).filter(e =>
      fresh(e?.at, 10 * minute) && stamp(e.at) <= now &&
      twitchName(e.channel) && (e.outcome === 'searching' || e.outcome === 'empty' ||
        (e.outcome === 'playing' && twitchName(e.replacement) && e.channel !== e.replacement)));
    const skipping = events.some(e => e.channel === target);
    const pending = events.filter(e => stamp(e.at) > (previous?.at ?? memory.confirmationsSince));
    const latest = pending.at(-1);
    if (!latest && (!previous || previous.outcome === 'playing' || now - previous.at > 60 * minute)) return skipping;
    const at = latest ? stamp(latest.at) : previous.at;
    const event = latest ?? events.find(e => stamp(e.at) === at);
    let outcome = event?.outcome ?? previous.outcome;
    // An empty search can be followed by verified playback even after the
    // ten-minute event window closes. A selection alone proves nothing.
    if (outcome !== 'playing' && !slot.error && fresh(slot.checkedAt, tolerance)) {
      if (playing && twitchName(target) && !skipping && stamp(playback.checkedAt) > at) outcome = 'playing';
      else if (!target && slot.state === 'No eligible stream') outcome = 'empty';
    }
    let text = '', names = [], next = '';
    if (latest) {
      if (outcome === 'searching' && now - stamp(pending[0].at) < 3 * minute) return skipping;
      names = includeChannels === true ?
        [...new Set(pending.map(e => channel('twitch',e.channel)).filter(Boolean))] : [];
      const skipped = names.slice(0,5).join(', ') + (names.length > 5 ? ' and ' + (names.length - 5) + ' more' : '');
      text = 'Twitch requested content confirmation. StreamTurn skipped ' +
        (skipped || (pending.length === 1 ? 'the channel' : pending.length + ' channels')) + ' for one hour. ';
    } else if (outcome === previous.outcome || outcome === 'searching') return skipping;
    if (outcome === 'playing') {
      if (includeChannels === true) next = event?.outcome === 'playing' ? channel('twitch',event.replacement) : current;
      text += 'Playback resumed' + (next ? ' on ' + next : '') + '.';
    } else if (outcome === 'empty') {
      text += 'No other eligible stream is available yet.';
    } else {
      text += 'Still looking for another stream.';
    }
    memory.switches ??= {};
    memory.switches[id] = {at, outcome};
    report('switch-' + id, labels[id] + ' · ' + text, {at, outcome, skipped:names.slice(0,5), replacement:next});
    if (fresh(slot.checkedAt, tolerance) &&
        (playing || (!target && slot.state === 'No eligible stream' && !slot.error))) forget(id);
    return skipping;
  }

  for (const slot of active) {
    const {id, state:s, target, checkedAt, platform, source, playback} = slot;
    const selected = ['priority','fallback','open',platform === 'kick' ? 'category' : 'shared'].includes(source);
    const current = selected && fresh(checkedAt, tolerance) ? channel(platform,target) : '';
    const name = includeChannels === true && current;
    const playing = s === 'Playing' && target && !slot.error && Number.isFinite(playback?.seconds) &&
      playback.seconds >= 1 && fresh(playback.checkedAt, tolerance) && stamp(playback.checkedAt) <= now;
    const skipping = platform === 'twitch' && reportSwitch(slot,current,playing);
    let issue, problem, confirmations = 2, sample = stamp(checkedAt);
    if (!fresh(checkedAt, tolerance)) {
      issue = 'stale'; problem = 'Status checks are overdue.'; sample = now;
    } else if (id === 'kick' && slot.error && !target && s === 'No eligible stream') {
      issue = 'empty'; problem = 'Discover found no live channel in your category or across Kick. StreamTurn will keep checking.';
    } else if (slot.error) {
      issue = 'error'; problem = 'Status check failed. Review the dashboard and your sign-in.';
    } else if (s === 'Confirmation required in browser' && !skipping) {
      issue = 'gate'; problem = 'Chrome needs your confirmation.'; confirmations = 1;
    } else if (s === 'Player stalled, retry limit reached') {
      issue = 'limit'; problem = 'The player is still stalled after repeated attempts.'; confirmations = 1;
    } else if (s === 'Tab needs recovery' || s === 'Session disconnected') {
      issue = 'page'; problem = 'Page unavailable. Check Chrome.';
    } else if (target && s === 'Paused') {
      issue = 'paused'; problem = 'Playback is still paused.'; confirmations = 3;
    } else if (target && ['Waiting for player','Buffering','Checking playback',
        'Checking player','Starting video','Twitch error #3','Kick resume requested'].includes(s)) {
      issue = 'stalled'; problem = 'Playback has not resumed. Check the player.'; confirmations = 4;
    }
    const healthy = playing || (!target && s === 'No eligible stream');
    const reason = playing && name ? ' Playing on ' + name + '.' : '';
    check(id, issue || (healthy ? false : null), labels[id] + (name ? ' · ' + name : '') + ' · ' + problem,
      labels[id] + ' · Status checks have returned to normal.' + reason, confirmations, sample, name);
  }
  if (!active.some(s => s.platform === 'twitch')) {
    forget('inventory');
    forget('remaining');
    return finish();
  }
  const g = input.gaming;
  const known = g && fresh(g.checkedAt, tolerance) &&
    [g.remaining,g.total,g.earned].every(n => Number.isSafeInteger(n) && n >= 0) &&
    g.total === g.earned + g.remaining;
  const failed = /^Unable to verify Twitch (?:campaigns|inventory)\./.test(g?.message || '');
  check('inventory', known ? false : failed ? true : null,
    'Twitch Gaming · Unable to verify badges. Check your Twitch sign-in.',
    'Twitch Gaming · Badge checks have resumed.', 3, stamp(input.updatedAt));
  if (known) {
    if (g.remaining > 0 && g.remaining !== memory.remaining) {
      const missing = g.remaining === 1 ? '1 watch-time badge' : g.remaining + ' watch-time badges';
      report('remaining', 'Twitch Gaming · ' + missing + ' missing out of ' + g.total + ' in active campaigns.', {});
    }
    memory.remaining = g.remaining;
  }
  return finish();
}
