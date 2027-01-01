// Use a separate process per SDK revision. No edits to the installed library,
// prototype changes, route fallback or replay of a failed upload.
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createAdapter, Anygram } from '../src/index.js';
import { namedUploads } from '../tests/fixtures/named-uploads.js';

const file = process.argv[2];
const { Telegram } = file
  ? await import(pathToFileURL(resolve(file)).href)
  : await import('telegraf');

await namedUploads((apiRoot, token) => {
  const telegram = new Telegram(token, { apiRoot });
  return new Anygram({
    durability: false,
    adapters: [createAdapter('telegraf', { telegram }, { timeout: 3000 })],
  });
});
console.log('Telegraf named upload, sticker and album verified');
