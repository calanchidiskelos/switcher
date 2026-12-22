import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {Players} from './browser.mjs';
import {makeSlot} from './core.mjs';

const channel='https://www.twitch.tv/demo_channel';
const warning='Confirmation required in browser';

// Simulate only visible elements in memory, without a real session.
function fixture({labels=[],gate=false,playing=true,location=channel,declineCookies}={}) {
  const players=new Players(), clicks=[];
  const slot=makeSlot({id:'twitch-1',platform:'twitch',points:false,declineCookies});
  slot.status.target='demo_channel';
  const element=(label='')=>({
    innerText:label,textContent:label,dataset:{},disabled:false,
    closest:()=>null,getClientRects:()=>[1],getAttribute:()=>null,
    click:()=>clicks.push(label),
  });
  const buttons=labels.map(label=>element(label));
  const banner={...element(),querySelectorAll:s=>s==='button'?buttons:[]};
  const video={currentTime:100,playbackRate:1,readyState:4,paused:false,seeking:false,
    played:{length:1,start:()=>0,end:()=>video.currentTime}};
  const nodes={
    '[data-a-target="video-player"]':{querySelector:s=>s==='video'&&playing?video:null},
    '[data-a-target="consent-banner"]':labels.length?banner:null,
    '[data-a-target="content-classification-gate-overlay-start-watching-button"]':gate?element('Watch'):null,
  };
  const document={querySelector:s=>nodes[s]??null};
  players.pages.set(slot.spec.id,{
    url:()=>channel,isClosed:()=>false,
    evaluate:(fn,params)=>runInNewContext('('+fn.toString()+')(params)',{
      document,params,location:new URL(location),performance:{timeOrigin:1},Date,
    }),
  });
  return {buttons,clicks,video,inspect:()=>players.inspect(slot)};
}

function clock(t) {
  let now=Date.UTC(2026,11,13);
  t.mock.method(Date,'now',()=>now);
  return ()=>{now+=10_000;};
}

test('Cookie choices stay manual unless explicitly enabled',async()=>{
  for(const declineCookies of [undefined,false]) {
    const f=fixture({labels:['Accetta','Rifiuta'],declineCookies});
    await f.inspect();
    assert.deepEqual(f.clicks,[]);
  }
});

test('When enabled, reject Twitch cookies once and continue tracking playback',async t=>{
  const tick=clock(t);
  for(const label of ['Rifiuta','Reject']) {
    const f=fixture({labels:['Accetta',label,'Personalizza'],declineCookies:true});
    await f.inspect();
    assert.deepEqual(f.clicks,[label]);
    tick();
    f.video.currentTime+=10;
    assert.equal(await f.inspect(),'Playing');
    assert.deepEqual(f.clicks,[label]);
  }
});

test('Never select acceptance, partial matches or ambiguous choices',async()=>{
  for(const labels of [['Accetta','Personalizza'],['Accept','Reject all'],['Rifiuta','Reject'],['Rifiuta','Rifiuta']]) {
    const f=fixture({labels,declineCookies:true});
    await f.inspect();
    assert.deepEqual(f.clicks,[]);
  }
  for(const props of [{disabled:true},{getClientRects:()=>[]},{checkVisibility:()=>false},
      {getAttribute:key=>key==='aria-disabled'?'true':null},
      {getAttribute:key=>key==='data-a-target'?'consent-banner-accept':null},
      {getAttribute:key=>key==='aria-label'?'Accetta':null}]) {
    const f=fixture({labels:['Rifiuta'],declineCookies:true});
    Object.assign(f.buttons[0],props);
    await f.inspect();
    assert.deepEqual(f.clicks,[]);
  }
});

test('A change of origin or channel prevents a click',async()=>{
  for(const location of ['https://example.invalid/demo_channel','https://www.twitch.tv/other']) {
    const f=fixture({labels:['Reject'],location,declineCookies:true});
    await f.inspect();
    assert.deepEqual(f.clicks,[]);
  }
});

test('A visible content gate with no playback is detected after 30 seconds without clicks',async t=>{
  const tick=clock(t), f=fixture({gate:true,playing:false});
  for(let i=0;i<3;i++) {
    assert.notEqual(await f.inspect(),warning);
    tick();
  }
  assert.equal(await f.inspect(),warning);
  assert.deepEqual(f.clicks,[]);
});

test('A content gate allows ongoing playback and receives no clicks',async t=>{
  const tick=clock(t), f=fixture({gate:true});
  for(let i=0;i<5;i++) {
    const state=await f.inspect();
    assert.notEqual(state,warning);
    if(i) assert.equal(state,'Playing');
    tick();
    f.video.currentTime+=10;
  }
  assert.deepEqual(f.clicks,[]);
});

test('An advancing video with incomplete played ranges is never skipped',async t=>{
  const tick=clock(t), f=fixture({gate:true});
  f.video.played.length=0;
  for(let i=0;i<5;i++) {
    f.video.currentTime+=10;
    assert.notEqual(await f.inspect(),warning);
    tick();
  }
  for(let i=1;i<=3;i++) {
    assert.equal((await f.inspect())===warning,i===3);
    tick();
  }
  assert.deepEqual(f.clicks,[]);
});

test('Resume and missed samples reset the content gate timer',async t=>{
  const tick=clock(t), f=fixture({gate:true,labels:['Personalizza','Rifiuta'],declineCookies:true});
  await f.inspect();
  for(let n=0;n<3;n++) tick();
  assert.notEqual(await f.inspect(),warning);
  for(let n=0;n<3;n++) {
    tick();
    assert.equal((await f.inspect())===warning,n===2);
  }
  tick();
  f.video.currentTime+=10;
  assert.equal(await f.inspect(),'Playing');
  tick();
  assert.notEqual(await f.inspect(),warning);
  assert.deepEqual(f.clicks,['Rifiuta']);
});
