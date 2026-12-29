import { pathToFileURL } from 'node:url';

export function failures(needs) {
  const flags = needs.plan.outputs;
  const required = {
    plan: true,
    quality: true,
    codeql: flags.scan === 'true',
    fast: flags.checks === 'true',
    test: flags.full === 'true',
    'web-framework-integration': flags.full === 'true',
    'terminal-integration': flags.full === 'true',
    preflight: flags.publish === 'true',
    release: flags.publish === 'true',
    'changeset-pr': flags.manual === 'true',
  };
  return Object.keys(required).filter((job) => {
    const result = needs[job]?.result;
    return result !== 'success' && (required[job] || result !== 'skipped');
  });
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const failed = failures(JSON.parse(process.env.NEEDS));
  if (failed.length) {
    console.error(`::error::Failing jobs: ${failed.join(', ')}`);
    process.exitCode = 1;
  }
}
