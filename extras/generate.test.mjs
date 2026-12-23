import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeWorkflow} from './generate.mjs';

test('The default workflow is inactive and uses only the local status endpoint',()=>{
  const flow=makeWorkflow();
  assert.equal(flow.active,false);
  assert.equal(flow.settings.saveDataSuccessExecution,'none');
  assert.equal(flow.nodes.length,8);
  assert.ok(flow.nodes.every(n=>!n.credentials));
  const http=flow.nodes.find(n=>n.type.endsWith('.httpRequest'));
  assert.equal(http.parameters.url,'http://127.0.0.1:17842/status');
  assert.equal(http.parameters.method,'GET');
  assert.equal(http.parameters.options.redirect.redirect.followRedirects,false);
  assert.equal(http.onError,'continueRegularOutput');
  assert.doesNotMatch(JSON.stringify(flow),/telegram|chatId|WorkflowStaticData|accessToken/i);
  const tables=flow.nodes.filter(n=>n.type.endsWith('.dataTable'));
  assert.deepEqual(tables.map(n=>n.parameters.operation),['create','get','upsert']);
  const name=tables[0].parameters.tableName;
  assert.equal(tables[0].parameters.options.createIfNotExists,true);
  assert.equal(tables[1].alwaysOutputData,true);
  assert.equal(tables[1].parameters.dataTableId.value,name);
  assert.equal(tables[2].parameters.dataTableId.value,name);
  assert.notEqual(makeWorkflow().nodes[2].parameters.tableName,name);
});

test('Telegram requires a positive chat ID and leaves the credential unset',()=>{
  for(const chatId of ['','0','-1','1.2','@channel','1:secret','{{x}}','9'.repeat(18),7])
    assert.throws(()=>makeWorkflow({chatId}),/private Telegram chat/);
  const chatId=String(1);
  const flow=makeWorkflow({chatId});
  assert.equal(flow.active,false);
  assert.equal(flow.nodes.length,11);
  assert.equal(flow.nodes[8].parameters.chatId,chatId);
  assert.equal(flow.nodes[8].type,'n8n-nodes-base.telegram');
  const ack=flow.nodes[10].parameters;
  assert.equal(ack.operation,'update');
  assert.equal(ack.dataTableId.value,flow.nodes[2].parameters.tableName);
  assert.equal(ack.matchType,'allConditions');
  assert.deepEqual(ack.filters.conditions,[{keyName:'entry',condition:'eq',keyValue:'monitor'},
    {keyName:'snapshot',condition:'eq',keyValue:'={{ $json.expected }}'}]);
  assert.deepEqual(ack.columns,flow.nodes[6].parameters.columns);
  assert.ok(flow.nodes.every(n=>!n.credentials));
  assert.doesNotMatch(JSON.stringify(flow),/accessToken|api\.telegram\.org|botToken/);
  for(let i=0;i<flow.nodes.length-1;i++)
    assert.equal(flow.connections[flow.nodes[i].name].main[0][0].node,flow.nodes[i+1].name);
});

test('Only verified changes reach the sender, never a manual or test run',()=>{
  const flow=makeWorkflow({chatId:String(1)});
  const code=i=>new Function('$input','$','$execution',flow.nodes[i].parameters.jsCode);
  const input=json=>({first:()=>({json}),all:()=>[{json}]});
  const sample={updatedAt:new Date().toISOString(),intervalSeconds:60,browserState:'linked',standby:false,
    slots:[{id:'twitch-1',platform:'twitch',enabled:true,managed:true,state:'Playing',checkedAt:new Date().toISOString()}]};
  let row={};
  function run(mode='production',corrupt=false){
    const execution={mode};
    if(!code(1)(input({}),null,execution).length) return [];
    const result=code(5)(input(sample),()=>input(row),execution)[0].json;
    row={entry:'monitor',snapshot:result.snapshot,latest:result.latest,recorded:result.recorded};
    const response=corrupt?{...row,snapshot:'{}'}:row;
    const sent=code(7)(input(response),()=>input(result),execution);
    if(sent.length) {
      const {json}=code(9)(input({ok:true,result:{message_id:1}}),()=>input(result),execution)[0];
      assert.equal(json.expected,row.snapshot);
      assert.equal(json.latest,row.latest);
      assert.equal(json.recorded,row.recorded);
      row.snapshot=json.snapshot;
    }
    return sent;
  }
  assert.deepEqual(run('test'),[]);
  assert.deepEqual(run('manual'),[]);
  assert.deepEqual(run('unknown'),[]);
  assert.deepEqual(row,{});
  assert.deepEqual(run(),[]);
  assert.equal(JSON.parse(row.snapshot).cycle,1);
  sample.slots[0].state='Confirmation required in browser';
  const alert=run('trigger');
  assert.equal(alert.length,1);
  assert.match(alert[0].json.text,/confirmation/);
  assert.equal(row.latest,alert[0].json.text);
  assert.ok(Date.parse(row.recorded));
  for(let i=0;i<20;i++) assert.deepEqual(run(),[]);
  assert.equal(row.latest,alert[0].json.text);
  sample.slots[0].state='Playing';
  sample.slots[0].target='sample_channel';
  sample.slots[0].playback={seconds:4,checkedAt:new Date().toISOString()};
  assert.match(run()[0].json.text,/normal/);
  assert.deepEqual(run(),[]);
  assert.throws(()=>run('production',true),/not confirmed/);
  row={entry:'monitor',snapshot:'corrupt'};
  assert.throws(()=>run());
});

