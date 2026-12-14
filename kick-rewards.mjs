// Public directories only, such as https://kick.com/category/special-events/drops
// A Drops label on the category alone cannot confirm channel eligibility.
const origin = 'https://kick.com';
const categoryPath = /^\/category\/[a-z0-9][a-z0-9-]{0,119}(?:\/drops)?\/?$/;
const clean = value => String(value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
const datePattern = '([A-Z][a-z]{2} \\d{1,2}, \\d{4}, \\d{1,2}:\\d{2} [AP]M)';
const offer = new RegExp(`^Watch to redeem ${datePattern} [–—-] ${datePattern} View Drops details(?: |$)`);

// Compare the calendar times shown by the browser even when
// Node and Playwright use different time zones.
function time(value) {
  const ms = Date.parse(value + ' UTC');
  if (!Number.isFinite(ms)) return NaN;
  const check = new Date(ms).toLocaleString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC',
  });
  return clean(check) === clean(value) ? ms : NaN;
}

export function eligibleKickChannels(snapshot, category, candidates) {
  const { path, heading, groups, localNow } = snapshot;
  if (!categoryPath.test(path) || !path.endsWith('/drops') || !clean(heading) ||
      (clean(category) && clean(category) !== clean(heading))) return [];
  const directory = path.slice(0, -6);
  const allowed = new Set(candidates);
  const found = new Set();
  for (const { description, links } of groups) {
    const match = offer.exec(description);
    if (!match || !(time(match[1]) <= localNow && localNow < time(match[2]))) continue;
    // Each Kick card links to the channel twice through its preview and title,
    // then to its category. Ignore titles, tags and usernames.
    for (let i = 0; i + 2 < links.length; i++) {
      const channel = /^\/([a-z0-9_-]{1,25})$/i.exec(links[i])?.[1].toLowerCase();
      if (channel && allowed.has(channel) && links[i] === links[i + 1] && links[i + 2] === directory) {
        found.add(channel);
      }
    }
  }
  return [...found];
}

async function visit(page, path) {
  const url = origin + path;
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 10_000 });
  return response?.ok() && page.url().replace(/\/$/, '') === url;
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
          if (raw.startsWith(text(h) + ' ') && raw.includes('View Drops details')) {
            description = raw.slice(text(h).length + 1);
          }
        }
        continue;
      }
      if (description) {
        groups.push({
          description,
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
    const found = new Set();
    for (const path of await directories(page, clean(category))) {
      if (!await visit(page, path)) continue;
      await page.locator('h2:visible').first().waitFor({ timeout: 2500 }).catch(() => {});
      const snapshot = await page.evaluate(readDirectory);
      if (snapshot.path !== path) continue;
      for (const name of eligibleKickChannels(snapshot, category, candidates)) found.add(name);
    }
    return [...found];
  } catch {
    // Network failures and unknown markup never qualify unrelated channels.
    return [];
  }
}
