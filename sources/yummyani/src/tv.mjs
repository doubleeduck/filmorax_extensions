import { array, dedupe, fail, first, object, text } from '../../../sdk/video.mjs';
import { parseLiteral } from '../../../sdk/literal.mjs';
import { createKodik, isKodik } from '../../../resolvers/kodik.mjs';
import { createCdnVideoHub, isCdnVideoHub } from '../../../resolvers/cdnvideohub.mjs';
import { createCollaps, isCollaps } from '../../../resolvers/collaps.mjs';

const site = 'https://yummyanime.tv';
const cvhApi = 'https://plapi.cdnvideohub.com/api/v1/player/sv';
const sectionPaths = new Map([
  ['/catalog/', 'source_filter.any'],
  ['/series/', 'source_filter.section.series'],
  ['/movies/', 'source_filter.section.films'],
  ['/top-100/', 'source_filter.collection.top_rated'],
  ['/ongoing/', 'Онгоинги'],
  ['/announce/', 'Анонсы'],
]);
const filterNames = { types: 'cat', genres: 'genre', status: 'status', sort: 'sort' };
const slugPattern = /^\/([1-9]\d*)-([^/]+)\.html$/;
const pageUrl = (value, base = site) => {
  try {
    const url = new URL(value, base);
    if (url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash)
      return url;
  } catch {}
  return null;
};
const local = (value, base) => {
  const url = text(value) && pageUrl(value, base);
  return url?.origin === site ? url : null;
};
const image = (value, base) => local(value, base)?.href ?? '';
const year = (value) => Number(/\b(?:19|20)\d{2}\b/.exec(text(value))?.[0]) || null;
const rating = (value) => Math.min(10, Math.max(0, Number(text(value).replace(',', '.')) || 0));
const meta = (name) => ({ selector: `meta[property="${name}"]`, attr: 'content' });
const cardFields = {
  url: { selector: 'a.movie-item__link', attr: 'href' },
  title: { selector: '.movie-item__title', text: true },
  poster: { selector: '.movie-item__img img, img.movie-item__img', attr: 'src' },
  lazy: { selector: '.movie-item__img img, img.movie-item__img', attr: 'data-src' },
  year: { selector: '.movie-item__meta', text: true },
  rating: { selector: '.movie-item__rating', text: true },
};
const listing = { selector: '.movie-item', all: true, fields: cardFields };

function cards(rows, page) {
  return dedupe(
    array(rows).flatMap((row) => {
      const url = local(row.url, page);
      const id = url && slugPattern.exec(url.pathname)?.[1];
      if (!id || !text(row.title)) return [];
      const poster = first(image(row.lazy, page), image(row.poster, page));
      return [
        {
          id: 'yummyani-tv-' + id,
          webUrl: url.href,
          title: text(row.title),
          kind: 'anime',
          year: year(row.year),
          rating: rating(row.rating),
          posterUrl: poster,
          backdropUrl: poster,
        },
      ];
    }),
    (row) => row.id,
  );
}

function groupRows(id, provider, name, rows) {
  const key = `yummyani-tv-${id}-${provider}-${encodeURIComponent(name)}`;
  const episodes = dedupe(
    array(rows).flatMap((row) => {
      const [season, number, url] = array(row);
      if (!url || !/^\d+$/.test(text(number)) || Number(number) < 1) return [];
      return [
        {
          id: `${key}-${season}-${number}`,
          title: 'Серия ' + number,
          season: text(season),
          number: text(number),
          url,
        },
      ];
    }),
    (row) => row.id,
  );
  return episodes.length
    ? [
        {
          id: key,
          playerId: provider,
          playerLabel: provider === 'kodik' ? 'Kodik' : 'CDN VideoHub',
          title: name,
          episodes,
        },
      ]
    : [];
}