test('Generated workflows respect the first poll and the separate channel name opt-in',()=>{
  for (const includeChannels of [false,true]) {
    const flow=makeWorkflow({chatId:'1',includeChannels});
    const compare=new Function('$input','$','$execution','Date',flow.nodes[5].parameters.jsCode);
    const acknowledge=new Function('$input','$','$execution',flow.nodes[9].parameters.jsCode);
    let now=Date.now(), row={};
    class Clock extends Date { static now(){return now;} }
    const sample={updatedAt:new Date(now).toISOString(),intervalSeconds:60,browserState:'linked',standby:false,
      slots:[{id:'twitch-1',platform:'twitch',enabled:true,managed:true,state:'Playing',checkedAt:new Date(now).toISOString(),
        target:'stream_b',source:'priority',confirmations:[]}]};
    function run() {
      const input={first:()=>({json:sample})};
      const previous=()=>({all:()=>[{json:row}]});
      const {json}=compare(input,previous,{mode:'production'},Clock)[0];
      row={entry:'monitor',...json};
      if(json.text) row.snapshot=acknowledge({first:()=>({json:{message_id:1}})},
        ()=>({first:()=>({json})}),{mode:'production'})[0].json.snapshot;
      return row.text;
    }
    const event={at:new Date(now-1).toISOString(),channel:'stream_a',replacement:'stream_b',outcome:'playing'};
    sample.slots[0].confirmations.push(event);
    assert.equal(run(),'');
    now+=60_000;
    assert.equal(run(),'');
    sample.slots[0].confirmations.push({...event,at:new Date(now).toISOString()});
    now+=60_000;
    const text=run();
    assert.match(text,/Playback resumed/);
    if (includeChannels) assert.match(text,/stream_a.*stream_b/);
    else assert.doesNotMatch(text,/stream_a|stream_b/);
    assert.doesNotMatch(row.snapshot,/stream_a|stream_b/);
    assert.equal(run(),'');
  }
});

// Execute the generated Code nodes against a serialized Data Table row.
// A missing receipt simulates a failed send or an interrupted execution.
function monitor({includeChannels=false,chatId='1',row={},now=Date.now()}={}) {
  const {nodes}=makeWorkflow({chatId,includeChannels});
  const code=i=>new Function('$input','$','$execution','Date',nodes[i].parameters.jsCode);
  const input=json=>({first:()=>({json}),all:()=>[{json}]});
  const iso=()=>new Date(now).toISOString();
  class Clock extends Date { static now(){return now;} }
  const execution={mode:'trigger'};
  let latest;
  function run(slot={},status={},mode='trigger') {
    now+=60_000;
    const updatedAt=iso();
    const kick={id:'kick',platform:'kick',managed:true,enabled:true,state:'Paused',
      target:'first-live',source:'category',checkedAt:updatedAt,playback:{seconds:4,checkedAt:updatedAt},...slot};
    const sample={browserState:'linked',updatedAt,intervalSeconds:60,slots:[kick],...status};
    const result=code(5)(input(sample),()=>input(row),{mode},Clock);
    if(!result.length) return '';
    latest=result[0].json;
    const {snapshot,recorded,latest:message}=latest;
    row={entry:'monitor',snapshot,latest:message,recorded};
    const sent=code(7)(input(row),()=>input(latest),execution,Clock);
    return sent[0]?.json.text??'';
  }
  function receipt(reply={message_id:1},mode='trigger',attempt=latest) {
    const [ack]=code(9)(input(reply),()=>input(attempt),{mode},Clock);
    if(!ack || ack.json.expected!==row.snapshot) return false;
    const {snapshot,recorded,latest:message}=ack.json;
    row={entry:'monitor',snapshot,latest:message,recorded};
    return true;
  }
  return {run,receipt,iso,attempt:()=>latest,state:()=>JSON.parse(row.snapshot),restart:()=>({row,now})};
}

test('Unconfirmed Kick alerts survive restart, back off and clear only on a matching receipt',()=>{
  const m=monitor({includeChannels:true});
  for(let i=0;i<3;i++) assert.equal(m.run(),'');
  assert.match(m.run(),/Kick · first-live · Playback is still paused/);
  const original=m.attempt();
  for(const reply of [{},{message_id:0},{message_id:'1'},{ok:false,message_id:1},{message_id:1,error:'timeout'}])
    assert.throws(()=>m.receipt(reply),/not confirmed/);
  assert.equal(m.receipt({message_id:3},'manual'),false);
  assert.ok(m.state().pending);
  const next=monitor({...m.restart(),includeChannels:true});
  for(const delay of [1,2,4,8,15,15]) {
    for(let i=1;i<delay;i++) assert.equal(next.run(),'');
    assert.match(next.run(),/Pending alerts\n\nKick · first-live · Playback paused\./);
  }
  assert.equal(next.receipt({message_id:1},'trigger',original),false);
  assert.ok(next.state().pending);
  const before=next.restart().row;
  assert.ok(next.receipt({ok:true,result:{message_id:2}}));
  assert.equal(next.state().pending,undefined);
  assert.doesNotMatch(next.restart().row.snapshot,/first-live/);
  assert.equal(next.restart().row.latest,before.latest);
  assert.equal(next.restart().row.recorded,before.recorded);
  assert.equal(next.run(),'');
});

