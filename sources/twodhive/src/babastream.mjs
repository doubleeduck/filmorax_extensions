import {
  text,
  array,
  object,
  fail,
  dedupe,
  hlsVariants,
  jsonObjectAfter,
} from '../../../sdk/video.mjs';
function derive(value, size) {
  let state = 2166136261;
  for (let i = 0; i < value.length; i++)
    state = Math.imul(state ^ value.charCodeAt(i), 16777619) >>> 0;
  let result = '';
  while (result.length < size) {
    state = (state ^ (state << 13)) >>> 0;
    state = (state ^ (state >>> 17)) >>> 0;
    state = (state ^ (state << 5)) >>> 0;
    result += state.toString(16).padStart(8, '0');
  }
  return result.slice(0, size);
}
function jobs(token, challenge) {
  const { c, s, d } = object(challenge);
  if (
    !token ||
    token.length > 4096 ||
    !Number.isInteger(c) ||
    c < 1 ||
    c > 128 ||
    !Number.isInteger(s) ||
    s < 1 ||
    s > 64 ||
    !Number.isInteger(d) ||
    d < 1 ||
    d > 4
  ) {
    throw fail('Unsupported verification challenge', 'challenge_required');
  }
  return Array.from({ length: c }, (_, i) => ({
    prefix: derive(`${token}${i + 1}`, s),
    targetHex: derive(`${token}${i + 1}d`, d),
  }));
}
const https = (value, base) => {
  try {
    const url = new URL(value, base);
    return value && url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
};
export function createBabaStream(context) {
  let verification;
  const pending = new Map();
  const recent = new Map();
  const request = async (
    url,
    { method = 'GET', body, headers = {}, responseType = 'json', delayMs } = {},
  ) =>
    (
      await context.http.request({
        method,
        url,
        responseType,
        ...(delayMs ? { delayMs } : {}),
        headers,
        userAgentProfile: 'browser',
        ...(body == null ? {} : { body }),
      })
    ).body;
  async function resolve(url) {
    const match = /^twodhive:\/\/episode\/([1-9]\d*)\/([1-9]\d*)\?lang=(sub|dub)$/.exec(url);
    if (!match) throw fail('Invalid 2Dhive episode', 'chapter_not_found');
    const [, anime, episode, lang] = match,
      embed = `${context.parameters.playerOrigin}/embed/${anime}/${episode}/${lang}`;
    const html = text(
      await request(embed, { responseType: 'text', headers: { Referer: `${context.baseUrl}/` } }),
    );
    if (html.length > 2000000) throw fail('Oversized player configuration', 'resource_limit');
    const raw = /var\s+CFG\s*=\s*(\{[^\r\n]+\})\s*;/.exec(html)?.[1];
    if (!raw) throw fail('Player configuration is missing', 'source_unavailable');
    const config = object(JSON.parse(raw)),
      key = text(config.pk),
      sid = text(config.sid),
      origin = new URL(embed).origin;
    if (!/^[A-Za-z0-9+/]{43}=$/.test(key) || !sid || sid.length > 256)
      throw fail('Invalid player session');
    const headers = { Origin: origin, Referer: embed };
    async function api(path, payload = {}) {
      const encrypted = await context.crypto.aesGcmEncrypt({
        key,
        plaintext: JSON.stringify({ ...payload, ts: Date.now() }),
      });
      const response = object(
        await request(`${origin}${path}`, {
          method: 'POST',
          headers,
          body: { s: sid, d: encrypted },
        }),
      );
      return object(
        JSON.parse(await context.crypto.aesGcmDecrypt({ key, envelope: text(response.d) })),
      );
    }
    let data = await api('/api/resolve');
    if (data.t === 'error' && data.m === 'verify' && verification) {
      await verification;
      data = await api('/api/resolve');
    }
    if (data.t === 'error' && data.m === 'verify') {
      verification = (async () => {
        const cap = new URL(text(config.cap));
        if (
          cap.origin !== context.parameters.verificationOrigin ||
          cap.username ||
          cap.password ||
          cap.search ||
          cap.hash ||
          !cap.pathname.endsWith('/')
        ) {
          throw fail('Unsupported verification endpoint', 'permission_denied');
        }
        const challenge = object(
          await request(new URL('challenge', cap).href, { method: 'POST', headers }),
        );
        const token = text(challenge.token),
          solutions = await context.crypto.nonceSearch(jobs(token, challenge.challenge));
        const redeemed = object(
          await request(new URL('redeem', cap).href, {
            method: 'POST',
            headers,
            body: { token, solutions },
          }),
        );
        if (redeemed.success !== true || !text(redeemed.token))
          throw fail('Verification failed', 'challenge_required');
        const result = await api('/api/cap-verify', { token: redeemed.token, mode: 'invisible' });
        if (result.t !== 'ok') throw fail('Verification rejected', 'challenge_required');
      })();
      try {
        await verification;
      } finally {
        verification = undefined;
      }
      data = await api('/api/resolve');
    }
    if (data.t === 'error' && (data.rl || /rate limited/i.test(text(data.m))))
      throw fail('Player request limit reached', 'rate_limited');
    const media = https(text(data.u), embed);
    if (data.t === 'iframe') {
      const stream = await nestedStream(request, media, embed, lang);
      // Reopening the same prepared episode in fullscreen should not consume
      // another provider request. Never retain signed direct URLs or failures.
      if (stream.variants.every((v) => !new URL(v.url).search)) {
        if (recent.size >= 4) recent.delete(recent.keys().next().value);
        recent.set(url, { stream, expires: Date.now() + 120000 });
      }
      return stream;
    }
    if (!media || !['direct', 'hls'].includes(data.t))
      throw fail('Provider returned no native media', 'source_unavailable');
    const variants =
      data.t === 'hls'
        ? hlsVariants(text(await request(media, { responseType: 'text', headers })), media, headers)
        : [{ quality: 'auto', url: media, mimeType: 'video/mp4', headers, isPreferred: true }];
    if (!variants.length) throw fail('Provider HLS is unavailable', 'source_unavailable');
    return {
      variants,
      subtitleTracks: dedupe(
        [...array(data.tracks), ...array(data.subtitles)]
          .map((track) => ({ track, url: https(text(track.file ?? track.url ?? track.u), embed) }))
          .filter((row) => row.url)
          .map(({ track, url }) => ({
            id: url,
            label: text(track.label),
            url,
            language: text(track.language),
            mimeType: 'text/vtt',
            headers,
            isDefault: track.default === true,
          })),
        (track) => track.id,
      ),
    };
  }
  return ({ url }) => {
    const cached = recent.get(url);
    if (cached?.expires > Date.now()) return Promise.resolve(cached.stream);
    recent.delete(url);
    if (!pending.has(url))
      pending.set(
        url,
        resolve(url).finally(() => pending.delete(url)),
      );
    return pending.get(url);
  };
}

// The nested player publishes its own episode ID and an HLS master with
// separate audio renditions. Keep that master intact for native track selection.
async function nestedStream(request, frame, parent, lang) {
  const origin = 'https://huggy.babastream.top';
  if (!frame || new URL(frame).origin !== origin)
    throw fail('Unknown nested player', 'source_unavailable');
  const page = text(await request(frame, { responseType: 'text', headers: { Referer: parent } }));
  const config = jsonObjectAfter(
    page,
    /(?:var|const|let)\s+CFG\s*=/.exec(page)?.[0] ?? 'window.CFG',
  );
  if (!Number.isSafeInteger(config?.id) || config.id <= 0 || config.error)
    throw fail('Episode unavailable', 'source_unavailable');
  const headers = { Referer: frame, Origin: origin };
  const endpoint = origin + '/api/episodes/' + config.id;
  let status = await request(endpoint + '/prepare', { method: 'POST', headers });
  // Cold episodes need time for the server to prepare the fragmented MP4.
  const deadline = Date.now() + 32000;
  for (
    let i = 0;
    i < 21 && Date.now() < deadline && status?.state && !['ready', 'error'].includes(status.state);
    i++
  ) {
    status = await request(endpoint + '/status', {
      headers,
      delayMs: Math.min(1600, 400 + i * 200),
    });
  }
  const meta = status?.meta;
  if (status?.state !== 'ready' || !meta?.master)
    throw fail('Episode is not ready', 'source_unavailable');
  if (
    lang === 'dub' &&
    array(meta.audio).length &&
    !meta.audio.some((a) => /^(en|eng)$/i.test(a.lang))
  )
    throw fail('English audio unavailable', 'source_unavailable');
  const local = (value) => {
    const url = https(text(value), frame);
    return url && new URL(url).origin === origin ? url : null;
  };
  const master = local(meta.master);
  if (!master) throw fail('Unexpected playlist origin', 'permission_denied');
  const variants = hlsVariants(
    text(await request(master, { responseType: 'text', headers })),
    master,
    headers,
  );
  if (!variants.length) throw fail('No HLS playlist', 'source_unavailable');
  const subtitleTracks = array(meta.subtitles)
    .map((track) => ({ track, url: local(track.url) }))
    .filter(({ url }) => url)
    .map(({ track, url }) => ({
      id: url,
      url,
      label: text(track.label),
      language: text(track.lang),
      headers,
      isDefault: track.default === true && !track.forced,
      ...(track.codec === 'ass' ? { mimeType: 'text/x-ssa' } : {}),
    }));
  // fMP4 init and media fragments use unrelated suffixes and MIME types.
  return { variants: variants.map((v) => ({ ...v, requiresHlsProxy: true })), subtitleTracks };
}
