import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {once} from 'node:events';
import {Engine} from './engine.mjs';
import {Accounts, defaults, privateDir, readSettings, settings} from './storage.mjs';
import {sampleHealth} from './health.mjs';

const host='127.0.0.1';
const publicFiles=new Map([
  ['/', ['index.html','text/html']], ['/panel.css',['panel.css','text/css']],
  ['/panel.js',['panel.js','text/javascript']], ['/mark.svg',['mark.svg','image/svg+xml']]
]);
const policy={
  'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; object-src 'none'",
  'Cache-Control':'no-store','Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'
};
async function bodyOf(req){
  let bytes=0;
  const chunks=[];
  for await (const chunk of req) {
    bytes+=chunk.length;
    if(bytes>64000) throw Error('Request too large.');
    chunks.push(chunk);
  }
  let body;
  try {body=JSON.parse(Buffer.concat(chunks).toString('utf8'));} catch {throw Error('Invalid request.');}
  if(!body || typeof body!=='object' || Array.isArray(body)) throw Error('Invalid request.');
  return body;
}

export function createApp({dir=join(homedir(),'.local','share','streamturn'),demo=false,accounts,players}={}) {
  if(!demo) privateDir(dir);
  const prefs=demo?settings(defaults()):readSettings(dir);
  accounts??=demo?{status:()=>({twitch:true,kick:true,pending:null,note:''})}:new Accounts(dir);
  const engine=new Engine({prefs,accounts,dir,demo,players});
  const data=()=>({...engine.snapshot(),accounts:accounts.status(),settings:engine.prefs});
  async function handle(req,res) {
    const addr=host+':'+req.socket.localPort;
    const site=req.headers['sec-fetch-site'];
    const send=(status,obj,type='application/json')=>{
      res.writeHead(status,{...policy,'Content-Type':type+'; charset=utf-8'});
      res.end(type==='application/json'?JSON.stringify(obj):obj);
    };
    if(req.headers.host!==addr || (site && !['none','same-origin'].includes(site)))
      return send(403,{error:'Only local requests are allowed.'});
    const path=req.url;
    if(req.method==='GET'){
      if(publicFiles.has(path)){
        const [file,mime]=publicFiles.get(path);
        return send(200,readFileSync(new URL(file,import.meta.url)),mime);
      }
      if(path==='/status') return send(200,engine.snapshot());
      if(path==='/dashboard' && req.headers['x-streamturn']==='1') return send(200,data());
      if(/^\/slot\/[a-f0-9-]{36}$/.test(path)) return send(200,'<title>StreamTurn</title>Opening stream…','text/html');
      return send(404,{error:'Not found.'});
    }
    if(req.method!=='POST' || req.headers.origin!=='http://'+addr || site!=='same-origin' ||
        req.headers['x-streamturn']!=='1' || req.headers['content-type']!=='application/json')
      return send(403,{error:'Use the local StreamTurn dashboard.'});
    let body;
    try {body=await bodyOf(req);} catch {return send(400,{error:'Invalid request or too much data.'});}
    if(path==='/settings') {
      try {engine.update(body.settings,body.revision);}
      catch(e) {return send(409,{error:e.message.startsWith('Cannot')?'Unable to save. Check channel names, category and permissions.':e.message.slice(0,170)});}
      return send(200,data());
    }
    if(path==='/session'){
      if(body.action==='start' && typeof body.panelOnly==='boolean') {
        try {await engine.start(body.panelOnly);} catch {
          return send(409,{error:engine.players.phase==='error'?engine.players.message:
            'Check your connections. Enable a slot and add a channel or turn on Discover.'});
        }
      } else if(body.action==='stop' && !engine.busy) await engine.stop();
      else return send(409,{error:'Wait for the connection to finish.'});
      return send(200,data());
    }
    if(demo || engine.busy || engine.running || accounts.status().pending)
      return send(409,{error:'Manage connections when monitoring is stopped.'});
    try {
      if(path==='/twitch' && typeof body.clientId==='string')
        return send(200,await accounts.authorizeTwitch(body.clientId.trim()));
      if(path==='/kick' && typeof body.clientId==='string' && typeof body.secret==='string')
        return send(200,await accounts.authorizeKick(body.clientId.trim(),body.secret.trim()));
      if(path==='/forget' && ['twitch','kick'].includes(body.platform)) {
        accounts.forget(body.platform);return send(200,{ok:true});
      }
    } catch {return send(400,{error:'Could not connect or update the service. Check the credentials and try again.'});}
    return send(404,{error:'Unknown action.'});
  }
  const server=createServer((req,res)=>handle(req,res).catch(()=>{
    if(!res.headersSent)res.writeHead(500,{...policy,'Content-Type':'application/json'});
    res.end('{"error":"Local operation failed."}');
  }));
  server.requestTimeout=15000;
  server.headersTimeout=10000;
  const sample=()=>sampleHealth(dir).then(h=>{engine.health=h;}).catch(()=>{});
  let timer;
  return {engine,server,async listen(port=demo?17843:17842){
    server.listen(port,host);
    await once(server,'listening');
    if(!demo && process.platform==='linux') {void sample();timer=setInterval(sample,3600000);}
    return 'http://'+host+':'+server.address().port+'/';
  },async close(){
    clearInterval(timer);server.close();engine.reset();await engine.players.close();
  }};
}

if(import.meta.main) {
  process.umask(0o077);
  try {
    const mode=process.argv[2]||'';
    if(mode==='--check'){
      settings(defaults());
      for(const [file] of publicFiles.values())readFileSync(new URL(file,import.meta.url));
      console.log('Configuration and dashboard OK.');
    } else {
      if(!['','--demo'].includes(mode)) throw Error('Usage: node app.mjs [--check | --demo]');
      if(!mode && (process.platform!=='linux'||process.getuid()===0)) throw Error('Run StreamTurn as a regular Linux desktop user.');
      const app=createApp({demo:mode==='--demo'});
      console.log('StreamTurn',await app.listen());
      for(const signal of ['SIGINT','SIGTERM','SIGHUP']) process.once(signal,async()=>{
        await app.close(); process.exit(0);
      });
    }
  } catch(e) {
    console.error(e.code==='EADDRINUSE'?'StreamTurn is already running or the local port is in use.':
      e.message?.startsWith('Run StreamTurn')?e.message:'Cannot start StreamTurn. Check the installation and local data folder.');
    process.exitCode=1;
  }
}
