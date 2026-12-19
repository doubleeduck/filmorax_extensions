import { text, array, object, dedupe, fail } from '../../../sdk/video.mjs';
import { filters, idParts, item } from './mapper.mjs';
import { createVidy } from './vidy.mjs';
import { createVsembed } from './vsembed.mjs';
export default function createSource(context) {
  const vidy = createVidy(context),
    vsembed = createVsembed(context);
  async function get(path, params = {}) {
    const config = await context.settings.network();
    const site = config.baseUrl || context.baseUrl;
    const api = text(config.options?.['flixbaba.api_url']) || context.parameters.apiOrigin;
    const url = new URL(api.replace(/\/+$/, '') + path);
    for (const [key, value] of Object.entries({ api_key: context.parameters.apiKey, ...params }))
      if (value != null && value !== '') url.searchParams.set(key, String(value));
    return object(
      (
        await context.http.request({
          method: 'GET',
          url: url.href,
          responseType: 'json',
          userAgentProfile: 'browser',
          headers: {
            Accept: 'application/json',
            'Accept-Language': 'en-US,en;q=0.9,ru;q=0.7',
            Referer: site.replace(/\/+$/, '') + '/',
            Origin: new URL(site).origin,
          },
        })
      ).body,
    );
  }
  async function search({ page = 1, searchTerm = '', selectedFilters = {} } = {}) {
    const f = selectedFilters,
      type = f.section?.[0] === 'tv' ? 'tv' : 'movie',
      term = text(searchTerm);
    page = Math.max(1, Math.min(500, page));
    const sort =
        {
          rating: 'vote_average.desc',
          newest: type === 'tv' ? 'first_air_date.desc' : 'primary_release_date.desc',
          oldest: type === 'tv' ? 'first_air_date.asc' : 'primary_release_date.asc',
        }[f.sort?.[0]] || 'popularity.desc',
      params = term
        ? { query: term, page, include_adult: false }
        : {
            page,
            include_adult: false,
            include_video: false,
            with_original_language: 'en',
            sort_by: sort,
            ...(text(f.genre?.[0]) ? { with_genres: f.genre[0] } : {}),
            ...(text(f.year?.[0])
              ? { [type === 'tv' ? 'first_air_date_year' : 'primary_release_year']: f.year[0] }
              : {}),
            ...(f.sort?.[0] === 'rating' ? { 'vote_count.gte': 100 } : {}),
          };
    const data = await get(`/3/${term ? 'search' : 'discover'}/${type}`, params),
      items = dedupe(
        array(data.results)
          .map((row) => item(row, type))
          .filter(Boolean),
        (v) => v.id,
      ).slice(0, 24);
    return { items, hasMore: page < Math.min(500, Number(data.total_pages) || page) };
  }
  async function loadDetails({ itemId }) {
    const match = idParts(itemId);
    if (!match) return null;
    return item(
      await get(`/3/${match[1]}/${match[2]}`, {
        append_to_response: 'images,videos,credits,recommendations,similar,external_ids',
      }),
      match[1],
      true,
      context.supportsExternalMediaIds,
    );
  }
  async function resolveStream({ url }) {
    const uri = new URL(url),
      provider =
        uri.hostname === 'vsembed.ru'
          ? 'vsembed'
          : uri.hostname === 'player.videasy.net'
            ? 'videasy'
            : text(uri.searchParams.get('provider')).toLowerCase();
    if (uri.protocol !== 'flixbaba:' && uri.protocol !== 'https:')
      throw fail('Unsupported FlixBaba URL');
    if (provider === 'vsembed') return vsembed(uri);
    if (provider === 'vidy' || provider === 'framextv') return vidy(uri);
    if (provider === 'videasy') throw fail('Videasy has shut down', 'source_unavailable');
    throw fail('Unsupported FlixBaba provider');
  }
  return {
    getFilters: filters,
    search,
    loadDetails,
    resolveStream,
    getPopular: ({ page = 1 }) =>
      search({ page, selectedFilters: { section: ['movie'], sort: ['popular'] } }),
    getLatest: ({ page = 1 }) =>
      search({ page, selectedFilters: { section: ['movie'], sort: ['newest'] } }),
    getRecommendations: async (args) => (await loadDetails(args))?.relatedItems ?? [],
    loadPlaybackGroups: async (args) =>
      args.url ? [] : ((await loadDetails(args))?.playbackGroups ?? []),
  };
}
