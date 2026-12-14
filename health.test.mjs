import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chmod, link, lstat, mkdir, mkdtemp, readdir, realpath, rmdir, symlink, unlink, utimes, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, parse} from 'node:path';
import {cleanEditor, isConfigTemp, measure} from './health.mjs';

const now = Date.UTC(2026, 0, 15);
const sample = {
  sampledAt:new Date(now).toISOString(),
  before:'cpu  100 0 50 200 30 1 4 0 22 0\ncpu0 12 0 0 1',
  after:'cpu  120 0 60 250 40 1 9 5 35 0\ncpu0 16 0 0 1',
  memory:'MemTotal: 4194304 kB\nMemFree: 10000 kB\nMemAvailable: 1048576 kB\n',
  psi:'some avg10=1.23 avg60=2.40 avg300=0.11 total=234\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n',
  disk:{blocks:110,bfree:30,bavail:20},
};
const config = {
  mode:'watch', intervalSeconds:60,
  slots:['twitch-1','twitch-2','kick'].map(slot => ({
    slot, platform:slot === 'kick' ? 'kick' : 'twitch', enabled:true, channels:[],
    fallback:null, points:false, declineCookies:false,
  })),
};
const content = JSON.stringify(config) + '\n';
const candidate = () => 'config.json.' + randomUUID() + '.tmp';

test('health uses CPU deltas without counting guest time twice, available RAM, user disk space and PSI', () => {
  assert.deepEqual(measure(sample), {
    sampledAt:sample.sampledAt, cpuPercent:40, memoryPercent:75, availableMB:1024, diskPercent:80,
    pressure:1.23, cleanedBytes:0, warnings:[],
  });
});

test('missing counters and reset or stationary CPU clocks stay unknown', () => {
  const data = measure({before:sample.after, after:sample.before, memory:'MemFree: 512 kB'});
  for (const key of ['cpuPercent','memoryPercent','availableMB','diskPercent','pressure']) assert.equal(data[key],null);
  assert.equal(data.warnings.length,4);
  assert.equal(measure({...sample, after:sample.before}).cpuPercent,null);
});

test('high usage and memory stalls produce warnings without changing the cleanup count', () => {
  const result = measure({...sample, after:'cpu 200 0 50 200 30 1 4 0 22 0',
    memory:'MemTotal: 1048576 kB\nMemAvailable: 8192 kB',
    disk:{blocks:110,bfree:20,bavail:10}, psi:'some avg10=5.00 avg60=2.20 avg300=2.20 total=1',
    cleanedBytes:734});
  assert.equal(result.cpuPercent,100);
  assert.equal(result.availableMB,8);
  assert.equal(result.warnings.length,4);
  assert.equal(result.cleanedBytes,734);
});

test('cleanup requires the exact UUID v4 filename and the editor configuration schema', () => {
  const file = candidate();
  assert.equal(isConfigTemp(file,content),true);
  for (const name of ['config.json','another.json.'+randomUUID()+'.tmp',file+'.bak', 'config.json.other.tmp',
    'config.json.00000000-0000-3000-9000-000000000000.tmp',
    'config.json.00000000-0000-4000-0000-000000000000.tmp']) {
    assert.equal(isConfigTemp(name,content),false);
  }
  for (const invalid of ['{','null','{}', JSON.stringify({...config,extra:true}),
    JSON.stringify({...config,mode:'other'}),JSON.stringify({...config,intervalSeconds:0}),
    JSON.stringify({...config,slots:[]}),JSON.stringify({...config,slots:[...config.slots,config.slots[0]]}),
    JSON.stringify({...config,slots:config.slots.map(slot=>({...slot,unknown:true}))})]) {
    assert.equal(isConfigTemp(file,invalid),false);
  }
});

async function fixture(t) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'streamturn-health-'));
  // Only test-created paths are removed, without following links.
  const paths = [];
  t.after(async () => {
    for (const path of paths.reverse()) {
      try {
        const info = await lstat(path);
        if (info.isDirectory() && !info.isSymbolicLink()) await rmdir(path);
        else await unlink(path);
      } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    await rmdir(dir);
  });
  return {dir, at(name) { const path = join(dir,name); paths.push(path); return path; }};
}

test('cleanup rejects relative paths and the filesystem root', async () => {
  await assert.rejects(cleanEditor('.',now), /Invalid data directory/);
  await assert.rejects(cleanEditor(parse(tmpdir()).root,now), /Invalid data directory/);
});

test('cleanup rejects linked directories at any depth', async t => {
  const {at} = await fixture(t);
  const real = at('real'), child = at('real/sub'), alias = at('alias');
  await mkdir(real,{mode:0o700});
  await mkdir(child,{mode:0o700});
  try { await symlink(real,alias,process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) {
    if (process.platform === 'win32' && ['EPERM','EACCES'].includes(error.code))
      return t.skip('This Windows environment does not permit temporary junctions.');
    throw error;
  }
  await assert.rejects(cleanEditor(alias,now), /without links/);
  await assert.rejects(cleanEditor(join(alias,'sub'),now), /without links/);
  assert.deepEqual(await readdir(child),[]);
});

const unprivilegedLinux = process.platform === 'linux' && process.getuid() !== 0;
test('only private single-link valid files strictly older than seven days are removed',
  {skip:unprivilegedLinux ? false : 'Requires Linux file ownership and an unprivileged user'}, async t => {
    const {dir,at} = await fixture(t);
    await chmod(dir,0o700);
    const stale = candidate(), edge = candidate(), linked = candidate(), publicFile = candidate(), invalid = candidate();
    const nested = join('sub',candidate());
    await mkdir(at('sub'),{mode:0o700});
    const keep = [edge,linked,publicFile,invalid,'config.json','another.tmp',nested];
    for (const name of [stale,...keep]) {
      const path = at(name);
      await writeFile(path,name===invalid ? '{}' : content,{mode:0o600});
      if (name === publicFile) await chmod(path,0o644);
      const date = new Date(now - (name === edge ? 7 : 8) * 86400_000);
      await utimes(path,date,date);
    }
    await link(join(dir,linked),at('hard-link'));
    const alias = at(candidate());
    await symlink(join(dir,'config.json'),alias);
    assert.equal(await cleanEditor(dir,now),Buffer.byteLength(content));
    await assert.rejects(lstat(join(dir,stale)),{code:'ENOENT'});
    assert.ok((await lstat(alias)).isSymbolicLink());
    for (const name of keep) assert.ok((await lstat(join(dir,name))).isFile());
    assert.equal(await cleanEditor(dir,now),0);
    await chmod(dir,0o755);
    await assert.rejects(cleanEditor(dir,now), /private data directory/);
  });
