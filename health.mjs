import {constants} from 'node:fs';
import {lstat, open, readFile, readdir, statfs, unlink} from 'node:fs/promises';
import {isAbsolute, join, parse, resolve, sep} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {settings} from './storage.mjs';

const week = 7 * 86400_000;
const temporary = /^config\.json\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.tmp$/;
const fields = new Set(['slot', 'platform', 'channels', 'fallback', 'points', 'enabled', 'declineCookies']);

function percentage(used, total) {
  return Number.isFinite(used) && Number.isFinite(total) && total > 0 && used >= 0 && used <= total
    ? Math.round(1000 * used / total) / 10 : null;
}

function cpu(text) {
  // Linux already counts guest and guest_nice in user and nice.
  const ticks = /^cpu[ \t]+([^\n]+)/m.exec(text)?.[1].trim().split(/\s+/).slice(0, 8).map(Number);
  return ticks?.length === 8 && ticks.every(n => Number.isSafeInteger(n) && n >= 0) ? ticks : null;
}

export function measure({before, after, memory, psi, disk, sampledAt, cleanedBytes = 0}) {
  const start = cpu(before), end = cpu(after);
  const ticks = start && end && end.map((value, i) => value - start[i]);
  let cpuPercent = null;
  if (ticks && ticks.every(n => n >= 0)) {
    const total = ticks.reduce((a,b) => a + b, 0);
    cpuPercent = percentage(total - ticks[3] - ticks[4], total);
  }
  const totalKB = Number(/^MemTotal:\s+(\d+) kB/m.exec(memory)?.[1]);
  const freeKB = Number(/^MemAvailable:\s+(\d+) kB/m.exec(memory)?.[1]);
  const memoryPercent = percentage(totalKB - freeKB, totalKB);
  const availableMB = memoryPercent === null ? null : Math.floor(freeKB / 1024);
  const used = disk?.blocks - disk?.bfree;
  const diskPercent = disk?.bavail <= disk?.bfree ? percentage(used, used + disk.bavail) : null;
  const some = Number(/^some\s+avg10=(\d+(?:\.\d+)?)(?:\s|$)/m.exec(psi)?.[1]);
  const pressure = some >= 0 && some <= 100 ? some : null;
  const warnings = [];
  if (cpuPercent === null) warnings.push('CPU usage unavailable.');
  else if (cpuPercent >= 90) warnings.push('CPU usage reached 90% during the one-second sample.');
  if (memoryPercent === null) warnings.push('Memory usage unavailable.');
  else if (memoryPercent >= 90 || availableMB < 256) warnings.push('Available memory is low.');
  if (diskPercent === null) warnings.push('Disk usage unavailable.');
  else if (diskPercent >= 90) warnings.push('Disk usage is at least 90%.');
  if (pressure === null) warnings.push('Memory pressure unavailable.');
  else if (pressure >= 5) warnings.push('High memory pressure over the last 10 seconds.');
  return {sampledAt, cpuPercent, memoryPercent, availableMB, diskPercent, pressure, cleanedBytes, warnings};
}

// Accept only settings that the editor can save. Preserve unknown fields and formats.
export function isConfigTemp(name, text) {
  if (!temporary.test(name)) return false;
  try {
    const value = JSON.parse(text);
    if (Object.keys(value).sort().join(',') !== 'intervalSeconds,mode,slots') return false;
    settings(value);
    return value.slots.every(row => Object.keys(row).every(key => fields.has(key)));
  } catch { return false; }
}

async function checkDirectory(dir) {
  if (!isAbsolute(dir) || resolve(dir) !== dir || dir === parse(dir).root) throw Error('Invalid data directory.');
  let path = parse(dir).root;
  for (const component of dir.slice(path.length).split(sep)) {
    path = join(path, component);
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isDirectory()) throw Error('Expected a directory without links.');
    if (path === dir) {
      if (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o7777) !== 0o700))
        throw Error('Expected a private data directory with permissions 700.');
      return info;
    }
  }
  throw Error('Invalid data directory.');
}

function stale(info, now) {
  return info.isFile() && !info.isSymbolicLink() && info.nlink === 1 &&
    info.uid === process.getuid() && (info.mode & 0o7777) === 0o600 &&
    info.mtimeMs < now - week && info.size > 0 && info.size <= 512000;
}

async function removeStale(dir, now) {
  let cleaned = 0;
  for (const name of await readdir(dir)) {
    if (!temporary.test(name)) continue;
    const path = join(dir, name);
    let file;
    try {
      const info = await lstat(path);
      if (!stale(info, now)) continue;
      const unchanged = current => stale(current, now) && info.dev === current.dev && info.ino === current.ino &&
        info.size === current.size && info.mtimeMs === current.mtimeMs && info.ctimeMs === current.ctimeMs;
      file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      if (!unchanged(await file.stat())) continue;
      const buf = Buffer.alloc(info.size);
      const {bytesRead} = await file.read(buf, 0, buf.length, 0);
      if (bytesRead !== info.size || !isConfigTemp(name, buf.toString('utf8'))) continue;
      if (!unchanged(await lstat(path))) continue;
      await unlink(path);
      cleaned += info.size;
    } catch { /* Leave unreadable or changing files alone. */ }
    finally { await file?.close().catch(() => {}); }
  }
  return cleaned;
}

async function withDirectory(dir, action) {
  const checked = await checkDirectory(dir);
  if (process.platform !== 'linux' || process.getuid() === 0 || process.geteuid() !== process.getuid())
    throw Error('Run health checks as a regular Linux user.');
  const directory = await open(dir, constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const actual = await directory.stat();
    if (checked.dev !== actual.dev || checked.ino !== actual.ino || checked.ctimeMs !== actual.ctimeMs)
      throw Error('Data directory changed during the check.');
    // Keep the checked directory pinned if a parent is renamed mid-scan.
    return await action('/proc/self/fd/' + directory.fd);
  } finally { await directory.close(); }
}

export async function cleanEditor(dir, now = Date.now()) {
  return withDirectory(dir, path => removeStale(path, now));
}

export async function sampleHealth(dir) {
  return withDirectory(dir, async path => {
    const proc = name => readFile('/proc/' + name, 'utf8').catch(() => '');
    const before = await proc('stat');
    await delay(1000);
    const [after, memory, psi, disk] = await Promise.all([
      proc('stat'), proc('meminfo'), proc('pressure/memory'), statfs(path).catch(() => null),
    ]);
    const data = measure({before, after, memory, psi, disk, sampledAt:new Date().toISOString()});
    try { data.cleanedBytes = await removeStale(path, Date.now()); }
    catch { data.warnings.push('Skipped temporary file cleanup.'); }
    return data;
  });
}
