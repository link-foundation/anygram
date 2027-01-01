import { webOperations } from '../src/web-request.js';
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
  'route-cases': { route: 459 },
  'route-requests': { request: 459 },
  'route-handlers': { handler: 459 },
  discovery: { query: 11, candidate: 4995 },
  registries: { query: 37, candidate: 3205 },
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
  assert.equal(new Parser().parse(source).length, 19);
  const [header, ...records] = source
    .trim()
    .split('\n')
    .map((line) => line.trim().split(' '));
  const corpus = JSON.parse(await read(header.at(-1)));
  assert.equal(corpus.length, 8);
  assert.deepEqual(
    records.filter(([k]) => k === 'scenario').map(([, name]) => name),
    [
      'match',
      'flood',
      'mismatch',
      'getMe',
      'wrongText',
      'humanAccount',
      'zeroIdentity',
      'oversizedIdentity',
    ]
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
    ['aiogram', 'python-telegram-bot', 'pyTelegramBotAPI']
  );
  assert.deepEqual(
    adapters.filter(([, lang]) => lang === 'go').map(([, , sdk]) => sdk),
    [
      'github.com/go-telegram/bot',
      'github.com/PaulSonOfLars/gotgbot/v2',
      'github.com/mr-linch/go-tg',
      'github.com/mymmrac/telego',
      'github.com/go-telegram-bot-api/telegram-bot-api/v5',
    ]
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
        webOperations.includes(name) ? 'fixture' : 'unknown'
      );
    }
  }
  assert.equal(seen.size, 26);
  for (const operation of webOperations) {
    assert.ok(seen.has(operation), operation);
  }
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

const topics = [
  'telegram-bot-api',
  'telegram-client',
  'mtproto',
  'tdlib',
  'telegram-inline-bot',
  'telegram-webhook',
  'telegram-media',
  'telegram-calls',
  'telegram-mini-apps',
];

function verifyRanges(groups, end) {
  for (const topic of topics) {
    for (const language of [
      'Go',
      'Python',
      'TypeScript',
      'JavaScript',
      'Rust',
    ]) {
      const key = `topic:${topic} language:${language} fork:true`;
      const rows = groups.get(key);
      assert.ok(rows?.length, key);
      let day = Date.parse('2008-01-01');
      const distinct = new Set();
      for (const { from, to, ids } of rows.filter((row) => row.ids)) {
        assert.equal(Date.parse(from), day, key);
        assert.ok(Date.parse(to) >= day);
        day = Date.parse(to) + 86400000;
        for (const id of ids) {
          assert.ok(!distinct.has(id), id);
          distinct.add(id);
        }
      }
      assert.equal(day, Date.parse(end) + 86400000, key);
      for (const { from, to, total } of rows.filter((row) => !row.ids)) {
        const children = rows.filter(
          (row) => row.ids && row.from >= from && row.to <= to
        );
        assert.equal(children[0].from, from);
        assert.equal(children.at(-1).to, to);
        assert.equal(
          children.reduce((n, row) => n + row.total, 0),
          total,
          key
        );
      }
    }
  }
  assert.equal(groups.size, topics.length * 5);
}

function topicGroups(entries) {
  const groups = new Map();
  const references = new Set();
  const gaps = new Set([
    'topic:telegram-bot-api language:Go fork:true created:2026-11-06..2026-11-06',
  ]);
  for (const [header, ...matches] of entries) {
    const [kind, source, query, ...fields] = header.values.map((v) => v.id);
    assert.equal(source, 'github');
    const [key, dates] = query.split(' created:');
    const [from, to] = dates.split('..');
    const rows = groups.get(key) ?? [];
    groups.set(key, rows);
    if (kind === 'partition') {
      assert.ok(Number(fields[1]) <= Number(fields[0]));
      assert.equal(matches.length, 0);
      rows.push({ from, to, total: Number(fields[0]) });
      continue;
    }
    assert.equal(kind, 'query');
    assert.deepEqual(
      fields,
      gaps.delete(query)
        ? ['incomplete', '1', '0']
        : ['review', String(matches.length), String(matches.length)],
      query
    );
    const ids = matches.map((m) => {
      const [mark, id] = m.values.map((v) => v.id);
      assert.equal(mark, 'match');
      references.add(id);
      return id;
    });
    rows.push({ from, to, ids, total: Number(fields[1]) });
  }
  assert.equal(gaps.size, 0);
  return { groups, references };
}

