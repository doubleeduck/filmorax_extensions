import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
const mirror = 'http://mirror.example.org:8080/prefix';

for (const name of await readdir(new URL('../sources/', import.meta.url))) {
  const definition = JSON.parse(
    await readFile(new URL(`../sources/${name}/manifest.json`, import.meta.url), 'utf8'),
  ).sources[0];
  const { default: createSource } = await import(`../sources/${name}/src/index.mjs`);
  test(`${name} uses a configured HTTP mirror without losing its route prefix`, async () => {
    const requests = [];
    const source = createSource({
      sourceId: definition.id,
      baseUrl: definition.baseUrl,
      parameters: definition.parameters,
      settings: { network: async () => ({ baseUrl: mirror, options: {} }) },
      auth: {
        getSession: async () => ({ accessToken: '' }),
        status: async () => ({ authorized: false }),
      },
      http: {
        request: async (input) => {
          requests.push(input);
          return { body: input.responseType === 'json' ? {} : '', url: input.url };
        },
      },
      html: {
        extract: async (_, query) => (query.all ? [] : {}),
        text: async (values) => values.map(() => ''),
        extractMany: async (values) => values.map(() => ({})),
      },
    });
    const result = await source.getPopular({ page: 1 });
    assert.deepEqual(result.items, []);
    assert.ok(requests.length > 0);
    const first = requests[0],
      url = new URL(first.url);

    if (name === 'cinejoy') {
      // The configured site mirror owns title and watch pages only.
      assert.equal(url.origin, definition.parameters.apiOrigin);
      assert.ok(url.pathname.startsWith('/3/'));
    } else {
      assert.equal(url.origin, new URL(mirror).origin);
      assert.ok(url.pathname.startsWith('/prefix/'), url.href);
    }

    const grant = definition.network;
    assert.equal(grant.allowUserBaseUrl, true);
    if (definition.capabilities.includes('auth'))
      assert.ok(grant.userBaseUrlUses.includes('httpAndAuth'));
  });
}

for (const name of ['kinogo', 'hdrezka', 'twodhive', 'anitokyo']) {
  test(`${name} resolves catalogue images against the final redirected page`, async () => {
    const definition = JSON.parse(
      await readFile(new URL(`../sources/${name}/manifest.json`, import.meta.url), 'utf8'),
    ).sources[0];
    const { default: createSource } = await import(`../sources/${name}/src/index.mjs`);
    const finalUrl = 'http://redirected.example.org/catalog/page/2';
    const row = {
      href: '/anime/fixture.html',
      url: name === 'hdrezka' ? '/filmy/123-fixture.html' : '/123-fixture.html',
      title: 'Fixture',
      image: { src: 'poster.jpg' },
      poster: { src: 'poster.jpg' },
      facts: [],
      html: '',
    };
    const source = createSource({
      sourceId: definition.id,
      baseUrl: definition.baseUrl,
      parameters: definition.parameters,
      settings: { network: async () => ({ baseUrl: mirror, options: {} }) },
      http: { request: async () => ({ body: '<html>Fixture</html>', url: finalUrl }) },
      html: {
        extract: async () => ({
          cards: [
            name === 'twodhive'
              ? { href: '/anime?anime=1', title: 'Fixture', image: 'poster.jpg' }
              : row,
          ],
          all: [row],
          links: [],
          next: [],
        }),
        text: async (values) => values.map(() => ''),
      },
    });
    const result = await source.getPopular({ page: 1 });
    assert.equal(result.items.length, 1);
    assert.equal(
      result.items[0].posterUrl,
      'http://redirected.example.org/catalog/page/poster.jpg',
    );
    if (result.items[0].webUrl)
      assert.equal(new URL(result.items[0].webUrl).origin, new URL(finalUrl).origin);
  });
}

test('Anitokyo switches a failed HLS server to a mirror published by the player', async () => {
  const { default: createSource } = await import('../engines/anitokyo.mjs');
  const wrapper = 'https://anitokyo.tv/video.php?id=42';
  const embed = 'https://hencdn.top/video/42';
  const playlist = 'https://node.storage-hencdn.com/fixture/index.m3u8?token=fixture';
  const alternate = 'https://other.storage-hencdn.com/fixture/index.m3u8?token=fixture';
  const playerHtml = `videojs({
    ServerSwitcherButton: {domains:{backup:"other.storage-hencdn.com", outside:"unrelated.example"}},
    subtitles: [{"src":"https://node.storage-hencdn.com/fixture/ru.ass","format":"ass"}],
    fonts: []
  })`;
  const calls = [];
  const source = createSource({
    sourceId: 'anitokyo_nsfw',
    baseUrl: 'https://anitokyo.tv',
    parameters: { isNsfw: 'true' },
    settings: { network: async () => ({}) },
    http: {
      request: async (request) => {
        calls.push(request);
        if (request.url === playlist) throw Object.assign(Error('Timeout'), { code: 'timeout' });
        if (request.url === alternate) return { url: request.url, body: '#EXTM3U\n' };
        assert.ok([wrapper, embed].includes(request.url));
        return { url: request.url, body: request.url === wrapper ? 'wrapper' : playerHtml };
      },
    },
    html: {
      extract: async (body) =>
        body === 'wrapper'
          ? embed
          : [{ src: '' }, { src: playlist, quality: '720', mime: 'application/x-mpegURL' }],
    },
  });
  const url = new URL('anitokyo://player');
  url.searchParams.set('url', wrapper);
  const { variants, subtitleTracks } = await source.resolveStream({ url: url.href });
  assert.equal(calls[1].headers.Referer, 'https://anitokyo.tv/');
  assert.equal(variants.length, 1);
  assert.equal(variants[0].url, alternate);
  assert.equal(variants[0].headers.Referer, 'https://hencdn.top/');
  assert.equal(variants[0].mimeType, 'application/vnd.apple.mpegurl');
  assert.equal(variants[0].refreshBeforePlay, true);
  assert.equal(subtitleTracks[0].url, 'https://other.storage-hencdn.com/fixture/ru.ass');
  assert.equal(calls.length, 4);
});

test('the shared site engine retains episode parsing after a redirected details response', async () => {
  const { default: createSource } = await import('../engines/anitokyo.mjs');
  const page = 'http://redirected.example.org/anime/fixture.html';
  const source = createSource({
    sourceId: 'anitokyo',
    baseUrl: 'https://site.example.org',
    parameters: { isNsfw: 'false' },
    settings: { network: async () => ({ baseUrl: mirror }) },
    http: {
      request: async () => ({
        url: page,
        body:
          'RalodePlayer.init(' +
          JSON.stringify({
            voice: {
              name: 'Voice',
              items: {
                one: {
                  id: 1,
                  aname: 'Episode 1',
                  scode: '<iframe src="/video.php?id=1"></iframe>',
                },
              },
            },
          }) +
          ');',
      }),
    },
    html: {
      extract: async () => ({
        title: 'Fixture',
        poster: { src: 'poster.jpg' },
        facts: [],
        related: [],
      }),
      extractMany: async (rows) => rows.map(() => '/video.php?id=1'),
    },
  });
  const details = await source.loadDetails({ itemId: 'anitokyo-anime%2Ffixture' });
  assert.equal(details.playbackGroups.length, 1);
  const episode = new URL(details.playbackGroups[0].episodes[0].url);
  assert.equal(new URL(episode.searchParams.get('url')).origin, new URL(page).origin);
});