test('A pending summary retains the affected channel and the channel where playback actually resumed',()=>{
  for(const includeChannels of [false,true]) {
    const m=monitor({includeChannels});
    for(let i=0;i<4;i++) m.run();
    const waiting=m.run({state:'Kick resume requested'});
    assert.match(waiting,/Playback paused/);
    assert.doesNotMatch(waiting,/resolved|Playing on/);
    assert.equal(m.run({state:'Playing',target:'second-live'}),'');
    const text=m.run({state:'Playing',target:'third-live'});
    assert.match(text,/Playback paused\. Issue resolved\./);
    if(includeChannels) assert.match(text,/first-live .*Playing on second-live/);
    else assert.doesNotMatch(JSON.stringify(m.restart().row),/first-live|second-live/);
    assert.doesNotMatch(text,/third-live/);
    assert.ok(m.receipt());
    assert.equal(m.run({state:'Playing'}),'');
  }
});

test('Retries merge new causes safely and revalidate opt-in names without forwarding raw input',()=>{
  const m=monitor({includeChannels:true});
  const issue={target:'https://example.invalid/<private>',error:'private-token'};
  m.run();
  m.run(issue);
  assert.match(m.run(issue),/Status check failed/);
  const status={health:{sampledAt:m.iso(),cpuPercent:93}};
  const retry=m.run(issue,status);
  assert.match(retry,/Kick · Status check failed\.\nCPU usage/);
  assert.doesNotMatch(JSON.stringify(m.restart().row),/https|private|token/);
  const saved=m.restart();
  const state=m.state();
  state.pending.events.kick.name='<b>injected</b>';
  saved.row.snapshot=JSON.stringify(state);
  const restarted=monitor({...saved,includeChannels:true});
  restarted.run(issue,status);
  const recovered=restarted.run({state:'Playing'},status);
  assert.match(recovered,/Status check failed\. Issue resolved\. Playing on first-live/);
  assert.doesNotMatch(recovered,/injected|https|private|token/);
  const hidden=monitor({...restarted.restart(),includeChannels:false});
  for(let i=1;i<4;i++) assert.equal(hidden.run({state:'Playing'},status),'');
  assert.match(hidden.run({state:'Playing'},status),/Issue resolved/);
  assert.doesNotMatch(JSON.stringify(hidden.restart().row),/first-live|injected/);
});

test('A paused or disabled session drops obsolete slot alerts without reporting recovery',()=>{
  for(const [slot,status] of [[{enabled:false},{}],[{managed:false},{}],[{}, {armed:false}],[{}, {standby:true}]]) {
    const m=monitor();
    m.run();
    assert.match(m.run({state:'Confirmation required in browser'}),/confirmation/);
    const before=m.restart().row;
    assert.equal(m.run({}, {demo:true}),'');
    assert.equal(m.run({}, {},'manual'),'');
    assert.deepEqual(m.restart().row,before);
    assert.equal(m.run(slot,status),'');
    assert.equal(m.state().pending,undefined);
    assert.equal(m.run({state:'Playing'}),'');
  }
});

test('A Twitch skip retry uses the original verified replacement even after the event expires',()=>{
  for(const includeChannels of [false,true]) {
    const m=monitor({includeChannels});
    const twitch={id:'twitch-1',platform:'twitch',state:'Playing',target:'stream_b',source:'priority'};
    m.run(twitch);
    m.run(twitch);
    const event={at:m.iso(),channel:'stream_a',replacement:'stream_b',outcome:'playing'};
    assert.match(m.run({...twitch,confirmations:[event]}),/content confirmation/);
    const text=m.run({...twitch,target:'stream_c'});
    assert.match(text,/Twitch 1 .*content confirmation.*Playback resumed/);
    if(includeChannels) assert.match(text,/stream_a.*stream_b/);
    else assert.doesNotMatch(JSON.stringify(m.restart().row),/stream_a|stream_b/);
    assert.doesNotMatch(text,/stream_c/);
    assert.ok(m.receipt());
    assert.doesNotMatch(m.restart().row.snapshot,/stream_a|stream_b/);
    assert.equal(m.run(twitch),'');
  }
});

test('The local workflow records each change once without a delivery queue',()=>{
  const m=monitor({chatId:null});
  m.run();
  const gate={state:'Confirmation required in browser'};
  assert.match(m.run(gate),/confirmation/);
  assert.equal(m.state().pending,undefined);
  assert.equal(m.run(gate),'');
  assert.match(m.run({state:'Playing'}),/normal/);
  assert.equal(m.state().pending,undefined);
});
