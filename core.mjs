// Each slot has its own ordered list of channels.
export const bases = { twitch: 'https://www.twitch.tv/', kick: 'https://kick.com/' };
const platforms = new Map([['twitch-1', 'twitch'], ['twitch-2', 'twitch'], ['kick', 'kick']]);
const blocked = new Set(('login logout settings drops inventory directory search videos browse dashboard downloads account ' +
  'auth api signup subscriptions wallet password privacy oauth clips following categories rewards payments register').split(' '));
export function validName(platform, name) {
  return Object.hasOwn(bases,platform) && typeof name === 'string' && !blocked.has(name) &&
    (platform === 'twitch' ? /^[a-z0-9_]{3,25}$/ : /^[a-z0-9_-]{1,25}$/).test(name);
}
export function config(input) {
  if (!['watch','observe'].includes(input.mode)) throw Error('Set mode to watch or observe.');
  if (!Number.isInteger(input.intervalSeconds) || input.intervalSeconds < 60 || input.intervalSeconds > 600)
    throw Error('Use an interval of 60 to 600 seconds.');
  if (!Array.isArray(input.slots) || !input.slots.length) throw Error('Configure at least one slot.');
  const keys = new Set();
  const slots = input.slots.map(({slot, platform, channels, fallback=null, points=false, enabled=true, declineCookies=false}) => {
    if (!platforms.has(slot) || platforms.get(slot)!==platform)
      throw Error('Use twitch-1 and twitch-2 for Twitch or kick for Kick.');
    if (keys.has(slot)) throw Error('Duplicate slot '+slot);
    keys.add(slot);
    if (!Array.isArray(channels) || channels.some(x => typeof x!=='string' || !validName(platform,x.trim().toLowerCase())))
      throw Error('Check channel names for '+slot+'. Enter channel names without URLs or @.');
    if (fallback !== null && (typeof fallback !== 'string' || fallback.length>80)) throw Error('Invalid category for '+slot);
    if (![enabled,points,declineCookies].every(value=>typeof value==='boolean'))
      throw Error('Set enabled, points and declineCookies to true or false.');
    return { slot, id:slot, platform, channels: [...new Set(channels.map(x=>x.trim().toLowerCase()))],
      fallback: fallback?.trim() ?? null, points: points && platform==='twitch',
      declineCookies: declineCookies && platform==='twitch', enabled };
  });
  return {mode:input.mode, intervalSeconds:input.intervalSeconds, slots};
}

export function makeSlot(spec) {
  return {spec, recent:new Map(), cooldown:new Map(), status:{
    id:spec.id, platform:spec.platform, target:null, source:null, live:[],
    state:'Waiting', error:null, checkedAt:null
  }};
}

// One live status check per platform covers all active slots.
export function batch(slots, clients) {
  const queries = new Map(), categories = new Map(), streams = new Map();
  // A single category lookup serves both Drop checks and ordinary playback.
  function pool(platform,category) {
    const key=platform+'|'+category;
    if(!streams.has(key)) streams.set(key,clients[platform].categories(category));
    return streams.get(key);
  }
  async function discover(platform,category) {
    const client=clients[platform];
    if(!client.verify) return client.discover(category);
    const names=await pool(platform,category);
    if(!names.length) return [];
    const eligible=new Set(await client.verify(category,names));
    return names.filter(n=>eligible.has(n));
  }
  let openPool;
  return {
    async live(platform) {
      if (!queries.has(platform)) {
        const names = new Set();
        for (const {spec,status} of slots) if (spec.enabled!==false && spec.platform===platform) {
          for (const name of spec.channels) names.add(name);
          if (status.target) names.add(status.target);
        }
        queries.set(platform, names.size ? clients[platform].live([...names]) : Promise.resolve([]));
      }
      return new Set(await queries.get(platform));
    },
    async openTwitch() {
      // Only the last Twitch fallback uses the full directory without game or Drop filters.
      return openPool??=clients.twitch.categories('');
    },
    async openKick(category) {
      return pool('kick',category);
    },
    async discover(platform,category) {
      const key = platform+'|'+category;
      if (!categories.has(key)) categories.set(key,discover(platform,category));
      return categories.get(key);
    }
  };
}
function draw(pool,recent,now,random) {
  if (!pool.length) return null;
  const fresh = pool.filter(name=>!recent.has(name));
  const choices = fresh.length ? fresh : pool;
  const target = choices[Math.floor(random()*choices.length)];
  recent.delete(target);
  recent.set(target,now);
  if (recent.size>50) recent.delete(recent.keys().next().value);
  return target;
}
export async function select(slot, api, now=Date.now(), random=Math.random, occupied=new Set()) {
  const {spec,status,recent,cooldown} = slot;
  if (spec.enabled===false) return {target:null,source:null,live:[]};
  for (const [k,v] of cooldown) if (v<=now) cooldown.delete(k);
  for (const [k,v] of recent) if (now-v>=86400000) recent.delete(k);
  const online = await api.live(spec.platform);
  const live = spec.channels.filter(name=>online.has(name));
  const allowed = name=>!cooldown.has(name) && !occupied.has(name);
  const preferred = live.find(allowed);
  if (preferred) return {target:preferred,source:'priority',live};
  if (spec.fallback!==null) {
    const pool = (await api.discover(spec.platform,spec.fallback)).filter(
      name=>validName(spec.platform,name) && allowed(name) && !spec.channels.includes(name));
    if ((status.source==='fallback'||spec.platform==='kick') && online.has(status.target) && pool.includes(status.target))
      return {target:status.target,source:'fallback',live};
    const target = draw(pool,recent,now,random);
    if (target) return {target,source:'fallback',live};
  }
  return {target:null,source:null,live};
}

