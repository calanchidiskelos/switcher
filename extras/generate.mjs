import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { alerts } from './alerts.mjs';

// Only scheduled executions may change the alert table or reach a sender.
const scheduled = "if (!['production','trigger'].includes($execution.mode)) return [];";
// Embedded only in the private chat workflow. Retry from structured data so
// a failed delivery can include a verified recovery from a later check.
function prepareDelivery(store, delivery, text) {
  const {cycle} = store;
  const {changes, channel} = delivery;
  const previous = store.pending?.events ?? {};
  for (const [key, change] of Object.entries(changes)) {
    if (!change) delete previous[key];
  }
  const retry = Object.keys(previous).length > 0;
  const pending = retry ? store.pending : {next:cycle, attempts:0};
  if (!Number.isSafeInteger(pending.next) || pending.next < 1 ||
      !Number.isInteger(pending.attempts) || pending.attempts < 0 || pending.attempts > 4)
    throw Error('Invalid alert retry state.');

  const labels = {
    service:'StreamTurn status updates', browser:'Chrome connection', maintenance:'Hourly measurements',
    cpu:'CPU usage', ram:'Available memory', disk:'Disk usage', pressure:'Memory pressure',
    inventory:'Twitch Gaming badge checks', 'twitch-1':'Twitch 1', 'twitch-2':'Twitch 2', kick:'Kick'
  };
  const causes = {
    stale:'Status checks are overdue.', error:'Status check failed.',
    empty:'No live stream found in the selected category or across Kick.',
    gate:'Confirmation required in Chrome.', limit:'Player stalled after repeated attempts.',
    page:'Page unavailable.', paused:'Playback paused.', stalled:'Playback has not resumed.'
  };
  const problems = {
    service:'Status updates have stopped.', browser:'Chrome is disconnected.',
    maintenance:'Measurements are overdue.', cpu:'Usage reached 90% or more.',
    ram:'Memory is low.', disk:'Usage reached 90% or more.', pressure:'Memory pressure is high.',
    inventory:'Unable to verify badges. Check your Twitch sign-in.'
  };
  const events = {}, lines = [];
  // Never replay text from the table. Validate all names again, even if the
  // status endpoint is down or the channel privacy setting has changed.
  for (const [key, change] of Object.entries({...previous, ...changes})) {
    if (!change) continue;
    const saved = previous[key];
    if (key === 'remaining') {
      if (!Number.isSafeInteger(store.remaining) || store.remaining < 0) throw Error('Invalid badge count.');
      events[key] = {};
      lines.push('Twitch Gaming · ' + store.remaining + ' watch-time ' +
        (store.remaining === 1 ? 'badge' : 'badges') + ' missing at the last check.');
    } else if (key === 'switch-twitch-1' || key === 'switch-twitch-2') {
      const {at, outcome} = change;
      if (!Number.isSafeInteger(at) || !['playing','empty','searching'].includes(outcome))
        throw Error('Invalid channel switch.');
      const names = saved?.at === at ? saved.skipped : change.skipped;
      const skipped = Array.isArray(names) ? names.slice(0,5).map(n=>channel('twitch',n)).filter(Boolean) : [];
      const replacement = outcome === 'playing' ? channel('twitch',change.replacement) : '';
      events[key] = {at, outcome, skipped, replacement};
      const result = outcome === 'playing' ? 'Playback resumed' + (replacement ? ' on ' + replacement : '') + '.' :
        outcome === 'empty' ? 'No other eligible stream is available yet.' : 'Still looking for another stream.';
      lines.push(labels[key.slice(7)] + ' · Skipped ' + (skipped.join(', ') || 'a channel') +
        ' for one hour after a content confirmation prompt. ' + result);
    } else {
      if (!Object.hasOwn(labels,key) || typeof change.active !== 'boolean') throw Error('Invalid alert state.');
      const active = change.active;
      const event = events[key] = {active};
      let label = labels[key], problem = active ? problems[key] : '';
      if (key === 'browser' && active && change.cause === 'connecting') {
        event.cause = 'connecting';
        problem = 'Chrome is still connecting. Check the permission prompt.';
      }
      if (key === 'kick' || key === 'twitch-1' || key === 'twitch-2') {
        const platform = key === 'kick' ? 'kick' : 'twitch';
        const source = active ? change : saved;
        if (typeof source?.cause === 'string' && Object.hasOwn(causes,source.cause)) {
          event.cause = source.cause;
          problem = causes[event.cause];
          const name = channel(platform,source.name);
          if (name) { event.name = name; label += ' · ' + name; }
        }
        const resumed = !active && channel(platform,change.resumed);
        if (resumed) event.resumed = resumed;
      }
      const status = active ? (problem || 'Check the player on the dashboard.') :
        (problem ? problem + ' Issue resolved.' : 'Checks have returned to normal.') +
        (event.resumed ? ' Playing on ' + event.resumed + '.' : '');
      lines.push(label + ' · ' + status);
    }
  }
  if (!lines.length) {
    delete store.pending;
    return '';
  }
  pending.events = events;
  store.pending = pending;
  if (cycle < pending.next) return '';
  if (retry) text = 'StreamTurn · Pending alerts\n\n' + lines.join('\n');
  if (!text || text.length > 3500) throw Error('Invalid alert.');
  // Poll every minute. After a failed attempt wait 1, 2, 4, 8, then 15 cycles.
  pending.next = cycle + Math.min(15, 2 ** pending.attempts);
  pending.attempts = Math.min(4, pending.attempts + 1);
  return text;
}

