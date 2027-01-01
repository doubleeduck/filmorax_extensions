import { array, text, fail, dedupe, hlsVariants } from '../sdk/video.mjs';

export async function siteBase(context) {
  return ((await context.settings.network()).baseUrl || context.baseUrl).replace(/\/+$/, '');
}

export function seasons(rows) {
  const episodes = [];
  for (const row of array(rows)) {
    const season = Number(row.season_number ?? row.seasonNumber);
    const count = Number(row.available_episodes ?? row.episode_count ?? row.numberOfEpisodes);
    if (
      !Number.isSafeInteger(season) ||
      season < 1 ||
      !Number.isSafeInteger(count) ||
      count <= 0 ||
      count > 5000
    )
      continue;
    for (let i = 1; i <= count; i++) {
      episodes.push([season, i]);
      if (episodes.length === 5000) return episodes;
    }
  }
  return episodes;
}

// Static providers must publish a file. For dynamic providers the host loads
// the selected episode on demand and validates HLS before handing it to native.
export function nativePages(context, providers) {
  const scheme = context.sourceId;
  async function probe(provider, key, season, episode, pages = new Map()) {
    const base = await siteBase(context);
    const page = provider.page(base, key, season, episode);
    if (!page) return [];
    if (!pages.has(page))
      pages.set(
        page,
        context.http.request({
          method: 'GET',
          url: page,
          responseType: 'text',
          timeoutMs: 4000,
          headers: { Referer: base + '/' },
        }),
      );
    let result;
    try {
      result = await pages.get(page);
    } catch (error) {
      if (provider.deferProbe && provider.browser && error?.code === 'challenge_required')
        return { playerPage: { url: page, ...provider.browser } };
      throw error;
    }
    const finalUrl = result.url || page,
      html = text(result.body);
    const headers = { Referer: finalUrl, Origin: new URL(finalUrl).origin };
    if (html.startsWith('#EXTM3U')) return hlsVariants(html, finalUrl, headers);
    const candidates = [];
    for (const m of html.matchAll(/<(?:video|source)\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']/gi))
      candidates.push(m[1].replace(/&amp;/g, '&'));
    for (const m of html.matchAll(/["'](?:file|hls|streamUrl|contentUrl)["']\s*:\s*"([^"]+)"/g))
      candidates.push(m[1].replace(/\\\//g, '/'));
    const variants = [];
    for (const value of [...new Set(candidates)].slice(0, 8)) {
      let url;
      try {
        url = new URL(value, finalUrl);
      } catch {
        continue;
      }
      if (url.protocol !== 'https:' || url.password || url.username) continue;
      if (
        ![
          new URL(page).origin,
          new URL(finalUrl).origin,
          ...(provider.mediaOrigins || []),
        ].includes(url.origin)
      )
        continue;
      if (/\.mp4$/i.test(url.pathname))
        variants.push({ quality: 'auto', url: url.href, mimeType: 'video/mp4', headers });
      if (/\.m3u8$/i.test(url.pathname)) {
        const master = await context.http.request({
          method: 'GET',
          url: url.href,
          responseType: 'text',
          headers,
          timeoutMs: 4000,
        });
        variants.push(...hlsVariants(text(master.body), master.url || url.href, headers));
      }
    }
    if (
      !variants.length &&
      provider.browser &&
      (!provider.pageOrigin || provider.pageOrigin === new URL(page).origin) &&
      /<script\b/i.test(html) &&
      new URL(finalUrl).origin === new URL(page).origin &&
      !/cf-chl-|<title>Just a moment/i.test(html)
    ) {
      return { playerPage: { url: page, ...provider.browser } };
    }
    return dedupe(variants, (v) => v.url);
  }
  async function groups(key, episodes = [[0, 1]]) {
    if (!episodes.length || !key) return [];
    const pages = new Map();
    const results = await Promise.all(
      providers.map(async (provider) => {
        try {
          // A dynamic player may need the user's browser session. Do not fetch
          // the first episode during metadata loading or hide a whole season.
          if (provider.deferProbe && provider.browser) {
            if (!provider.page(await siteBase(context), key, ...episodes[0])) return null;
          } else {
            const found = await probe(provider, key, ...episodes[0], pages);
            if (!found.length && !found.playerPage) return null;
          }
        } catch (error) {
          if (['cancelled', 'resource_limit', 'auth_session_changed'].includes(error?.code))
            throw error;
          return null;
        }
        const id = scheme + '-' + provider.id;
        return {
          id,
          title: provider.name,
          playerId: id,
          playerLabel: provider.name,
          episodes: episodes.map(([season, number]) => ({
            id: id + '-' + season + '-' + number,
            season: season ? String(season) : '',
            number: String(number),
            title: season ? 'episodes.fallback ' + number : 'player.movie',
            url:
              scheme +
              '://play/' +
              provider.id +
              '/' +
              encodeURIComponent(key) +
              '/' +
              season +
              '/' +
              number,
          })),
        };
      }),
    );
    return results.filter(Boolean);
  }
  async function resolveStream({ url }) {
    const uri = new URL(url);
    const [, id, key, s, e] = uri.pathname.split('/');
    const provider = providers.find((p) => p.id === id);
    if (
      !provider ||
      uri.protocol !== scheme + ':' ||
      uri.hostname !== 'play' ||
      !key ||
      !/^\d{1,5}$/.test(s) ||
      !/^[1-9]\d{0,4}$/.test(e)
    )
      throw fail('Invalid episode', 'chapter_not_found');
    const variants = await probe(provider, decodeURIComponent(key), Number(s), Number(e));
    if (variants.playerPage) return variants;
    if (!variants.length) throw fail('No native media', 'source_unavailable');
    return { variants };
  }
  return { groups, resolveStream };
}

export function catalogue({ search, loadDetails, getFilters, resolveStream }) {
  return {
    search,
    getFilters,
    loadDetails,
    resolveStream,
    getPopular: ({ page = 1 }) => search({ page }),
    getLatest: ({ page = 1 }) =>
      search({ page, selectedFilters: { sort: ['new'], collection: ['newest'] } }),
    getRecommendations: async (args) => (await loadDetails(args, false))?.relatedItems ?? [],
    loadPlaybackGroups: async (args) =>
      args.itemId ? ((await loadDetails(args))?.playbackGroups ?? []) : [],
  };
}
