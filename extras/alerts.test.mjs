import {test} from 'node:test';
import assert from 'node:assert/strict';
import {alerts} from './alerts.mjs';

function fixture(includeChannels=false) {
  let now=Date.now(), memory={issues:{}};
  function run(slot={},status={}) {
    now+=60_000;
    const time=new Date(now).toISOString();
    const sample={id:'twitch-1',platform:'twitch',enabled:true,managed:true,
      target:'sample_channel',source:'priority',state:'Playing',error:null,checkedAt:time,
      playback:{seconds:4,checkedAt:time},...slot};
    const output=alerts({
      standby:false,demo:false,browserState:'linked',intervalSeconds:60,
      updatedAt:time,slots:[sample],...status
    },memory,now,includeChannels);
    memory=JSON.parse(JSON.stringify(memory));
    for (const text of [output,JSON.stringify(memory)]) assert.doesNotMatch(text,/https?:|@|[<>&]/);
    if (!includeChannels) assert.doesNotMatch(output,/sample_channel/);
    assert.ok(output.length<=3500);
    return output;
  }
  return {run, timestamp:(offset=0)=>new Date(now+offset).toISOString(), snapshot:()=>JSON.stringify(memory)};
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

test('A request to resume Kick does not resolve a pause until video advances',()=>{
  const {run,timestamp}=fixture(true);
  const kick={id:'kick',platform:'kick',source:'category',target:'sample-live',state:'Paused'};
  assert.equal(run(kick),'');
  assert.equal(run(kick),'');
  assert.match(run(kick),/Kick · sample-live .*paused/);
  assert.equal(run({...kick,state:'Kick resume requested'}),'');
  assert.equal(run({...kick,state:'Checking playback'}),'');
  assert.equal(run({...kick,state:'Playing',playback:{seconds:0,checkedAt:timestamp()}}),'');
  assert.equal(run({...kick,state:'Playing',playback:{seconds:1,checkedAt:timestamp(-600_000)}}),'');
  assert.match(run({...kick,state:'Playing'}),/normal.*Playing on sample-live/);
  assert.equal(run({...kick,state:'Playing'}),'');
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

test('A quick Twitch replacement is reported once, with channel names hidden by default',()=>{
  for(const include of [false,true]) {
    const {run,timestamp,snapshot}=fixture(include);
    const old={channel:'old_stream',at:timestamp(),outcome:'playing',replacement:'another'};
    assert.equal(run({confirmations:[old]}),'');
    assert.equal(run({confirmations:[old]}),'');
    const event={channel:'first_stream',at:timestamp(),outcome:'playing',replacement:'second_stream'};
    const switched={target:'second_stream',confirmations:[old,event]};
    const text=run(switched);
    assert.match(text,/Twitch 1 .*content confirmation.*one hour\. Playback resumed/);
    assert.doesNotMatch(text,/old_stream|another/);
    if (include) assert.match(text,/skipped first_stream .*resumed on second_stream\./);
    else assert.doesNotMatch(text,/first_stream|second_stream/);
    assert.doesNotMatch(snapshot(),/old_stream|another|first_stream|second_stream/);
    assert.equal(run(switched),'');
    assert.equal(run(),'');
    assert.equal(run(switched),'');
  }
});

test('Consecutive Twitch confirmations produce one summary without requesting manual action',()=>{
  const {run,timestamp}=fixture(true);
  run();
  const first={channel:'first_stream',at:timestamp(1),outcome:'searching',replacement:null};
  const waiting={target:first.channel,state:'Confirmation required in browser',confirmations:[first]};
  assert.equal(run(waiting),'');
  const second={...first,at:timestamp(),channel:'second_stream'};
  const confirmations=[first,second];
  assert.equal(run({...waiting,target:second.channel,confirmations}),'');
  Object.assign(second,{outcome:'playing',replacement:'third_stream'});
  const text=run({target:'third_stream',confirmations});
  assert.match(text,/skipped first_stream, second_stream .*resumed on third_stream/);
  assert.doesNotMatch(text,/\n|Chrome needs/);
  assert.equal(run({target:'third_stream',confirmations}),'');
});

test('A prolonged search is announced after three minutes and recovery only after verified playback',()=>{
  const {run,timestamp}=fixture(true);
  run(); run();
  const event={channel:'first_stream',at:timestamp(),outcome:'searching',replacement:null};
  const waiting={target:null,state:'Switching channel',confirmations:[event]};
  assert.equal(run(waiting),'');
  assert.equal(run(waiting),'');
  assert.match(run(waiting),/first_stream.*Still looking/);
  assert.equal(run(waiting),'');
  Object.assign(event,{outcome:'playing',replacement:'second_stream'});
  const active={confirmations:[event],target:'second_stream'};
  assert.equal(run(active),'Twitch 1 · Playback resumed on second_stream.');
  assert.equal(run(active),'');
});

test('An empty search never signals playback. Later video progress must be fresh and newer than the skip',()=>{
  const {run,timestamp}=fixture(true);
  run(); run();
  const event={channel:'first_stream',at:timestamp(),outcome:'empty',replacement:null};
  const empty={target:null,state:'No eligible stream',confirmations:[event]};
  assert.match(run(empty),/first_stream.*No other eligible stream/);
  assert.equal(run(empty),'');
  assert.equal(run({state:'Stream selected'}),'');
  assert.equal(run({playback:null}),'');
  assert.equal(run({playback:{seconds:0,checkedAt:timestamp()}}),'');
  assert.equal(run({playback:{seconds:1,checkedAt:event.at}}),'');
  for(let i=0;i<5;i++) assert.equal(run({...empty,confirmations:[]}),'');
  assert.equal(run({target:'returning'}),'Twitch 1 · Playback resumed on returning.');
  assert.equal(run(),'');
});

test('Channel context requires an explicit opt-in and a supported source with a valid public slug',()=>{
  const {run,timestamp}=fixture(true);
  const blocked={state:'Player stalled, retry limit reached'};
  for(const target of ['ab','token_123','login','<tag>','x@y','https://example.invalid','with-hyphen','x'.repeat(26)]) {
    assert.match(run({...blocked,target}),/^Twitch 1 · The player/);
    run();
  }
  assert.match(run({...blocked,source:'category'}),/^Twitch 1 · The player/);
  run();
  assert.match(run({...blocked,target:'example_a'}),/^Twitch 1 · example_a · The player/);
  assert.equal(run({playback:null}),'');
  assert.match(run({target:'example_b',source:'shared'}),/Playing on example_b/);
  const event={at:timestamp(),channel:'example_a',outcome:'playing',replacement:'<b>injected</b>'};
  assert.equal(run({confirmations:[{...event,channel:'https://example.invalid'}]}),'');
  assert.equal(run({confirmations:[{...event,at:'2020-01-01'}]}),'');
  assert.equal(run({confirmations:[event]}),'');
  assert.equal(run({confirmations:[{...event,replacement:event.channel}]}),'');
  const kick={id:'kick',platform:'kick',source:'category',target:'example-2',state:'Confirmation required in browser'};
  assert.match(run(kick),/^Kick · example-2 · Chrome needs/);
});