// Reuse the live status check for the current cycle.
// Keep separate priority lists and preserve Discover results.
export async function selectForSlot(slot, slots, api, badges, occupied, now=Date.now(), random=Math.random) {
  const {spec} = slot;
  if (spec.enabled===false) return {target:null,source:null,live:[]};
  const group = slots.filter(s=>s.spec.enabled!==false && s.spec.platform===spec.platform);
  const reserved = new Set(occupied);
  const own = new Set(spec.channels);
  for (const other of group) if (other!==slot) {
    for (const name of other.spec.channels) if (!own.has(name)) reserved.add(name);
  }
  const twitch = spec.platform==='twitch';
  const source = twitch && badges ? badges.forSlot(slot,api,reserved) : api;
  let choice;
  try {
    choice = await select(slot,source,now,random,reserved);
  } catch (error) {
    // The Gaming panel shows any badge lookup failure.
    // Other choices still require valid live data.
    if (!twitch || error.code!=='TWITCH_BADGES_UNAVAILABLE') throw error;
    const live = await api.live('twitch');
    choice = {target:null,source:null,live:spec.channels.filter(n=>live.has(n))};
  }
  if (choice.target) return choice;
  if (!twitch) {
    if (spec.platform!=='kick'||spec.fallback===null||!api.openKick) return choice;
    const allowed=n=>validName('kick',n) && !reserved.has(n) && !own.has(n) && !(slot.cooldown.get(n)>now);
    const current=slot.status.target;
    // Keep an eligible channel while its tier is still the best available.
    for (const category of spec.fallback ? [spec.fallback,''] : ['']) {
      const pool=(await api.openKick(category)).filter(allowed);
      if (!pool.length) continue;
      const target=pool.includes(current)?current:draw(pool,slot.recent,now,random);
      return {...choice,target,source:category?'category':'open'};
    }
    // Exhausting Discover is different from waiting for a list with Discover off.
    return {...choice,error:'Kick found no available streams in the selected category or across Kick. StreamTurn will retry.'};
  }

  const online = await api.live('twitch');
  const busy = new Set(occupied);
  // Earlier slots have already chosen their streams. Reserve each later slot’s
  // first available priority before borrowing any other live channels.
  for (const next of group.slice(group.indexOf(slot)+1)) {
    const first = next.spec.channels.find(n=>online.has(n) && !busy.has(n) && !(next.cooldown.get(n)>now));
    if (first) busy.add(first);
  }
  for (const peer of group) if (peer!==slot) {
    const free = peer.spec.channels.find(n=>online.has(n) && !busy.has(n) && !own.has(n) &&
      !(slot.cooldown.get(n)>now) && !(peer.cooldown.get(n)>now));
    if (free) return {...choice,target:free,source:'shared'};
  }
  if (spec.fallback===null) return choice;
  // Keep a random stream while it remains live, even if it leaves the top 100.
  const allowed = n=>validName('twitch',n) && !reserved.has(n) && !own.has(n) &&
    !(slot.cooldown.get(n)>now) && !(slot.openPauses?.get(n)>now);
  const current = slot.status.target;
  if (slot.status.source==='open' && online.has(current) && allowed(current))
    return {...choice,target:current,source:'open'};
  const pool = (await api.openTwitch()).filter(allowed);
  const free = pool.filter(name=>!group.some(s=>s!==slot && s.status.target===name));
  const target = draw(free.length?free:pool,slot.recent,now,random);
  return target ? {...choice,target,source:'open'} : choice;
}
