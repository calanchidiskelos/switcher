import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {chooseHeight,checkQuality,setQuality} from './quality.mjs';
import {Players} from './browser.mjs';
import {makeSlot} from './core.mjs';

test('Prefer 360p, then the closest lower resolution, then the lowest available',()=>{
  assert.equal(chooseHeight([1080,720,480,360,160]),360);
  assert.equal(chooseHeight([160,480,240]),240);
  assert.equal(chooseHeight([720,1080,480]),480);
  assert.equal(chooseHeight([0,NaN,null,'360',-1,9000]),null);
});

// Exercise both players in memory with menu roles, labels and intermediate states.
function fixture(platform,opts={}) {
  const twitch=platform==='twitch', params={platform,name:'demo_channel',epoch:42,measured:1080};
  const s={url:(twitch?'https://www.twitch.tv/':'https://kick.com/')+'demo_channel',stage:0,clicks:[],...opts};
  const el=(innerText='',attrs={},click=()=>{})=>({
    innerText,click,contains:()=>false,closest:()=>null,getClientRects:()=>[1],
    getAttribute:key=>attrs[key]??null,querySelector:()=>null,querySelectorAll:()=>[],
  });
  const gear=el('',twitch?{'data-a-target':'player-settings-button'}:{},()=>{
    s.clicks.push(s.stage?'close':'open');s.stage=s.stage?0:1;
  });
  gear.querySelector=q=>q.startsWith('svg')?el('',{'data-ds-icon':'Settings'}):null;
  const item=el('Quality\n'+(s.value||'Auto'),{'data-a-target':'player-settings-menu-item-quality'},()=>{
    s.clicks.push('quality');s.stage=2;
  });
  const header=el('Video quality');
  const rows=(s.labels||['Auto',twitch?'864p60 (Source)':'1080p60','720p60','480p','360p','160p']).map(label=>{
    const change=()=>{s.clicks.push(label); if(s.dismiss)s.stage=0;};
    const row=el(label,{role:twitch?'menuitemradio':'button'},change);
    if(twitch)row.querySelector=q=>q.startsWith('input')?{click:change,checked:s.active===label,getAttribute:()=>null,getClientRects:()=>[]}:null;
    return row;
  });
  const menu=el('',{role:'menu'});
  menu.contains=e=>e===header&&s.stage===2;
  menu.querySelector=q=>s.stage===1&&q.includes('menu-item-quality')?item:null;
  const actions=()=>s.stage===1?[item]:s.stage===2?rows:[];
  menu.querySelectorAll=()=>actions();
  const video={currentTime:1,videoHeight:1080,playbackRate:1,readyState:4,
    played:{length:1,start:()=>0,end:()=>video.currentTime}};
  const player=el();
  Object.defineProperty(player,'innerText',{get:()=>s.stage?'Quality '+actions().map(e=>e.innerText).join(' '):'LIVE'});
  player.getBoundingClientRect=()=>({left:0,top:0,width:900,height:500});
  player.querySelector=q=>q==='video'?video:null;
  player.querySelectorAll=q=>{
    if(q.includes('data-testid="mature"'))return s.gate?[el()]:[];
    if(q==='button,[role="button"]')return s.duplicate?[gear,gear]:[gear];
    if(q==='div,span')return s.plain?actions():[];
    return twitch||s.plain?[]:actions();
  };
  const document={
    querySelector(q){
      if(q.includes('active-settings-menu-header'))return s.stage===2?header:null;
      if(q==='[data-a-target="video-player"]'||q==='#injected-channel-player')return player;
      return null;
    },
    querySelectorAll(q){
      if(q.includes('dialog'))return s.modal?[el()]:[];
      return twitch&&s.stage?[menu]:[];
    },
  };
  const page={url:()=>s.url,isClosed:()=>false,mouse:{move:async()=>{}},
    evaluate:(fn,input)=>runInNewContext('('+fn.toString()+')(input)',{
      document,location:new URL(s.url),performance:{timeOrigin:s.epoch??42},input,
    }),
  };
  const run=()=>setQuality(page,params,()=>!s.lost,async()=>s.onwait?.());
  return {page,params,s,run,video};
}

