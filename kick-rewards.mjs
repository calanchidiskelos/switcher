// Read only the visible Kick Drops directory and campaign status.
// A Drops label on the category alone cannot confirm channel eligibility.
const origin = 'https://kick.com';
const categoryPath = /^\/category\/[a-z0-9][a-z0-9-]{0,119}(?:\/drops)?\/?$/;
const clean = value => String(value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
// Kick can mix languages for campaign labels, action text and dates
// in the same header.
const offer = /^(?:watch to redeem|guarda per riscattare) (.{15,32}) [–—-] (.{15,32}) (?:view drops details|visualizza i dettagli drop)$/i;
const months = ['gen jan','feb','mar','apr','mag may','giu jun','lug jul','ago aug','set sett sep sept','ott oct','nov','dic dec'];

// Compare calendar times in the browser’s local time zone even when
// Node and Playwright use different time zones.
function time(value) {
  const us = /^([a-z]{3,4}) (\d{1,2}), (20\d\d), (\d{1,2}):(\d\d) ([ap]m)$/i.exec(value);
  const eu = /^(\d{1,2}) ([a-z]{3,4})\.? (20\d\d), (\d{1,2}):(\d\d)$/i.exec(value);
  const parts = us || eu;
  if (!parts) return NaN;
  const day = Number(us ? us[2] : eu[1]);
  const label = clean(us ? us[1] : eu[2]);
  const month = months.findIndex(names => names.split(' ').includes(label));
  const hour = Number(parts[4]), minute = Number(parts[5]);
  if (month < 0 || !day || hour > 23 || minute > 59 || (us && (hour < 1 || hour > 12))) return NaN;
  const h = us ? hour % 12 + (/pm/i.test(us[6]) ? 12 : 0) : hour;
  const ms = Date.UTC(Number(parts[3]), month, day, h, minute);
  return new Date(ms).getUTCMonth() === month ? ms : NaN;
}

function activeOffers(snapshot, category, candidates) {
  const { path, heading, groups, localNow } = snapshot;
  if (!categoryPath.test(path) || !path.endsWith('/drops') || !clean(heading) ||
      (clean(category) && clean(category) !== clean(heading))) return [];
  const directory = path.slice(0, -6);
  const allowed = new Set(candidates);
  const offers = [];
  for (const { title, description, links } of groups) {
    const match = offer.exec(clean(description));
    if (!match) continue;
    const start=time(match[1]), end=time(match[2]);
    if (!(start <= localNow && localNow < end)) continue;
    const found = new Set();
    // Check for consecutive channel links followed by a category link.
    // Some cards repeat the channel link for the avatar.
    for (let i = 0; i + 2 < links.length; i++) {
      const channel = /^\/([a-z0-9_-]{1,25})$/i.exec(links[i])?.[1].toLowerCase();
      if (channel && allowed.has(channel) && links[i] === links[i + 1] && links[i + 2] === directory) {
        found.add(channel);
      }
    }
    if (found.size) offers.push({key:JSON.stringify([path,clean(title),start,end]),
      category:heading,title,start,end,channels:[...found]});
  }
  return offers;
}

export function eligibleKickChannels(snapshot, category, candidates) {
  return [...new Set(activeOffers(snapshot,category,candidates).flatMap(c=>c.channels))];
}

async function visit(page, path) {
  const url = origin + path;
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 10_000 });
  return response?.ok() && page.url().replace(/\/$/, '') === url;
}

// The Claimed tab alone proves nothing about individual rewards. Match
// each reward to its campaign by category, title and date range.
function campaignsText() {
  if(location.origin!=='https://kick.com'||location.pathname.replace(/\/$/,'')!=='/drops/campaigns') return null;
  const main=document.querySelector('main,[role=main]')||document.body;
  return main?.innerText?.slice(0,120000) || '';
}

// A 100% label only confirms watch time. Its claim must appear next to it,
// never beyond another reward's name.
function rewardsClaimed(states) {
  const claimed=/^(?:riscattat[oa]|claimed|redeemed)$/;
  const full=/^100(?:[.,]0+)?\s*%$/;
  const pair=(a,b)=>(full.test(a)&&claimed.test(b))||(claimed.test(a)&&full.test(b));
  let done=false;
  for(let i=0;i<states.length;i++) {
    const line=states[i];
    if(pair(line,states[i+1])) {
      done=true;
      i++;
      continue;
    }
    const parts=line.replace(/\s+%/g,'%').split(/\s*[·–—+-]\s*|\s+/);
    if(claimed.test(line)||(parts.length===2&&pair(...parts))) done=true;
    else if(/^(?:riscatta|claim|watch|guarda)\b|\d+\s*%/.test(line)) return false;
  }
  return done ? true : null;
}

