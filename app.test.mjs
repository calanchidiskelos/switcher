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
