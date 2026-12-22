import {readGamingCampaigns} from './gaming-campaigns.mjs';
import {readGamingInventory} from './gaming-inventory.mjs';
import {twitchRewards} from './twitch-rewards.mjs';
import {channelPaused,validName} from './core.mjs';

const norm = s=>String(s??'').normalize('NFKC').replace(/[\u200b\u200e\u200f]/g,'').trim().replace(/\s+/g,' ').toLowerCase();
const minute=60000;
const empty=message=>({message,checkedAt:null,total:null,earned:null,remaining:null,slot:null,game:null,reward:null,progress:null,rewards:null});
const supported=c=>c?.kind==='badge'||c?.kind==='emote';

// The same reward may appear on several channels or in multiple games.
// Even 100% progress is not proof that the reward has been claimed.
export function compareRewards(campaigns,inventory,now) {
  if(!Array.isArray(campaigns)||!Array.isArray(inventory?.earned)||!Array.isArray(inventory?.progress))
    throw Error('Twitch inventory is unavailable.');
  const earned=new Set(inventory.earned.map(norm).filter(Boolean));
  const progress=new Map(inventory.progress.filter(p=>Number.isFinite(p.percent)&&p.percent>=0&&p.percent<=100)
    .map(p=>[norm(p.reward),p.percent]));
  const unique=new Map();
  for (const c of campaigns) {
    if(!supported(c)) continue;
    const name=norm(c.reward);
    if(!name||!norm(c.game)||!(c.minutes>0)|| (c.until!=null&&(!Number.isFinite(c.until)||c.until+59999<now))) continue;
    const key=c.kind+'|'+name;
    const option={...c,key,percent:progress.get(name)??null,route:key+'|'+norm(c.game)+'|'+(c.href||'')};
    if(unique.has(key)) {
      const current=unique.get(key);
      if(current.route!==option.route&&!current.others.some(x=>x.route===option.route)) current.others.push(option);
    }else unique.set(key,{...option,others:[]});
  }
  const all=[...unique.values()];
  const missing=all.filter(c=>!earned.has(norm(c.reward)));
  const counts=(total,remaining)=>({total,earned:total-remaining,remaining});
  const badge=c=>c.kind==='badge';
  return {...counts(all.length,missing.length),badges:counts(all.filter(badge).length,missing.filter(badge).length),missing};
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
    const epoch=this.epoch, used=new Set(), campaigns=new Set(), selected=[];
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
            this.list=list.filter(supported);
            this.expires=time()+(this.list.length?15:3)*minute;
          }
          stage='inventory';
          const inv=await this.inventory(page,this.list.map(c=>c.reward));
          if(this.inventory===readGamingInventory && !inv.earned.length && !inv.empty) throw Error();
          if(!valid()) throw Error();
          return compareRewards(this.list,inv,time());
        });
        if(!valid()) throw Error();
        // Keep badge-only totals for existing monitors. The dashboard reads
        // rewards for combined counts and emotes that may need a manual claim.
        const {total,earned,remaining,missing,badges}=result;
        const pending=missing.filter(c=>c.kind==='emote'&&c.percent===100&&!c.autoClaim).map(c=>c.reward);
        Object.assign(state,empty('Looking for participating channels…'),badges,{
          checkedAt:new Date(time()).toISOString(),rewards:{total,earned,remaining,pending}
        });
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
      const candidates=missing.flatMap(c=>[c,...c.others]).filter(c=>!used.has(c.key)&&c.percent!==100
        && !campaigns.has(c.campaignKey) && !this.later.has(retryKey(c)));
      candidates.sort((a,b)=>Number(b.route===old?.route)-Number(a.route===old?.route)
        ||Number(b.percent>0)-Number(a.percent>0)
        ||(a.until??Infinity)-(b.until??Infinity)
        ||(b.percent||0)-(a.percent||0)||a.minutes-b.minutes);
      for(const c of candidates) {
        if(++attempts>5 || !valid()) break;
        if(c.until && time()>c.until+59999) continue;
        const names=(await findChannels(c.game)).filter(n=>validName('twitch',n)&&!blocked.has(n)
          && !slot.spec.channels.includes(n) && !channelPaused(slot,n,time()));
        if(!valid()) return [];
        const eligible=names.length ? await this.players.consult(page=>this.verify(page,c.game,names,c.href)) : [];
        if(!valid()) return [];
        // The other slot may have encountered a content gate during verification.
        const confirmed=names.filter(name=>eligible.includes(name) && !channelPaused(slot,name,time()));
        if(!confirmed.length) { this.later.set(retryKey(c),time()+3*minute); continue; }
        used.add(c.key);
        if(c.campaignKey) campaigns.add(c.campaignKey);
        const choice={key:c.key,route:c.route,game:c.game,reward:c.reward,progress:c.percent,slot:slot.spec.slot,id:slot.spec.id};
        selected.push(choice);
        this.previous.set(slot.spec.id,choice);
        const detail={game:c.game,reward:c.reward,slot:choice.slot,progress:c.percent};
        if(c.kind==='badge'&&!state.reward) Object.assign(state,detail);
        if(selected.length===1) Object.assign(state.rewards,detail,{kind:c.kind});
        const label=c.kind==='emote'?'Emote':'Badge';
        state.message=selected.length===1
          ?(c.autoClaim?'Twitch will add this reward automatically.':'Check your Twitch inventory to claim the reward once you finish watching.')
          :'Second campaign · '+label+' · '+c.game+' · '+c.reward+' ('+choice.slot+'). Drops progress on one channel at a time.';
        return confirmed;
      }
      this.previous.delete(slot.spec.id);
      if(!selected.length) state.message=!state.rewards.total?'No active campaigns offer verified watch-time badges or emotes.'
        :!state.rewards.remaining?'You’ve claimed all verified watch-time badges and emotes.'
        :missing.every(c=>c.percent===100)?'Watch time complete. Waiting for Twitch to confirm the claims.'
        :'No eligible live channels found for your missing rewards. Retrying next cycle.';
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
