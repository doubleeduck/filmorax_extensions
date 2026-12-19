import test from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv } from 'node:crypto';
import { decodeVidy } from '../sources/flixbaba/src/vidy.mjs';
import { decryptUrls, wasmKeyCandidates } from '../sources/flixbaba/src/vsembed.mjs';
import { item } from '../sources/flixbaba/src/mapper.mjs';
import createSource from '../sources/flixbaba/src/index.mjs';
import { flixbabaFixture } from './support/flixbaba_fixture.mjs';

test('FlixBaba sends normalized explicit IMDb IDs only to supporting hosts', () => {
  const data = { id: 603, title: 'Fixture', imdb_id: 'tt1234567' };
  assert.equal(item(data, 'movie', true, true).imdbId, 'tt1234567');
  assert.equal(
    item({ ...data, external_ids: { imdb_id: ' tt7654321 ' } }, 'movie', true, true).imdbId,
    'tt7654321',
  );
  assert.equal(item(data, 'movie', true).imdbId, undefined);
  assert.equal(item({ ...data, imdb_id: '603' }, 'movie', true, true).imdbId, undefined);
});

const publicVector =
  '_ugkauLG68RJWI20rUQfzxtjBKZdEG5jbQuqABGwscTT4wuPOGA2jLj21zYcIJWdsP15GDwE6WZNPyfaUvqfoWMIDFrgtAsRanAk5GqYI1p9Aj0m5SmLl5hX8-jv_s7t88jO1-X7wgyGik58ObC5FjmZTxQdGc10fZ5UouZhMd9nnQhN3g';
test('FlixBaba Vidy decoder matches the existing public mvm1 test vector', () => {
  const decoded = JSON.parse(decodeVidy(publicVector, 'fixture-seed', 603));
  assert.equal(decoded.sources[0].url, 'https://cdn.test/master.m3u8');
  assert.equal(decoded.sources[0].quality, '1080');
  assert.throws(() => decodeVidy(publicVector, 'wrong-seed', 603));
  assert.throws(() => decodeVidy(publicVector, 'fixture-seed', 604));
});
test('FlixBaba reports retired Videasy URLs as unavailable without a network request', async () => {
  const source = createSource({});
  await assert.rejects(
    source.resolveStream({ url: 'flixbaba://stream?provider=videasy&tmdbId=603' }),
    (error) => error.code === 'source_unavailable',
  );
});
test('FlixBaba preserves the CDN access error when the provider denies playback', async () => {
  const denied = Object.assign(new Error('HTTP 403'), { code: 'access_denied' });
  const source = createSource({
    baseUrl: 'https://flixbaba.st',
    settings: { network: async () => ({}) },
    html: { extract: async () => '/config' },
    http: {
      request: async ({ url }) => {
        switch (new URL(url).pathname) {
          case '/embed/movie':
            return { body: 'embed' };
          case '/config':
            return { body: { src: '/landing' } };
          case '/landing':
            return { body: 'window.CFG = {playerUrl:"/player"}' };
          case '/player':
            return { body: 'window.CONFIG = {api:"/streams"}' };
          case '/streams':
            return { body: { data: { stream_urls: ['https://cdn.test/master.m3u8'] } } };
          case '/generate.php':
            throw denied;
          default:
            assert.fail('Unexpected provider request');
        }
      },
    },
  });
  await assert.rejects(
    source.resolveStream({ url: 'flixbaba://stream?provider=vsembed&tmdbId=603' }),
    (error) => error === denied,
  );
});
test('FlixBaba reads WASM data masks without executing WASM and decrypts the current ChaCha envelope', async () => {
  const fixture = flixbabaFixture(),
    wasm = Buffer.from(fixture.wasm, 'base64');
  assert.equal(wasmKeyCandidates(wasm).length, 3);
  const context = {
    crypto: {
      chacha20DecryptCandidates: async ({ keys, nonce, ciphertext }) =>
        keys.map((key) => {
          try {
            const cipher = createDecipheriv(
              'chacha20',
              Buffer.from(key, 'base64'),
              Buffer.concat([Buffer.alloc(4), Buffer.from(nonce, 'base64')]),
            );
            return new TextDecoder('utf-8', { fatal: true }).decode(
              Buffer.concat([cipher.update(Buffer.from(ciphertext, 'base64')), cipher.final()]),
            );
          } catch {
            return null;
          }
        }),
    },
  };
  assert.deepEqual(await decryptUrls(context, fixture.encrypted, wasm), [
    'https://oakhollowoutpost.space/master.m3u8',
  ]);
  assert.throws(() => wasmKeyCandidates(wasm.subarray(0, 15)));
});
test('FlixBaba preserves item/provider/episode IDs and every season for the available providers', () => {
  const result = item(
    {
      id: 603,
      name: 'Fixture',
      first_air_date: '2026-01-01',
      seasons: [
        { season_number: 0, episode_count: 1 },
        { season_number: 1, episode_count: 2 },
        { season_number: 2, episode_count: 3 },
      ],
    },
    'tv',
    true,
  );
  assert.equal(result.id, 'flixbaba-tv-603-fixture');
  assert.deepEqual(
    result.playbackGroups.map((g) => g.id),
    ['flixbaba-vidy', 'flixbaba-vsembed', 'flixbaba-framextv'],
  );
  for (const group of result.playbackGroups) {
    assert.equal(group.episodes.length, 5);
    const url = new URL(group.episodes.at(-1).url);
    assert.equal(url.searchParams.get('season'), '2');
    assert.equal(url.searchParams.get('episode'), '3');
  }
});
