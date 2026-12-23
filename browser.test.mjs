import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {channelAt,watchdog,Players} from './browser.mjs';
import {select,makeSlot} from './core.mjs';
test('Reject URLs on the wrong domain and inventory pages',()=>{
  assert.equal(channelAt('twitch','https://www.twitch.tv/drops/inventory'),null);
  assert.equal(channelAt('kick','https://www.twitch.tv/demo_tv'),null);
  assert.equal(channelAt('kick','https://kick.com/demo_tv'),'demo_tv');
  assert.equal(channelAt('twitch','https://www.twitch.tv/Demo_TV?referrer=raid'),'demo_tv');
});
test('Two Twitch lists avoid duplicate streams',async()=>{
  const slot=makeSlot({channels:['one','two'],platform:'twitch',fallback:null});
  const result=await select(slot,{live:async()=>new Set(['one','two'])},100,Math.random,new Set(['one']));
  assert.equal(result.target,'two');
});
test('Limit reloads and respect pauses',()=>{
  const h={};
  const frozen={time:1,check:true};
  assert.equal(watchdog(h,frozen,0),false);
  assert.equal(watchdog(h,frozen,61000),true);
  assert.equal(watchdog(h,frozen,122000),true);
  assert.equal(watchdog(h,frozen,183000),true);
  assert.equal(watchdog(h,frozen,244000),false);
  assert.equal(watchdog(h,{state:'Paused'},1200000),false);
  assert.equal(watchdog(h,{time:2,check:true},1261000),false);
});

// Use in-memory tabs and players. Process samples with the same function
// Playwright runs on the page, without launching a browser.
function fixture(players,platform='twitch',id='twitch-1') {
  const slot=makeSlot({id,platform,points:false});
  slot.status.target='demo_channel';
  const state={origin:1,start:0,url:'https://'+(platform==='twitch'?'www.twitch.tv':'kick.com')+'/demo_channel'};
  const video={currentTime:100,playbackRate:1,readyState:4,paused:false,seeking:false,
    played:{length:1,start:()=>state.start,end:()=>video.currentTime}};
  state.video=video;
  const player={querySelector:s=>s==='video'?state.video:null,querySelectorAll:()=>state.videos||[state.video]};
  const document={querySelector:s=>s===(platform==='twitch'?'[data-a-target="video-player"]':'#injected-channel-player')?player:null,
    querySelectorAll:()=>state.confirm?[{getClientRects:()=>[{}],closest:()=>null}]:[]};
  const page={
    url:()=>state.url,isClosed:()=>!!state.closed,
    async evaluate(fn,params) {
      if(state.error) throw Error('Check unavailable');
      if(params.retry) state.beforeRetry?.();
      return runInNewContext('('+fn.toString()+')(params)',{
        params,document,location:new URL(state.url),performance:{timeOrigin:state.origin},crypto:globalThis.crypto,
      });
    },
    async reload() { state.origin++; },
  };
  players.pages.set(id,page);
  return {state,video,slot,page,inspect:()=>players.inspect(slot)};
}

function clock(t) {
  let now=Date.UTC(2026,11,13,10);
  t.mock.method(Date,'now',()=>now);
  return (seconds=10)=>{now+=seconds*1000;};
}

function paused(players,platform='kick') {
  const item=fixture(players,platform,platform==='kick'?'kick':'twitch-1');
  const {video,page,state,inspect,slot}=item;
  // Chrome keeps the original page assignment even when slot settings change.
  const owner={spec:{...slot.spec},id:'hidden-page'};
  Object.assign(players,{phase:'linked',panelOnly:true,session:{hidden:true,owned:new Map([[page,owner]])}});
  state.plays=0;
  video.paused=true;
  video.play=async()=>{state.plays++;};
  const poll=async (advance,n)=>{
    let status;
    for(let i=0;i<n;i++) {advance();status=await inspect();}
    return status;
  };
  return {...item,poll,owner};
}

test('Panel only requests Kick playback after 60 seconds and waits for measured progress',async t=>{
  const advance=clock(t), {video,state,slot,inspect,poll}=paused(new Players());
  video.play=async()=>{state.plays++;video.paused=false;};
  assert.equal(await inspect(),'Paused');
  await poll(advance,5);
  advance(9);
  assert.equal(await inspect(),'Paused');
  assert.equal(state.plays,0);
  advance(1);
  assert.equal(await inspect(),'Kick resume requested');
  assert.equal(state.plays,1);
  assert.equal(slot.status.playback,undefined);
  assert.equal(await poll(advance,1),'Checking playback');
  video.currentTime+=10;
  assert.equal(await poll(advance,1),'Playing');
  assert.equal(slot.status.playback.seconds,10);
  assert.equal(state.origin,1);
});

