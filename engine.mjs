import {join} from 'node:path';
import {batch,makeSlot,selectForSlot} from './core.mjs';
import {ChromePlayers} from './chrome.mjs';
import {Gaming} from './gaming.mjs';
import {discoverPauses} from './discover-pauses.mjs';
import {settings,saveSettings} from './storage.mjs';

const iso=()=>new Date().toISOString();
const suffix={priority:'Priority list',shared:'Other list',open:'Random Discover',category:'Category',fallback:'Drops'};
const label={'twitch-1':'Twitch 1','twitch-2':'Twitch 2',kick:'Kick'};
function safeError(e) {
  if(e?.code==='TWITCH_AUTH_REQUIRED') return 'Reconnect Twitch in Connections.';
  if(e?.status===429) return 'Platform request limit reached. StreamTurn will try again.';
  if([401,403].includes(e?.status)) return 'Check access in Connections.';
  return 'Could not check the stream. Check the connection and try again.';
}
const simulated=()=>({live:async names=>names.slice(0,2),discover:async()=>['example_stream']});

export class Engine {
  constructor({dir,prefs,accounts,demo=false,players}) {
    this.dir=dir;
    this.accounts=accounts;
    this.demo=demo;
    this.prefs=prefs;
    this.slots=prefs.slots.map(makeSlot);
    this.players=players||new ChromePlayers({events:()=>this.onBrowserChange()});
    this.gaming=new Gaming(this.players);
    this.blocked=discoverPauses(this.slots,demo?null:join(dir,'discover-pauses.json'));
    this.revision=1; this.generation=0; this.log=[]; this.running=false;
    this.pending=false; this.busy=false; this.active=[]; this.updatedAt=iso();
  }
  onBrowserChange(){
    if(!this.demo && this.players.phase!=='linked' && this.running) this.reset();
  }
  record(slot,message) {
    this.log.unshift({time:iso(),slot:slot?label[slot.spec.id]:'StreamTurn',message});
    this.log.length=Math.min(40,this.log.length);
  }
  snapshot() {
    const linked=this.running;
    return {demo:this.demo,standby:!linked,busy:this.busy,revision:this.revision,updatedAt:linked?this.updatedAt:iso(),
      intervalSeconds:this.prefs.intervalSeconds,health:this.health||null,events:this.log,
      browserState:this.demo?(linked?'linked':'standby'):this.players.phase,
      browserMessage:this.demo?'Preview mode. All stream activity is simulated.':this.players.message,
      panelOnly:this.players.panelOnly,gaming:this.gaming.status,
      slots:this.slots.map(s=>({...s.status,enabled:s.spec.enabled,managed:this.active.includes(s),
        confirmations:linked && s.spec.platform==='twitch'?this.blocked.recent(s):undefined}))};
  }
  update(input,rev) {
    if(rev!==this.revision) throw Error('Settings changed. Close and reopen the editor.');
    if(this.busy) throw Error('Wait for the connection to finish.');
    const next=settings(input);
    if(this.running && next.slots.some((s,i)=>s.enabled!==this.slots[i].spec.enabled))
      throw Error('Stop StreamTurn before enabling or disabling slots.');
    if(!this.demo) saveSettings(this.dir,next);
    this.prefs=next;
    this.revision++;
    for(const [i,s] of this.slots.entries()) {
      if(JSON.stringify(s.spec)===JSON.stringify(next.slots[i])) continue;
      s.spec=next.slots[i]; s.recent.clear(); s.cooldown.clear();
      delete s.kickResumeTarget;
      this.record(s,'Settings saved');
    }
    if(this.running) this.schedule(150);
  }
  async start(panelOnly=true) {
    if(this.running||this.busy||this.accounts.status().pending) throw Error('A session or connection is already in progress.');
    const clients=this.demo?{kick:simulated(),twitch:simulated()}:this.accounts.clients();
    const eligible=this.slots.filter(s=>s.spec.enabled && clients[s.spec.platform]);
    const ready=new Set(eligible.filter(s=>s.spec.channels.length || s.spec.fallback!==null).map(s=>s.spec.platform));
    this.active=eligible.filter(s=>ready.has(s.spec.platform));
    if(!this.active.length) throw Error('Connect a service, then add channels or turn on Discover in an enabled slot.');
    this.clients={};
    for(const platform of ready) {
      const client=clients[platform];
      this.clients[platform]={
        live:client.live,categories:client.discover,
        verify:(category,pool)=>this.demo ? pool : this.players.verify(platform,category,pool)
      };
    }
    this.busy=true;
    try {
      if(!this.demo) await this.players.start(this.active.map(s=>s.spec),panelOnly);
      if(!this.demo && this.players.phase!=='linked') throw Error('Chrome disconnected.');
      this.generation++; this.running=true; this.updatedAt=iso();
      this.record(null,this.demo?'Preview started':'Chrome connected');
      for(const s of this.active) s.status.state='Checking channels';
      if(!this.demo) this.timer=setInterval(()=>this.inspect().catch(()=>{}),10000);
      this.schedule(0);
    } catch {
      this.reset();
      throw Error(this.players.message||'Unable to connect to Chrome.');
    } finally {this.busy=false;}
  }
  reset() {
    this.generation++; this.running=false;
    clearTimeout(this.next); clearInterval(this.timer);
    this.active=[]; this.gaming.reset(); this.blocked.resetSession();
    for(const s of this.slots) {
      s.status=makeSlot(s.spec).status;
      delete s.kickResumeTarget;
    }
    this.updatedAt=iso();
    this.record(null,'Monitoring stopped');
  }
  async stop() {
    if(this.busy) throw Error('Wait for Chrome to respond first.');
    this.busy=true;
    try {this.reset(); if(!this.demo) await this.players.close();}
    finally {this.busy=false;}
  }
  schedule(ms) {
    clearTimeout(this.next);
    if(!this.running) return;
    if(this.scanning) {this.pending=true;return;}
    this.next=setTimeout(()=>this.cycle().catch(()=>{}),ms);
  }
  async cycle() {
    if(!this.running||this.scanning) return;
    clearTimeout(this.next);
    this.scanning=true; this.pending=false;
    const generation=this.generation,revision=this.revision;
    const current=()=>this.running && this.generation===generation && revision===this.revision;
    const active=this.active;
    const clients=this.clients;
    try {
      if(!this.demo) for(const s of active) {
        if(!current()) return;
        this.players.externalNavigation(s);
      }
      const api=batch(active,clients);
      const badges=!this.demo && clients.twitch?this.gaming.cycle(game=>clients.twitch.categories(game)):null;
      await Promise.all(Object.keys(clients).map(async platform=>{
        const group=active.filter(s=>s.spec.platform===platform);
        const occupied=new Set();
        for(const s of group) {
          if(!current()) return;
          const status=s.status;
          const before={...status};
          s.scanning=true;
          try {
            const choice=await selectForSlot(s,active,api,badges,occupied);
            if(!current()) return;
            if(choice.target) {
              const old=group.find(other=>other!==s && other.status.target===choice.target);
              if(old) {
                if(!this.demo) await this.players.point(old,null);
                if(!current()) return;
                Object.assign(old.status,{target:null,source:null,state:'Switching channel'});
                delete old.status.playback;
              }
            }
            const result=this.demo?(choice.target?'Preview':'No eligible stream'):await this.players.point(s,choice.target);
            if(!current()) return;
            // Reopening the same channel in a new tab invalidates the old video sample.
            const keep=choice.target && choice.target===before.target && result==='Stream selected' &&
              !before.error && (before.state!=='Playing' || !!status.playback);
            if(!keep) delete status.playback;
            const error=!this.demo && result==='No eligible stream' ? choice.error??null : null;
            Object.assign(status,choice,{state:keep?before.state:result,error});
            const outcome=this.blocked.settle(s);
            if(outcome) this.record(s,outcome);
            if(before.target!==choice.target || before.source!==choice.source || before.error!==error || !before.checkedAt)
              this.record(s,choice.target?suffix[choice.source]+' · '+choice.target:error||result);
          } catch(e) {
            if(!current()) return;
            delete status.playback;
            status.error=safeError(e);status.state='Check failed';
            if(before.error!==status.error) this.record(s,status.error);
          } finally {
            if(s.kickResumeTarget && s.status===status && (status.error || status.target!==s.kickResumeTarget))
              delete s.kickResumeTarget;
            if(status.target) occupied.add(status.target);
            status.checkedAt=iso(); s.scanning=false;
          }
        }
      }));
      if(current()) badges?.finish();
    } catch {
      if(current()) this.record(null,'Some checks failed. StreamTurn will retry.');
    } finally {
      this.scanning=false;
      if(current()) this.updatedAt=iso();
      this.schedule(this.pending?150:this.prefs.intervalSeconds*1000);
    }
  }
  async inspect() {
    const generation=this.generation;
    for(const s of this.active) {
      if(!this.running || this.generation!==generation) return;
      if(s.scanning||s.checking||s.status.error||!s.status.target) continue;
      s.checking=true;
      const {status,spec}=s, target=status.target;
      const current=()=>this.running && this.generation===generation && !s.scanning &&
        s.spec===spec && s.status===status && status.target===target && !status.error;
      try {
        const state=await this.players.inspect(s);
        if(!current()) continue;
        const kick=spec.platform==='kick' && this.players.panelOnly===true;
        if(state!==status.state) {
          status.state=state;
          if(this.blocked.pause(s,state)) {
            if(state==='Confirmation required in browser') {
              this.record(s,'Twitch content prompt · Skipping '+target+' for one hour. Looking for another stream.');
              this.schedule(500);
            } else this.record(s,state+' · '+target+' skipped in random Discover for one hour');
          } else if(kick && state==='Kick resume requested') {
            s.kickResumeTarget=target;
            this.record(s,target+' · Paused for at least 60 seconds. Asked the player to resume.');
          } else if(/limit reached|reloaded|Confirmation required|needs recovery/.test(state))
            this.record(s,kick?target+' · '+state:state);
        }
        // The first sample can still have zero measured seconds in the same state.
        if(kick && s.kickResumeTarget===target && state==='Playing' && status.playback?.seconds>=1) {
          delete s.kickResumeTarget;
          this.record(s,target+' · Playback resumed and verified.');
        }
        const outcome=this.blocked.settle(s);
        if(outcome) this.record(s,outcome);
      } catch {
        if(current()) status.state='Checking playback';
      } finally {s.checking=false;}
    }
  }
}
