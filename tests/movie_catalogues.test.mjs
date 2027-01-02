import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import createBingeBang from '../sources/bingebang/src/index.mjs';
import createCineJoy from '../sources/cinejoy/src/index.mjs';
import createTMDB from '../sources/tmdb/src/index.mjs';
import createToday from '../sources/hdtodayz/src/index.mjs';

function fixture(sourceId, handler) {
  return {
    sourceId,
    baseUrl: 'https://catalog.example',
    parameters: {
      apiOrigin: 'https://api.themoviedb.org',
      imageOrigin: 'https://image.tmdb.org',
      defaultApiKey: 'fixture',
      region: 'US',
      language: 'en-US',
    },
    settings: { network: async () => ({}) },
    html: { extract: async () => ({ cards: [] }) },
    http: {
      request: async (input) => ({
        url: input.url,
        body: await handler(new URL(input.url), input),
      }),
    },
  };
}
const movie = {
  id: 55,
  title: 'Interstellar',
  media_type: 'movie',
  poster_path: '/poster.jpg',
  url: '/movie/watch/interstellar-2014-17bmdo',
  play_url: '/movie/play/interstellar-2014-17bmdo',
  credits: { cast: [{ id: 1633, name: 'Matthew McConaughey' }] },
};

test('shared identifiers are opt-in and distinguish TV from movies', async () => {
  for (const enabled of [false, true]) {
    const context = {
      ...fixture('tmdb', () => movie),
      settings: { network: async () => ({ options: { 'tmdb.image_mirror_mode': 'official' } }) },
      auth: { getSession: async () => ({}) },
      supportsCatalogKey: enabled,
    };
    const detail = await createTMDB(context).loadDetails({ itemId: 'tmdb-movie-55' });
    assert.equal(detail.catalogKey, enabled ? 'tmdb:movie:55' : undefined);
    const cine = await createCineJoy({ ...context, sourceId: 'cinejoy' }).loadDetails({
      itemId: 'cinejoy-movie-55',
    });
    assert.equal(cine.catalogKey, detail.catalogKey);
    const show = await createBingeBang({
      ...fixture('bingebang', () => ({
        ...movie,
        tmdb_id: 902,
        name: 'Series',
        media_type: 'tv',
        url: '/tv/watch/series',
        play_url: '/tv/play/series',
        seasons: [],
      })),
      supportsCatalogKey: enabled,
    }).loadDetails({ itemId: 'bingebang-tv-55/series' });
    assert.equal(show.catalogKey, enabled ? 'tmdb:tv:902' : undefined);
  }
});

test('BingeBang uses the same origin for login, metadata and playback and keeps site IDs local', async () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../sources/bingebang/manifest.json', import.meta.url), 'utf8'),
  );
  const [{ baseUrl, network, web }] = manifest.sources;
  assert.equal(baseUrl, 'https://bingebang.sc');
  assert.equal(web.loginUrl, baseUrl);
  assert.ok(web.cookieOrigins.includes(baseUrl));
  for (const key of [
    'origins',
    'authOrigins',
    'streamOrigins',
    'browserMediaOrigins',
    'playerPageOrigins',
  ]) {
    assert.ok(network[key].includes(baseUrl), key);
  }
  const source = createBingeBang({
    ...fixture('bingebang', (url) => {
      assert.equal(url.origin, baseUrl);
      if (url.pathname === '/api/movie/55') return movie;
      assert.equal(url.pathname, movie.play_url);
      return '<script src="/player.js"></script>';
    }),
    baseUrl,
    supportsCatalogKey: true,
  });
  const detail = await source.loadDetails({
    itemId: 'bingebang-movie-55/interstellar-2014-17bmdo',
  });
  assert.equal(detail.catalogKey, undefined);
  const stream = await source.resolveStream(detail.playbackGroups[0].episodes[0]);
  assert.equal(stream.playerPage.url, baseUrl + movie.play_url);
});