const compare = (includeChannels, send) => [
  scheduled,
  "if ($input.first()?.json?.demo===true) return [];",
  "const rows=$('Read previous state').all();",
  "if(rows.length!==1) throw Error('Expected exactly one state row.');",
  "const row=rows[0].json;",
  "const first=Object.keys(row).length===0;",
  "if(!first && (row.entry!=='monitor' || typeof row.snapshot!=='string')) throw Error('Invalid state row.');",
  "const store=first?{version:1,cycle:0,issues:{},confirmationsSince:Date.now()}:JSON.parse(row.snapshot);",
  "if(store.version!==1 || !Number.isSafeInteger(store.cycle) || store.cycle<0 || !store.issues || typeof store.issues!=='object' || Array.isArray(store.issues)) throw Error('Invalid monitor state.');",
  'const evaluate = ' + alerts.toString() + ';',
  'const delivery=' + (send ? '{changes:{}}' : 'null') + ';',
  "let text=first?'':evaluate($input.first()?.json,store,Date.now()," + (includeChannels === true) + ",delivery);",
  "store.cycle++;",
  ...(send ? [prepareDelivery.toString(), 'if(!first) text=prepareDelivery(store,delivery,text);'] : []),
  "const latest=text || row.latest || '';",
  "const recorded=text ? new Date().toISOString() : row.recorded || '';",
  "return [{json:{snapshot:JSON.stringify(store),latest,recorded,text}}];"
].join('\n');

const receipt = [
  scheduled,
  "const reply=$input.first()?.json;",
  "const id=(reply?.result??reply)?.message_id;",
  "if(reply?.error || reply?.ok===false || !Number.isSafeInteger(id) || id<=0) throw Error('Telegram delivery was not confirmed.');",
  "const {snapshot:expected,text,latest,recorded}=$('Compare checks').first().json;",
  "const store=JSON.parse(expected);",
  "if(!text || !store.pending) throw Error('No pending notification.');",
  "delete store.pending;",
  "return [{json:{expected,snapshot:JSON.stringify(store),latest,recorded}}];"
].join('\n');

const confirm = [
  scheduled,
  "const result=$('Compare checks').first().json;",
  "const rows=$input.all();",
  "if(rows.length!==1 || rows[0].json.entry!=='monitor' || rows[0].json.snapshot!==result.snapshot) throw Error('State update was not confirmed.');",
  "const text=result.text;",
  "if (JSON.parse(result.snapshot).cycle<=1 || typeof text!=='string' || !text.trim() || text.length>3500) return [];",
  "return [{json:{text}}];"
].join('\n');

