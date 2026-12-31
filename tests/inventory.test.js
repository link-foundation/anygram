import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { Parser } from 'links-notation';
import { classify } from '../src/receipts.js';
import { TelegramError } from '../src/errors.js';

const root = 'docs/case-studies/issue-17';
const read = (path) => readFile(path, 'utf8');
const sourceRows = (source, kind) =>
  source
    .trim()
    .split(/\r?\n/)
    .filter((line) => line.startsWith(`${kind} `));

it('preserves exact repository names in CRLF inventories', () => {
  const input = 'candidate go owner/sdk\r\napplication owner/bot\r\n';
  assert.deepEqual(sourceRows(input, 'candidate'), ['candidate go owner/sdk']);
});

const counts = {
  'bot-api': { method: 194, model: 426, field: 2989 },
  tdlib: { method: 1147, type: 2402 },
  mtproto: { method: 936, constructor: 1872 },
  routes: { module: 79, site: 3219 },
  discovery: { query: 11, candidate: 4995 },
  candidates: { repository: 79 },
  defects: {
    source: 79,
    reactions: 78,
    comments: 78,
    created: 78,
    release: 78,
  },
  applications: { application: 6, module: 732 },
  architecture: { principle: 86, component: 18 },
};
it('retains the reviewed protocol, design, candidate and application denominators', async () => {
  const parser = new Parser();
  const sources = await read(`${root}/sources.lino`);
  for (const [file, required] of Object.entries(counts)) {
    const lines = (await read(`${root}/${file}.lino`)).trimEnd().split(/\r?\n/);
    for (const line of lines) {
      assert.ok(parser.parse(line.trim()).length, `${file} ${line}`);
    }
    for (const [kind, count] of Object.entries(required)) {
      const rows = lines.filter((l) => l.trimStart().startsWith(`${kind} `));
      assert.equal(rows.length, count, `${file} ${kind}`);
      if (
        [
          'method',
          'model',
          'constructor',
          'repository',
          'application',
        ].includes(kind)
      ) {
        assert.equal(
          new Set(rows.map((l) => l.split(' ')[kind === 'repository' ? 2 : 1]))
            .size,
          count,
          kind
        );
      }
    }
    if (file === 'architecture') {
      for (const f of new Set(
        lines
          .join(' ')
          .match(/(?:src|tests|scripts|experiments|examples)\/[\w./-]+/g)
      )) {
        await access(f);
      }
    }
    if (file === 'candidates' || file === 'applications') {
      const kind = file === 'candidates' ? 'candidate' : 'application';
      for (const row of sourceRows(sources, kind)) {
        assert.ok(
          lines.some((l) =>
            l.startsWith(`${row.replace(/^candidate/, 'repository')} `)
          ),
          row
        );
      }
    }
  }
});
it('classifies reads and ambiguous writes for every tracked error', async () => {
  const rows = (await read('contracts/errors.lino'))
    .trim()
    .split('\n')
    .slice(1);
  assert.equal(rows.length, 17);
  for (const row of rows) {
    const [kind, id, readReason, writeReason] = row.trim().split(' ');
    const err = new TelegramError(
      'test',
      kind === 'type' ? { type: id } : { code: Number(id) }
    );
    assert.equal(classify(err), readReason, id);
    assert.equal(classify(err, true), writeReason, id);
  }
});

it('keeps the SDK comparison pinned to the tested packages and Bot API wire corpus', async () => {
  const source = await read('contracts/sdk.lino');
  assert.equal(new Parser().parse(source).length, 11);
  const [header, ...records] = source
    .trim()
    .split('\n')
    .map((line) => line.trim().split(' '));
  const corpus = JSON.parse(await read(header.at(-1)));
  assert.equal(corpus.length, 5);
  assert.deepEqual(
    records.filter(([k]) => k === 'scenario').map(([, name]) => name),
    ['match', 'flood', 'mismatch', 'getMe', 'wrongText']
  );
  const manifests = {
    python: 'python/pyproject.toml',
    go: 'go/go.mod',
    rust: 'rust/Cargo.toml',
  };
  const adapters = records.filter(([k]) => k === 'adapter');
  assert.deepEqual(
    [...new Set(adapters.map(([, lang]) => lang))],
    Object.keys(manifests)
  );
  assert.deepEqual(
    adapters.filter(([, lang]) => lang === 'python').map(([, , sdk]) => sdk),
    ['aiogram', 'python-telegram-bot']
  );
  for (const [, lang, sdk, version, , test] of adapters) {
    assert.ok(
      (await read(manifests[lang]))
        .split('\n')
        .some((line) => line.includes(sdk) && line.includes(version))
    );
    assert.match(await read(test), /bot-wire\.json/);
  }
});

