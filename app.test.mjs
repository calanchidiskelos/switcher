import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {request} from 'node:http';
import {mkdtempSync, readdirSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from './app.mjs';
import {Engine} from './engine.mjs';
import {Accounts, defaults, readSettings, settings} from './storage.mjs';

function sandbox(t) {
  const dir=mkdtempSync(join(tmpdir(),'streamturn-app-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

// Only the temporary HTTP listener is real. No browser, accounts or external traffic.
async function local(t,{demo=true,adapters}={}) {
  const dir=sandbox(t);
  const accounts=demo ? undefined : new Accounts(dir,adapters);
  const players={phase:'standby',async close(){}};
  const app=createApp({dir,demo,players,accounts});
  const {server,engine}=app;
  const host='127.0.0.1';
  if(demo) await app.listen(0);
  else {
    // Test storage without enabling the host resource sampler.
    server.listen(0,host);
    await once(server,'listening');
  }
  t.after(()=>app.close());
  const {port,address}=server.address();
  assert.equal(address,host);
  const origin='http://'+host+':'+port;
  function call(path,body,override={}) {
    const method=body===undefined?'GET':'POST';
    const headers={'x-streamturn':'1','sec-fetch-site':'same-origin','content-type':'application/json',origin,...override};
    for(const key in headers) if(headers[key]===null) delete headers[key];
    return new Promise((resolve,reject)=>{
      const req=request({host,port,path,method,headers,agent:false},res=>{
        let raw='';
        res.setEncoding('utf8');
        res.on('data',chunk=>{raw+=chunk;});
        res.on('end',()=>resolve({code:res.statusCode,headers:res.headers,raw}));
        res.on('error',reject);
      });
      req.on('error',reject);
      req.end(typeof body==='string'?body:JSON.stringify(body));
    });
  }
  async function json(path,body,code=200,headers) {
    const response=await call(path,body,headers);
    assert.equal(response.code,code);
    assert.equal(response.headers['cache-control'],'no-store');
    return JSON.parse(response.raw);
  }
  return {dir,engine,json};
}

test('Only same-origin dashboard requests may change state',async t=>{
  const {json}=await local(t);
  const action={action:'start',panelOnly:true};
  for(const headers of [
    {origin:'https://example.invalid'}, {origin:null}, {'sec-fetch-site':'cross-site'},
    {'sec-fetch-site':null}, {'x-streamturn':null}, {'content-type':'text/plain'},
    {host:'example.invalid'},
  ]) await json('/session',action,403,headers);
  await json('/dashboard',undefined,404,{'x-streamturn':null});
  await json('/status',undefined,403,{'sec-fetch-site':'cross-site'});
  const status=await json('/status');
  assert.equal(status.standby,true);
  assert.equal('settings' in status,false);
  assert.equal('accounts' in status,false);
});

test('Settings persist in the specified directory and stale edits are rejected',async t=>{
  const {dir,json}=await local(t,{demo:false});
  const current=await json('/dashboard');
  assert.deepEqual(current.settings,settings(defaults()));
  const edited=structuredClone(current.settings);
  Object.assign(edited.slots[0],{channels:[' Test_A ','test_a'],points:true,declineCookies:true});
  edited.slots[1].enabled=false;
  const saved=await json('/settings',{settings:edited,revision:current.revision});
  assert.equal(saved.revision,current.revision+1);
  assert.deepEqual(saved.settings.slots[0].channels,['test_a']);
  await json('/settings',{settings:current.settings,revision:current.revision},409);
  assert.deepEqual(readSettings(dir),saved.settings);
  assert.deepEqual(readdirSync(dir),['config.json']);
  assert.deepEqual(readSettings(sandbox(t)),settings(defaults()));
  if(process.getuid) assert.equal(statSync(join(dir,'config.json')).mode&0o077,0);
});

test('Invalid request bodies, slot order and unsupported Discover settings are rejected',async t=>{
  const {json}=await local(t);
  for(const body of ['{','null','[]',JSON.stringify({extra:'x'.repeat(65000)})]) {
    await json('/settings',body,400);
  }
  const current=await json('/dashboard');
  for(const change of [
    slots=>slots.reverse(), slots=>slots.pop(), slots=>{slots[2].fallback='';},
    slots=>{slots[0].fallback='Unexpected';}, slots=>{slots[1].channels=['bad/name'];},
    slots=>{slots[0].channels=Array.from({length:301},(_,i)=>'test_'+i);},
  ]) {
    const next=structuredClone(current.settings);
    change(next.slots);
    await json('/settings',{settings:next,revision:current.revision},409);
  }
  assert.equal((await json('/dashboard')).revision,current.revision);
});

test('Preview starts and stops without credentials or disk writes',async t=>{
  const {dir,json}=await local(t);
  await json('/session',{action:'start',panelOnly:'yes'},409);
  const started=await json('/session',{action:'start',panelOnly:true});
  assert.equal(started.demo,true);
  assert.equal(started.standby,false);
  await json('/kick',{clientId:'testonly',secret:'testonly'},409);
  started.settings.slots[0].enabled=false;
  await json('/settings',{settings:started.settings,revision:started.revision},409);
  const stopped=await json('/session',{action:'stop'});
  assert.equal(stopped.standby,true);
  assert.ok(stopped.slots.every(s=>!s.managed && !s.target));
  assert.deepEqual(readdirSync(dir),[]);
});

test('Connection details remain private and the device code is returned only to its requester',async t=>{
  const id='a'.repeat(24), secret='mock-private-value', code='MOCK-CODE';
  const done=Promise.withResolvers();
  const {json}=await local(t,{demo:false,adapters:{
    login:async (_,options)=>{options.onCode('https://example.invalid/',code);await done.promise;},
    kick:({clientSecret})=>({async verifyCredentials(){
      if(clientSecret!==secret) throw Error(clientSecret);
      return [];
    }}),
  }});
  const failure=await json('/kick',{clientId:id,secret:'mock-rejected'},400);
  assert.doesNotMatch(failure.error,/mock-rejected/);
  assert.deepEqual(await json('/kick',{clientId:id,secret}),{ok:true});
  const auth=await json('/twitch',{clientId:id});
  assert.equal(auth.code,code);
  const dashboard=await json('/dashboard');
  assert.equal(dashboard.accounts.kick,true);
  assert.equal(dashboard.accounts.pending,'twitch');
  const replies=JSON.stringify([dashboard,await json('/status')]);
  for(const value of [id,secret,code,auth.url]) assert.ok(!replies.includes(value));
  await json('/forget',{platform:'kick'},409);
  done.resolve();
  assert.deepEqual(await json('/forget',{platform:'kick'}),{ok:true});
  assert.equal((await json('/dashboard')).accounts.kick,false);
});

test('Monitoring uses distinct live channels and skips disabled slots and their API calls',async t=>{
  const prefs=settings(defaults());
  prefs.slots[0].channels=['test_a','test_b'];
  prefs.slots[1].channels=['test_a','test_b'];
  Object.assign(prefs.slots[2],{enabled:false,channels:['test_unused']});
  const calls=[], selected=[];
  const accounts={status:()=>({pending:null}),clients:()=>({
    twitch:{async live(names){calls.push(names);return names;}},
    kick:{async live(){calls.push('unexpected');return [];}},
  })};
  const players={
    async start(specs){this.phase='linked';this.ids=specs.map(s=>s.id);},
    externalNavigation(){},
    async point(slot,target){selected.push([slot.spec.id,target]);return 'Stream selected';},
    async close(){this.phase='standby';},
  };
  const engine=new Engine({dir:sandbox(t),prefs,accounts,players});
  t.after(()=>engine.stop());
  await engine.start(false);
  await engine.cycle();
  assert.deepEqual(players.ids,['twitch-1','twitch-2']);
  assert.deepEqual(calls,[['test_a','test_b']]);
  assert.deepEqual(selected,[['twitch-1','test_a'],['twitch-2','test_b']]);
  assert.equal(engine.snapshot().slots[2].managed,false);
});

async function twitchSession(t,channels) {
  const prefs=settings(defaults());
  Object.assign(prefs.slots[0],{channels,fallback:null});
  prefs.slots[1].enabled=false;
  const accounts={status:()=>({pending:null}),clients:() => ({
    twitch:{async live(names){return names;}},
  })};
  const players={
    async start(){this.phase='linked';},
    externalNavigation(){},
    async point(slot,target){return target?'Stream selected':'No eligible stream';},
    async inspect(){return 'Confirmation required in browser';},
    async close(){this.phase='standby';},
  };
  const engine=new Engine({dir:sandbox(t),prefs,accounts,players});
  t.after(()=>engine.stop());
  await engine.start(false);
  await engine.cycle();
  return engine;
}

test('A Twitch prompt triggers a fast rescan and the monitor waits for measured playback',async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const engine=await twitchSession(t,['first_demo','second_demo']);
  const status=()=>engine.snapshot().slots[0];
  const delays=[];
  const schedule=engine.schedule.bind(engine);
  engine.schedule=ms=>{delays.push(ms);schedule(ms);};
  assert.equal(status().target,'first_demo');
  await engine.inspect();
  await engine.inspect();
  assert.deepEqual(delays,[500]);
  assert.equal(status().confirmations.length,1);
  assert.equal(status().confirmations[0].channel,'first_demo');
  await engine.cycle();
  assert.equal(status().target,'second_demo');
  assert.equal(status().confirmations[0].outcome,'searching');
  let seconds=0;
  now+=10000;
  const checkedAt=new Date(now).toISOString();
  engine.players.inspect=async s=>{s.status.playback={seconds,checkedAt};return 'Playing';};
  await engine.inspect();
  assert.equal(status().confirmations[0].outcome,'searching');
  seconds=10;
  await engine.inspect();
  await engine.inspect();
  assert.equal(status().confirmations[0].outcome,'playing');
  assert.equal(status().confirmations[0].replacement,'second_demo');
  assert.equal(engine.log.filter(e=>e.message.includes('Playback resumed')).length,1);
  await engine.stop();
  assert.equal(status().confirmations,undefined);
  await engine.start(false);
  await engine.cycle();
  assert.deepEqual(status().confirmations,[]);
  assert.equal(status().target,'second_demo');
});

test('Opening the same target in a fresh tab clears the previous live state',async t=>{
  const engine=await twitchSession(t,['only_demo']);
  const [slot]=engine.slots;
  Object.assign(slot.status,{state:'Playing',playback:{seconds:15,checkedAt:new Date().toISOString()}});
  engine.players.point=async s=>{delete s.status.playback;return 'Stream selected';};
  await engine.cycle();
  assert.equal(slot.status.target,'only_demo');
  assert.equal(slot.status.state,'Stream selected');
  assert.equal(slot.status.playback,undefined);
});

test('Lists only mode reports an empty search without claiming recovery',async t=>{
  const engine=await twitchSession(t,['only_demo']);
  await engine.inspect();
  await engine.cycle();
  const [slot]=engine.snapshot().slots;
  assert.equal(slot.target,null);
  assert.equal(slot.state,'No eligible stream');
  assert.equal(slot.confirmations[0].outcome,'empty');
  assert.equal(slot.confirmations[0].replacement,null);
  assert.equal(engine.log.some(e=>e.message.includes('Playback resumed')),false);
});

test('A late prompt from a stopped session cannot pause a channel in a new session',async t=>{
  const engine=await twitchSession(t,['only_demo']);
  const pending=Promise.withResolvers();
  engine.players.inspect=()=>pending.promise;
  const inspection=engine.inspect();
  await engine.stop();
  await engine.start(false);
  await engine.cycle();
  pending.resolve('Confirmation required in browser');
  await inspection;
  assert.deepEqual(engine.snapshot().slots[0].confirmations,[]);
  assert.equal(engine.slots[0].confirmationPauses.size,0);
});

async function kickSession(t) {
  const prefs=settings(defaults());
  Object.assign(prefs.slots[2],{enabled:true,channels:['first_demo','second_demo'],fallback:null});
  const players={
    live:['first_demo'],state:'Kick resume requested',
    async start(specs,panelOnly){this.phase='linked';this.panelOnly=panelOnly;},
    externalNavigation(){},
    async point(slot,target){return target?'Stream selected':'No eligible stream';},
    async inspect(slot){
      if(this.state==='Playing') slot.status.playback={seconds:this.seconds,checkedAt:new Date().toISOString()};
      else delete slot.status.playback;
      return this.state;
    },
    async close(){this.phase='standby';},
  };
  const accounts={status:()=>({pending:null}),clients:()=>({kick:{live:async()=>players.live}})};
  const engine=new Engine({dir:sandbox(t),prefs,accounts,players});
  t.after(()=>engine.stop());
  await engine.start(true);
  await engine.cycle();
  return engine;
}

test('Kick logs a resume request once and waits for video progress on that channel',async t=>{
  const engine=await kickSession(t);
  const events=part=>engine.snapshot().events.filter(e=>e.slot==='Kick' && e.message.includes(part));
  await engine.inspect();
  await engine.inspect();
  assert.equal(events('first_demo · Paused for at least 60 seconds').length,1);
  assert.equal(engine.snapshot().slots[2].state,'Kick resume requested');
  await engine.cycle();
  engine.players.state='Player reloaded';
  await engine.inspect();
  assert.equal(events('first_demo · Player reloaded').length,1);
  Object.assign(engine.players,{state:'Playing',seconds:0});
  await engine.inspect();
  assert.equal(events('Playback resumed').length,0);
  engine.players.seconds=10;
  await engine.inspect();
  await engine.inspect();
  assert.equal(events('first_demo · Playback resumed and verified.').length,1);
});

test('Kick discards a pending resume when the stream or session changes',async t=>{
  const engine=await kickSession(t);
  await engine.inspect();
  engine.players.live=['second_demo'];
  await engine.cycle();
  assert.equal(engine.snapshot().slots[2].target,'second_demo');
  engine.players.live=['first_demo'];
  await engine.cycle();
  Object.assign(engine.players,{state:'Playing',seconds:10});
  await engine.inspect();
  assert.equal(engine.log.some(e=>e.message.includes('Playback resumed')),false);
  engine.players.state='Kick resume requested';
  await engine.inspect();
  await engine.stop();
  await engine.start(true);
  await engine.cycle();
  engine.players.state='Playing';
  await engine.inspect();
  assert.equal(engine.log.some(e=>e.message.includes('Playback resumed')),false);
});

test('Kick reports exhausted Discover to the monitor and clears the error on recovery',async t=>{
  const prefs=settings(defaults());
  prefs.slots[2].fallback='Example Game';
  let streams=[];
  const accounts={status:()=>({pending:null}),clients:()=>({
    kick:{async live(){return [];},async discover(category){return category?[]:streams;}},
  })};
  const players={
    async start(){this.phase='linked';},
    externalNavigation(){},
    async point(slot,target){return target?'Stream selected':'No eligible stream';},
    async close(){this.phase='standby';},
  };
  const engine=new Engine({dir:sandbox(t),prefs,accounts,players});
  t.after(()=>engine.stop());
  await engine.start(true);
  await engine.cycle();
  const failed=engine.snapshot().slots[2];
  assert.equal(failed.state,'No eligible stream');
  assert.match(failed.error,/Kick found no available streams/);
  assert.equal(failed.target,null);
  assert.ok(failed.checkedAt);
  await engine.cycle();
  assert.equal(engine.snapshot().slots[2].error,failed.error);
  assert.equal(engine.snapshot().events.filter(e=>e.message===failed.error).length,1);
  streams=['elsewhere'];
  await engine.cycle();
  const recovered=engine.snapshot().slots[2];
  assert.equal(recovered.error,null);
  assert.equal(recovered.source,'open');
  assert.equal(recovered.target,'elsewhere');
  assert.equal(recovered.state,'Stream selected');
});
