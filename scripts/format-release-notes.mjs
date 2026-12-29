#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { manifest } from './changesets.mjs';
import { values } from './release-options.mjs';
import { githubApi } from './github-api.mjs';
import {
  buildNpmVersionBadge,
  buildReleaseDescription,
  hasGeneratedNpmBadge,
} from './format-release-notes-helpers.mjs';

export const request = githubApi({
  token: process.env.GH_TOKEN || process.env.GITHUB_TOKEN,
});
export const repo = `/repos/${values.repository || process.env.GITHUB_REPOSITORY}`;
export const version = values['release-version'] || manifest.version;

export async function format(body, api = request) {
  if (hasGeneratedNpmBadge(body)) {
    return body;
  }
  const notes = buildReleaseDescription(body);
  const sha =
    notes?.commitHashes[0] || values['commit-sha'] || process.env.GITHUB_SHA;
  let text = notes?.description || body;
  if (sha) {
    const prs = await api('GET', `${repo}/commits/${sha}/pulls`);
    const pr = prs.find((item) => !item.title.includes('version packages'));
    if (pr) {
      text += `\n\n**Related Pull Request:** #${pr.number}`;
    }
  }
  return `${text}\n\n---\n\n${buildNpmVersionBadge(manifest.name, version)}`;
}

export async function updateNotes(path) {
  const release = await request('GET', path);
  const body = await format(release.body);
  if (body !== release.body) {
    await request('PATCH', `${repo}/releases/${release.id}`, { body });
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (!values['release-id']) {
    throw new Error('Missing --release-id');
  }
  await updateNotes(`${repo}/releases/${values['release-id']}`);
}
