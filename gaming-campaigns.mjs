// Use only visible Twitch campaign information.
const url = 'https://www.twitch.tv/drops/campaigns';
const months = ['jan gen','feb','mar','apr','may mag','jun giu','jul lug','aug ago','sep set','oct ott','nov','dec dic'];

// Twitch often omits the year. Evaluate both dates together across New Year.
function dates(range, now) {
  // Normalize month-first dates and 12-hour clocks to the same fields.
  const text = range.toLowerCase().replace(
    /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/g,
    (_, month, day) => day + ' ' + month);
  const times = [...text.matchAll(
    /(\d{1,2})\s+([a-z]{3})[a-z]*\.?,?(?:\s+(20\d\d))?,?\s+(?:at\s+)?(\d{1,2}):(\d\d)\s*(am|pm)?\s*(?:gmt|utc)(?:\s*([+\-−])(\d{1,2})(?::?(\d\d))?)?/g
  )];
  if (times.length !== 2) return { until: null };
  function stamp(match, year) {
    const [,day,mon,full,h,m,period,sign,zone='0',minutes='0'] = match;
    const month = months.findIndex(names=>names.split(' ').includes(mon));
    if (period && (+h < 1 || +h > 12)) return NaN;
    const hour = period ? (+h % 12) + (period === 'pm' ? 12 : 0) : +h;
    if (month < 0 || +h > 23 || +m > 59 || +zone > 14 || +minutes > 59) return NaN;
    const local = Date.UTC(Number(full || year), month, +day, hour, +m);
    if (new Date(local).getUTCMonth() !== month) return NaN;
    const offset = (sign === '+' ? 1 : -1) * (Number(zone) * 60 + Number(minutes));
    return local - offset * 60000;
  }
  const year = new Date(now).getUTCFullYear();
  const possible = [];
  for (const y of [year - 1, year, year + 1]) {
    const start = stamp(times[0], y);
    let until = stamp(times[1], y);
    if (until < start) until = stamp(times[1], y + 1);
    if (until >= start && until - start < 366 * 86400000) possible.push({start, until});
  }
  if (!possible.length) return {until: null};
  return possible.find(period => period.start <= now && now <= period.until + 59999) ?? null;
}

