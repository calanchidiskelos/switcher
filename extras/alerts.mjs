// Embedded in the n8n Code node. Never forward URLs, channel names, site
// messages or raw errors from the local service.
export function alerts(input, memory, now = Date.now()) {
  if (input?.demo === true) return '';
  const minute = 60_000;
  const messages = [];
  const issues = memory.issues;
  const stamp = s => typeof s === 'string' ? Date.parse(s) : NaN;
  const fresh = (s, limit) => now - stamp(s) >= -minute && now - stamp(s) <= limit;
  const finish = () => [...new Set(messages)].join('\n\n').slice(0, 3500);

  // An unknown sample never signals recovery. Count distinct samples of the
  // same problem before reporting a transient condition.
  function check(key, issue, message, recovery, confirmations = 1, sample = now) {
    const previous = issues[key];
    if (issue === null) {
      if (!previous?.active) delete issues[key];
      return;
    }
    if (!issue) {
      if (previous?.active) messages.push(recovery);
      delete issues[key];
      return;
    }
    if (previous?.active || previous?.sample === sample) return;
    const count = previous?.issue === issue ? previous.count + 1 : 1;
    if (count < confirmations) issues[key] = { issue, count, sample };
    else {
      issues[key] = { active: true };
      messages.push(message);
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
    else delete issues[id];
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
  } else delete issues.browser;
  if (!watching) {
    for (const id of Object.keys(labels)) delete issues[id];
    delete issues.inventory;
    return finish();
  }
  for (const slot of active) {
    const {id, state:s, target, checkedAt} = slot;
    let issue, problem, confirmations = 2, sample = stamp(checkedAt);
    if (!fresh(checkedAt, tolerance)) {
      issue = 'stale'; problem = 'Status checks are overdue.'; sample = now;
    } else if (id === 'kick' && slot.error && !target && s === 'No eligible stream') {
      issue = 'empty'; problem = 'Discover found no live channel in your category or across Kick. StreamTurn will keep checking.';
    } else if (slot.error) {
      issue = 'error'; problem = 'Status check failed. Review the dashboard and your sign-in.';
    } else if (s === 'Confirmation required in browser') {
      issue = 'gate'; problem = 'Chrome needs your confirmation.'; confirmations = 1;
    } else if (s === 'Player stalled, retry limit reached') {
      issue = 'limit'; problem = 'The player is still stalled after repeated attempts.'; confirmations = 1;
    } else if (s === 'Tab needs recovery' || s === 'Session disconnected') {
      issue = 'page'; problem = 'Page unavailable. Check Chrome.';
    } else if (target && s === 'Paused') {
      issue = 'paused'; problem = 'Playback is still paused.'; confirmations = 3;
    } else if (target && ['Waiting for player','Buffering','Checking playback',
        'Checking player','Starting video','Twitch error #3'].includes(s)) {
      issue = 'stalled'; problem = 'Playback has not resumed. Check the player.'; confirmations = 4;
    }
    const healthy = s === 'Playing' || (!target && s === 'No eligible stream');
    check(id, issue || (healthy ? false : null), labels[id] + ' · ' + problem,
      labels[id] + ' · Status checks have returned to normal.', confirmations, sample);
  }
  if (!active.some(s => s.platform === 'twitch')) {
    delete issues.inventory;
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
      messages.push('Twitch Gaming · ' + missing + ' missing out of ' + g.total + ' in active campaigns.');
    }
    memory.remaining = g.remaining;
  }
  return finish();
}