for(const platform of ['twitch','kick']) {
  test(platform+' selects 360p and closes only its own menu',async()=>{
    for(const dismiss of [true,false]){
      const {s,run}=fixture(platform,{dismiss,value:'1080p60'});
      const result=await run();
      assert.equal(result.height,360);
      assert.deepEqual(s.clicks,['open','quality','360p',...dismiss?[]:['close']]);
    }
  });
  test(platform+' skips external pages, prompts, pauses, manual menus and ambiguous controls',async()=>{
    for(const change of [{url:'https://example.net/demo_channel'},{url:'https://kick.com/other'},
      {modal:true},{gate:true},{stage:2},{duplicate:true},{epoch:45},{paused:true}]){
      const f=fixture(platform,change);
      f.video.paused=!!change.paused;
      await f.run();
      assert.deepEqual(f.s.clicks,[],JSON.stringify(change));
    }
  });
  test(platform+' leaves the menu alone if the channel changes',async()=>{
    const f=fixture(platform);
    f.s.onwait=()=>{if(f.s.stage===1)f.s.url='https://kick.com/other';};
    await f.run();
    assert.deepEqual(f.s.clicks,['open']);
  });
  test(platform+' reports actual resolution and clears the reading when the channel changes',async t=>{
    let now=1000;
    t.mock.method(Date,'now',()=>now);
    const players=new Players(),slot=makeSlot({id:'sample',platform});
    const {page,video,s}=fixture(platform);
    players.pages.set('sample',page);
    slot.status.target='demo_channel';
    await players.inspect(slot);
    now+=10000;video.currentTime+=10;
    assert.equal(await players.inspect(slot),'Playing');
    assert.equal(slot.status.playback.quality.height,1080);
    now+=10000;video.currentTime+=10;video.videoHeight=360;
    await players.inspect(slot);
    assert.equal(slot.status.playback.quality.height,360);
    assert.equal(slot.status.playback.quality.initial,1080);
    assert.equal(s.clicks.filter(x=>x==='360p').length,1);
    s.url='https://kick.com/other';
    await players.inspect(slot);
    assert.equal(slot.status.playback,undefined);
  });
}
test('Kick supports plain menu rows and ignores audio-only options',async()=>{
  const {s,run}=fixture('kick',{plain:true,labels:['Auto','Audio only','1080p60','240p','160p']});
  assert.equal((await run()).height,240);
  assert.deepEqual(s.clicks,['open','quality','240p','close']);
});
test('Twitch leaves the selected resolution alone',async()=>{
  const {s,run}=fixture('twitch',{active:'360p'});
  assert.equal((await run()).code,'already');
  assert.deepEqual(s.clicks,['open','quality','close']);
});
test('A 360p stream needs no menu changes until its resolution changes',async()=>{
  const f=fixture('twitch'),health={};
  let count=0;
  const apply=async()=>{count++;return {code:'selected',height:360};};
  const read=measured=>checkQuality(f.page,health,{...f.params,measured},()=>true,apply);
  await read(360);await read(360);
  assert.equal(count,0);
  await read(720);await read(720);
  assert.equal(count,1);
  assert.equal((await read(360)).code,'ok');
});
test('A stable fallback avoids repeated menu checks until the next document or timeout',async t=>{
  let now=1000, count=0;
  t.mock.method(Date,'now',()=>now);
  const f=fixture('kick'), health={};
  const apply=async()=>{count++;return {code:'selected',height:240};};
  const read=(measured,epoch=42)=>checkQuality(f.page,health,{...f.params,measured,epoch},()=>true,apply);
  await read(720);now+=10000;
  assert.equal((await read(240)).code,'fallback');
  now+=90000;await read(240);assert.equal(count,1);
  await read(720,43);assert.equal(count,2);
  await read(240,43);now+=620000;await read(240,43);assert.equal(count,3);
});
test('Skip unsupported platforms and disconnected sessions',async()=>{
  for(const [platform,linked] of [['other',true],['kick',false]]){
    const f=fixture(platform);
    assert.equal(await checkQuality(f.page,{},f.params,()=>linked,()=>assert.fail()),undefined);
  }
});