function claimedKeys(text,campaigns) {
  const lines=text.split(/\r?\n/).map(clean).filter(Boolean);
  if(!lines.some(s=>/^(drop e ricompense|drops (?:&|and) rewards)$/.test(s))) return null;
  const seen=new Set(), claimed=new Set();
  const rewards=/^(?:ricompense disponibili|available rewards|rewards available)$/;
  const range=/^(.{15,32})\s+[-–—]\s+(.{15,32})$/;
  let game='';
  for(let i=1;i<lines.length;i++) {
    if (/^\d+ (?:drop[s]? attiv[oi]|active drops?)$/.test(lines[i])) game=lines[i-1];
    const matches=campaigns.filter(c=>clean(c.category)===game && clean(c.title)===lines[i]);
    if(!matches.length) continue;
    const dates=range.exec(lines[i+1]||'');
    if(!dates) continue;
    const row=matches.find(c=>time(dates[1])===c.start && time(dates[2])===c.end);
    if(!row) continue;
    let first=i+2;
    if(/^(?:partecipa|participate|join|join campaign)$/.test(lines[first])) first++;
    if(!rewards.test(lines[first])) continue;
    let last=first+1;
    while(last<lines.length && !/^(?:maggiori dettagli|more details|view details|learn more)$/.test(lines[last])) {
      if(rewards.test(lines[last])||range.test(lines[last])) break;
      last++;
    }
    if(last===lines.length || rewards.test(lines[last]) || range.test(lines[last]) || last<=first+1) continue;
    const done=rewardsClaimed(lines.slice(first+1,last));
    if(done===null) continue;
    if(done) claimed.add(row.key);
    seen.add(row.key);
  }
  return campaigns.every(c=>seen.has(c.key)) ? claimed : null;
}

export async function readKickClaims(page,campaigns) {
  try {
    if(!await visit(page,'/drops/campaigns')) return null;
    for(let i=0;i<8;i++) {
      if(i) await page.waitForTimeout(300);
      const text=await page.evaluate(campaignsText);
      if(typeof text!=='string') return null;
      const result=claimedKeys(text,campaigns);
      if(result) return result;
    }
  } catch { /* Unverified campaigns get no priority. Regular streams stay eligible. */ }
  return null;
}

async function directories(page, category) {
  if (category) {
    const slug = category.replace(/\s*\([^()]*\)$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const path = '/category/' + slug + '/drops';
    return categoryPath.test(path) ? [path] : [];
  }
  for (const source of ['/drops/campaigns', '/browse/categories']) {
    if (!await visit(page, source)) continue;
    const links = page.locator('a[href*="/category/"]:visible');
    await links.first().waitFor({ timeout: 2500 }).catch(() => {});
    const paths = await links.evaluateAll(anchors => anchors
      .filter(a => a.origin === location.origin && !a.closest('aside, nav, header, footer'))
      .map(a => a.pathname));
    if (page.url().replace(/\/$/, '') !== origin + source) continue;
    const drops = [...new Set(paths.filter(p => categoryPath.test(p))
      .map(p => p.replace(/(?:\/drops)?\/?$/, '/drops')))];
    if (drops.length) {
      // Rotate through up to four categories per cycle.
      const start = (Math.floor(Date.now() / 60_000) * 4) % drops.length;
      return [...drops.slice(start), ...drops.slice(0, start)].slice(0, 4);
    }
  }
  return [];
}

function readDirectory() {
  const visible = el => !el.closest('[hidden],[inert],[aria-hidden="true"]') &&
    el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible' &&
    (!el.checkVisibility || el.checkVisibility({ checkOpacity: true }));
  const text = el => el.innerText.replace(/\s+/g, ' ').trim();
  const heading = document.querySelector('h1');
  const groups = [];
  for (const h of document.querySelectorAll('h2')) {
    if (!visible(h) || !text(h)) continue;
    let description = '';
    for (let box = h.parentElement; box && box !== document.body; box = box.parentElement) {
      if (box.querySelector('h1') || box.querySelectorAll('h2').length !== 1) break;
      const links = [...box.querySelectorAll('a[href]')].filter(visible);
      if (!links.some(a => a.pathname.startsWith('/category/'))) {
        // Read the summary from a header separate from the stream cards.
        if (!description && !links.some(a => /^\/[a-z0-9_-]+\/?$/i.test(a.pathname))) {
          const raw = text(box);
          if (raw.startsWith(text(h) + ' ') && /(?:view drops details|visualizza i dettagli drop)$/i.test(raw)) {
            description = raw.slice(text(h).length + 1);
          }
        }
        continue;
      }
      if (description) {
        groups.push({
          title:text(h), description,
          links: links.map(a => a.origin === location.origin && !a.search && !a.hash
            ? a.pathname.replace(/\/$/, '') : ''),
        });
      }
      break;
    }
  }
  const now = new Date();
  return {
    path: location.origin === 'https://kick.com' ? location.pathname.replace(/\/$/, '') : '',
    heading: heading && visible(heading) ? text(heading) : '', groups,
    localNow: now.getTime() - now.getTimezoneOffset() * 60_000,
  };
}

export async function kickRewards(page, category, candidates) {
  if (typeof category !== 'string' || !Array.isArray(candidates) || !candidates.length) return [];
  try {
    const campaigns = [];
    for (const path of await directories(page, clean(category))) {
      if (!await visit(page, path)) continue;
      await page.locator('h2:visible').first().waitFor({ timeout: 2500 }).catch(() => {});
      // Channels can load after the title. Read the same page again
      // without repeating the API requests or changing category.
      for (let attempt=0; attempt<9; attempt++) {
        if (attempt) await page.waitForTimeout(350);
        const snapshot = await page.evaluate(readDirectory);
        if (snapshot.path !== path) break;
        const offers = activeOffers(snapshot, category, candidates);
        if (offers.length) {
          campaigns.push(...offers.filter(c=>clean(c.title)));
          break;
        }
      }
    }
    if(!campaigns.length) return [];
    const claimed=await readKickClaims(page,campaigns);
    if(!claimed) return [];
    return [...new Set(campaigns.filter(c=>!claimed.has(c.key)).flatMap(c=>c.channels))];
  } catch {
    // A network failure or unknown page layout cannot establish eligibility.
    return [];
  }
}
