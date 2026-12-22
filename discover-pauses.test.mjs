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

test('Random Discover errors leave priorities, shared lists, campaigns and Kick unaffected',async()=>{
  const group=[slot('twitch-1'),slot('twitch-2'),slot('kick')], [a,b,k]=group;
  const control=discoverPauses(group,null,()=>1000);
  for(const source of ['priority','shared','fallback']) {
    a.status.source=source;
    assert.equal(control.pause(a,'Twitch error #3'),false);
  }
  a.status.source='open';
  for(const reason of ['Paused','Checking playback','Player reloaded'])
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

const warning='Confirmation required in browser';

test('Content gates exclude a channel in both Twitch slots for one hour across selection modes',async()=>{
  for(const source of ['priority','shared','fallback','open']) {
    const group=[slot('twitch-1'),slot('twitch-2'),slot('kick')], [a,b,k]=group;
    let now=1000;
    const control=discoverPauses(group,null,()=>now);
    a.status.source=source;
    assert.equal(control.pause(k,warning),false);
    b.spec.enabled=false;
    assert.equal(control.pause(b,warning),false);
    b.spec.enabled=true;
    assert.equal(control.pause(a,warning),true);
    now+=10000;
    assert.equal(control.pause(b,warning),false);
    assert.equal((await choose(a,group,now)).target,'other');
    assert.equal((await choose(b,group,now,['demo_channel','other'],['demo_channel','other'])).target,'other');
    assert.equal((await choose(k,group,now,['demo_channel'],['demo_channel'])).target,'demo_channel');
    a.spec.channels=['demo_channel','other'];
    assert.deepEqual(await choose(a,group,now),{target:'other',source:'priority',live:['demo_channel','other']});
    assert.equal((await choose(b,group,now)).target,'other');
    assert.equal((await choose(a,group,3600999,['demo_channel'],['demo_channel'])).target,null);
    assert.equal((await choose(a,group,3601000)).target,'demo_channel');
    assert.deepEqual(a.spec.channels,['demo_channel','other']);
  }
});

test('List sharing reserves the next eligible priority when Discover is off',async()=>{
  const group=[slot('twitch-1'),slot('twitch-2')], [a,b]=group;
  a.spec.fallback=b.spec.fallback=null;
  b.spec.channels=['demo_channel','second','third'];
  b.status.source='priority';
  discoverPauses(group,null,()=>1000).pause(b,warning);
  assert.equal((await choose(a,group,2000,['demo_channel','second','third'])).target,'third');
  assert.equal((await choose(b,group,2000,['demo_channel','second','third'])).target,'second');
  assert.equal((await choose(b,group,2000,['demo_channel','external'])).target,null);
});

test('The monitor can see a fast switch only after fresh playback on a replacement stream',async()=>{
  const [a,b]=[slot('twitch-1'),slot('twitch-2')];
  let now=1000;
  const control=discoverPauses([a,b],null,()=>now);
  assert.equal(control.pause(a,warning),true);
  assert.equal(control.pause(a,warning),false);
  assert.deepEqual(control.recent(b),[]);
  assert.deepEqual(control.recent(a),[{channel:'demo_channel',at:new Date(now).toISOString(),outcome:'searching',replacement:null}]);
  const playback={seconds:10,checkedAt:new Date(now+10000).toISOString()};
  Object.assign(a.status,{state:'Playing',playback});
  assert.equal(control.settle(a),undefined);
  const choice=await choose(a,[a,b],now);
  Object.assign(a.status,choice,{state:'Stream selected',playback:null});
  assert.equal(control.settle(a),undefined);
  a.status.state='Playing';
  assert.equal(control.settle(a),undefined);
  a.status.playback={seconds:3,checkedAt:new Date(now-1).toISOString()};
  assert.equal(control.settle(a),undefined);
  now+=10000;
  for(const seconds of [0,'1',Infinity]) {
    a.status.playback={...playback,seconds};
    assert.equal(control.settle(a),undefined);
  }
  a.status.playback={...playback,checkedAt:new Date(now+1).toISOString()};
  assert.equal(control.settle(a),undefined);
  now+=31000;
  a.status.playback=playback;
  assert.equal(control.settle(a),undefined);
  a.status.playback={...playback,checkedAt:new Date(now).toISOString()};
  assert.equal(control.settle(a),'Playback resumed on other');
  assert.equal(control.settle(a),undefined);
  assert.deepEqual(control.recent(a),[{channel:'demo_channel',at:new Date(1000).toISOString(),outcome:'playing',replacement:'other'}]);
  now=601000;
  assert.deepEqual(control.recent(a),[]);
  assert.equal((await choose(b,[a,b],now,['demo_channel'])).target,null);
});

test('Consecutive gates with no eligible alternative do not signal recovery',()=>{
  const a=slot('twitch-1');
  let now=1000;
  const control=discoverPauses([a],null,()=>now);
  control.pause(a,warning);
  a.status.target='second';
  now+=40000;
  control.pause(a,warning);
  Object.assign(a.status,{target:null,state:'No eligible stream',error:'Check failed'});
  assert.equal(control.settle(a),undefined);
  a.status.error=null;
  assert.equal(control.settle(a),'No eligible alternative stream');
  assert.deepEqual(control.recent(a).map(e=>[e.channel,e.outcome,e.replacement]),[
    ['demo_channel','empty',null],['second','empty',null]
  ]);
  assert.equal(control.settle(a),undefined);
  now+=60000;
  Object.assign(a.status,{target:'third',state:'Playing',playback:{seconds:8,checkedAt:new Date(now).toISOString()}});
  assert.equal(control.settle(a),'Playback resumed on third');
  assert.equal(control.settle(a),undefined);
  assert.deepEqual(control.recent(a).map(e=>e.outcome),['playing','playing']);
  control.resetSession();
  assert.deepEqual(control.recent(a),[]);
  assert.equal(a.confirmationPauses.size,2);
});

test('Restart restores content gates and legacy random pauses with separate rules and expirations',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'streamturn-verify-'));
  const file=join(dir,'pauses.json');
  t.after(()=>{try{unlinkSync(file);}finally{rmdirSync(dir);}});
  const a=slot('twitch-1'), b=slot('twitch-2');
  let now=1000;
  const control=discoverPauses([a],file,()=>now);
  control.pause(a,warning);
  now=2000;
  a.status.target='other';
  control.pause(a,'Twitch error #3');
  const restored=discoverPauses([b],file,()=>3000);
  assert.deepEqual(restored.recent(b),[]);
  assert.equal((await choose(b,[b],3000)).target,null);
  b.spec.channels=['demo_channel','other'];
  assert.equal((await choose(b,[b],3000)).target,'other');
  assert.equal((await choose(b,[b],3601000)).target,'demo_channel');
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
