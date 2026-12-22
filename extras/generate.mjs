import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { alerts } from './alerts.mjs';

// Only scheduled executions may change the alert table or reach a sender.
const scheduled = "if (!['production','trigger'].includes($execution.mode)) return [];";
const compare = includeChannels => [
  scheduled,
  "const rows=$('Read previous state').all();",
  "if(rows.length!==1) throw Error('Expected exactly one state row.');",
  "const row=rows[0].json;",
  "const first=Object.keys(row).length===0;",
  "if(!first && (row.entry!=='monitor' || typeof row.snapshot!=='string')) throw Error('Invalid state row.');",
  "const store=first?{version:1,cycle:0,issues:{},confirmationsSince:Date.now()}:JSON.parse(row.snapshot);",
  "if(store.version!==1 || !Number.isSafeInteger(store.cycle) || store.cycle<0 || !store.issues || typeof store.issues!=='object' || Array.isArray(store.issues)) throw Error('Invalid monitor state.');",
  'const evaluate = ' + alerts.toString() + ';',
  "const text=first?'':evaluate($input.first()?.json,store,Date.now()," + (includeChannels === true) + ");",
  "store.cycle++;",
  "const latest=text || row.latest || '';",
  "const recorded=text ? new Date().toISOString() : row.recorded || '';",
  "return [{json:{snapshot:JSON.stringify(store),latest,recorded,text}}];"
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
  add('Compare checks','code',2,code(compare(includeChannels)),{
    notes:'The first scheduled run initializes the table silently. Later runs report changes only. ' +
      (includeChannels === true ? 'Alerts can include public channel names.' : 'Channel names are hidden.')
  });
  add('Save alert state','dataTable',1.1,{
    ...filter,operation:'upsert',
    columns:{
      mappingMode:'defineBelow',matchingColumns:[],
      value:{entry:'monitor',snapshot:'={{ $json.snapshot }}',latest:'={{ $json.latest }}',recorded:'={{ $json.recorded }}'},
      schema:fields.map(id=>({id,displayName:id,required:false,defaultMatch:false,display:true,
        type:'string',readOnly:false,removed:false})),
      attemptToConvertTypes:false,convertFieldsToString:false
    },options:{dryRun:false}
  });
  add('Confirmed changes only','code',2,code(confirm));
  if (chatId !== null) {
    add('Notify private chat','telegram',1.2,{
      resource:'message',operation:'sendMessage',chatId,text:'={{ $json.text }}',
      additionalFields:{appendAttribution:false,parse_mode:'HTML',disable_web_page_preview:true}
    },{notes:'Select your Telegram API credential in n8n and check the private chat ID before publishing.'});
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
