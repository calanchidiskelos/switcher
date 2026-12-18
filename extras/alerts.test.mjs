import {test} from 'node:test';
import assert from 'node:assert/strict';
import {alerts} from './alerts.mjs';

function fixture() {
  let now=Date.now(), memory={issues:{}};
  function run(slot={},status={}) {
    now+=60_000;
    const time=new Date(now).toISOString();
    const sample={id:'twitch-1',platform:'twitch',enabled:true,managed:true,
      target:'sample_channel',state:'Playing',error:null,checkedAt:time,...slot};
    const output=alerts({
      standby:false,demo:false,browserState:'linked',intervalSeconds:60,
      updatedAt:time,slots:[sample],...status
    },memory,now);
    memory=JSON.parse(JSON.stringify(memory));
    for (const text of [output,JSON.stringify(memory)]) assert.doesNotMatch(text,/sample_channel|https?:|@|[<>&]/);
    assert.ok(output.length<=3500);
    return output;
  }
  return {run, timestamp:()=>new Date(now).toISOString()};
}

test('Ordinary channel changes, standby, disabled and released slots remain silent',()=>{
  const {run}=fixture();
  const gate={state:'Confirmation required in browser'};
  assert.equal(run(),'');
  assert.equal(run({state:'Switching channel',target:'different'}),'');
  assert.equal(run(gate,{standby:true,browserState:'standby'}),'');
  assert.equal(run(gate,{demo:true}),'');
  assert.equal(run(gate,{armed:false}),'');
  for(const changed of [{managed:false},{enabled:false},{armed:false},{managed:undefined},{enabled:undefined}])
    assert.equal(run({...gate,...changed}),'');
  assert.match(run(gate),/Chrome needs/);
  assert.equal(run({...gate,managed:false}),'');
  assert.equal(run(),'');
});

test('Persistent conditions count independent readings and recover only once',()=>{
  const {run,timestamp}=fixture();
  const pause={state:'Paused'};
  const checkedAt=timestamp();
  for(let i=0;i<3;i++) assert.equal(run({...pause,checkedAt}),'');
  assert.equal(run(pause),'');
  assert.match(run(pause),/Twitch 1 .*paused/);
  assert.equal(run(pause),'');
  assert.equal(run({state:'Stream selected'}),'');
  assert.match(run(),/normal/);
  assert.equal(run(),'');
  assert.match(run({id:'kick',platform:'kick',state:'Player stalled, retry limit reached'}),/Kick .*stalled/);
});

test('Kick Discover needs two separate empty searches, then sends one alert and one recovery',()=>{
  const {run,timestamp}=fixture();
  const empty={platform:'kick',id:'kick',state:'No eligible stream',target:null,error:'sample_channel'};
  const checkedAt=timestamp();
  assert.equal(run({...empty,checkedAt}),'');
  assert.equal(run({...empty,checkedAt}),'');
  assert.match(run(empty),/^Kick .*Discover found no live channel/);
  assert.equal(run(empty),'');
  assert.match(run({id:'kick',platform:'kick'}),/^Kick .*normal/);
  assert.equal(run({id:'kick',platform:'kick'}),'');
  assert.equal(run({...empty,error:null}),'');
  assert.equal(run({...empty,error:null}),'');
});

test('Transient failures are filtered, raw errors never leave the workflow',()=>{
  const {run}=fixture();
  const error={error:'sample_channel https://example.invalid/<private>'};
  assert.equal(run(error),'');
  assert.equal(run(),'');
  assert.equal(run(error),'');
  assert.match(run(error),/Status check failed/);
  assert.equal(run(error),'');
  assert.match(run(),/normal/);
  assert.equal(run({},{error:'timeout'}),'');
  assert.match(run({},{updatedAt:'2020-01-01'}),/updates have stopped/);
  assert.equal(run({},{error:'timeout'}),'');
  assert.match(run(),/resumed/);
});

test('Chrome connection problems do not produce repeated messages',()=>{
  const {run}=fixture();
  const connecting={standby:true,browserState:'connecting'};
  assert.equal(run({},connecting),'');
  assert.equal(run({},connecting),'');
  assert.match(run({},connecting),/permission prompt/);
  assert.equal(run({},{standby:true,browserState:'error'}),'');
  assert.match(run(),/connected again/);
  assert.match(run({},{standby:true,browserState:'disconnected'}),/disconnected/);
  assert.equal(run({},{standby:true,browserState:'disconnected'}),'');
});

test('One aggregate alert per sample, with no false recovery from missing metrics',()=>{
  const {run,timestamp}=fixture();
  const sample=(values={})=>({standby:true,browserState:'standby',health:{
    sampledAt:timestamp(),cpuPercent:93,memoryPercent:74,availableMB:200,diskPercent:95,pressure:7,
    warnings:['https://example.invalid/'],...values
  }});
  const first=run({},sample());
  for(const word of ['CPU','memory','Disk','pressure']) assert.ok(first.includes(word));
  assert.equal(run({},sample({cpuPercent:98})),'');
  assert.equal(run({},{health:null}),'');
  assert.equal(run({},sample({cpuPercent:null,availableMB:null})),'');
  const normal={cpuPercent:45,memoryPercent:65,availableMB:1024,diskPercent:70,pressure:0};
  assert.equal((run({},sample(normal)).match(/normal/g)||[]).length,4);
  assert.equal(run({},sample(normal)),'');
});

test('Missing emotes never trigger a badge alert or inflate the badge count',()=>{
  const {run,timestamp}=fixture();
  const snapshot=total=>({gaming:{checkedAt:timestamp(),total,earned:0,remaining:total,
    rewards:{total:total+1,earned:0,remaining:total+1,kind:'emote',reward:'ExampleWave'}}});
  assert.equal(run({},snapshot(0)),'');
  const text=run({},snapshot(1));
  assert.match(text,/1 watch-time badge missing out of 1/);
  assert.doesNotMatch(text,/ExampleWave/);
  assert.equal(run({},snapshot(1)),'');
});

test('Only verified badge counts are reported for managed Twitch slots',()=>{
  const {run,timestamp}=fixture();
  const snapshot=(patch={})=>({gaming:{checkedAt:timestamp(),total:5,earned:3,remaining:2,
    game:'sample_channel',message:'https://example.invalid/',...patch}});
  assert.equal(run({managed:false},snapshot()),'');
  assert.equal(run({id:'kick',platform:'kick'},snapshot()),'');
  assert.match(run({},snapshot()),/2 watch-time badges/);
  assert.equal(run({},snapshot({progress:100})),'');
  assert.equal(run({},snapshot({remaining:null,earned:null,total:null})),'');
  assert.equal(run({},snapshot({remaining:0,earned:3,total:5})),'');
  assert.equal(run({},snapshot()),'');
  assert.match(run({},snapshot({remaining:1,earned:4})),/1 watch-time badge/);
  assert.equal(run({},snapshot({remaining:0,earned:5})),'');
  const fail={gaming:{message:'Unable to verify Twitch inventory.',checkedAt:null}};
  assert.equal(run({},fail),'');
  assert.equal(run({},fail),'');
  assert.match(run({},fail),/Unable to verify badges/);
  assert.equal(run({},fail),'');
  assert.match(run({},snapshot({remaining:0,earned:5})),/Badge checks have resumed/);
});
