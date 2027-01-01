// Rebuild the independent TL registry from Telegram's own desktop schema.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const directory = 'Telegram/SourceFiles/mtproto/scheme';
const snapshot = process.argv.includes('--snapshot');
const commit = snapshot
  ? '2955f0e9e3a079d3a89d0793d8c99cfd9746e921'
  : execFileSync(
      'gh',
      ['api', 'repos/telegramdesktop/tdesktop/commits/dev', '--jq', '.sha'],
      { encoding: 'utf8' }
    ).trim();
const registry = {
  layer: 0,
  source: `https://github.com/telegramdesktop/tdesktop/tree/${commit}/${directory}`,
  constructors: [],
  methods: [],
};
for (const fileName of ['api', 'mtproto']) {
  const source = process.env.TL_DIRECTORY
    ? readFileSync(`${process.env.TL_DIRECTORY}/${fileName}.tl`, 'utf8')
    : Buffer.from(
        JSON.parse(
          execFileSync(
            'gh',
            [
              'api',
              `repos/telegramdesktop/tdesktop/contents/${directory}/${fileName}.tl?ref=${commit}`,
            ],
            { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }
          )
        ).content,
        'base64'
      ).toString();
  let section = 'constructors';
  for (const line of source.split('\n')) {
    if (line.includes('// LAYER ')) {
      registry.layer = Number(line.match(/LAYER (\d+)/)[1]);
    }
    if (line.includes('---functions---')) {
      section = 'methods';
    }
    if (line.includes('---types---')) {
      section = 'constructors';
    }
    const match = /^([\w.]+)#([a-f0-9]+)\s*(.*?)\s*=\s*([\w<> .]+);/.exec(line);
    if (!match) {
      continue;
    }
    const [, name, hex, fields, type] = match;
    const params = [...fields.matchAll(/([\w]+):([\w.!?#<>]+)/g)]
      .filter((field) => field[2] !== 'Type')
      .map((field) => ({
        name: field[1],
        type:
          fileName === 'mtproto' &&
          [
            'pq',
            'p',
            'q',
            'encrypted_answer',
            'encrypted_data',
            'dh_prime',
            'g_a',
            'g_b',
          ].includes(field[1])
            ? 'bytes'
            : field[2],
      }));
    registry[section].push({
      id: String(parseInt(hex, 16)),
      [section === 'methods' ? 'method' : 'predicate']: name,
      params,
      type,
    });
  }
}
mkdirSync('src/schema', { recursive: true });
writeFileSync(
  snapshot ? 'src/schema/layer239.json' : 'src/schema/telegram.json',
  `${JSON.stringify(registry)}\n`
);
console.log(
  `Layer ${registry.layer}: ${registry.constructors.length} constructors, ${registry.methods.length} methods; ${commit}`
);
