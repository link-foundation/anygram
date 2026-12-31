// Count distinct operations with an executable fixture. Neither binding
// dispatch nor a successful fixture implies live or full semantic parity.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Parser } from 'links-notation';

const read = (path) => readFile(path, 'utf8');
async function rows(path) {
  const parser = new Parser();
  return (await read(path))
    .trim()
    .split(/\r?\n/)
    .map((line) => {
      const [row] = parser.parse(line.trim());
      return row.values.map((v) => v.id);
    });
}

function addRoute(state, syntax, features, test) {
  assert.ok(!state.syntax.has(syntax), syntax);
  state.syntax.add(syntax);
  for (const name of features) {
    assert.ok(state.methods.has(name), name);
    state.covered.add(name);
  }
  if (syntax !== 'callBotApi') {
    for (const name of ['getMe', 'sendMessage']) {
      assert.ok(state.covered.has(name));
      state.checked.add(name);
    }
  }
  state.lines.push(
    [
      'route',
      state.language,
      state.repository,
      state.backend,
      state.version,
      syntax,
      state.backend === 'native' ? 'native' : 'delegated',
      'simulated',
      features === state.methods ? 'named-suite' : features.join(' '),
      syntax === 'callBotApi'
        ? 'flood'
        : syntax === 'named'
          ? 'checked-named'
          : 'checked-pair',
      test,
    ].join(' ')
  );
}

async function named(state, test, dispatch = test) {
  const evidence = await read(test);
  const suite = dispatch === test ? evidence : await read(dispatch);
  assert.ok(suite.includes('bot-methods.lino'), dispatch);
  if (dispatch !== test) {
    assert.ok(evidence.includes(`"${state.repository.split('/')[0]}"`), test);
  }
  for (const fixture of [
    'bot-wire.json',
    'send.json',
    'edit.json',
    'outgoing.json',
    'lookup.json',
    'mutations.json',
  ]) {
    assert.ok(evidence.includes(fixture), test);
  }
  addRoute(state, 'named', state.methods, dispatch);
  for (const name of state.receipts) {
    state.checked.add(name);
  }
}

async function record(state, route, packages, dependencies) {
  const [kind, language, repository, backend, file] = route;
  assert.equal(state.language, language, repository);
  if (kind === 'named') {
    assert.equal(repository, 'native');
    assert.equal(backend, 'native');
    return named(state, file);
  }
  if (kind === 'loopback') {
    state.version = dependencies[backend];
    assert.ok(
      state.version && (await read(file)).includes(`'${backend}'`),
      backend
    );
    addRoute(state, 'callBotApi', ['getMe'], file);
    const suite = route[5];
    assert.ok(suite && (await read(suite)).includes(`'${backend}'`), backend);
    return named(state, suite);
  }
  assert.equal(kind, 'sdk');
  const adapter = packages.get(backend);
  assert.ok(adapter && packages.delete(backend), backend);
  const [, lang, , version, style, test] = adapter;
  assert.equal(lang, language);
  state.version = version;
  assert.ok((await read(test)).includes('bot-wire.json'), test);
  addRoute(state, style, ['getMe', 'sendMessage'], test);
  if (file !== 'missing') {
    await named(state, file, route[5]);
  }
}

