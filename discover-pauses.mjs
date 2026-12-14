import {readFileSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {validName} from './core.mjs';

const hour=3600000;
const failures=new Set(['Twitch error #3','Player stalled, retry limit reached']);

// Both Twitch slots share one pause list for random picks only.
// Priority lists, shared choices and badge discovery remain independent.
export function discoverPauses(slots,file,clock=Date.now) {
  const pauses=new Map();
  for(const slot of slots) if(slot.spec.platform==='twitch') slot.openPauses=pauses;
  const now=clock();
  if(file) {
    try {
      const entries=JSON.parse(readFileSync(file,'utf8'));
      if(Array.isArray(entries)) for(const item of entries) {
        if(!Array.isArray(item) || item.length!==2) continue;
        const [name,until]=item;
        if(validName('twitch',name) && Number.isSafeInteger(until) &&
            until>now && until<=now+hour) pauses.set(name,until);
      }
    } catch(e) {
      if(e.code!=='ENOENT') console.warn('Could not read the Discover pause history.');
    }
  }
  function save(at) {
    const rows=[];
    for(const [name,until] of pauses) {
      if(until<=at) pauses.delete(name);
      else rows.push([name,until]);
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
      if(enabled===false || platform!=='twitch' || slot.openPauses!==pauses ||
          source!=='open'||!failures.has(reason)||!validName('twitch',target)) return false;
      const at=clock();
      if(pauses.get(target)>at) return false;
      pauses.set(target,at+hour);
      save(at);
      return true;
    }
  };
}
