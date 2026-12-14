// Read only the public directory. The caller supplies the page and
// the streams Helix has already confirmed as live in this category.
// https://help.twitch.tv/s/article/search-with-tags?language=en_US
const origin = 'https://www.twitch.tv';
const chip = 'button.tw-tag, a.tw-tag, [data-a-target="stream-tag"]';
const channel = 'a[data-a-target="preview-card-channel-link"][href]';
const cards = 'main article, [role="main"] article';

function directory(category,participantURL) {
  if (typeof category !== 'string' || category.length > 100) return null;
  if(participantURL) {
    try {
      const official = new URL(participantURL, origin);
      if(official.origin!==origin||official.username||official.password||!/^\/directory\/(?:category|game)\/[^/]+\/?$/.test(official.pathname)) return null;
      const categoryPath=official.pathname.replace(/\/$/,'');
      const url = new URL(categoryPath,origin);
      for (const [k,v] of official.searchParams) {
        if(!/^(?:tl|filter|drops|campaignID|campaignId|dropID|dropId)$/i.test(k) || v.length>150) return null;
        url.searchParams.append(k,v);
      }
      if(!url.searchParams.has('tl')) url.searchParams.set('tl','DropsEnabled');
      return url;
    } catch {return null;}
  }
  const name = category.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9 \-':!&.]*$/.test(name)) return null;
  const slug = name.replace(/[':!.]/g, '').replace(/[ &-]+/g, '-').replace(/-$/, '');
  if (!slug) return null;
  const url = new URL('/directory/category/' + slug, origin);
  url.searchParams.set('tl', 'DropsEnabled');
  return url;
}

// Runs in the page. A filtered URL alone cannot establish eligibility.
// Ignore titles, display names, free text and partial tag matches.
function readDirectory({path, cards, channel, chip}) {
  const visible = el => !el.closest('[hidden],[inert],[aria-hidden="true"]') &&
    el.getClientRects().length > 0 &&
    (!el.checkVisibility || el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}));
  if (location.origin !== 'https://www.twitch.tv' || location.pathname.replace(/\/$/,'') !== path) return [];
  const names = [];
  for (const card of document.querySelectorAll(cards)) {
    if (!visible(card)) continue;
    const links = [...card.querySelectorAll(channel)].filter(visible);
    if (links.length !== 1) continue;
    const link = links[0];
    if (link.origin !== location.origin) continue;
    const login = /^\/([a-z0-9_]{3,25})\/?$/i.exec(link.pathname)?.[1]?.toLowerCase();
    if (!login) continue;
    const tagged = [...card.querySelectorAll(chip)].some(el =>
      el.closest('article') === card && !el.closest('h1,h2,h3,h4,h5,h6') && visible(el) &&
      /^(?:drops\s?enabled|drop\s?abilitati)$/i.test(el.textContent.trim()));
    if (tagged) names.push(login);
  }
  return names;
}

export async function twitchRewards(page, category, candidates, participantURL) {
  const url = directory(category,participantURL);
  if (!url || !Array.isArray(candidates)) return [];
  const wanted = [...new Set(candidates.filter(value=>typeof value === 'string' &&
    /^[a-z0-9_]{3,25}$/i.test(value)).map(value=>value.toLowerCase()))];
  if (!wanted.length) return [];
  try {
    const response = await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:15000});
    if (!response?.ok()) return [];
    // Read the first rendered grid without clicking, hovering or opening channels.
    await page.waitForSelector(':is(' + cards + ') :is(' + chip + ')',
      {state:'visible', timeout:7000});
    const observed = await page.evaluate(readDirectory,{path:url.pathname,cards,channel,chip});
    const confirmed = new Set(observed);
    return wanted.filter(name=>confirmed.has(name));
  } catch {
    // Keep the selection narrow if the network, markup or page is unavailable.
    return [];
  }
}
