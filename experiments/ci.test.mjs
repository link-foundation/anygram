import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  mkdirSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { parse } from 'yaml';
import { rerunUnacquired, classifyJobs } from '../scripts/rerun-unacquired.mjs';
import { failures } from '../scripts/pipeline-status.mjs';
import { classify, plan } from '../scripts/detect-code-changes.mjs';
import {
  parseFragment,
  formatFragment,
  manifest,
} from '../scripts/changesets.mjs';
import { verifyIdentity } from '../scripts/npm-identity.mjs';
import { isPackageVersionPublished } from '../scripts/npm-registry.mjs';
import { publish, verifyPublicInstall } from '../scripts/publish-to-npm.mjs';
import { HttpError } from '../scripts/github-api.mjs';
import { createRelease } from '../scripts/create-github-release.mjs';

const evidence = (file) =>
  JSON.parse(readFileSync(`dev/log/issues/5/pulls/6/${file}.json`, 'utf8'));
const jobs = evidence('jobs');
const run = evidence('original-run');
async function replay({
  batch = jobs,
  latest = run,
  candidates = latest ? [latest] : [],
  runCount = candidates.length,
  total = batch.length,
  event = run,
  annotations = true,
} = {}) {
  const writes = [];
  const request = (method, path) => {
    if (method === 'POST') {
      writes.push(path);
      return {};
    }
    if (path.includes('/workflows/')) {
      return { workflow_runs: candidates, total_count: runCount };
    }
    if (path.includes('/jobs?')) {
      return { jobs: batch, total_count: total };
    }
    if (path.includes('/annotations?')) {
      return annotations ? evidence(path.split('/').at(-2)) : [];
    }
    return { ...event, status: 'completed' };
  };
  const result = await rerunUnacquired({
    request,
    repository: 'link-foundation/anygram',
    run: event,
    log: () => {},
  });
  assert.deepEqual(
    writes,
    result.action === 'rerun'
      ? [
          `/repos/link-foundation/anygram/actions/runs/${event.id}/rerun-failed-jobs`,
        ]
      : []
  );
  return result;
}
test('replays only failed jobs for the two confirmed acquisition failures on main', async () => {
  const result = await replay();
  assert.equal(result.action, 'rerun');
  assert.deepEqual(result.unacquired.sort(), [
    'Test (deno on macos-15-intel)',
    'Test (node on macos-15-intel)',
  ]);
});
test('uses workflow run numbers for simultaneous runs in either API order', async () => {
  const candidates = evidence('simultaneous-runs');
  const [fast, event] = candidates;
  const batch = evidence('52610073079-jobs');
  assert.equal(fast.created_at, event.created_at);
  for (const order of [candidates, candidates.toReversed()]) {
    const result = await replay({ batch, event, candidates: order });
    assert.equal(result.action, 'rerun');
    assert.deepEqual(result.unacquired, ['Test (macos-15-intel)']);
    assert.equal(
      (
        await replay({
          batch,
          event: { ...fast, conclusion: 'failure' },
          candidates: order,
        })
      ).action,
      'skip'
    );
  }
  assert.equal(
    (await replay({ batch, event, candidates, runCount: 3 })).action,
    'skip'
  );
});
test('no replay on cancellation, mixed failure, incomplete evidence, supersession or attempt three', async () => {
  for (const options of [
    { annotations: false },
    { latest: null },
    { latest: { id: run.id + 1 } },
    { event: { ...run, run_attempt: 3 } },
    { event: { ...run, conclusion: 'cancelled' } },
    {
      batch: [
        ...jobs,
        { name: 'lint', conclusion: 'failure', runner_name: 'assigned' },
      ],
    },
  ]) {
    assert.equal((await replay(options)).action, 'skip');
  }
  await assert.rejects(replay({ total: jobs.length + 1 }), /Incomplete jobs/);
});
test('an aggregate annotation cannot excuse a checkout failure', () => {
  const gate = {
    name: 'Pipeline Status',
    conclusion: 'failure',
    annotations: [{ message: 'Failing jobs: test' }],
    steps: [
      {
        name: 'Fail the run when a required job was cancelled or failed',
        conclusion: 'failure',
      },
    ],
  };
  assert.deepEqual(classifyJobs([gate]).failed, []);
  gate.steps.push({ name: 'checkout', conclusion: 'failure' });
  assert.deepEqual(classifyJobs([gate]).failed, ['Pipeline Status']);
});
test('both matrices require all three runtimes on every OS', () => {
  const { jobs: workflow } = parse(
    readFileSync('.github/workflows/release.yml', 'utf8')
  );
  for (const id of ['test', 'web-framework-integration']) {
    const job = workflow[id];
    assert.equal(job.strategy['fail-fast'], false);
    assert.deepEqual(job.strategy.matrix.os, [
      'ubuntu-24.04',
      'macos-15-intel',
      'windows-2025',
    ]);
    const suites = job.steps.filter((step) => step.name?.endsWith(' suite'));
    assert.equal(suites.length, 3);
    assert.match(suites[0].run, /^(npm test|node --test)/);
    assert.match(suites[1].run, /^bun test/);
    assert.match(suites[2].run, /^deno test/);
    for (const step of suites) {
      assert.ok(!step['continue-on-error']);
    }
  }
});
test('the status gate covers every job and rejects unexpectedly skipped checks', () => {
  const workflow = parse(readFileSync('.github/workflows/release.yml', 'utf8'));
  const names = Object.keys(workflow.jobs).filter((name) => name !== 'status');
  assert.deepEqual(workflow.jobs.status.needs.toSorted(), names.toSorted());
  for (const job of Object.values(workflow.jobs)) {
    assert.ok(job['timeout-minutes'] > 0);
  }
  const needs = Object.fromEntries(
    names.map((name) => [name, { result: 'success' }])
  );
  needs.plan.outputs = {
    checks: 'true',
    scan: 'true',
    full: 'true',
    publish: 'true',
    manual: 'false',
  };
  needs['changeset-pr'].result = 'skipped';
  assert.deepEqual(failures(needs), []);
  for (const name of names.filter((key) => key !== 'changeset-pr')) {
    needs[name].result = 'skipped';
    assert.deepEqual(failures(needs), [name]);
    needs[name].result = 'success';
  }
  needs.plan.outputs.full = 'false';
  needs.test.result = 'skipped';
  assert.deepEqual(failures(needs), []);
  needs.test.result = 'cancelled';
  assert.deepEqual(failures(needs), ['test']);
});
test('validation includes types, Python, workflows and generator data and separates manual publishing', () => {
  for (const file of [
    'src/a.d.ts',
    'experiments/a.py',
    '.github/workflows/ci.yml',
    'docs/case-studies/issue-1/data/example.json',
  ]) {
    assert.ok(classify([file]).checks);
  }
  assert.equal(classify(['README.md', '.gitkeep']).checks, false);
  const env = {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/topic',
  };
  assert.equal(plan(env).publish, false);
  assert.throws(() => plan({ ...env, RELEASE_MODE: 'instant' }), /main/);
  assert.throws(() =>
    plan({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_SHA: 'missing-ref' })
  );
});
test('a release needs exactly one known package and meaningful notes', () => {
  for (const fragment of [
    "---\n'@link-foundation/anygram': patch\n'other': minor\n---\nnotes",
    "---\n'@link-foundation/anygram': patch\n---\n<!-- hidden -->",
    "---\n'other': major\n---\nnotes",
    'plain text',
  ]) {
    assert.throws(() => parseFragment(fragment));
  }
  assert.equal(
    parseFragment(formatFragment('major', 'one\n\n---\n\ntwo')).description,
    'one\n\n---\n\ntwo'
  );
});
function checkout(t) {
  const base = mkdtempSync(join(tmpdir(), 'anygram-ci-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = join(base, 'work');
  mkdirSync(cwd);
  const env = { ...process.env, HUSKY: '0' };
  const command = (file, ...args) =>
    execFileSync(file, args, {
      cwd,
      env,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim();
  const git = (...args) => command('git', ...args);
  const script = (file, ...args) =>
    command(process.execPath, resolve(`scripts/${file}.mjs`), ...args);
  git('init', '-b', 'main');
  git('config', 'user.name', 'Local fixture');
  git('config', 'user.email', 'test@example.invalid');
  mkdirSync(join(cwd, '.changeset'));
  symlinkSync(resolve('node_modules'), join(cwd, 'node_modules'), 'dir');
  writeFileSync(join(cwd, '.gitignore'), 'node_modules\n');
  for (const file of [
    'package.json',
    'package-lock.json',
    'CHANGELOG.md',
    '.changeset/config.json',
  ]) {
    copyFileSync(file, join(cwd, file));
  }
  writeFileSync(
    join(cwd, '.changeset/old.md'),
    formatFragment('minor', 'Previous notes')
  );
  git('add', '.');
  git('commit', '-m', 'base');
  env.GITHUB_BASE_SHA = git('rev-parse', 'HEAD');
  env.GITHUB_HEAD_SHA = 'HEAD';
  return { env, git, script, cwd, base };
}
test('PR validation reads committed content and catches edits to old fragments', (t) => {
  const { git, script, cwd } = checkout(t);
  const path = join(cwd, '.changeset/new.md');
  writeFileSync(path, 'invalid');
  git('add', '.');
  git('commit', '-m', 'new');
  writeFileSync(path, formatFragment('patch', 'only in worktree'));
  assert.throws(() => script('validate-changeset'), /Expected a single/);
  git('commit', '-am', 'valid');
  script('validate-changeset');
  git('rm', '.changeset/old.md');
  git('commit', '-m', 'delete');
  assert.throws(() => script('validate-changeset'), /Keep existing/);
});
test(
  'a local bare remote accepts one version commit, resumes it and refuses unrelated changes',
  { timeout: 30000 },
  (t) => {
    const { git, script, cwd, base, env } = checkout(t);
    git('init', '--bare', '-b', 'main', join(base, 'remote'));
    git('remote', 'add', 'origin', join(base, 'remote'));
    git('push', 'origin', 'HEAD');
    env.GITHUB_SHA = env.GITHUB_BASE_SHA;
    const bump = () => script('version-and-commit', '--mode', 'changeset');
    bump();
    const sha = git('rev-parse', 'HEAD');
    assert.notEqual(sha, env.GITHUB_SHA);
    const json = (file) => JSON.parse(readFileSync(join(cwd, file), 'utf8'));
    assert.equal(
      json('package.json').version,
      json('package-lock.json').packages[''].version
    );
    git('checkout', '--detach', env.GITHUB_SHA);
    bump();
    assert.equal(git('rev-parse', 'HEAD'), sha);
    git('commit', '--allow-empty', '-m', 'other');
    git('push', 'origin', 'HEAD:main');
    git('checkout', '--detach', env.GITHUB_SHA);
    assert.throws(bump, /main moved/);
  }
);
test('OIDC exchange requires two valid responses and discards the result', async () => {
  const env = {
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://example.invalid/token',
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'fixture',
  };
  const request = (url, options) => ({
    ok: true,
    json: () =>
      options.method === 'GET' ? { value: 'fixture' } : { token: 'fixture' },
  });
  assert.equal(
    await verifyIdentity('@link-foundation/anygram', env, request),
    undefined
  );
  await assert.rejects(
    verifyIdentity('@link-foundation/anygram', env, () => ({
      ok: true,
      json: () => ({}),
    })),
    /Invalid credential/
  );
});
test('npm errors cannot masquerade as absent or successful versions', async () => {
  const lookup = (response) =>
    isPackageVersionPublished('@link-foundation/anygram', '1.2.3', {
      fetchFn: () => response,
    });
  assert.equal(await lookup({ status: 404 }), false);
  await assert.rejects(lookup({ status: 403 }));
  await assert.rejects(
    lookup({ ok: true, json: () => ({ name: 'other', version: '1.2.3' }) })
  );
  const verified = (integrity) =>
    isPackageVersionPublished('@link-foundation/anygram', '1.2.3', {
      integrity: 'expected',
      fetchFn: () => ({
        ok: true,
        json: () => ({
          name: '@link-foundation/anygram',
          version: '1.2.3',
          dist: { integrity },
        }),
      }),
    });
  assert.equal(await verified('expected'), true);
  await assert.rejects(verified(), /integrity mismatch/);
  await assert.rejects(verified('other'), /integrity mismatch/);
  let writes = 0;
  const options = {
    exists: () => writes === 1,
    upload: () => {
      writes++;
      throw new Error('lost response');
    },
  };
  assert.equal(await publish(options), 'published');
  assert.equal(await publish(options), 'already published');
  assert.equal(writes, 1);
});

test('npm can take several minutes to process a single upload', async () => {
  // In run 52735366550 npm accepted 0.6.0 at 12:55:22 and listed it at 12:57:58.
  let elapsed = 0;
  let uploads = 0;
  const options = {
    exists: () => elapsed >= 156_000,
    upload: () => uploads++,
    wait: (ms) => {
      elapsed += ms;
      assert.ok(elapsed <= 300_000);
    },
  };
  assert.equal(await publish(options), 'published');
  assert.equal(await publish(options), 'already published');
  assert.equal(uploads, 1);
});

test('npm confirmation checks the last interval and fails closed', async () => {
  let elapsed = 0;
  let lastRead;
  let uploads = 0;
  await assert.rejects(
    publish({
      exists: () => {
        lastRead = elapsed;
        return false;
      },
      upload: () => uploads++,
      wait: (ms) => {
        elapsed += ms;
        assert.ok(elapsed <= 300_000);
      },
    }),
    /npm did not confirm/
  );
  assert.equal(lastRead, 300_000);
  assert.equal(uploads, 1);
});

test('publishing requires version-specific provenance and audits the public install', async () => {
  const name = '@link-foundation/anygram',
    version = '0.6.0',
    integrity = 'expected';
  const attestations = {
    url: 'https://registry.npmjs.org/-/npm/v1/attestations/@link-foundation%2fanygram@0.6.0',
    provenance: { predicateType: 'https://slsa.dev/provenance/v1' },
  };
  const lookup = (proof) =>
    isPackageVersionPublished(name, version, {
      integrity,
      requireProvenance: true,
      fetchFn: () => ({
        ok: true,
        json: () => ({
          name,
          version,
          dist: { integrity, attestations: proof },
        }),
      }),
    });
  await assert.rejects(lookup(), /provenance/);
  await assert.rejects(
    lookup({ ...attestations, url: `${attestations.url}0` }),
    /provenance/
  );
  assert.equal(await lookup(attestations), true);
  const calls = [];
  const mock = (_, args, { cwd }) => {
    calls.push(args[0]);
    if (args[0] === 'install') {
      assert.ok(args.includes('--ignore-scripts'));
      writeFileSync(
        join(cwd, 'package-lock.json'),
        JSON.stringify({
          packages: { [`node_modules/${name}`]: { version, integrity } },
        })
      );
    }
  };
  verifyPublicInstall({ name, version, integrity }, mock);
  assert.deepEqual(calls, ['install', 'audit']);
  assert.throws(
    () => verifyPublicInstall({ name, version, integrity: 'wrong' }, mock),
    /mismatch/
  );
});

test('release tags target the version commit and preserve Markdown', async () => {
  const api = (method, path, body) => {
    if (method === 'POST') {
      return body;
    }
    if (path.endsWith('/pulls')) {
      return [{ title: 'change', number: 6 }];
    }
    throw new HttpError(404, 'missing');
  };
  const log = `## ${
    manifest.version
  }\n\n### Patch Changes\n\n- abcdef1: keep this\n\n---\n\nand this\n\n## 0.0.1\n\nolder`;
  const release = await createRelease(api, 'tested', log);
  assert.equal(release.target_commitish, 'tested');
  assert.match(release.body, /and this/);
  assert.match(release.body, /#6/);
  assert.doesNotMatch(release.body, /older/);
  await assert.rejects(
    createRelease(() => ({ object: { sha: 'wrong' } }), 'tested', log),
    /another commit/
  );
});

test('package evidence is JSON even when the Husky prepare hook would print a notice', () => {
  const out = execFileSync(
    process.execPath,
    ['scripts/check-npm-tarball-size.mjs'],
    { env: { ...process.env, HUSKY: '0' }, encoding: 'utf8' }
  );
  assert.match(out, /compressed bytes/);
});
test('analysis needs matching interpreter evidence and cannot pass with a finding', async (t) => {
  const { checkCodeqlResults } =
    await import('../scripts/check-codeql-results.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'anygram-reports-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const check = () => checkCodeqlResults(dir, () => {});
  assert.throws(check);
  const report = {
    version: '2.1.0',
    runs: [{ tool: { driver: { name: 'CodeQL' } }, results: [] }],
  };
  const save = () =>
    writeFileSync(join(dir, 'analysis.sarif'), JSON.stringify(report));
  save();
  assert.throws(check);
  mkdirSync(join(dir, 'interpreter'));
  writeFileSync(join(dir, 'interpreter', 'analysis.log'), 'complete');
  assert.equal(check(), 1);
  report.runs[0].results.push({ ruleId: 'test' });
  save();
  assert.throws(check);
});

test('only one reviewed CodeQL result with an unchanged source file can pass', async (t) => {
  const { checkCodeqlResults } =
    await import('../scripts/check-codeql-results.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'anygram-reviewed-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'interpreter'));
  writeFileSync(join(dir, 'interpreter', 'analysis.log'), 'complete');
  const acceptedFile = join(dir, 'review.json');
  const entries = JSON.parse(
    readFileSync('.github/codeql/accepted-findings.json', 'utf8')
  );
  const findings = entries.map(
    ({ ruleId, path: uri, primaryLocationLineHash }) => ({
      ruleId,
      partialFingerprints: { primaryLocationLineHash },
      locations: [{ physicalLocation: { artifactLocation: { uri } } }],
    })
  );
  const check = (results, review = entries) => {
    writeFileSync(acceptedFile, JSON.stringify(review));
    const driver = {
      name: 'CodeQL',
      rules: entries.map(({ ruleId: id }) => ({ id })),
    };
    writeFileSync(
      join(dir, 'test.sarif'),
      JSON.stringify({
        version: '2.1.0',
        runs: [{ tool: { driver }, results }],
      })
    );
    return checkCodeqlResults(dir, () => {}, {
      acceptedFile,
      notice: () => {},
    });
  };
  assert.equal(check(findings), 1);
  const [first, ...rest] = findings;
  const [entry, ...others] = entries;
  assert.throws(() => check(rest));
  assert.throws(() => check([...findings, first]));
  assert.throws(() => check([{ ...first, partialFingerprints: {} }, ...rest]));
  assert.throws(() =>
    check(findings, [{ ...entry, sha256: '0'.repeat(64) }, ...others])
  );
  assert.throws(
    () => check(findings, [{ ...entry, path: 'src/../other.js' }, ...others]),
    /Malformed/
  );
});
