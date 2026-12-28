import test from 'node:test';
import assert from 'node:assert/strict';
import createSource from '../sources/hdrezka/src/index.mjs';
import { catalogPath, menuRows, sortForm } from '../sources/hdrezka/src/filters.mjs';
import {
  decodePlaylist,
  playlistVariants,
  cinemarMedia,
  createPlayer,
} from '../sources/hdrezka/src/player.mjs';

test('HDRezka retries the same route on the new default when the old mirror returns a challenge', async () => {
  const calls = [];
  const source = createSource({
    baseUrl: 'https://hdrezka.film',
    settings: { network: async () => ({ baseUrl: 'https://hdrezka.inc' }) },
    http: {
      request: async ({ url }) => {
        calls.push(new URL(url));
        return { url, body: calls.length === 1 ? '<title>Just a moment...</title>' : '<main />' };
      },
    },
    html: { extract: async () => ({ cards: [], next: [] }) },
  });
  await source.search({ searchTerm: 'fixture' });
  assert.deepEqual(
    calls.map((url) => url.origin),
    ['https://hdrezka.inc', 'https://hdrezka.film'],
  );
  assert.equal(calls[0].pathname + calls[0].search, calls[1].pathname + calls[1].search);
});
test('HDRezka keeps details and explains an explicit regional playback restriction', async () => {
  const source = createSource({
    baseUrl: 'https://hdrezka.film',
    settings: { network: async () => ({}) },
    http: { request: async ({ url }) => ({ url, body: '<div class="player-empty"></div>' }) },
    html: {
      extract: async () => ({
        title: 'Fixture',
        playbackNotice: 'К сожалению данное видео недоступно в вашей стране.',
      }),
    },
  });
  const detail = await source.loadDetails({ itemId: 'hdrezka-filmy%2F123-fixture' });
  assert.equal(detail.title, 'Fixture');
  assert.deepEqual(detail.playbackGroups, []);
  assert.match(detail.metadata.find((row) => row.kind === 'status').value, /недоступно/);
});
test('HDRezka finds the supported player after an unrelated iframe and resolves a relative scheme', async () => {
  const embed = 'https://cinemar.cc/embed/42';
  const source = createSource({
    baseUrl: 'https://hdrezka.film',
    settings: { network: async () => ({}) },
    http: {
      request: async ({ url }) => ({
        url,
        body:
          url === embed
            ? JSON.stringify({
                file: Buffer.from(
                  JSON.stringify([{ id: 'one', file: 'https://host.cinemap.cc/one.m3u8' }]),
                ).toString('base64'),
              })
            : '<main />',
      }),
    },
    html: {
      extract: async () => ({
        title: 'Fixture',
        iframes: [{ src: 'https://example.org/ad' }, { lazy: '//cinemar.cc/embed/42' }],
      }),
    },
  });
  const detail = await source.loadDetails({ itemId: 'hdrezka-filmy%2F123-fixture' });
  assert.equal(detail.playbackGroups.length, 1);
  assert.equal(new URL(detail.playbackGroups[0].episodes[0].url).searchParams.get('url'), embed);
});
test('HDRezka preserves real genre exceptions, legacy filters and POST sorting', () => {
  const menu = menuRows([{ url: '/serialy/serial-muzyka/', name: 'Music' }]);
  assert.equal(
    catalogPath({ section: ['serialy'], genre: ['muzyka'] }, 2, menu),
    '/serialy/serial-muzyka/page/2/',
  );
  assert.equal(
    catalogPath({ section: ['serialy'], genre: ['filmy/komedija'] }, 2, []),
    '/serialy/serialy-komedija/page/2/',
  );
  assert.deepEqual(sortForm({ sort: ['popular'] }), { sortix: 'popular' });
});
test('HDRezka decodes obfuscation, preserves MP4/HLS variants and exact Cinemar episode', () => {
  const raw =
    '[720p]https://host.cinemap.cc/720/master.m3u8 or https://host.cinemap.cc/720/video.mp4,[480p]https://host.cinemap.cc/480/video.mp4';
  assert.equal(decodePlaylist('#hAA' + Buffer.from(raw).toString('base64')), raw);
  assert.equal(playlistVariants(raw).length, 3);
  const payload = [
    {
      id: 'season',
      folder: [
        {
          id: 'one',
          title: 'Voice',
          title2: '1 сезон 1 серия',
          file: '//host.cinemap.cc/one/master.m3u8',
        },
        {
          id: 'two',
          title: 'Voice',
          title2: '1 сезон 2 серия',
          file: '//host.cinemap.cc/two/master.m3u8',
        },
      ],
    },
  ];
  const media = cinemarMedia(
    'Cinemar({"file":"#237RhNca8W' +
      Buffer.from(JSON.stringify(payload)).toString('base64') +
      '"})',
    new URL('https://cinemar.cc/embed/1'),
  );
  assert.deepEqual(
    media.map((v) => [v.id, v.season, v.episode]),
    [
      ['one', '1', '1'],
      ['two', '1', '2'],
    ],
  );
});