export async function botCoverage(methods, mutations) {
  const [header, ...routes] = await rows('contracts/bot-routes.lino');
  assert.deepEqual(header, ['routes', '1', 'bot-api', '10.5', 'bot']);
  const [, ...candidates] = await rows(
    'docs/case-studies/issue-17/candidates.lino'
  );
  const packages = new Map(
    (await rows('contracts/sdk.lino'))
      .filter(([k]) => k === 'adapter')
      .map((row) => [row[2], row])
  );
  const { devDependencies } = JSON.parse(await read('package.json'));
  const pending = new Map(
    routes.map((row) => [[row[1], row[2]].join(' '), row])
  );
  assert.equal(pending.size, routes.length);
  const bindings = await rows('contracts/bot-methods.lino');
  const edits = bindings
    .filter(([, kind]) => kind === '6')
    .map(([name]) => name);
  const cases = JSON.parse(await read('contracts/edit.json'));
  assert.deepEqual(
    new Set(
      cases.filter((row) => row[3] === 'uncertain').map(([name]) => name)
    ),
    new Set(edits)
  );
  const outgoing = (await rows('contracts/bot-methods.lino'))
    .filter(([name, category]) => category === '7' && name !== 'sendMessage')
    .map(([name]) => name);
  outgoing.push(
    'sendMediaGroup',
    'editMessageChecklist',
    'copyMessage',
    'copyMessages',
    'forwardMessages'
  );
  const receipts = JSON.parse(await read('contracts/outgoing.json'));
  assert.deepEqual(
    new Set(
      receipts.filter((row) => row[3] === 'uncertain').map(([name]) => name)
    ),
    new Set(outgoing)
  );
  const lookups = [
    'getChat',
    'getChatMember',
    'getBusinessConnection',
    'getFile',
  ];
  const answers = JSON.parse(await read('contracts/lookup.json'));
  for (const status of ['ok', 'uncertain']) {
    assert.deepEqual(
      new Set(answers.filter((row) => row[3] === status).map(([name]) => name)),
      new Set(lookups)
    );
  }
  const scenarios = [
    'getMe',
    'sendMessage',
    ...edits,
    ...outgoing,
    ...lookups,
    ...mutations,
  ];
  const nonAcknowledgments = bindings
    .slice(1)
    .filter(([, kind]) => kind !== '1')
    .map(([name]) => name);
  assert.deepEqual(scenarios.sort(), nonAcknowledgments.sort());
  const results = JSON.parse(await read('contracts/mutations.json'));
  for (const status of ['ok', 'uncertain']) {
    assert.deepEqual(
      new Set(results.filter((row) => row[3] === status).map((row) => row[0])),
      new Set(mutations)
    );
  }
  const lines = [
    'matrix 1 bot-api 10.5 bot',
    `named-suite: operations contracts/bot-methods.lino ${methods.size}`,
    'checked-pair: validation getMe sendMessage contracts/bot-wire.json',
    `checked-named: validation checked-pair ${edits.join(' ')} contracts/edit.json ${outgoing.join(' ')} contracts/outgoing.json ${lookups.join(' ')} contracts/lookup.json ${mutations.join(' ')} contracts/mutations.json`,
    'columns language repository evidence distinct inventory gap checked unchecked live applicability',
  ];
  const union = new Set();
  const checked = new Set();
  const native = routes
    .filter(([kind]) => kind === 'named')
    .map(([, lang]) => ['native', lang, 'native']);
  for (const [, language, repository] of [...native, ...candidates]) {
    const key = `${language} ${repository}`;
    const route = pending.get(key);
    if (!route) {
      lines.push(
        `coverage ${key} unassessed 0 ${methods.size} ${methods.size} 0 ${methods.size} 0 unknown`
      );
      continue;
    }
    pending.delete(key);
    const state = {
      language,
      repository,
      checked: new Set(),
      backend: route[3],
      version: 'checkout',
      methods,
      receipts: [...edits, ...outgoing, ...lookups, ...mutations],
      lines,
      syntax: new Set(),
      covered: new Set(),
    };
    await record(state, route, packages, devDependencies);
    for (const name of state.checked) {
      checked.add(name);
    }
    for (const name of state.covered) {
      union.add(name);
    }
    lines.push(
      `coverage ${key} simulated ${state.covered.size} ${methods.size} ${methods.size - state.covered.size} ${state.checked.size} ${methods.size - state.checked.size} 0 partial`
    );
  }
  assert.equal(pending.size, 0);
  assert.equal(packages.size, 0);
  lines.push(
    `union simulated ${union.size} ${methods.size} ${methods.size - union.size} ${checked.size} ${methods.size - checked.size} 0 partial`
  );
  return `${lines.join('\n')}\n`;
}
