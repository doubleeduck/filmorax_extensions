import { array, text, queryUrl, dedupe } from '../../../sdk/video.mjs';
import { catalogue, nativePages, seasons, siteBase } from '../../../engines/native-pages.mjs';
import { filters, mapItem } from '../../tmdb/src/index.mjs';

const sorts = {
  popular: 'popularity.desc',
  rating: 'vote_average.desc',
  new: 'date.desc',
  old: 'date.asc',
  added: 'date_found',
};
function getFilters() {
  const result = filters().filter((f) =>
    ['section', 'sort', 'genre', 'actor', 'year'].includes(f.id),
  );
  for (const f of result) {
    if (f.id === 'section') f.options = f.options.filter((o) => o.value !== 'all');
    if (f.id === 'sort')
      f.options = [
        ...f.options.filter((o) => Object.hasOwn(sorts, o.value)),
        { value: 'added', label: 'Recently found' },
      ];
  }
  return [...result, { id: 'uhd', title: '4K', kind: 'toggle' }];
}
const routes = {
  image: (path, width) =>
    /^\/[\w.-]+$/.test(path) ? 'https://image.tmdb.org/t/p/w' + width + path : '',
};
function convert(data, base, details = false, context) {
  if (!data || !/^\/(movie|tv)\/watch\/[\w-]+$/.test(data.url)) return null;
  const type = data.url.split('/')[1];
  const item = mapItem(
    { ...data, recommendations: null, similar: null },
    type,
    routes,
    details,
    context?.supportsExternalMediaIds,
  );
  if (!item) return null;
  item.id = 'bingebang-' + type + '-' + data.id + '/' + data.url.split('/').pop();
  if (context?.supportsCatalogKey && /^[1-9]\d*$/.test(String(data.tmdb_id)))
    item.catalogKey = 'tmdb:' + type + ':' + data.tmdb_id;
  item.webUrl = base + data.url;
  item.metadata = item.metadata.map((row) => {
    if (['studio', 'director'].includes(row.kind))
      return { kind: row.kind, value: row.value, labelKey: row.labelKey };
    return row;
  });
  for (const person of item.cast) person.catalogFilters.section = [type];
  if (details)
    item.relatedItems = dedupe(
      [...array(data.recommendations?.results), ...array(data.similar?.results)]
        .map((v) => convert(v, base))
        .filter((v) => v && v.id !== item.id),
      (v) => v.id,
    ).slice(0, 24);
  return item;
}

export default function createSource(context) {
  const player = nativePages(context, [
    {
      id: 'bingebang',
      name: 'BingeBang',
      browser: {},
      deferProbe: true,
      page: (base, key, s, e) =>
        /^\/(movie|tv)\/play\/[\w-]+$/.test(key) ? base + key + (s ? '/' + s + '/' + e : '') : '',
    },
  ]);
  async function api(base, path, params = {}, headers = {}) {
    const response = await context.http.request({
      method: 'GET',
      url: queryUrl(base + '/api/', path, params),
      responseType: 'json',
      headers: { Accept: 'application/json', Referer: base + '/', ...headers },
    });
    return response.body ?? {};
  }
  async function published(base, path, kind, error) {
    if (
      !['challenge_required', 'access_denied', 'network', 'timeout', 'invalid_response'].includes(
        error?.code,
      )
    )
      throw error;
    const { body } = await context.http.request({
      method: 'GET',
      url: base + path,
      responseType: 'text',
    });
    const match = new RegExp(
      '<script[^>]*data-' + kind + '-payload[^>]*>([\\s\\S]*?)</script>',
      'i',
    ).exec(body);
    if (!match) throw error;
    return JSON.parse(match[1]);
  }
  async function search({ page = 1, selectedFilters: f = {}, searchTerm = '' } = {}) {
    const base = await siteBase(context),
      type = f.section?.[0] === 'tv' ? 'tv' : 'movie',
      actor = text(f.actor?.[0]),
      term = text(searchTerm);
    let data;
    if (actor) {
      if (!/^[1-9]\d*$/.test(actor)) return { items: [], hasMore: false };
      const person = await api(base, 'person/' + actor);
      const items = dedupe(
        array(person.combined_credits?.cast)
          .filter((row) => row.media_type === type)
          .map((row) => convert(row, base, false, context))
          .filter((v) => v && v.title.toLowerCase().includes(term.toLowerCase())),
        (v) => v.id,
      );
      return { items: items.slice((page - 1) * 20, page * 20), hasMore: items.length > page * 20 };
    }
    if (term) {
      const html = (
        await context.http.request({ method: 'GET', url: base + '/movies', responseType: 'text' })
      ).body;
      const token = /<meta\s+name="bb-st"\s+content="([^"]+)"/i.exec(html)?.[1];
      data = await api(
        base,
        'search/' + type,
        { query: term, page },
        token ? { 'X-BB-Search': token } : {},
      );
    } else {
      const year = f.year?.[0];
      data = await api(base, 'discover/' + type, {
        page,
        sort: sorts[f.sort?.[0]] || sorts.popular,
        genres: f.genre?.[0],
        year_gte: year,
        year_lte: year,
        has_4k: f.uhd?.[0] === 'true' ? 1 : '',
      }).catch(async (error) => {
        if (
          page !== 1 ||
          year ||
          f.genre?.length ||
          f.uhd?.[0] === 'true' ||
          (f.sort?.[0] && f.sort[0] !== 'popular')
        )
          throw error;
        const rows = await published(base, '/', 'hero', error);
        const results = array(rows).filter((row) => row.media_type === type);
        if (!results.length) throw error;
        return { results };
      });
    }
    return {
      items: dedupe(
        array(data.results)
          .map((row) => convert(row, base, false, context))
          .filter(Boolean),
        (v) => v.id,
      ),
      hasMore: page < Number(data.total_pages),
    };
  }
  async function loadDetails({ itemId }, play = true) {
    const m = /^bingebang-(movie|tv)-([1-9]\d*)\/([\w-]+)$/.exec(itemId);
    if (!m) return null;
    const base = await siteBase(context),
      data = await api(base, m[1] + '/' + m[2]).catch((error) =>
        published(base, '/' + m[1] + '/watch/' + m[3], 'detail', error),
      );
    if (String(data.id) !== m[2]) return null;
    const item = convert(data, base, true, context);
    if (item && play)
      item.playbackGroups = await player.groups(
        data.play_url,
        m[1] === 'tv' ? seasons(data.seasons) : undefined,
      );
    return item;
  }
  return catalogue({ getFilters, search, loadDetails, resolveStream: player.resolveStream });
}