test('A persistent Kick pause triggers a reload after a second minute and shares the retry limit',async t=>{
  const advance=clock(t), {video,state,inspect,poll}=paused(new Players());
  video.play=async()=>{state.plays++;throw Error('Playback denied');};
  await inspect();
  assert.equal(await poll(advance,6),'Kick resume requested');
  assert.equal(await poll(advance,5),'Paused');
  assert.equal(await poll(advance,1),'Player reloaded');
  assert.equal(state.origin,2);
  assert.equal(await poll(advance,7),'Kick resume requested');
  assert.equal(await poll(advance,6),'Player stalled, retry limit reached');
  assert.equal(await poll(advance,3),'Player stalled, retry limit reached');
  assert.equal(state.plays,2);
  assert.equal(state.origin,2);
  // The first play request was at 60 seconds. It expires at 960 seconds.
  assert.equal(await poll(advance,67),'Player stalled, retry limit reached');
  assert.equal(await poll(advance,1),'Player reloaded');
  assert.equal(state.origin,3);
});

test('Twitch, visible tabs and pages outside the active Kick slot stay paused',async t=>{
  const advance=clock(t);
  for(const [platform,setup] of [
    ['twitch',()=>{}],
    ['kick',p=>{p.panelOnly=false;}],
    ['kick',p=>{p.session.hidden=false;}],
    ['kick',p=>{p.session.owned=undefined;}],
    ['kick',p=>p.session.owned.clear()],
    ['kick',(_,owner)=>{owner.spec.id='other';}],
    ['kick',(_,owner)=>{owner.spec.platform='twitch';}],
    ['kick',(_,owner)=>{owner.spec=undefined;}],
  ]) {
    const players=new Players(), {state,inspect,poll,owner}=paused(players,platform);
    setup(players,owner);
    await inspect();
    assert.equal(await poll(advance,8),'Paused');
    assert.equal(state.plays,0);
    assert.equal(state.origin,1);
  }
});

test('Kick requires continuous readings of the same paused video without errors or interruptions',async t=>{
  const advance=clock(t);
  for(const change of [
    ({video})=>{video.currentTime++;},
    ({state})=>{state.origin++;},
    ({state,video})=>{state.video={...video};},
    ({video})=>{video.currentSrc='blob:https://kick.com/other';},
    ({video})=>{video.seeking=true;},
    ({state,video})=>{state.videos=[video,{}];},
    ({state})=>{state.confirm=true;},
    ({state,slot})=>{state.url='https://kick.com/second';slot.status.target='second';},
    ({slot})=>{slot.spec.enabled=false;},
    ({slot})=>{slot.scanning=true;},
    async ({state,inspect})=>{state.error=true;await assert.rejects(inspect());state.error=false;},
    ()=>advance(20)
  ]) {
    const item=paused(new Players());
    await item.inspect();
    await item.poll(advance,5);
    await change(item);
    await item.poll(advance,1);
    assert.equal(item.state.plays,0);
  }
});

test('Kick rechecks the channel, video and site prompts immediately before resuming or reloading',async t=>{
  const advance=clock(t);
  for(const change of [
    state=>{state.url='https://kick.com/second';},
    state=>{state.url='https://example.net/demo_channel';},
    state=>{state.origin++;},
    state=>{state.video={...state.video};},
    state=>{state.video.currentTime++;},
    state=>{state.video.played={length:0};},
    state=>{state.confirm=true;},
  ]) {
    const {state,inspect,poll}=paused(new Players());
    await inspect();
    state.beforeRetry=()=>change(state);
    const result=await poll(advance,6);
    assert.notEqual(result,'Kick resume requested');
    assert.equal(state.plays,0);
  }
  const {state,inspect,poll}=paused(new Players());
  await inspect();
  assert.equal(await poll(advance,6),'Kick resume requested');
  state.beforeRetry=()=>{state.confirm=true;};
  assert.equal(await poll(advance,6),'Confirmation required in browser');
  assert.equal(state.origin,1);
});

test('Losing the Kick page assignment during a check cancels playback recovery',async t=>{
  const advance=clock(t), players=new Players();
  const {state,inspect,poll}=paused(players);
  await inspect();
  await poll(advance,5);
  advance();
  const pending=inspect();
  players.session.owned.clear();
  await pending;
  assert.equal(state.plays,0);
  assert.equal(state.origin,1);
});

