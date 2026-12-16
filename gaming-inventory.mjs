// Read the visible Twitch inventory in English or Italian. Do not access
// account credentials or private APIs. Never click claim controls.
const inventory = 'https://www.twitch.tv/drops/inventory';

function inspectInventory() {
  if (location.origin !== 'https://www.twitch.tv' ||
      location.pathname.replace(/\/$/, '') !== '/drops/inventory') return { blocked: true };
  const visible = el => !el.closest('[hidden],[inert]') && el.getClientRects().length > 0 &&
    (!el.checkVisibility || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
  const main = document.querySelector('main, [role="main"]') || document.body;
  if (!main) return null;
  if ([...document.querySelectorAll('input[type="password"], [data-a-target="login-button"], iframe[src*="captcha" i]')].some(visible)) {
    return { blocked: true };
  }
  const linesOf = el => el.innerText.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const lines = linesOf(main);
  const headings = lines.map(s => s.toLowerCase());
  const pageText = main.innerText.replace(/\s+/g,' ').toLowerCase();
  const italian = ['drop e ricompense', 'inventario', 'tutte le campagne'].every(s => pageText.includes(s));
  const english = /drops (?:&|and) rewards/.test(pageText) && ['inventory', 'all campaigns'].every(s => pageText.includes(s));
  if (!italian && !english) return null;
  const start = headings.findIndex(s=>/^(?:in avanzamento|in progress)$/.test(s));
  const history = headings.findIndex(s=>/^(?:riscosso|claimed)$/.test(s));
  const other = /^(?:altre ricompense|altri premi|altre ricompense di twitch|altre offerte|altri drop|other rewards|other twitch rewards|other offers|other drops)$/i;
  const stop = headings.findIndex((s, i) => i > history && other.test(s));
  const block = list => '\n' + list.join('\n') + '\n';
  const ongoing = start >= 0 ? block(lines.slice(start + 1, history < 0 ? undefined : history)) : '';
  const redeemed = history >= 0 ? block(lines.slice(history + 1, stop < 0 ? undefined : stop)) : '';
  const age = /^(?:(?:\d+|un|una|uno|alcuni|qualche)\s+(?:second[oi]|minut[oi]|or[ae]|giorn[oi]|settiman[ae]|mes[ei]|ann[oi]) fa|un['’]ora fa|l['’]altro ieri|ieri|oggi|adesso|ora|pochi secondi fa|poco fa|un minuto fa|meno di un minuto fa|(?:\d+|a|an|a few|less than a)\s+(?:second|minute|hour|day|week|month|year)s? ago|today|yesterday|just now)$/i;
  const percent = /(?:^|\s|\()(\d{1,3}(?:[.,]\d+)?)\s*%/;
  const badge = /^(?:badge|stemma|stemma social media|chat badge|social media badge)$/i;
  const emote = /^(?:(?:twitch )?(?:chat )?(?:emote|emoticon)|(?:emote|emoticon) (?:di )?twitch)$/i;
  const confirmed = /^(?:riscattat[oa]|riscoss[oa]|ottenut[oa]|claimed|earned|[✓✔])$/i;
  const claim = /^(?:riscatta|riscuoti|ritira|richiedi|collega|visualizza codice|mostra codice|claim|connect|link account|show code|view code)\b/i;
  const ready = /^(?:(?:riscatta|riscuoti|ritira|richiedi)(?: ora| (?:la )?ricompensa| (?:il )?drop)?|pront[oa] per il riscatto|claim(?: now| (?:the )?(?:reward|drop))?|ready to claim)$/i;
  const numeric = /^\d+$/;
  const metadata = /^(?:drop|ricompensa|in avanzamento|in corso|reward|in progress|completed|completat[oa]|(?:(?:di|of) )?\d+ (?:or[ae]|minut[oi]|hours?|minutes?)\b.*)$/i;
  const images = [...main.querySelectorAll('img')].filter(visible);
  const earned = new Set();
  const progress = [];
  let observed = false, last;
  for (const image of images) {
    for (let box = image.parentElement; box && box !== main; box = box.parentElement) {
      if (box.querySelectorAll('img').length > 1) break;
      const original = linesOf(box);
      const lines = original.flatMap(s=>{
        const joined=s.match(/^(.+?)\s+([1-9]\d*)$/);
        return joined&&age.test(joined[1]) ? joined.slice(1) : [s];
      });
      if (lines.length > 12) break;
      if (!lines.length) continue;
      if (lines.some(s => /^(?:code|codice)\b/i.test(s))) break;
      const pct = lines.filter(s => percent.test(s));
      const dated = lines.some(s => age.test(s));
      const isEmote = lines.some(s => emote.test(s));
      const labelled = isEmote || lines.some(s => badge.test(s));
      const pending = lines.some(s => ready.test(s));
      if (!pct.length && !dated && !labelled && !pending) continue;
      const labels = [...new Set(lines.filter(s => ![age, percent, badge, emote, confirmed, claim, ready, numeric, metadata]
        .some(re => re.test(s)) && s.length <= 200 && !/(?:https?:\/\/|@)/i.test(s)))];
      if (labels.length !== 1) continue;
      const [reward] = labels;
      if (pct.length || pending) {
        // A claim button can replace the percentage after viewing completes.
        // Disabled controls and account-link prompts do not prove completion.
        if (!pct.length && (lines.some(s => claim.test(s) && !ready.test(s)) ||
            [...box.querySelectorAll('button:disabled,[aria-disabled="true"]')].some(visible))) break;
        const value = pct.length ? Number(pct[0].match(percent)[1].replace(',', '.')) : 100;
        if (pct.length <= 1 && value >= 0 && value <= 100 && ongoing.includes(block(original))) {
          progress.push({ reward, percent: value });
          observed = true;
          last = image;
        }
        break; // 100% progress alone cannot establish that a reward was claimed.
      }
      if (lines.some(s => claim.test(s))) break;
      const quantity = lines.findIndex(s => /^[1-9]\d*$/.test(s));
      const datedCard = dated && ((quantity > 0 && age.test(lines[quantity - 1]) && lines[quantity + 1] === reward) ||
        (isEmote && quantity < 0));
      const checked = labelled && (lines.some(s => confirmed.test(s)) ||
        [...box.querySelectorAll('[aria-label="Claimed" i], [aria-label="Riscattato" i], [aria-label="Riscattata" i], [aria-label="Riscosso" i], [aria-label="Riscossa" i], [data-a-target*="checkmark" i]')].some(visible));
      if ((datedCard || checked) && redeemed.includes(block(original))) {
        earned.add(reward);
        observed = true;
        last = image;
        break;
      }
    }
  }
  const empty = headings.some(s => /^(?:non hai ancora (?:ottenuto|riscattato) (?:nessun |alcun )?drop|nessun drop riscattato|you (?:haven['’]t|have not) claimed any drops yet|no claimed drops|no drops claimed)[.!]?$/.test(s));
  const busy = [...main.querySelectorAll('[aria-busy="true"], [data-a-target="loading-spinner"]')].some(visible);
  // Twitch may scroll an inner container instead of the document.
  let area = last?.parentElement ?? main;
  while (area && !(area.clientHeight > 0 && area.scrollHeight > area.clientHeight &&
         /auto|scroll/.test(getComputedStyle(area).overflowY))) area = area.parentElement;
  area ||= document.scrollingElement;
  if (!area || !area.clientHeight) return null;
  const boundary = stop < 0 ? null : [...main.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')]
    .find(el => visible(el) && other.test(el.innerText.trim()));
  const gap = boundary ? boundary.getBoundingClientRect().top - Math.min(innerHeight, area.getBoundingClientRect().bottom) : Infinity;
  const end = gap <= 2 || area.scrollTop + area.clientHeight >= area.scrollHeight - 2;
  if (!end) area.scrollTop += Math.min(gap, Math.max(100, Math.floor(area.clientHeight * 0.85)));
  return { earned: [...earned], progress, observed: (history >= 0 && observed) || empty, empty, end, busy, height: area.scrollHeight };
}

export async function readGamingInventory(page, targets=[]) {
  try {
    const response = await page.goto(inventory, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    if (!response?.ok()) throw Error();
    const earned = new Set();
    const wanted = new Set(targets.map(name=>name.trim().toLowerCase()).filter(Boolean));
    const targeted = wanted.size>0;
    const progress = new Map();
    let tail = '', stable = 0, loaded = false;
    for (let step = 0; step < 70; step++) {
      const part = await page.evaluate(inspectInventory);
      if (part?.blocked) throw Error();
      if (part) {
        loaded ||= part.observed;
        for (const name of part.earned) {
          earned.add(name);
          wanted.delete(name.trim().toLowerCase());
        }
        for (const row of part.progress) progress.set(row.reward, row.percent);
        // Stop early if all requested rewards are present. Only declare a
        // reward missing after reaching the end of the claimed history.
        if (targeted && !wanted.size && part.observed) return {earned:[...earned],progress:[]};
        const key = JSON.stringify([part.height, part.earned, part.progress]);
        stable = part.end && !part.busy && loaded && key === tail ? stable + 1 : 0;
        if (stable >= 2) {
          if (!earned.size && !part.empty && part.progress.length===0) throw Error();
          return { earned: [...earned], progress: [...progress].map(([reward, percent]) => ({ reward, percent })), ...(part.empty ? {empty:true}: {}) };
        }
        tail = part.end && !part.busy ? key : '';
      } else {
        stable = 0;
        tail = '';
      }
      await page.waitForTimeout(part?.end ? 500 : 200);
    }
  } catch { /* Do not expose private details or browser errors. */ }
  throw Error('Unable to verify Twitch inventory. Sign in to Twitch and select English or Italian.');
}
