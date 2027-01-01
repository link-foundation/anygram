import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Bot } from '../../src/index.js';
import { uploadServer, multipartFields } from './bot-upload-server.js';

const token = '12345:abcdefghijklmnopqrstuvwxyz_123456';

export async function namedUploads(create, backend) {
  const rows = JSON.parse(await readFile('contracts/upload.json', 'utf8'));
  assert.equal(rows.length, 3);
  const data = new Uint8Array([0, 255, 13, 10]);
  const server = await uploadServer({
    maxRequests: rows.length,
    result: (request) =>
      rows.find(([name]) =>
        request.url.split('?')[0].endsWith(`/${name}`)
      )?.[4],
  });
  try {
    const api = await create(server.root, token);
    const bot = new Bot(token, { api, durability: false });
    for (const [name, fields, key, filename, response] of rows) {
      const file = { data, filename };
      const params = globalThis.structuredClone(fields);
      if (params.media) {
        params.media[0].media = file;
      } else {
        params[key] = file;
      }
      assert.deepEqual(await bot.api.methods[name](params), response, name);
      const request = server.requests.at(-1);
      const [path, query] = request.url.split('?');
      assert.equal(path.split('/').at(-1), name);
      const form = multipartFields(request);
      if (query !== undefined) {
        assert.equal(backend, 'gramio');
        for (const [field, value] of new globalThis.URLSearchParams(query)) {
          assert.ok(!form.has(field));
          form.set(field, value);
        }
      }
      const ref = fields.media
        ? JSON.parse(form.get('media'))[0].media
        : form.get(key);
      if (typeof ref === 'string') {
        assert.match(ref, /^attach:\/\//);
      }
      const part = typeof ref === 'string' ? form.get(ref.slice(9)) : ref;
      assert.deepEqual(part, { name: filename, bytes: data }, name);
      if (fields.media) {
        const media = JSON.parse(form.get('media'));
        media[0].media = 'attach://file0';
        assert.deepEqual(media, fields.media);
      }
      for (const [field, value] of Object.entries(fields)) {
        if (field !== 'media') {
          assert.equal(form.get(field), String(value), field);
        }
      }
    }
    assert.equal(server.requests.length, rows.length);
  } finally {
    await server.close();
  }
}