test('Two Twitch streams and one Kick stream track playback independently',async t=>{
  const advance=clock(t), players=new Players();
  players.phase='linked';
  const slots=[fixture(players),fixture(players,'twitch','twitch-2'),fixture(players,'kick','kick')];
  for(const sample of slots) {
    assert.equal(await sample.inspect(),'Checking playback');
    assert.equal(sample.slot.status.playback,undefined);
  }
  advance();
  for(const [i,sample] of slots.entries()) {
    sample.video.currentTime+=10-i;
    assert.equal(await sample.inspect(),'Playing');
    assert.deepEqual(sample.slot.status.playback,{seconds:10-i,checkedAt:new Date(Date.now()).toISOString()});
  }
  advance();
  slots[0].video.currentTime+=10;
  assert.equal(await slots[0].inspect(),'Playing');
  assert.equal(slots[0].slot.status.playback.seconds,20);
  assert.equal(await slots[1].inspect(),'Checking playback');
  assert.equal(slots[1].slot.status.playback,undefined);
  assert.equal(slots[2].slot.status.playback.seconds,8);
});

test('Disabled slots stop checking the player',async()=>{
  const players=new Players();
  const {slot,state,inspect}=fixture(players);
  slot.spec.enabled=false;
  state.error=true;
  assert.equal(await inspect(),'Slot disabled');
  assert.equal(players.health.has(slot.spec.id),false);
});

test('Seeking, stalls, buffering and document changes reset the counter',async t=>{
  const advance=clock(t);
  for(const change of [
    ({video})=>{video.readyState=2;},
    ({video})=>{video.paused=true;},
    ({video})=>{video.seeking=true;},
    ({video})=>{video.currentTime+=3600;},
    ({video})=>{video.currentTime=1;},
    ({video})=>{video.currentTime=110;},
    ({video})=>{video.played.length=0;},
    ({state})=>{state.start=117;},
    ({state})=>{state.origin++;},
    ({state})=>{state.url='https://www.twitch.tv/other';},
    ({state})=>{state.closed=true;},
    ({slot})=>{slot.status.target=null;},
    ({slot})=>{slot.status.error='Error';},
    ()=>advance(30),
  ]) {
    const sample=fixture(new Players());
    await sample.inspect();
    advance();
    sample.video.currentTime=110;
    await sample.inspect();
    assert.equal(sample.slot.status.playback.seconds,10);
    advance();
    sample.video.currentTime=120;
    change(sample);
    assert.notEqual(await sample.inspect(),'Playing');
    assert.equal(sample.slot.status.playback,undefined);
  }
});

test('After a stall or error, the counter requires a fresh pair of readings',async t=>{
  const advance=clock(t);
  const {video,slot,state,inspect}=fixture(new Players());
  await inspect();
  advance();
  video.currentTime+=10;
  await inspect();
  advance(60);
  assert.equal(await inspect(),'Player reloaded');
  assert.equal(slot.status.playback,undefined);
  advance();
  video.currentTime+=10;
  assert.equal(await inspect(),'Checking playback');
  advance();
  video.currentTime+=10;
  await inspect();
  assert.equal(slot.status.playback.seconds,10);
  state.error=true;
  await assert.rejects(inspect());
  assert.equal(slot.status.playback,undefined);
  state.error=false;
  advance();
  video.currentTime+=10;
  assert.equal(await inspect(),'Checking playback');
});

test('Switching tabs or channels and disconnecting clear the timer',async t=>{
  const advance=clock(t), players=new Players();
  players.phase='linked';
  const {video,slot,state,page,inspect}=fixture(players);
  await inspect();
  advance();
  video.currentTime+=10;
  await inspect();
  assert.equal(slot.status.playback.seconds,10);
  advance();
  video.currentTime+=10;
  players.pages.set(slot.spec.id,{...page});
  assert.equal(await inspect(),'Checking playback');
  advance();
  state.url='https://www.twitch.tv/other';
  slot.status.target='other';
  video.currentTime+=10;
  assert.equal(await inspect(),'Checking playback');
  advance();
  video.currentTime+=10;
  await inspect();
  assert.equal(slot.status.playback.seconds,10);
  players.phase='disconnected';
  assert.equal(await inspect(),'Session disconnected');
  assert.equal(slot.status.playback,undefined);
  assert.equal(players.health.has(slot.spec.id),false);
});

test('A late reading from a replaced tab cannot publish a duration',async t=>{
  const advance=clock(t), players=new Players();
  const {video,slot,page,inspect}=fixture(players);
  await inspect();
  advance();
  video.currentTime+=10;
  const pending=inspect();
  players.pages.set(slot.spec.id,{...page});
  await pending;
  assert.equal(slot.status.playback,undefined);
});
