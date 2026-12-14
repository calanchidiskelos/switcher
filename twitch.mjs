// Adapted from Twitch Switcher 1.8.3 for server use.
// https://dev.twitch.tv/docs/api/reference/streams
// https://dev.twitch.tv/docs/api/reference/games
const OAUTH = 'https://id.twitch.tv/oauth2';
const HELIX = 'https://api.twitch.tv/helix';
const LOGIN = /^[a-zA-Z0-9_]{3,25}$/;
const CHECK_MS = 55 * 60_000;
const RESERVED = new Set((
  'directory downloads videos clips search settings subscriptions wallet turbo prime ' +
  'inventory drops friends messages moderator safety jobs privacy terms popout embed team ' +
  'collections following login signup'
).split(' '));

function isLogin(name) {
  return typeof name === 'string' && LOGIN.test(name) && !RESERVED.has(name.toLowerCase());
}

function liveNames(rows) {
  const found = new Set();
  for (const row of rows) {
    if (row?.type !== 'live' || !isLogin(row.user_login)) continue;
    found.add(row.user_login.toLowerCase());
  }
  return found;
}

export function createTwitch({ clientId, clientSecret, fetchImpl = globalThis.fetch }) {
  if ([clientId, clientSecret].some(value => typeof value !== 'string' || !value.trim() || /\s/.test(value))) {
    throw new Error('Set your Twitch app client ID and client secret.');
  }

  let resumeAt = 0;
  // Keep HTTP bodies, headers and credentials out of error messages.
  async function json(url, options) {
    if (Date.now() < resumeAt) {
      throw Object.assign(new Error('Twitch rate limit reached. Wait before trying again.'), { status: 429 });
    }
    const signal = AbortSignal.timeout(12_000);
    let response;
    try {
      response = await fetchImpl(url, { ...options, redirect: 'error', signal });
    } catch {
      throw new Error(signal.aborted ? 'Twitch request timed out.' : 'Could not connect to Twitch.');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 429) {
        const reset = Number(response.headers?.get?.('Ratelimit-Reset')) * 1000;
        resumeAt = Number.isFinite(reset) && reset > Date.now() ? reset : Date.now() + 60_000;
      }
      throw Object.assign(new Error(`Twitch HTTP ${response.status}`), { status: response.status });
    }
    try {
      return await response.json();
    } catch {
      throw new Error(signal.aborted ? 'Twitch request timed out.' : 'Could not read the Twitch response.');
    }
  }

  let cached;
  let pending;

  async function prepareToken() {
    let token = cached;
    if (!token || token.expiresAt <= Date.now() + 30_000) {
      const data = await json(`${OAUTH}/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId, client_secret: clientSecret, grant_type: 'client_credentials',
        }),
      });
      if (typeof data?.access_token !== 'string' || !/^\S+$/.test(data.access_token)
          || !Number.isSafeInteger(data.expires_in) || data.expires_in <= 0) {
        throw new Error('Invalid Twitch token.');
      }
      token = { value: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
    }

    // Validate on startup and every 55 minutes while polling.
    const check = await json(`${OAUTH}/validate`, {
      headers: { Authorization: `OAuth ${token.value}` },
    });
    if (check?.client_id !== clientId) throw new Error('Twitch Client ID mismatch.');
    if (Number.isSafeInteger(check.expires_in) && check.expires_in > 0) {
      token.expiresAt = Math.min(token.expiresAt, Date.now() + check.expires_in * 1000);
    }
    token.nextCheck = Date.now() + CHECK_MS;
    cached = token;
    return token;
  }

  function appToken() {
    if (cached && Date.now() < cached.nextCheck && Date.now() + 30_000 < cached.expiresAt) {
      return cached;
    }
    // Multiple queues or tabs can start a check at the same time.
    pending ??= prepareToken().finally(() => { pending = undefined; });
    return pending;
  }

  async function helix(resource, params, retry = true) {
    let token = cached;
    try {
      token = await appToken();
      const result = await json(`${HELIX}/${resource}?${params}`, {
        headers: { 'Client-Id': clientId, Authorization: `Bearer ${token.value}` },
      });
      if (!Array.isArray(result?.data)) throw new Error('Invalid Twitch response format.');
      return result.data;
    } catch (error) {
      if (error.status !== 401) throw error;
      if (token === cached) cached = undefined;
      if (!retry || !token) throw error;
      return helix(resource, params, false);
    }
  }

  return createHelix(helix);
}

// Shared by confidential clients and device code sign-in.
export function createHelix(helix) {
  let lastCategory;
  async function live(names) {
    if (!Array.isArray(names)) throw new TypeError('A list of Twitch channels is required.');
    const unique = [...new Set(names.map(name => {
      if (typeof name !== 'string' || !isLogin(name.trim())) throw new Error('Invalid Twitch channel name.');
      return name.trim().toLowerCase();
    }))];
    const result = [];
    for (let i = 0; i < unique.length; i += 100) {
      const batch = unique.slice(i, i + 100);
      const params = new URLSearchParams({ type: 'live', first: '100' });
      for (const name of batch) params.append('user_login', name);
      const found = liveNames(await helix('streams', params));
      // Preserve the configured priority even when Twitch sorts by viewer count.
      result.push(...batch.filter(name => found.has(name)));
    }
    return result;
  }

  async function discover(category = '') {
    if (typeof category !== 'string') throw new TypeError('Invalid Twitch category.');
    const name = category.trim().normalize('NFC');
    if ([...name].length > 100) throw new TypeError('Twitch category name is too long.');
    const params = new URLSearchParams({ type: 'live', first: '100' });
    if (name) {
      if (lastCategory?.name !== name || lastCategory.until <= Date.now()) {
        const [game] = await helix('games', new URLSearchParams({ name }));
        if (!game) return [];
        if (typeof game.id !== 'string' || !game.id.trim()) throw new Error('Invalid Twitch category ID.');
        lastCategory = { name, id: game.id, until: Date.now() + 3_600_000 };
      }
      params.set('game_id', lastCategory.id);
    }
    return [...liveNames(await helix('streams', params))];
  }

  return { live, discover };
}
