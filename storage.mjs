import {existsSync, readFileSync, writeFileSync, mkdirSync, lstatSync, renameSync, unlinkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {config} from './core.mjs';
import {createDevice, loginDevice} from './device.mjs';
import {createKick} from './kick.mjs';

export const defaults=()=>JSON.parse(readFileSync(new URL('./config.example.json',import.meta.url),'utf8'));
export function settings(input) {
  const clean=config(input);
  if(clean.mode!=='watch') throw Error('This edition supports watch mode only.');
  if(clean.slots.map(s=>s.id).join(',')!=='twitch-1,twitch-2,kick') throw Error('Expected two Twitch slots and one Kick slot.');
  for(const s of clean.slots) {
    if(s.channels.length>300) throw Error('Choose at most 300 channels per slot.');
    if(s.fallback!==null && (s.platform==='kick' ? !s.fallback || /[\u0000-\u001f]/.test(s.fallback) : s.fallback!=='')) {
      throw Error('Check the Discover settings. Kick needs a category name.');
    }
  }
  return clean;
}

export function privateDir(dir) {
  mkdirSync(dir,{recursive:true,mode:0o700});
  const st=lstatSync(dir);
  if(!st.isDirectory() || (process.getuid && (st.uid!==process.getuid() || (st.mode&0o077))))
    throw Error('The StreamTurn data directory must belong to you and have permissions 700.');
}
function readLocal(file) {
  const st=lstatSync(file);
  if(!st.isFile() || st.nlink!==1 || st.size>512000 || (process.getuid && (st.uid!==process.getuid() || (st.mode&0o077)))) throw Error('Check file permissions.');
  return JSON.parse(readFileSync(file,'utf8'));
}
export function saveLocal(file,value) {
  const tmp=file+'.'+randomUUID()+'.tmp';
  try {
    writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'});
    renameSync(tmp,file);
  } catch {
    try {unlinkSync(tmp);} catch {}
    throw Error('Cannot save local settings. Check the folder permissions and available space.');
  }
}
export function readSettings(dir) {
  const file=join(dir,'config.json');
  if(!existsSync(file)) saveLocal(file,defaults());
  try {return settings(readLocal(file));} catch {throw Error('Check ~/.local/share/streamturn/config.json and its permissions.');}
}
export const saveSettings=(dir,value)=>saveLocal(join(dir,'config.json'),{mode:value.mode,intervalSeconds:value.intervalSeconds,
  slots:value.slots.map(({id,...spec})=>spec)});

export class Accounts {
  constructor(dir,{login=loginDevice,kick=createKick,twitch=createDevice}={}) {
    this.twitchFile=join(dir,'twitch.json');
    this.kickFile=join(dir,'kick.json');
    this.login=login;
    this.createKick=kick;
    this.createTwitch=twitch;
    this.pending=null;
    this.note='';
  }
  status() {
    return {twitch:existsSync(this.twitchFile),kick:existsSync(this.kickFile),pending:this.pending,note:this.note};
  }
  clients() {
    const out={};
    if(existsSync(this.twitchFile)) out.twitch=this.createTwitch({sessionFile:this.twitchFile});
    if(existsSync(this.kickFile)) {
      const {clientId,clientSecret}=readLocal(this.kickFile);
      out.kick=this.createKick({clientId,clientSecret});
    }
    return out;
  }
  authorizeTwitch(id) {
    if(this.pending || !/^[a-z0-9]{20,64}$/i.test(id)) throw Error('Enter the client ID of a public Twitch app.');
    this.pending='twitch';this.note='';
    // Return the device code to the requesting tab only. Never put it in status or logs.
    return new Promise((resolve,reject)=>{
      Promise.resolve().then(()=>this.login(id,{sessionFile:this.twitchFile,
        onCode:(url,code)=>resolve({url,code})})).then(()=>{
          this.note='Twitch connected.'; resolve({ok:true});
        }).catch(()=>{
          this.note='Could not finish Twitch authorization. Check the public client ID and try again.';
          reject(Error(this.note));
        }).finally(()=>{this.pending=null;});
    });
  }
  async authorizeKick(id,secret) {
    if(this.pending || !/^[a-z0-9_-]{8,180}$/i.test(id) || !/^[a-z0-9._-]{8,250}$/i.test(secret))
      throw Error('Check your Kick client ID and client secret.');
    this.pending='kick';this.note='';
    try {
      const pair={clientId:id,clientSecret:secret};
      await this.createKick(pair).verifyCredentials();
      saveLocal(this.kickFile,pair);
      this.note='Kick connected.';
      return {ok:true};
    } catch {throw Error('Could not verify or save the Kick app. Check your credentials and network.');}
    finally {this.pending=null;}
  }
  forget(platform) {
    if(!['twitch','kick'].includes(platform) || this.pending) throw Error('Check the selected service.');
    const file=platform==='twitch'?this.twitchFile:this.kickFile;
    if(existsSync(file)) unlinkSync(file);
    this.note='Local credentials removed.';
  }
}