test('BingeBang uses site IDs, filtered discovery, search header and cast credits', async () => {
  const source = createBingeBang(
    fixture('bingebang', (url, input) => {
      switch (url.pathname) {
        case '/api/discover/movie':
          assert.equal(url.searchParams.get('sort'), 'vote_average.desc');
          assert.equal(url.searchParams.get('genres'), '28');
          return { total_pages: 2, results: [movie] };
        case '/api/movie/55':
          return movie;
        case '/movie/play/interstellar-2014-17bmdo':
          return '<iframe src="https://other.invalid"></iframe>';
        case '/api/person/1633':
          return { combined_credits: { cast: [movie, movie], crew: [] } };
        case '/movies':
          return '<meta name="bb-st" content="fixture">';
        case '/api/search/movie':
          assert.equal(input.headers['X-BB-Search'], 'fixture');
          assert.equal(url.searchParams.get('query'), 'Interstellar');
          return { results: [movie] };
        default:
          throw Error(url.href);
      }
    }),
  );
  const result = await source.search({ selectedFilters: { genre: ['28'], sort: ['rating'] } });
  assert.equal(result.hasMore, true);
  const detail = await source.loadDetails({ itemId: result.items[0].id });
  const [group] = detail.playbackGroups;
  assert.equal(group.episodes.length, 1);
  await assert.rejects(source.resolveStream(group.episodes[0]), { code: 'source_unavailable' });
  assert.equal(detail.cast[0].catalogFilters.actor[0], '1633');
  const byActor = await source.search({ selectedFilters: detail.cast[0].catalogFilters });
  assert.deepEqual(byActor.items, result.items);
  assert.deepEqual((await source.search({ searchTerm: 'Interstellar' })).items, result.items);
});

test('BingeBang defers dynamic players and resolves the selected episode only', async () => {
  const pages = [];
  const source = createBingeBang(
    fixture('bingebang', (url) => {
      if (url.pathname === '/api/tv/55')
        return {
          ...movie,
          name: 'Series',
          media_type: 'tv',
          url: '/tv/watch/series',
          play_url: '/tv/play/series',
          seasons: [{ season_number: 2, available_episodes: 3 }],
        };
      pages.push(url.pathname);
      if (url.pathname.endsWith('/2')) throw Object.assign(Error(), { code: 'challenge_required' });
      return '<script src="/player.js"></script>';
    }),
  );
  const detail = await source.loadDetails({ itemId: 'bingebang-tv-55/series' });
  assert.deepEqual(pages, []);
  const episodes = detail.playbackGroups[0].episodes;
  for (const i of [1, 2]) {
    const stream = await source.resolveStream(episodes[i]);
    assert.equal(stream.playerPage.url, 'https://catalog.example/tv/play/series/2/' + (i + 1));
  }
  assert.deepEqual(pages, ['/tv/play/series/2/2', '/tv/play/series/2/3']);
});

test('BingeBang can read published home and title data if JSON fails', async () => {
  const source = createBingeBang(
    fixture('bingebang', (url) => {
      if (url.pathname.startsWith('/api/'))
        throw Object.assign(Error(), { code: 'challenge_required' });
      const home = url.pathname === '/';
      return (
        '<script type="application/json" data-' +
        (home ? 'hero' : 'detail') +
        '-payload>' +
        JSON.stringify(home ? [movie] : movie) +
        '</script>'
      );
    }),
  );
  const result = await source.getPopular({});
  assert.equal((await source.loadDetails({ itemId: result.items[0].id })).title, movie.title);
});

test('CineJoy keeps credentials on the API and links actors, studios and site recommendations', async () => {
  const source = createCineJoy(
    fixture('cinejoy', (url) => {
      if (url.hostname === 'catalog.example') {
        assert.equal(url.search, '');
        return '<main></main>';
      }
      assert.equal(url.searchParams.get('api_key'), 'fixture');
      switch (url.pathname) {
        case '/3/trending/movie/day':
          return { results: [movie] };
        case '/3/movie/55':
          return {
            ...movie,
            production_companies: [{ id: 3, name: 'Studio' }],
            recommendations: { results: [{ ...movie, id: 6 }] },
          };
        case '/3/discover/movie':
          assert.equal(url.searchParams.get('with_companies'), '3');
          return { results: [movie] };
        case '/3/person/1633/combined_credits':
          return { cast: [movie] };
        default:
          throw Error(url.href);
      }
    }),
  );
  const page = await source.search({});
  const detail = await source.loadDetails({ itemId: page.items[0].id });
  assert.equal(detail.relatedItems[0].id, 'cinejoy-movie-6');
  assert.equal(detail.metadata.find((v) => v.kind === 'studio').filterValue, '3');
  for (const selectedFilters of [{ studio: ['3'] }, detail.cast[0].catalogFilters]) {
    const result = await source.search({ selectedFilters });
    assert.equal(result.items[0].id, detail.id);
  }
});

