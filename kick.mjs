// Public Kick API client adapted from Kick Switcher 1.3.3.
// https://docs.kick.com/apis/channels — https://api.kick.com/swagger/doc.json
const routes = new Set((
  'about account api auth browse categories category clip clips community community-guidelines ' +
  'dashboard downloads events following gifts help kicks login logout oauth password privacy ' +
  'privacy-policy reset-password search settings signup streamer subscriptions support terms ' +
  'terms-of-service transactions video videos wallet'
).split(' '));

function slug(value) {
  if (typeof value !== 'string' || !/^[a-z0-9_-]{1,25}$/i.test(value)) return null;
  const name = value.toLowerCase();
  return routes.has(name) ? null : name;
}

function invalidResponse() {
  return new Error('Invalid or incomplete Kick response.');
}

export function createKick({ clientId, clientSecret, fetchImpl = globalThis.fetch }) {
  if (![clientId, clientSecret].every(x => typeof x === 'string' && x.trim())) {
    throw new Error('Set your Kick client ID and client secret.');
  }
  let session;
  let renewing;
  let resumeAt = 0;
  let lastCategory;

  // Keep URLs, headers and response bodies out of error messages.
  async function request(url, options) {
    if (Date.now() < resumeAt) throw new Error('Kick rate limit reached. Wait before trying again.');
    let response;
    try {
      response = await fetchImpl(url, {
        ...options, redirect: 'error', signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      const timeout = ['AbortError', 'TimeoutError'].includes(error?.name);
      throw new Error(timeout ? 'Kick request timed out.' : 'Could not connect to Kick.');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 429) {
        const header = response.headers.get('retry-after');
        const seconds = Number(header) || (Date.parse(header) - Date.now()) / 1000;
        resumeAt = Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 60) * 1000;
      }
      const error = new Error(`Kick request failed (HTTP ${response.status}).`);
      error.status = response.status;
      throw error;
    }
    try { return await response.json(); } catch { throw invalidResponse(); }
  }

  async function renew() {
    const issued = Date.now();
    const result = await request('https://id.kick.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret,
      }),
    });
    const ttl = Number(result?.expires_in);
    if (typeof result?.access_token !== 'string' || !/^\S+$/.test(result.access_token) ||
        String(result.token_type).toLowerCase() !== 'bearer' || !Number.isFinite(ttl) || ttl <= 0) {
      throw invalidResponse();
    }
    session = { token: result.access_token, until: issued + ttl * 1000 - Math.min(15_000, ttl * 100) };
    return session;
  }

  async function get(path, query, retry = true) {
    if (!session || Date.now() >= session.until) {
      renewing ??= renew().finally(() => { renewing = undefined; });
      await renewing;
    }
    const current = session;
    let result;
    try {
      result = await request(`https://api.kick.com/public/${path}?${query}`, {
        headers: { Authorization: `Bearer ${current.token}`, Accept: 'application/json' },
      });
    } catch (error) {
      if (error.status !== 401) throw error;
      if (session === current) session = undefined;
      if (retry) return get(path, query, false);
      throw error;
    }
    if (!Array.isArray(result?.data)) throw invalidResponse();
    return result;
  }

  async function live(names) {
    if (!Array.isArray(names)) throw new TypeError('Invalid Kick channel list.');
    const ordered = [...new Set(names.map(slug))];
    if (ordered.includes(null)) throw new TypeError('Invalid Kick channel name.');
    const online = new Set();
    for (let i = 0; i < ordered.length; i += 50) {
      const batch = ordered.slice(i, i + 50);
      const query = new URLSearchParams(batch.map(name => ['slug', name]));
      const { data } = await get('v1/channels', query);
      for (const row of data) {
        const name = slug(row?.slug);
        if (!batch.includes(name) || typeof row.stream?.is_live !== 'boolean') throw invalidResponse();
        if (row.stream.is_live) online.add(name);
      }
    }
    return ordered.filter(name => online.has(name));
  }

  async function* pages(path, filters) {
    const query = new URLSearchParams({ ...filters, limit: '1000' });
    const seen = new Set();
    for (let i = 0; i < 10; i++) {
      const { data, pagination } = await get(path, query);
      yield data;
      const next = pagination?.next_cursor;
      if (!next || seen.has(next)) break;
      if (typeof next !== 'string') throw invalidResponse();
      seen.add(next);
      query.set('cursor', next);
    }
  }

  async function categoryId(name) {
    const key = name.toLowerCase();
    if (lastCategory?.key === key && lastCategory.until > Date.now()) return lastCategory.id;
    // Kick requires at least three characters to filter the catalog by name.
    const filters = [...name].length >= 3 && !name.includes(',') ? { name } : {};
    for await (const rows of pages('v2/categories', filters)) {
      const match = rows.find(row => typeof row?.name === 'string' &&
        row.name.trim().normalize('NFC').toLowerCase() === key);
      if (match) {
        if (!Number.isSafeInteger(match.id) || match.id <= 0) throw invalidResponse();
        lastCategory = { key, id: match.id, until: Date.now() + 3_600_000 };
        return match.id;
      }
    }
    return null;
  }

  async function discover(category = '') {
    if (typeof category !== 'string') throw new TypeError('Invalid Kick category.');
    const name = category.trim().normalize('NFC');
    if ([...name].length > 100) throw new TypeError('Kick category name is too long.');
    const id = name ? await categoryId(name) : null;
    if (name && id === null) return []; // Never broaden the search for an unknown category.
    for await (const rows of pages('v2/livestreams', id ? { category_id: id } : {})) {
      const candidates = new Set();
      for (const row of rows) {
        const channel = slug(row?.channel?.slug);
        if (channel && (!id || row.category?.id === id)) candidates.add(channel);
      }
      if (candidates.size) return [...candidates];
    }
    return [];
  }

  // Validate credentials without looking up an unrelated channel.
  async function verifyCredentials() { await renew(); }
  return { live, discover, verifyCredentials };
}
