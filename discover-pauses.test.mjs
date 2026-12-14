import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeSlot,selectForSlot} from './core.mjs';
import {discoverPauses} from './discover-pauses.mjs';

function slot(id) {
  const s=makeSlot({id,slot:id,platform:id==='kick'?'kick':'twitch',channels:[],fallback:''});
  Object.assign(s.status,{source:'open',target:'demo_channel'});
  return s;
}
const choose=(s,group,now,names=['demo_channel','other'],badges=[])=>selectForSlot(s,group,{
  live:async()=>new Set(names), discover:async()=>badges, openTwitch:async()=>names
},null,new Set(),now,()=>0);

test('Error 3 and the reload limit exclude a live channel from random picks in both slots for one hour',async()=>{
  for(const reason of ['Twitch error #3','Player stalled, retry limit reached']) {
    const [a,b]=[slot('twitch-1'),slot('twitch-2')],group=[a,b];
    let now=1000;
    const control=discoverPauses(group,null,()=>now);
    assert.equal(control.pause(a,reason),true);
    now+=9000;
    assert.equal(control.pause(a,reason),false);
    assert.equal((await choose(a,group,now)).target,'other');
    assert.equal((await choose(b,group,3600999,['demo_channel'])).target,null);
    assert.equal((await choose(b,group,3601000)).target,'demo_channel');
  }
});

test('Priorities, shared lists, campaigns, Kick and confirmations stay unaffected',async()=>{
  const group=[slot('twitch-1'),slot('twitch-2'),slot('kick')], [a,b,k]=group;
  const control=discoverPauses(group,null,()=>1000);
  for(const source of ['priority','shared','fallback']) {
    a.status.source=source;
    assert.equal(control.pause(a,'Twitch error #3'),false);
  }
  a.status.source='open';
  for(const reason of ['Paused','Confirmation required in browser','Checking playback','Player reloaded'])
    assert.equal(control.pause(a,reason),false);
  assert.equal(control.pause(k,'Player stalled, retry limit reached'),false);
  b.spec.enabled=false;
  assert.equal(control.pause(b,'Twitch error #3'),false);
  assert.equal(control.pause(a,'Twitch error #3'),true);
  b.spec.enabled=true;
  assert.equal((await choose(b,group,3500,['demo_channel'])).target,null);
  assert.equal((await choose(a,group,3500,['demo_channel'],['demo_channel'])).source,'fallback');
  a.spec.channels=['demo_channel'];
  assert.equal((await choose(a,group,3500)).source,'priority');
  assert.equal((await choose(b,group,3500)).source,'shared');
  assert.equal(a.cooldown.size,0);
});

test('Restart, expiration and cleanup leave preferences intact',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'streamturn-verify-'));
  const file=join(dir,'pauses.json');
  t.after(()=>{try{unlinkSync(file);}finally{rmdirSync(dir);}});
  const old=slot('twitch-1');
  discoverPauses([old],file,()=>5000).pause(old,'Twitch error #3');
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),[['demo_channel',3605000]]);
  const next=slot('twitch-2');
  discoverPauses([next],file,()=>6000);
  assert.equal((await choose(next,[next],6000)).target,'other');
  const later=slot('twitch-1');
  const restored=discoverPauses([later],file,()=>3605000);
  assert.equal((await choose(later,[later],3605000)).target,'demo_channel');
  later.status.target='next';
  restored.pause(later,'Twitch error #3');
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),[['next',7205000]]);
});