it('covers the entire PyPI index survey and every dated GitHub topic partition', async () => {
  const parser = new Parser();
  const blocks = (await read(`${root}/topics.lino`))
    .trim()
    .split(/\r?\n(?=\S)/)
    .map((block) =>
      block.split(/\r?\n/).map((line) => parser.parse(line.trim())[0])
    );
  const [[version], [index, ...projects], ...entries] = blocks;
  const [kind, schema, end] = version.values.map((v) => v.id);
  assert.deepEqual([kind, schema], ['topics', '1']);
  const [label, source, pattern, state, total, count] = index.values.map(
    (v) => v.id
  );
  assert.deepEqual(
    [label, source, state, total, count],
    ['index', 'pypi', 'review', '983825', '1036']
  );
  const names = new Set();
  const terms = new RegExp(pattern);
  for (const project of projects) {
    const [type, name] = project.values.map((v) => v.id);
    assert.equal(type, 'project');
    assert.match(name, terms);
    assert.match(name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    names.add(name);
  }
  assert.equal(names.size, Number(count));
  assert.equal(projects.length, names.size);
  const { groups, references } = topicGroups(
    entries.filter(([head]) => !head.id)
  );
  verifyRanges(groups, end);
  assert.equal(references.size, 3097);
  const repositories = new Set();
  for (const [head, ...rest] of entries.filter(([row]) => row.id)) {
    assert.equal(rest.length, 0);
    assert.match(head.id, /^repo-\d+$/);
    assert.ok(references.delete(head.id), head.id);
    const [type, url, license, origin, status] = head.values.map((v) => v.id);
    assert.equal(type, 'repository');
    assert.match(url, /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/);
    assert.ok(license);
    assert.ok(['fork', 'source'].includes(origin));
    assert.ok(['archived', 'review'].includes(status));
    assert.ok(!repositories.has(url.toLowerCase()), url);
    repositories.add(url.toLowerCase());
  }
  assert.equal(references.size, 0);
});

it('retains every registry search, its status and all returned package versions', async () => {
  const blocks = (await read(`${root}/registries.lino`))
    .trim()
    .split(/\r?\nquery /);
  assert.match(blocks.shift(), /^discovery 1 \d{4}-\d\d-\d\d$/);
  const expected = new Set(['crates telegram', 'codeberg telegram']);
  for (const term of topics) {
    expected.add(`crates ${term}`);
    expected.add(`npm keywords:${term}`);
    expected.add(`go ${term}`);
    if (term !== 'mtproto') {
      expected.add(`gitlab ${term}`);
    }
  }
  const parser = new Parser();
  for (const block of blocks) {
    const [header, ...rows] = block.split(/\r?\n/);
    const [registry, term, state, count] = parser
      .parse(header)[0]
      .values.map((v) => v.id);
    assert.ok(expected.delete(`${registry} ${term}`), header);
    assert.equal(rows.length, Number(count), header);
    assert.equal(new Set(rows).size, rows.length);
    if (registry === 'go') {
      assert.equal(
        state,
        rows.length ? 'end-of-public-window' : 'missing-results'
      );
    } else {
      assert.equal(state, registry === 'codeberg' ? 'http-429' : 'review');
    }
    if (registry === 'crates' && term === 'telegram') {
      assert.equal(rows.length, 1854);
    }
    for (const row of rows) {
      const [type, name, version] = parser
        .parse(row.trim())[0]
        .values.map((v) => v.id);
      assert.equal(type, 'candidate');
      assert.ok(name && version);
      if (['npm', 'crates'].includes(registry)) {
        assert.notEqual(version, 'unknown');
      }
    }
  }
  assert.equal(expected.size, 0);
});

it('reconciles Go package results without conflating packages with modules', async () => {
  const blocks = (await read(`${root}/go-packages.lino`))
    .trim()
    .split(/\r?\nquery /);
  assert.match(
    blocks.shift(),
    /^packages 1 \d{4}-\d\d-\d\d "https:\/\/pkg\.go\.dev\/v1\/search"$/
  );
  const expected = [
    'telegram',
    ...topics,
    ...topics.filter((t) => t.includes('-')).map((t) => t.replaceAll('-', ' ')),
  ];
  const packages = new Set();
  const modules = new Set();
  const parser = new Parser();
  const fields = (line) => parser.parse(line.trim())[0].values.map((v) => v.id);
  const counts = [];
  for (const block of blocks) {
    const [header, ...rows] = block.split(/\r?\n/);
    const [term, status, total, pages, count] = fields(header);
    assert.equal(term, expected.shift());
    assert.equal(status, total === '1000' ? 'possible-window' : 'review');
    assert.match(pages, /^[1-9]\d*$/);
    assert.equal(count, total);
    assert.equal(rows.length, Number(count));
    counts.push(rows.length);
    let previous = '';
    for (const row of rows) {
      const [type, path, module, version] = fields(row);
      assert.equal(type, 'package');
      assert.ok(path > previous, row);
      assert.ok(path === module || path.startsWith(`${module}/`), row);
      assert.match(version, /^v\d+\./);
      packages.add(`${path}@${version}`);
      modules.add(`${module}@${version}`);
      previous = path;
    }
  }
  assert.equal(expected.length, 0);
  assert.deepEqual(
    counts,
    [1000, 44, 0, 802, 655, 0, 0, 0, 0, 0, 1000, 251, 248, 145, 60, 49, 22]
  );
  assert.equal(packages.size, 3410);
  assert.equal(modules.size, 2085);
});

it('counts each bot method once and keeps unassessed competitors visible', async () => {
  const rows = (await read(`${root}/bot-coverage.lino`)).trim().split(/\r?\n/);
  const coverage = sourceRows(rows.join('\n'), 'coverage');
  const candidates = sourceRows(
    await read(`${root}/candidates.lino`),
    'repository'
  ).map((line) => line.split(' ').slice(1, 3).join(' '));
  const sources = new Set(candidates);
  const native = new Set(['javascript', 'go', 'rust', 'python']);
  const counts = new Map();
  for (const entry of coverage) {
    const [
      ,
      language,
      repo,
      evidence,
      calls,
      inventory,
      gap,
      checked,
      unchecked,
      live,
      applicability,
    ] = entry.split(' ');
    assert.ok(
      repo === 'native'
        ? native.delete(language)
        : sources.delete(`${language} ${repo}`),
      entry
    );
    assert.equal(inventory, '194');
    assert.equal(Number(calls) + Number(gap), 194);
    assert.equal(Number(checked) + Number(unchecked), 194);
    assert.equal(live, '0');
    assert.equal(
      applicability,
      evidence === 'unassessed' ? 'unknown' : 'partial'
    );
    const key = [evidence, calls, checked].join(' ');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  assert.equal(sources.size + native.size, 0);
  assert.deepEqual(Object.fromEntries(counts), {
    'simulated 194 87': 17,
    'unassessed 0 0': 66,
  });
  assert.equal(rows.at(-1), 'union simulated 194 194 0 87 107 0 partial');
});
