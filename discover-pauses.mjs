import {readFileSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {validName} from './core.mjs';

const hour=3600000;
const failures=new Set(['Twitch error #3','Player stalled, retry limit reached']);
const confirmation='Confirmation required in browser';

// Both Twitch slots share pauses. Player errors affect random picks only,
// while a content gate applies to the channel across all selection modes.
export function discoverPauses(slots,file,clock=Date.now) {
  const open=new Map(), confirmations=new Map();
  for(const slot of slots) if(slot.spec.platform==='twitch') {
    slot.openPauses=open;
    slot.confirmationPauses=confirmations;
  }
  // Keep the outcome in memory so a minute-based monitor can see fast switches.
  const changes=new Map();
  function recent(slot) {
    const now=clock();
    const items=(changes.get(slot)??[]).filter(e=>now-Date.parse(e.at)<600000);
    if(items.length) changes.set(slot,items);
    else changes.delete(slot);
    return items;
  }
  const now=clock();
  if(file) {
    try {
      const entries=JSON.parse(readFileSync(file,'utf8'));
      if(Array.isArray(entries)) for(const item of entries) {
        if(!Array.isArray(item)) continue;
        // Earlier versions stored random pauses as [channel, expiry].
        const map=item.length===2 ? open : item.length===3 && item[2]==='confirmation' ? confirmations : null;
        const [name,until]=item;
        if(map && validName('twitch',name) && Number.isSafeInteger(until) &&
            until>now && until<=now+hour) map.set(name,until);
      }
    } catch(e) {
      if(e.code!=='ENOENT') console.warn('Could not read the Discover pause history.');
    }
  }
  function save(at) {
    const rows=[];
    for(const map of [open,confirmations]) for(const [name,until] of map) {
      if(until<=at) map.delete(name);
      else rows.push(map===open ? [name,until] : [name,until,'confirmation']);
    }
    if(!file) return;
    const temp=file+'.'+randomUUID()+'.tmp';
    try {
      writeFileSync(temp,JSON.stringify(rows),{flag:'wx',mode:0o600});
      renameSync(temp,file);
    } catch {
      try {unlinkSync(temp);} catch {}
      console.warn('Discover pauses will last only for this session.');
    }
  }
  return {
    pause(slot,reason) {
      const {platform,enabled}=slot.spec;
      const {target,source}=slot.status;
      if(enabled===false || platform!=='twitch' || slot.openPauses!==open || !validName('twitch',target)) return false;
      const gate=reason===confirmation;
      if(!gate && (source!=='open' || !failures.has(reason))) return false;
      const pauses=gate?confirmations:open;
      const at=clock();
      if(pauses.get(target)>at) return false;
      pauses.set(target,at+hour);
      save(at);
      if(gate) changes.set(slot,[...recent(slot),{
        channel:target,at:new Date(at).toISOString(),outcome:'searching',replacement:null
      }]);
      return true;
    },
    recent,
    resetSession(){changes.clear();},
    settle(slot) {
      if(!changes.has(slot)) return;
      const {state,error,target,playback}=slot.status;
      if(error) return;
      const empty=!target && state==='No eligible stream';
      const sample=typeof playback?.checkedAt==='string'?Date.parse(playback.checkedAt):NaN;
      const age=clock()-sample;
      const playing=state==='Playing' && validName('twitch',target) &&
        Number.isFinite(playback?.seconds) && playback.seconds>=1 && age>=0 && age<=30000;
      if(!empty && !playing) return;
      let updated=false;
      for(const event of recent(slot)) {
        if(event.outcome==='playing' || (empty && event.outcome==='empty') || event.channel===target) continue;
        if(playing && sample<=Date.parse(event.at)) continue;
        event.outcome=empty?'empty':'playing';
        event.replacement=empty?null:target;
        updated=true;
      }
      if(updated) return empty?'No eligible alternative stream':'Playback resumed on '+target;
    }
  };
}
