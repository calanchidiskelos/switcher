import {readGamingCampaigns} from './gaming-campaigns.mjs';
import {readGamingInventory} from './gaming-inventory.mjs';
import {twitchRewards} from './twitch-rewards.mjs';
import {validName} from './core.mjs';

const norm = s=>String(s??'').normalize('NFKC').replace(/[\u200b\u200e\u200f]/g,'').trim().replace(/\s+/g,' ').toLowerCase();
const minute=60000;
const empty=message=>({message,checkedAt:null,total:null,earned:null,remaining:null,slot:null,game:null,reward:null,progress:null});

// The same reward may appear on several channels or in multiple games.
// Even 100% progress is not proof that the reward has been claimed.
export function compareBadges(campaigns,inventory,now) {
  if(!Array.isArray(campaigns)||!Array.isArray(inventory?.earned)||!Array.isArray(inventory?.progress))
    throw Error('Twitch inventory is unavailable.');
  const earned=new Set(inventory.earned.map(norm).filter(Boolean));
  const progress=new Map(inventory.progress.filter(p=>Number.isFinite(p.percent)&&p.percent>=0&&p.percent<=100)
    .map(p=>[norm(p.reward),p.percent]));
  const unique=new Map();
  for (const c of campaigns) {
    const key=norm(c.reward);
    if(!key||!norm(c.game)||!(c.minutes>0)|| (c.until!=null&&(!Number.isFinite(c.until)||c.until+59999<now))) continue;
    const option={...c,key,percent:progress.get(key)??null,route:key+'|'+norm(c.game)+'|'+(c.href||'')};
    if(unique.has(key)) {
      const current=unique.get(key);
      if(current.route!==option.route&&!current.others.some(x=>x.route===option.route)) current.others.push(option);
    }else unique.set(key,{...option,others:[]});
  }
  const missing=[...unique.values()].filter(c=>!earned.has(c.key));
  return {total:unique.size,earned:unique.size-missing.length,remaining:missing.length,missing};
}

export class Gaming {
  constructor(players,{catalog=readGamingCampaigns,inventory=readGamingInventory,verify=twitchRewards,time=Date.now}={}) {
    Object.assign(this,{players,catalog,inventory,verify,time});
    this.reset();
  }
  reset() {
    this.status=empty('Discover is waiting. The Twitch lists take priority.');
    this.list=null;this.expires=0;
    this.previous=new Map();this.later=new Map();
    this.epoch=(this.epoch||0)+1;
  }
  // The two slots share a catalog. Check the inventory once per Discover
  // cycle before selecting streams.
  cycle(findChannels) {
    const epoch=this.epoch, used=new Set(), selected=[];
    let checking=null,asked=false,attempts=0;
    const valid=()=>epoch===this.epoch;
    const state=this.status;
    const time=this.time;
    const start=async()=>{
      state.message='Checking Twitch Gaming campaigns and inventory…';
      let stage='campaigns';
      try{
        const result=await this.players.consult(async page=>{
          if(!valid()) throw Error();
          if(!this.list || this.expires<=time()){
            const list=await this.catalog(page);
            if(!valid()||!Array.isArray(list)) throw Error();
            this.list=list;
            this.expires=time()+(list.length?15:3)*minute;
          }
          stage='inventory';
          const inv=await this.inventory(page,this.list.map(c=>c.reward));
          if(this.inventory===readGamingInventory && !inv.earned.length && !inv.empty) throw Error();
          if(!valid()) throw Error();
          return compareBadges(this.list,inv,time());
        });
        if(!valid()) throw Error();
        const {total,earned,remaining,missing}=result;
        Object.assign(state,empty('Looking for participating channels…'),{total,earned,remaining,checkedAt:new Date(time()).toISOString()});
        for(const [key,until] of this.later) if(until<=time()) this.later.delete(key);
        return missing;
      }catch{
        const message=stage==='campaigns'?'Unable to verify Twitch campaigns.':'Unable to verify Twitch inventory.';
        Object.assign(state,empty(message+' Retrying next cycle. Priority lists and random streams are still available.'));
        throw Object.assign(Error(message),{code:'TWITCH_BADGES_UNAVAILABLE'});
      }
    };
    const pool=async(slot,blocked)=>{
      asked=true;
      const missing=await (checking??=start());
      if(!valid()) return [];
      const old=this.previous.get(slot.spec.id);
      const retryKey=c=>slot.spec.id+'|'+c.route;
      const candidates=missing.flatMap(c=>[c,...c.others]).filter(c=>!used.has(c.key)&&c.percent!==100&&!this.later.has(retryKey(c)));
      candidates.sort((a,b)=>Number(b.route===old?.route)-Number(a.route===old?.route)
        ||Number(b.percent>0)-Number(a.percent>0)
        ||(a.until??Infinity)-(b.until??Infinity)
        ||(b.percent||0)-(a.percent||0)||a.minutes-b.minutes);
      for(const c of candidates) {
        if(++attempts>5 || !valid()) break;
        if(c.until && time()>c.until+59999) continue;
        const names=(await findChannels(c.game)).filter(n=>validName('twitch',n)&&!blocked.has(n)
          && !slot.spec.channels.includes(n) && !(slot.cooldown.get(n)>time()));
        if(!valid()) return [];
        const eligible=names.length ? await this.players.consult(page=>this.verify(page,c.game,names,c.href)) : [];
        if(!valid()) return [];
        const confirmed=names.filter(name=>eligible.includes(name));
        if(!confirmed.length) { this.later.set(retryKey(c),time()+3*minute); continue; }
        used.add(c.key);
        const choice={key:c.key,route:c.route,game:c.game,reward:c.reward,progress:c.percent,slot:slot.spec.slot,id:slot.spec.id};
        selected.push(choice);
        this.previous.set(slot.spec.id,choice);
        if(selected.length===1) Object.assign(state,{game:c.game,reward:c.reward,slot:choice.slot,progress:c.percent});
        state.message=selected.length===1?'Watch-time badge available. Twitch handles automatic claims.'
          :'Second campaign · '+c.game+' · '+c.reward+' ('+choice.slot+'). Drops progress on one channel at a time.';
        return confirmed;
      }
      this.previous.delete(slot.spec.id);
      if(!selected.length) state.message=!state.total?'No watch-time badges confirmed in active campaigns.'
        :!state.remaining?'All verified watch-time badges have been claimed.'
        :missing.every(c=>c.percent===100)?'Watch time complete. Waiting for Twitch to award the badge.'
        :'No eligible live channel confirmed for missing badges. Retrying next cycle.';
      return [];
    };
    return {
      forSlot:(slot,api,blocked)=>({live:platform=>api.live(platform),discover:()=>pool(slot,blocked)}),
      finish:()=>{
        if(!valid()) return;
        for(const id of this.previous.keys()) if(!selected.some(c=>c.id===id)) this.previous.delete(id);
        if(!asked) Object.assign(state,empty('Discover is waiting. The Twitch lists take priority.'));
      },
    };
  }
}