export function makeWorkflow({ chatId = null, includeChannels = false } = {}) {
  if (chatId !== null && (typeof chatId !== 'string' || !/^[1-9]\d{0,15}$/.test(chatId) ||
      !Number.isSafeInteger(Number(chatId)))) throw Error('Enter the positive numeric ID of your private Telegram chat.');
  const tableName = 'streamturn_alerts_' + randomUUID().replaceAll('-', '').slice(0,12);
  const fields = ['entry','snapshot','latest','recorded'];
  const filter = {
    resource:'row', dataTableId:{__rl:true,mode:'name',value:tableName},
    matchType:'allConditions',filters:{conditions:[{keyName:'entry',condition:'eq',keyValue:'monitor'}]}
  };
  const nodes = [];
  function add(name,type,typeVersion,parameters,extra={}) {
    nodes.push({
      id:randomUUID(), name, type:'n8n-nodes-base.'+type, typeVersion, parameters,
      position:[nodes.length*245,100], ...extra
    });
  }
  const code = jsCode => ({mode:'runOnceForAllItems',language:'javaScript',jsCode});
  add('Every minute','scheduleTrigger',1.2,{rule:{interval:[{field:'minutes',minutesInterval:1}]}});
  add('Scheduled runs only','code',2,code(scheduled+'\nreturn $input.all();'));
  add('Prepare alert table','dataTable',1.1,{
    resource:'table',operation:'create',tableName,
    columns:{column:fields.map(name=>({name,type:'string'}))},options:{createIfNotExists:true}
  });
  add('Read previous state','dataTable',1.1,{
    ...filter,operation:'get',returnAll:false,limit:2,orderBy:false
  },{alwaysOutputData:true});
  add('Read local status','httpRequest',4.2,{
    method:'GET',url:'http://127.0.0.1:17842/status',
    options:{timeout:6000,redirect:{redirect:{followRedirects:false}},response:{response:{responseFormat:'json'}}}
  },{onError:'continueRegularOutput',alwaysOutputData:true});
  add('Compare checks','code',2,code(compare(includeChannels,chatId !== null)),{
    notes:'The first scheduled run initializes the table silently. ' +
      (chatId !== null ? 'Unconfirmed alerts stay queued for the next delivery attempt. ' : '') +
      (includeChannels === true ? 'Alerts can include public channel names.' : 'Channel names are hidden.')
  });
  const columns = {
    mappingMode:'defineBelow',matchingColumns:[],
    value:{entry:'monitor',snapshot:'={{ $json.snapshot }}',latest:'={{ $json.latest }}',recorded:'={{ $json.recorded }}'},
    schema:fields.map(id=>({id,displayName:id,required:false,defaultMatch:false,display:true,
      type:'string',readOnly:false,removed:false})),
    attemptToConvertTypes:false,convertFieldsToString:false
  };
  add('Save alert state','dataTable',1.1,{...filter,operation:'upsert',columns,options:{dryRun:false}});
  add('Confirmed changes only','code',2,code(confirm));
  if (chatId !== null) {
    add('Notify private chat','telegram',1.2,{
      resource:'message',operation:'sendMessage',chatId,text:'={{ $json.text }}',
      additionalFields:{appendAttribution:false,parse_mode:'HTML',disable_web_page_preview:true}
    },{notes:'Select your Telegram API credential in n8n and check the private chat ID before publishing.'});
    add('Verify delivery','code',2,code(receipt));
    // A late receipt must never clear a newer snapshot.
    add('Mark delivered','dataTable',1.1,{
      ...filter,operation:'update',columns,options:{dryRun:false},
      filters:{conditions:[...filter.filters.conditions,{keyName:'snapshot',condition:'eq',keyValue:'={{ $json.expected }}'}]}
    },{retryOnFail:true,maxTries:3,waitBetweenTries:1000});
  }
  const connections = Object.fromEntries(nodes.slice(0,-1).map(({name},i)=>[name,{
    main:[[{node:nodes[i+1].name,type:'main',index:0}]]
  }]));
  return {
    name:chatId===null?'StreamTurn · Local monitor':'StreamTurn · Private Telegram alerts',
    active:false,nodes,connections,
    settings:{executionOrder:'v1',executionTimeout:50,saveDataSuccessExecution:'none',
      saveDataErrorExecution:'none',saveManualExecutions:false}
  };
}

async function main(args) {
  if (new Set(args).size !== args.length || args.some(a => !['--telegram','--include-channels'].includes(a)))
    throw Error('Usage: node extras/generate.mjs [--telegram] [--include-channels]');
  let chatId = null;
  const includeChannels = args.includes('--include-channels');
  if (args.includes('--telegram')) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('Use an interactive terminal for the chat ID.');
    const rl = createInterface({input:process.stdin,output:process.stdout});
    try { chatId=(await rl.question('Private chat ID (numbers only, never enter a bot token): ')).trim(); }
    finally { rl.close(); }
  }
  const workflow = makeWorkflow({chatId,includeChannels});
  const name = chatId===null?'streamturn-monitor.local.json':'streamturn-telegram.local.json';
  const file = new URL(name,import.meta.url);
  try {
    await writeFile(file, JSON.stringify(workflow,null,2)+'\n', {flag:'wx',mode:0o600});
  } catch (error) {
    if (error.code==='EEXIST') throw Error('The output already exists. Move it before generating a new workflow.');
    throw Error('Cannot write the workflow. Check permissions on the extras directory.');
  }
  console.log('Created extras/' + name + '. Import it into n8n and review it before publishing.');
  console.log('Local data table: ' + workflow.nodes[2].parameters.tableName);
  if (includeChannels) console.log('Alerts can include public channel names.');
  if (chatId!==null) console.log('Keep this file private. Set the Telegram credential inside n8n.');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1;});
}
