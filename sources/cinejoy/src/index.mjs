import createCatalogue from '../../tmdb/src/index.mjs';
import { catalogue, nativePages, seasons, siteBase } from '../../../engines/native-pages.mjs';

export default function createSource(context) {
  const servers = [
    ['Light', 'lightspeed.st'],
    ['Nebula', 'nebula.bright67.online'],
    ['Solara', 'vedge.cursed.st'],
  ];
  const player = nativePages(
    context,
    servers.map(([name, host], i) => ({
      id: i === 0 ? 'cinejoy' : name.toLowerCase(),
      name,
      browser: { host, menu: 'Servers', server: name },
      pageOrigin: new URL(context.baseUrl).origin,
      page: (base, key, s, e) =>
        /^[1-9]\d*$/.test(key) && (!i || base === context.baseUrl)
          ? base + '/watch/' + (s ? 'tv/' + key + '/' + s + '/' + e : 'movie/' + key)
          : '',
    })),
  );
  // CineJoy uses the TMDB catalogue directly. API credentials must never be
  // attached to the website, including user-configured website mirrors.
  const api = createCatalogue(
    {
      http: context.http,
      parameters: context.parameters,
      supportsCatalogKey: context.supportsCatalogKey,
      supportsExternalMediaIds: context.supportsExternalMediaIds,
      auth: { getSession: async () => ({}) },
      settings: {
        network: async () => ({
          appLanguage: (await context.settings.network()).appLanguage,
          options: { 'tmdb.image_mirror_mode': 'official' },
        }),
      },
    },
    {
      trendingPeriod: 'day',
      mapDetail: (item, data) => ({ item, episodes: seasons(data.seasons) }),
    },
  );
  function convert(item, base) {
    const [, kind, id] = item.id.split('-');
    const slug = [
      id,
      item.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, ''),
      item.year,
    ]
      .filter(Boolean)
      .join('-');
    return {
      ...item,
      ...(context.supportsCatalogKey ? { catalogKey: `tmdb:${kind}:${id}` } : {}),
      id: 'cinejoy-' + kind + '-' + id,
      webUrl: base + (kind === 'tv' ? '/series/' : '/movie/') + slug,
      relatedItems: item.relatedItems.map((v) => convert(v, base)),
    };
  }
  async function search(args) {
    const base = await siteBase(context);
    const page = await api.search(args);
    return { ...page, items: page.items.map((v) => convert(v, base)) };
  }
  async function loadDetails({ itemId }, play = true) {
    const m = /^cinejoy-(movie|tv)-([1-9]\d*)$/.exec(itemId);
    if (!m) return null;
    const { item, episodes } = await api.loadDetails({ itemId: m[1] + '-' + m[2] });
    if (!item) return null;
    const result = convert(item, await siteBase(context));
    if (play)
      result.playbackGroups = await player.groups(m[2], m[1] === 'tv' ? episodes : undefined);
    return result;
  }
  return catalogue({
    getFilters: api.getFilters,
    search,
    loadDetails,
    resolveStream: player.resolveStream,
  });
}
