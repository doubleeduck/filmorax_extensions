import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { generateKeyPairSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { pack } from '../tools/pack.mjs';
import { verifyPackage } from '../tools/package_format.mjs';
import { readRepositoryConfig } from '../tools/repository_config.mjs';
test('every authored source package is self-contained, reproducible and signed', async () => {
  const { privateKey } = generateKeyPairSync('ed25519'),
    key = privateKey.export({ type: 'pkcs8', format: 'pem' }),
    sources = new Set();
  for (const name of await readdir(new URL('../sources/', import.meta.url))) {
    const project = fileURLToPath(new URL(`../sources/${name}/`, import.meta.url));
    const a = await pack({ project, key, keyId: 'test.publisher' }),
      b = await pack({ project, key, keyId: 'test.publisher' });
    assert.deepEqual(a.archive, b.archive);
    const manifest = verifyPackage(a.archive, Buffer.from(a.publicRecord.publicKey, 'base64'));
    for (const source of manifest.sources) {
      assert.equal(sources.has(source.id), false);
      sources.add(source.id);
      assert.ok(source.description && !source.description.startsWith('source.description.'));
      const asset = `assets/i18n/${source.id}.json`;
      const labels = JSON.parse(await readFile(`${project}/${asset}`, 'utf8'));
      assert.ok(manifest.files[asset].size <= 128 * 1024);
      assert.ok(labels.description.ru.trim());
      for (const setting of source.networkSettings ?? []) {
        for (const field of [setting, ...(setting.options ?? [])]) {
          for (const key of [field.label, field.description]) {
            if (key?.startsWith('source.')) assert.ok(labels[key]?.en && labels[key]?.ru, key);
          }
        }
      }
      assert.match(source.presentation?.icon ?? '', /^assets\/[A-Za-z0-9_.-]+\.png$/u);
      assert.ok(manifest.files[source.presentation.icon]?.size <= 256 * 1024);
      for (const field of ['origins', 'imageOrigins', 'streamOrigins', 'authOrigins']) {
        const origins = source.network[field] ?? [];
        assert.equal(new Set(origins).size, origins.length, `${source.id}: duplicate ${field}`);
      }
    }
    assert.equal(Object.keys(manifest.files).filter((name) => name.endsWith('.mjs')).length, 1);
  }
  const config = await readRepositoryConfig(fileURLToPath(new URL('..', import.meta.url)));
  assert.equal(sources.size, config?.sourceIds.length ?? 16);
  if (config) assert.deepEqual([...sources].sort(), [...config.sourceIds].sort());
});
