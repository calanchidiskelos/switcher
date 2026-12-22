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
  assert.equal(flow.nodes.length,9);
  assert.equal(flow.nodes.at(-1).parameters.chatId,chatId);
  assert.equal(flow.nodes.at(-1).type,'n8n-nodes-base.telegram');
  assert.ok(flow.nodes.every(n=>!n.credentials));
  assert.doesNotMatch(JSON.stringify(flow),/accessToken|api\.telegram\.org|botToken/);
  for(let i=0;i<flow.nodes.length-1;i++)
    assert.equal(flow.connections[flow.nodes[i].name].main[0][0].node,flow.nodes[i+1].name);
});

test('Only verified changes reach the last node, never a manual or test run',()=>{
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
    return code(7)(input(response),()=>input(result),execution);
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