test('current Cinemar data envelopes select exact media and load via its official API', async () => {
  const entries = [
    { id: 'one', title: 'Dub', title2: '1 серия', data: 'opaque-one', file: '#ba404' },
    { id: 'two', title: 'Dub', title2: '2 серия', data: 'opaque-two', file: '#ba404' },
  ];
  const b64 = Buffer.from(JSON.stringify(entries)).toString('base64');
  const shuffled = b64.slice(-2) + 'xx' + b64.slice(0, -2) + 'yy2';
  const html = `Cinemar(${JSON.stringify({ file: '#237' + shuffled })})`;
  const calls = [];
  const player = createPlayer({
    http: {
      request: async (input) => {
        calls.push(input);
        return {
          body: input.method === 'POST' ? { file: 'https://host.cinemap.cc/two/hls.m3u8' } : html,
        };
      },
    },
  });
  const lazy = 'hdrezka://embed?url=' + encodeURIComponent('https://cinemar.cc/embed/42');
  const groups = await player.groups({ url: lazy });
  assert.equal(groups[0].episodes.length, 2);
  const result = await player.resolve({ url: groups[0].episodes[1].url });
  assert.equal(result.variants[0].url, 'https://host.cinemap.cc/two/hls.m3u8');
  const apiCall = calls.find((call) => call.method === 'POST');
  assert.equal(apiCall.body, JSON.stringify('opaque-two'));
  assert.equal(apiCall.headers.Referer, 'https://cinemar.cc/embed/42');
  await assert.rejects(
    player.resolve({ url: lazy + '&media_id=missing' }),
    (e) => e.code === 'source_unavailable',
  );
});

test('Cinemar discovers real HLS qualities and retains native fallback on discovery timeout', async () => {
  const embed = 'https://cinemar.cc/embed/42';
  const media = 'https://host.cinemap.cc/master.m3u8';
  const html = JSON.stringify({
    file: Buffer.from(JSON.stringify([{ id: 'movie', title: 'Dub', file: media }])).toString(
      'base64',
    ),
  });
  for (const outcome of ['success', 'timeout', 'cancelled']) {
    const player = createPlayer({
      http: {
        request: async (input) => {
          if (input.url === embed) return { body: html };
          assert.equal(input.url, media);
          assert.equal(input.headers.Referer, embed);
          assert.equal(input.timeoutMs, 4000);
          if (outcome !== 'success') throw Object.assign(Error(outcome), { code: outcome });
          return {
            body: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720\n720/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=400000,RESOLUTION=854x480\n480/index.m3u8',
          };
        },
      },
    });
    const result = player.resolve({ url: 'hdrezka://embed?url=' + encodeURIComponent(embed) });
    if (outcome === 'cancelled') {
      await assert.rejects(result, (error) => error.code === 'cancelled');
    } else {
      assert.deepEqual(
        (await result).variants.map((v) => v.quality),
        outcome === 'success' ? ['auto', '720', '480'] : ['auto'],
      );
    }
  }
});

test('HDRezka retries the empty official title page and retains the working episode origin', async () => {
  const calls = [];
  const source = createSource({
    baseUrl: 'https://hdrezka.film',
    settings: { network: async () => ({}) },
    http: {
      request: async ({ url }) => {
        calls.push(url);
        return {
          url,
          body: url.includes('.film/')
            ? '<div class="player-empty"></div>'
            : "initCDNSeriesEvents ('116426', '23')",
        };
      },
    },
    html: {
      extract: async (html) => ({
        title: 'Fixture',
        episodes: html.includes('initCDN')
          ? [{ episode: '2', season: '1', title: 'Episode 2' }]
          : [],
      }),
    },
  });
  const detail = await source.loadDetails({
    itemId: 'hdrezka-serialy%2F116426-serial-garri-potter-i-filosofskiy-kamen',
  });
  assert.equal(calls[1], calls[0].replace('.film/', '.inc/'));
  const uri = new URL(detail.playbackGroups[0].episodes[0].url);
  assert.equal(uri.searchParams.get('base'), 'https://hdrezka.inc');
  assert.equal(uri.searchParams.get('referer'), calls[1]);
  assert.equal(uri.searchParams.get('action'), 'get_stream');
  assert.equal(uri.searchParams.get('translator_id'), '23');
  assert.equal(uri.searchParams.get('episode'), '2');
});