it('ties each Web A and K comparison to real method names and explicit evidence levels', async () => {
  const rows = (await read(`${root}/web/surface.lino`)).trim().split(/\r?\n/);
  const methods = [];
  for (const id of ['bot-api', 'mtproto', 'tdlib']) {
    const lines = (await read(`${root}/${id}.lino`)).split(/\r?\n/);
    methods.push(
      new Set(
        lines.filter((l) => l.startsWith('method ')).map((l) => l.split(' ')[1])
      )
    );
  }
  const seen = new Set();
  for (const row of rows.filter((l) => l.startsWith('action '))) {
    const fields = row.split(' ');
    assert.equal(fields.length, 11, row);
    const [, name] = fields;
    assert.ok(!seen.has(name));
    seen.add(name);
    for (const [index, method] of fields.slice(3, 6).entries()) {
      assert.ok(method === 'unknown' || methods[index].has(method), row);
    }
    for (const evidence of fields.slice(6, 8)) {
      assert.equal(
        evidence,
        ['send', 'edit', 'inspect'].includes(name) ? 'fixture' : 'unknown'
      );
    }
  }
  assert.equal(seen.size, 23);
});

it('checks the actual migration source bytes against both application revisions', async () => {
  const { createHash } = await import('node:crypto');
  const rows = (await read(`${root}/applications.lino`)).split(/\r?\n/);
  const archived = 'docs/case-studies/issue-1/data';
  for (const [project, folder, files] of [
    [
      'follow',
      'follow-source/',
      ['telegram-follow.mjs', 'telegram-join-group.mjs', 'telegram.lib.mjs'],
    ],
    [
      'telegram-terminal-bot',
      'terminal-source/',
      ['src/text-bot.js', 'src/visual-bot.js', 'src/virtual-terminal.js'],
    ],
    ['telegram-community-posts', 'community-posts-', ['index.js']],
  ]) {
    const index = rows.findIndex((row) =>
      row.startsWith(`application konard/${project} `)
    );
    assert.ok(index >= 0);
    const end = rows.findIndex(
      (line, i) => i > index && line.startsWith('application ')
    );
    const modules = rows.slice(index + 1, end < 0 ? undefined : end);
    for (const path of files) {
      const bytes = await readFile(`${archived}/${folder}${path}`);
      const oid = createHash('sha1')
        .update(`blob ${bytes.length}\0`)
        .update(bytes)
        .digest('hex');
      assert.ok(modules.includes(`  module "${path}" ${oid} ${oid}`), path);
    }
  }
});

it('keeps each ranked defect query and release attached to a canonical candidate', async () => {
  const candidates = sourceRows(
    await read(`${root}/candidates.lino`),
    'repository'
  ).map((line) => line.split('"')[1].slice('https://github.com/'.length));
  const groups = (await read(`${root}/defects.lino`))
    .trim()
    .split(/\r?\nsource /)
    .slice(1);
  const reports = new Set();
  assert.equal(groups.length, candidates.length);
  for (const [i, group] of groups.entries()) {
    const [header, ...rows] = group.split(/\r?\n/);
    const [repo, state] = header.split(' ');
    assert.equal(repo, candidates[i]);
    if (state === 'unavailable') {
      assert.equal(rows.length, 0);
      assert.equal(repo, 'enetx/tg');
      continue;
    }
    assert.ok(['indexed', 'disabled'].includes(state));
    assert.deepEqual(
      rows.map((line) => line.trim().split(' ')[0]),
      ['reactions', 'comments', 'created', 'release']
    );
    const [release] = rows.splice(3);
    const base = `"https://github.com/${repo}/`;
    assert.ok(
      release === '  release unknown' ||
        release.startsWith(`  release ${base}releases/`)
    );
    for (const line of rows) {
      const [, count, url, ...metadata] = line.trim().split(' ');
      assert.equal(count, rows[0].trim().split(' ')[1]);
      if (count === '0') {
        assert.equal(url, 'unknown');
      } else {
        assert.ok(Number(count) > 0 && url.startsWith(`${base}issues/`));
        assert.equal(metadata.at(-1), 'unverified');
        reports.add(url);
      }
    }
  }
  assert.equal(reports.size, 134);
});