export function createTvSource(context) {
  const kodik = createKodik(context),
    cvh = createCdnVideoHub(context, site),
    collaps = createCollaps(context);
  const filtersByPath = new Map();
  async function get(url, { json = false, body, referer = site + '/' } = {}) {
    const response = await context.http.request({
      method: body ? 'POST' : 'GET',
      url: url.href,
      responseType: json ? 'json' : 'text',
      timeoutMs: 6500,
      userAgentProfile: 'browser',
      headers: {
        Referer: referer,
        Accept: json ? 'application/json' : 'text/html',
        ...(body
          ? {
              Origin: site,
              'X-Requested-With': 'XMLHttpRequest',
              'Content-Type': 'application/x-www-form-urlencoded',
            }
          : {}),
      },
      ...(body ? { body: new URLSearchParams(body).toString() } : {}),
    });
    return { body: response.body, page: response.url || url.href };
  }
  async function getFilters() {
    const { body, page } = await get(new URL('/catalog/', site));
    const rows = await context.html.extract(
      body,
      {
        selector: '.filter-box select[name]',
        all: true,
        fields: {
          name: { attr: 'name' },
          options: {
            selector: 'option[value]',
            all: true,
            fields: { value: { attr: 'value' }, label: { text: true } },
          },
        },
      },
      page,
    );
    return [
      {
        id: 'section',
        title: 'source_filter.section',
        kind: 'singleSelect',
        isAvailableWithSearchTerm: false,
        options: [...sectionPaths].map(([value, label]) => ({ value, label })),
      },
      ...Object.entries(filterNames).flatMap(([id, name]) => {
        const options = array(array(rows).find((row) => row.name === name)?.options).filter(
          (row) => text(row.value) && text(row.label),
        );
        if (!options.length) return [];
        return [
          {
            id,
            title: 'source_filter.' + (id === 'types' ? 'type' : id),
            kind: id === 'sort' ? 'sort' : 'multiSelect',
            isAvailableWithSearchTerm: false,
            options,
          },
        ];
      }),
      ...['from', 'to'].map((edge) => ({
        id: edge + '_year',
        title: 'source_filter.year_' + edge,
        kind: 'text',
        isAvailableWithSearchTerm: false,
      })),
    ];
  }
  async function filteredPath(path, selectedFilters) {
    const values = new URLSearchParams();
    for (const [id, name] of Object.entries(filterNames)) {
      for (const value of array(selectedFilters[id]).map(text).filter(Boolean))
        values.append(name, value);
    }
    const from = year(selectedFilters.from_year?.[0]);
    const to = year(selectedFilters.to_year?.[0]);
    if (from || to) values.set('r.year', `${from ?? 1900};${to ?? new Date().getUTCFullYear()}`);
    if (!values.size) return new URL(path, site);
    const key = path + '?' + values.toString();
    if (filtersByPath.has(key)) return new URL(filtersByPath.get(key));
    const { body } = await get(new URL('/engine/lazydev/dle_filter/ajax.php', site), {
      json: true,
      body: { data: values.toString(), url: path, dle_hash: '', url_only: '1' },
      referer: new URL(path, site).href,
    });
    const url = local(body?.url, site);
    if (!url) throw fail('YummyAnime returned no catalogue filter URL', 'invalid_response');
    if (filtersByPath.size >= 24) filtersByPath.clear();
    filtersByPath.set(key, url.href);
    return url;
  }
  async function search({ page = 1, searchTerm = '', selectedFilters = {} } = {}) {
    const term = text(searchTerm);
    const section = text(selectedFilters.section?.[0]);
    const path = sectionPaths.has(section) ? section : '/catalog/';
    const url = term ? new URL('/index.php', site) : await filteredPath(path, selectedFilters);
    if (page > 1 && !term) url.pathname = url.pathname.replace(/\/?$/, '/') + `page/${page}/`;
    if (term)
      for (const [key, value] of Object.entries({ do: 'search', subaction: 'search', story: term }))
        url.searchParams.set(key, value);
    if (term && page > 1) url.searchParams.set('page', String(page));
    const result = await get(url);
    const data = object(
      await context.html.extract(
        result.body,
        {
          fields: {
            cards: listing,
            pages: { selector: '#pagination a[href]', all: true, attr: 'href' },
          },
        },
        result.page,
      ),
    );
    const items = cards(data.cards, result.page);
    return {
      items,
      hasMore:
        items.length > 0 &&
        array(data.pages).some((value) => {
          const next = local(value, result.page);
          return (
            next?.pathname.endsWith(`/page/${page + 1}/`) ||
            Number(next?.searchParams.get('page')) === page + 1
          );
        }),
    };
  }
  async function cdnGroups(id, data) {
    if (
      !/^\d+$/.test(text(data.title_id)) ||
      !/^\d+$/.test(text(data.pub_id)) ||
      !/^[a-z0-9_-]+$/i.test(text(data.aggregator))
    )
      return [];
    const url = new URL(cvhApi + '/playlist');
    for (const [k, v] of Object.entries({
      pub: data.pub_id,
      aggr: data.aggregator,
      id: data.title_id,
    }))
      url.searchParams.set(k, v);
    const { body } = await get(url, { json: true });
    const voices = new Map();
    for (const row of array(body?.items)) {
      const voice = first(row.voiceStudio, 'CDN VideoHub');
      if (!/^[\w-]+$/.test(text(row.vkId))) continue;
      if (!voices.has(voice)) voices.set(voice, []);
      voices
        .get(voice)
        .push([
          row.season,
          body.isSerial === false ? 1 : row.episode,
          cvhApi + '/video/' + encodeURIComponent(row.vkId),
        ]);
    }
    return [...voices].flatMap(([voice, rows]) => groupRows(id, 'cdnVideoHub', voice, rows));
  }
  async function iframeGroups(id, data, page) {
    for (const value of [data.src, data.src2, data.src3, data.src4]) {
      const url = pageUrl(value, page);
      if (!url || !/^(?:p2\.)?ani[5-8]\.top$/.test(url.hostname)) continue;
      try {
        const { body } = await get(url, { referer: page });
        const match = /\bvar\s+o\s*=\s*(?=\{)/.exec(body);
        const player = match ? object(parseLiteral(body, match.index + match[0].length)) : {};
        const groups = array(player.matrix).flatMap((voice) =>
          groupRows(
            id,
            'kodik',
            text(voice.n),
            array(voice.e).map((row) => {
              const [season, number, value] = array(row);
              const episode = pageUrl(value, page)?.href;
              return [season, number, episode && isKodik(episode) ? episode : ''];
            }),
          ),
        );
        if (groups.length) return groups;
      } catch (error) {
        if (
          ['cancelled', 'resource_limit', 'permission_denied', 'auth_session_changed'].includes(
            error?.code,
          )
        )
          throw error;
      }
    }
    return [];
  }
  async function slotGroups(id, slot, page) {
    const url = new URL('/engine/ajax/controller.php', site);
    for (const [key, value] of Object.entries({ mod: 'player', id, slot }))
      url.searchParams.set(key, value);
    const { body } = await get(url, { json: true, referer: page });
    const data = object(body?.data);
    if (!body?.status) return [];
    if (data.kind === 'cvh') return cdnGroups(id, data);
    return data.kind === 'iframe' ? iframeGroups(id, data, page) : [];
  }
  async function loadDetails({ itemId } = {}) {
    let id = /^yummyani-tv-(\d+)$/.exec(text(itemId))?.[1];
    if (!id && /^yummyani-[\p{L}\p{N}_-]+$/u.test(text(itemId))) {
      const old = itemId.slice(9);
      const result = await search({ searchTerm: old.replaceAll('-', ' ') });
      const match = result.items.find(
        (row) => slugPattern.exec(new URL(row.webUrl).pathname)?.[2] === old,
      );
      id = match?.id.slice(12);
    }
    if (!id) return null;
    const { body, page } = await get(new URL('/?newsid=' + id, site));
    if (slugPattern.exec(local(page)?.pathname ?? '')?.[1] !== id) return null;
    const data = object(
      await context.html.extract(
        body,
        {
          fields: {
            title: { selector: 'h1[itemprop="name"], .inner-page__title h1', text: true },
            original: { selector: '[itemprop="alternativeHeadline"]', text: true },
            description: { selector: '[itemprop="description"]', text: true },
            poster: { selector: '.inner-page__img img, img.inner-page__img', attr: 'src' },
            ogPoster: meta('og:image'),
            info: { selector: '.inner-page__list', text: true },
            tags: { selector: '[itemprop="genre"]', all: true, text: true },
            related: { ...listing, selector: '.inner-page__sidebar .movie-item' },
            slots: {
              selector: '[data-player-anime-id] [data-player-slot]',
              all: true,
              attr: 'data-player-slot',
            },
          },
        },
        page,
      ),
    );
    if (!text(data.title)) return null;
    const slots = [...new Set(array(data.slots).map(text))]
      .filter((v) => /^\d{1,2}$/.test(v))
      .slice(0, 4);
    const results = await Promise.allSettled(slots.map((slot) => slotGroups(id, slot, page)));
    const groups = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
    const failure = results.find((result) => result.status === 'rejected');
    if (!groups.length && failure) throw failure.reason;
    const poster = first(image(data.poster, page), image(data.ogPoster, page));
    return {
      id: itemId,
      webUrl: page,
      title: text(data.title),
      originalTitle: text(data.original),
      overview: text(data.description),
      posterUrl: poster,
      backdropUrl: poster,
      kind: 'anime',
      year: year(data.info),
      tags: [...new Set(array(data.tags).map(text).filter(Boolean))].slice(0, 30),
      relatedItems: cards(data.related, page)
        .filter((row) => row.id !== 'yummyani-tv-' + id)
        .slice(0, 24),
      playbackGroups: dedupe(groups, (row) => row.id),
    };
  }
  return {
    search,
    getFilters,
    loadDetails,
    getLatest: search,
    getPopular: ({ page = 1 } = {}) =>
      search({ page, selectedFilters: { section: ['/top-100/'] } }),
    getRecommendations: async (args) => (await loadDetails(args))?.relatedItems ?? [],
    loadPlaybackGroups: async (args) =>
      args.url ? [] : ((await loadDetails(args))?.playbackGroups ?? []),
    resolveStream: ({ url }) =>
      isKodik(url) ? kodik(url) : isCdnVideoHub(url) ? cvh(url) : collaps.resolve(url),
  };
}
