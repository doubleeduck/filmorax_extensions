import { array, text, first, dedupe, queryUrl } from '../../../sdk/video.mjs';
import { catalogue, nativePages, seasons, siteBase } from '../../../engines/native-pages.mjs';

const servers = [
  ['vidsrc', 'VidSrc', 'https://vidsrc.sh/embed'],
  ['vixsrc', 'VixSrc', 'https://vixsrc.to'],
  ['vidcore', 'VidCore', 'https://vidcore.to'],
  ['vidlink', 'VidLink', 'https://vidlink.pro'],
  ['moviesapi', 'MoviesAPI', 'https://moviesapi.to'],
].map(([id, name, origin]) => ({
  id,
  name,
  ...(id === 'vidcore' ? { browser: {} } : {}),
  page: (_, key, season, episode) => {
    if (!/^[1-9]\d*$/.test(key)) return '';
    const path = season ? '/tv/' + key + '/' + season + '/' + episode : '/movie/' + key;
    return origin + path + (['vidlink', 'moviesapi'].includes(id) ? '?autoplay=true' : '');
  },
}));

function schema(html) {
  const rows = [];
  for (const m of html.matchAll(
    /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    try {
      rows.push(...[JSON.parse(m[1])].flat());
    } catch {}
  }
  return rows.filter(Boolean);
}
function card(row, base) {
  const match = /\/(movie|tv)\/([a-z0-9_-]+)\/?$/i.exec(text(row.url));
  const title = first(row.name, row.title);
  if (!match || !title) return null;
  const path = match[1] + '/' + match[2];
  let posterUrl = '';
  const src = first(
    row.poster?.url,
    row.image?.url,
    typeof row.image === 'string' ? row.image : '',
  );
  if (src)
    try {
      posterUrl = new URL(src, base).href;
    } catch {}
  return {
    id: 'hdtodayz-' + path,
    webUrl: base + '/' + path,
    title,
    kind: match[1] === 'tv' ? 'series' : 'movie',
    posterUrl,
    backdropUrl: posterUrl,
  };
}
async function links(context, html, base) {
  const data = await context.html.extract(html, {
    fields: {
      cards: {
        selector: 'a[href^="/movie/"], a[href^="/tv/"]',
        all: true,
        fields: {
          url: { attr: 'href' },
          title: { selector: 'img', attr: 'alt' },
          image: { selector: 'img', attr: 'src' },
        },
      },
    },
  });
  return dedupe(
    array(data.cards)
      .map((row) => card(row, base))
      .filter(Boolean),
    (v) => v.id,
  );
}
export default function createSource(context) {
  const player = nativePages(context, servers);
  const read = async (url) =>
    text((await context.http.request({ method: 'GET', url, responseType: 'text' })).body);
  async function search({ page = 1, selectedFilters = {}, searchTerm = '' } = {}) {
    const base = await siteBase(context),
      term = text(searchTerm);
    const path = term ? '/search' : selectedFilters.section?.[0] === 'tv' ? '/tv' : '/movies';
    const html = await read(queryUrl(base + '/', path.slice(1), term ? { q: term } : { page }));
    const rows = schema(html)
      .filter((r) => r['@type'] === 'ItemList')
      .flatMap((r) => array(r.itemListElement));
    const items = dedupe(rows.map((r) => card(r, base)).filter(Boolean), (v) => v.id);
    return {
      items: items.length ? items : await links(context, html, base),
      hasMore: !term && html.includes('href="' + path + '?page=' + (Number(page) + 1) + '"'),
    };
  }
  async function loadDetails({ itemId }, play = true) {
    if (!/^hdtodayz-(movie|tv)\/[a-z0-9_-]+$/i.test(itemId)) return null;
    const base = await siteBase(context),
      html = await read(base + '/' + itemId.slice('hdtodayz-'.length));
    const row = schema(html).find((r) => ['Movie', 'TVSeries'].includes(r['@type']));
    if (!row) return null;
    const item = card(row, base);
    if (!item) return null;
    const key = array(row.potentialAction)
      .map((a) => /\/watch\/(?:movie|tv)\/(\d+)\//.exec(a.target?.urlTemplate)?.[1])
      .find(Boolean);
    const tags = array(row.genre).slice(0, 12);
    const metadata = ['productionCompany', 'director'].flatMap((field) =>
      array(row[field])
        .filter((v) => v.name)
        .slice(0, 5)
        .map((v) => {
          const kind = field === 'director' ? 'director' : 'studio';
          return { kind, labelKey: 'media.metadata.' + kind, value: text(v.name) };
        }),
    );
    return {
      ...item,
      originalTitle: text(row.originalTitle),
      overview: text(row.description),
      year: Number(text(row.datePublished).slice(0, 4)) || null,
      rating: Number(row.aggregateRating?.ratingValue) || 0,
      tags,
      metadata,
      cast: array(row.actors)
        .filter((v) => v.name)
        .slice(0, 300)
        .map((v, i) => ({ id: String(i + 1), name: text(v.name) })),
      relatedItems: (await links(context, html, base)).filter((v) => v.id !== item.id).slice(0, 24),
      playbackGroups: play
        ? await player.groups(key, item.kind === 'series' ? seasons(row.containsSeason) : undefined)
        : [],
    };
  }
  return catalogue({
    search,
    loadDetails,
    resolveStream: player.resolveStream,
    getFilters: () => [
      {
        id: 'section',
        kind: 'singleSelect',
        title: 'source_filter.section',
        defaultValues: ['movie'],
        options: [
          { value: 'movie', label: 'source_filter.section.films' },
          { value: 'tv', label: 'source_filter.section.series' },
        ],
      },
    ],
  });
}