// Playwright runs this function on the page. It never reads session data.
function inspect({action, key}) {
  const flat = value => String(value || '').replace(/[\u200b\u200e\u200f]/g, '').replace(/\s+/gu, ' ').trim();
  const visible = el => el && el.getClientRects().length &&
    !el.closest('[hidden],[inert],[aria-hidden=true]') &&
    (!el.checkVisibility || el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}));
  const elementText = el => flat(el.innerText);
  const root = document.querySelector('main,[role=main]') || document.body;
  if (location.origin !== 'https://www.twitch.tv' || location.pathname.replace(/\/$/,'') !== '/drops/campaigns') {
    throw Error();
  }
  if (!root) return null;
  const open = /^(?:apri campagne drops?|campagne (?:di )?drops? (?:aperte|attive)|campagne aperte|(?:open|active) (?:drops? )?campaigns)$/i;
  const closed = /^(?:(?:chiudi|chiuse) campagne drops?|campagne (?:di )?(?:drops? )?(?:chiuse|terminate|concluse|scadute|passate|future)|(?:closed|past|upcoming) (?:drops? )?campaigns)$/i;
  const labels = [];
  const publisher = 'Twitch Gaming';
  for (const el of root.querySelectorAll('h1,h2,h3,h4,h5,h6,[role=heading],p,span,div,strong,b,button,a')) {
    const text = flat(el.textContent);
    if (text !== publisher && !open.test(text) && !closed.test(text)) continue;
    if (!visible(el) || [...el.children].some(child => flat(child.textContent) === text && visible(child))) continue;
    labels.push({el, text});
  }
  const first = labels.findIndex(x => open.test(x.text));
  if (first < 0) return null;
  const last = labels.findIndex((x,i) => i > first && closed.test(x.text));
  const title = labels[first].el;
  const day = /(?:[a-zà-ú]{2,10}[.,]?\s+)?(?:\d{1,2}\s+[a-zà-ú]{3,10}\.?|[a-z]{3,10}\.?\s+\d{1,2}(?:st|nd|rd|th)?),?(?:\s+20\d\d)?,?\s+/i;
  const time = /(?:at\s+)?\d{1,2}:\d\d(?:\s*(?:am|pm))?(?:\s*(?:GMT|UTC|CEST|CET|[A-Z]{1,2}[DS]T)(?:\s*[+−-]\d{1,2}(?::?\d\d)?)?)?/i;
  const date = day.source + time.source;
  const interval = new RegExp(date + /\s*(?:–|—|-|al|to)\s*/.source + date,'i');
  if (action === 'scan') {
    let scroller = title.parentElement;
    while (scroller && !(scroller.scrollHeight > scroller.clientHeight &&
        /auto|scroll|overlay/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
    scroller ||= document.scrollingElement;
    const end = !scroller || scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 3;
    if (last < 0) {
      if (!end) scroller.scrollTop += Math.max(450, scroller.clientHeight * 0.9);
      return null;
    }
    labels[last].el.scrollIntoView({block:'end'});
    const allText = elementText(root);
    const section = allText.split(labels[first].text)[1]?.split(labels[last].text)[0] || '';
    if (!interval.test(section) && !/(?:nessuna campagna|non ci sono campagne|no (?:active |open )?(?:drops? )?campaigns)/i.test(section)) return null;
  }
  if (last < 0) return null;
  const headers = [];
  const publishers = labels.slice(first + 1, last).filter(item => item.text === publisher);
  const duplicates = new Set();
  for (const item of publishers) {
    let header, game, range;
    for (let el = item.el.parentElement; el && el !== root; el = el.parentElement) {
      const text = elementText(el);
      if (el.contains(title) || el.contains(labels[last].el)) break;
      // The publisher can also appear in the footer of an expanded card.
      if (publishers.find(other => el.contains(other.el)) !== item) break;
      const pos = text.indexOf(publisher);
      if (pos <= 0) continue;
      if (/(?:ulteriori dettagli forniti da|more details (?:provided )?by)\s*$/i.test(text.slice(0,pos))) break;
      const after = text.slice(pos + publisher.length).trim();
      const found = interval.exec(after);
      if (!found || found.index !== 0) continue;
      game = text.slice(0, pos).trim();
      if (!game || game.length > 150 || interval.test(game)) break;
      header = el;
      range = found[0];
      break;
    }
    if (!header) continue;
    const id = game + '\n' + range;
    if (action === 'scan') {
      if (headers.some(x => x.key === id)) duplicates.add(id);
      headers.push({game, range, key:id});
      continue;
    }
    if (id !== key) continue;
    let button = item.el.closest('button,[role=button],summary,[aria-expanded]');
    for (let el = header; el && el !== root; el = el.parentElement) {
      if (el.contains(title) || el.contains(labels[last].el)) break;
      const text = elementText(el);
      const parts = text.split(range);
      // An expanded card may repeat the same dates next to its title.
      // A different timeline belongs to a neighboring card.
      if (parts.length < 2 || parts.length > 3 || parts[0].replace(publisher,'').trim() !== game) break;
      if (parts.length === 3 && /Twitch Gaming|Progressi e riscossioni|Progress (?:and|&) (?:Redemption|Claiming)/i.test(parts[1])) break;
      const rest = flat(parts.slice(1).join(' '));
      if (interval.test(rest)) break;
      if (/(?:come guadagnare|progressi e riscossioni|abbonati per|acquista per|how to earn|progress (?:and|&) (?:redemption|claiming)|subscribe to|purchase to)/i.test(rest)) {
        const card = el;
        if (!/progressi e riscossioni|progress (?:and|&) (?:redemption|claiming)/i.test(rest) && !/abbonat|acquist|subscrib|purchas/i.test(rest)) return null;
        const links = [...card.querySelectorAll('a[href]')].filter(visible);
        const participant = links.find(a => /canali (?:live |in diretta )?partecipanti|participating (?:live )?channels/i.test(elementText(a)));
        let href = '';
        if (participant) {
          try {
            const u = new URL(participant.href, location.origin);
            if (u.origin === location.origin && !u.username && !u.password && u.pathname.startsWith('/directory/') &&
                ![...u.searchParams.keys()].some(field => /token|oauth|secret|passw|auth|code/i.test(field))) {
              u.hash = '';
              href = u.href;
            }
          } catch { /* Link is optional. */ }
        }
        const images = [];
        for (const img of card.querySelectorAll('img')) {
          if (!visible(img) || header.contains(img) && header !== card) continue;
          try {
            const src = new URL(img.currentSrc || img.src);
            if (src.protocol === 'https:' && !src.username && !src.password &&
                /(?:^|\.)(?:jtvnw\.net|twitchcdn\.net|ttvnw\.net|twitch\.tv)$/i.test(src.hostname)) {
              images.push({alt: flat(img.alt), url: src.origin + src.pathname});
            }
          } catch { /* Image is optional. */ }
        }
        return {text:rest, href, images};
      }
      if (!button && !rest) {
        const controls = [...el.querySelectorAll('button[aria-expanded],[role=button][aria-expanded],summary')].filter(visible);
        if (controls.length === 1) button = controls[0];
      }
    }
    if (action !== 'open') return null;
    // Expand only the matching header. Never click inside the campaign body.
    const control = button || item.el;
    if (control.getAttribute('aria-expanded') === 'true') return null;
    if (!visible(control) || control.disabled || control.closest('a,form,input,[role=link],[aria-disabled=true]') ||
        /riscatt|riscuot|abbon|acquist|compra|regala|claim|subscrib|purchase|buy|gift/i.test(
          elementText(control) + ' ' + (control.getAttribute('aria-label') || ''))) throw Error();
    if (button && !button.contains(item.el) && elementText(button)) throw Error();
    control.scrollIntoView({block:'center'});
    control.click();
    return null;
  }
  if (action === 'scan') {
    const recognised = headers.filter(item => !duplicates.has(item.key));
    if (publishers.length && !recognised.length) throw Error();
    return recognised;
  }
  throw Error();
}

function badge({game}, {text, href, images}, until) {
  const english = /this campaign includes a twitch (?:chat )?badge(?: as a reward| reward)?,? (?:which |that )?(?:will be (?:automatically claimed|claimed automatically)|will automatically be claimed|is (?:automatically claimed|claimed automatically))\b/i.test(text);
  if (!english && !/questa campagna include (?:uno stemma|un badge) di twitch come ricompensa,? che (?:verrà|viene) (?:riscattat[oa]|riscoss[oa]) automaticamente\b/i.test(text)) return null;
  if (/\b(?:abbon\w*|regal[ai]|acquist\w*|compra|subscri\w*|gift\w*|purchase\w*|buy|follow\w*|link|bits?|segui|collega)\b/i.test(text)) return null;
  if (!href && /\b(?:canali|streamer) (?:live )?(?:specifici|selezionati|indicati|seguenti)|solo (?:su|per) (?:i |alcuni )?canali|(?:specific|selected|listed) (?:live )?channels|only on/i.test(text)) return null;
  const title = /^(.{1,180}?)\s+(?:Guarda per riscattare\s+Ricompense|Watch to (?:earn|redeem|claim)\s+Rewards)\b/i.exec(text);
  const instruction = /(?:Come guadagnare il Drop|How to earn (?:the |this )?Drops?)\s+(.+?)\s+(?:Progressi e riscossioni|Progress (?:and|&) (?:Redemption|Claiming))/i.exec(text)?.[1];
  if (!title || !instruction) return null;
  const watch = english
    ? /^(?:(?:go to|visit|watch) (?:a |any )?participating (?:live )?channels?[. ]+)?watch for\s+(?:(\d{1,3})\s*(?:hours?|hrs?|h)\s*(?:and\s+)?)?(?:(\d{1,4})\s*(?:minutes?|mins?|m)\s*)?and (?:claim|earn) (?:the (?:reward|badge) )?(.{1,180})$/i.exec(instruction)
    : /^(?:Vai sui canali (?:live |in diretta )?partecipanti[. ]+)?Guarda per\s+(?:(\d{1,3})\s*(?:ora|ore|h)\s*(?:e\s+)?)?(?:(\d{1,4})\s*(?:minuto|minuti|min|m)\s*)?e (?:riscuoti|riscatta) la ricompensa (.{1,180})$/i.exec(instruction);
  if (!watch) return null;
  const minutes = Number(watch[1] || 0) * 60 + Number(watch[2] || 0);
  const reward = watch[3].replace(/\.$/, '').trim();
  if (!minutes || !reward || /Guarda per|watch for/i.test(reward)) return null;
  const image = images.find(x => x.alt.toLowerCase() === reward.toLowerCase()) ||
    images.find(x => /reward|drop|badge/i.test(x.url)) || (images.length === 1 ? images[0] : null);
  return {game, campaign:title[1].trim(), reward, minutes, until, href, icon:image?.url || ''};
}

export async function readGamingCampaigns(page) {
  try {
    const response = await page.goto(url, {waitUntil:'domcontentloaded', timeout:15000});
    if (!response?.ok()) throw Error();
    let headers;
    for (let i=0; i<45; i++) {
      const next = await page.evaluate(inspect, {action:'scan'});
      if (next && JSON.stringify(next) === JSON.stringify(headers)) break;
      headers = next;
      if (i === 44) throw Error();
      await page.waitForTimeout(300);
    }
    const result = [];
    let failed = 0;
    for (const header of headers) {
      const period = dates(header.range, Date.now());
      if (!period) continue;
      try {
        let details = await page.evaluate(inspect, {action:'open', key:header.key});
        for (let i=0; !details && i<12; i++) {
          await page.waitForTimeout(300);
          details = await page.evaluate(inspect, {action:'read', key:header.key});
        }
        if (!details) throw Error();
        const item = badge(header, details, period.until);
        if (item) result.push(item);
      } catch {
        // One unrecognized card does not invalidate other campaigns.
        failed++;
      }
    }
    if (failed && failed === headers.length) throw Error();
    return result;
  } catch {
    throw new Error('Unable to verify the list of active Twitch Drops campaigns.');
  }
}
