#!/usr/bin/env node
import { fragments } from './changesets.mjs';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { getPrChanges, getPrComparison } from './pr-comparison.mjs';

export function classify(paths) {
  const files = paths.filter(
    (path) => !/(^|\/)\.gitkeep$/.test(path) && !path.startsWith('dev/log/')
  );
  const documentation = (path) =>
    path.endsWith('.md') ||
    (path.startsWith('docs/') && !path.includes('/data/'));
  // The Python extractors, SDK fixtures and examples are checked in CI even
  // though changing those alone does not require publishing a new package.
  const checks = files.filter(
    (path) => !documentation(path) && !/^\.changeset\/[^/]+\.md$/.test(path)
  );
  return {
    'any-code-changed': checks.some(
      (path) => !/^(examples|experiments|data)\//.test(path)
    ),
    checks: checks.length > 0,
    'docs-changed': files.some(documentation),
    'workflow-changed': files.some((path) => path.startsWith('.github/')),
    'js-changed': files.some((path) => path.endsWith('.js')),
    'mjs-changed': files.some((path) => path.endsWith('.mjs')),
    'package-changed': files.some((path) =>
      /^(package(-lock)?\.json|deno\.lock)$/.test(path)
    ),
  };
}

export function plan(env) {
  // Validate the whole tree on every push and manual run, including after
  // a red push. Never narrow a release to the last commit's diff.
  if (env.GITHUB_EVENT_NAME !== 'pull_request') {
    const dispatch = env.GITHUB_EVENT_NAME === 'workflow_dispatch';
    const manual = dispatch && env.RELEASE_MODE === 'changeset-pr';
    const instant = dispatch && env.RELEASE_MODE === 'instant';
    if ((manual || instant) && env.GITHUB_REF !== 'refs/heads/main') {
      throw new Error('Release only from main');
    }
    const publish =
      instant ||
      (env.GITHUB_EVENT_NAME === 'push' &&
        env.GITHUB_REF === 'refs/heads/main' &&
        fragments().length > 0);
    return {
      checks: true,
      full: env.GITHUB_EVENT_NAME !== 'schedule',
      scan: true,
      publish,
      manual,
    };
  }
  const changes = getPrChanges(getPrComparison(env));
  const flags = classify(
    changes.flatMap(({ path, oldPath }) => (oldPath ? [oldPath, path] : [path]))
  );
  return {
    ...flags,
    scan: flags.checks && env.PR_ACTION === 'ready_for_review',
    full: flags.checks && env.PR_ACTION === 'ready_for_review',
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  for (const [name, value] of Object.entries(plan(process.env))) {
    const line = `${name}=${value}`;
    console.log(line);
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`);
    }
  }
}
