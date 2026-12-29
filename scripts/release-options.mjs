import { parseArgs } from 'node:util';
export const { values } = parseArgs({
  options: Object.fromEntries(
    [
      'mode',
      'bump-type',
      'description',
      'release-id',
      'release-version',
      'repository',
      'commit-sha',
      'js-root',
    ].map((name) => [name, { type: 'string' }])
  ),
  strict: false,
});
export function manualRelease() {
  const type = values['bump-type'] || process.env.BUMP_TYPE;
  if (!['major', 'minor', 'patch'].includes(type)) {
    throw new Error('Invalid bump type');
  }
  const description =
    (values.description || process.env.RELEASE_DESCRIPTION || '').trim() ||
    `Manual ${type} release`;
  return { type, description };
}