test('HDTodayz checks five providers and resolves only native streams for the selected episode', async () => {
  const seen = new Set();
  const schema = (value) =>
    '<script type="application/ld+json">' + JSON.stringify([value]) + '</script>';
  const show = { name: 'Fixture', url: '/tv/fixture', image: { url: '/poster.jpg' } };
  const source = createToday(
    fixture('hdtodayz', (url) => {
      if (url.pathname === '/tv')
        return schema({ '@type': 'ItemList', itemListElement: [show] }) + '<a href="/tv?page=2">';
      if (url.pathname === '/tv/fixture')
        return schema({
          ...show,
          '@type': 'TVSeries',
          containsSeason: [
            { seasonNumber: 0, numberOfEpisodes: 3 },
            { seasonNumber: 1, numberOfEpisodes: 2 },
          ],
          potentialAction: [{ target: { urlTemplate: '/watch/tv/456/fixture' } }],
        });
      seen.add(url.hostname);
      if (url.pathname.endsWith('.m3u8')) return '#EXTM3U\n#EXTINF:2,\nsegment.ts';
      if (url.hostname === 'vidlink.pro')
        return '<video><source src="' + url.pathname + '.m3u8"></video>';
      if (url.hostname === 'vidsrc.sh')
        return '<video src="https://unrelated.invalid/video.mp4"></video>';
      return '<iframe></iframe>';
    }),
  );
  const page = await source.search({ selectedFilters: { section: ['tv'] } });
  assert.equal(page.hasMore, true);
  const detail = await source.loadDetails({ itemId: page.items[0].id });
  assert.equal(seen.size, 5);
  assert.equal(detail.playbackGroups.length, 1);
  const group = detail.playbackGroups[0];
  assert.equal(group.episodes.length, 2);
  const stream = await source.resolveStream({ url: group.episodes[1].url });
  assert.equal(stream.variants[0].url, 'https://vidlink.pro/tv/456/1/2.m3u8');
});

test('CineJoy website mirrors handle watch pages without receiving API credentials', async () => {
  const ctx = fixture('cinejoy', (url) => {
    if (url.hostname === 'api.themoviedb.org') return movie;
    assert.equal(url.href, 'https://mirror.example/prefix/watch/movie/55');
    return '<video src="/movie.mp4"></video>';
  });
  ctx.settings.network = async () => ({ baseUrl: 'https://mirror.example/prefix' });
  const source = createCineJoy(ctx);
  const item = await source.loadDetails({ itemId: 'cinejoy-movie-55' });
  assert.ok(item.webUrl.startsWith('https://mirror.example/prefix/movie/55-'));
  assert.equal(item.playbackGroups.length, 1);
});

test('CineJoy shares one watch request and preserves the selected server and episode', async () => {
  let watches = 0;
  const ctx = fixture('cinejoy', (url) => {
    if (url.hostname === 'api.themoviedb.org')
      return { id: 456, name: 'Fixture', seasons: [{ season_number: 2, episode_count: 3 }] };
    watches++;
    return '<script src="/player.js"></script>';
  });
  ctx.baseUrl = 'https://cinejoy.pk';
  const source = createCineJoy(ctx);
  const item = await source.loadDetails({ itemId: 'cinejoy-tv-456' });
  assert.equal(watches, 1);
  assert.deepEqual(
    item.playbackGroups.map((v) => v.title),
    ['Light', 'Nebula', 'Solara'],
  );
  const selected = await source.resolveStream({ url: item.playbackGroups[1].episodes[2].url });
  assert.equal(selected.playerPage.url, 'https://cinejoy.pk/watch/tv/456/2/3');
  assert.equal(selected.playerPage.server, 'Nebula');
  assert.equal(selected.playerPage.host, 'nebula.bright67.online');
});

test('HDTodayz delegates only the supported dynamic server to native HLS discovery', async () => {
  const source = createToday(fixture('hdtodayz', () => '<script src="/dynamic.js"></script>'));
  const stream = await source.resolveStream({ url: 'hdtodayz://play/vidcore/456/1/2' });
  assert.deepEqual(stream.playerPage, { url: 'https://vidcore.to/tv/456/1/2' });
  await assert.rejects(source.resolveStream({ url: 'hdtodayz://play/vidlink/456/1/2' }), {
    code: 'source_unavailable',
  });
});
