#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { git } from './pr-comparison.mjs';
import { root } from './changesets.mjs';
import { HttpError } from './github-api.mjs';
import { format, repo, request, version } from './format-release-notes.mjs';
import { buildReleaseTag, normalizeReleaseVersion } from './release-naming.mjs';
import { markdownLines } from './markdown-lines.mjs';

export function entry(log, name) {
  const headings = markdownLines(log).filter(
    (line) => !line.code && /^## \d+\.\d+\.\d+/.test(line.text)
  );
  const index = headings.findIndex((line) => line.text.trim() === `## ${name}`);
  if (index < 0) {
    throw new Error(`Missing changelog entry for ${name}`);
  }
  return log.slice(headings[index].end, headings[index + 1]?.start).trim();
}

async function lookup(api, path) {
  try {
    return await api('GET', repo + path);
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) {
      return null;
    }
    throw error;
  }
}

export async function createRelease(api, sha, log) {
  const name = normalizeReleaseVersion(version);
  const tag = buildReleaseTag(name);
  const ref = await lookup(api, `/git/ref/tags/${tag}`);
  if (ref && ref.object.sha !== sha) {
    throw new Error('Tag already points at another commit');
  }
  const release = await lookup(api, `/releases/tags/${tag}`);
  if (release) {
    if (!ref || release.tag_name !== tag) {
      throw new Error('Inconsistent release metadata');
    }
    return release;
  }
  const body = await format(entry(log, name), api);
  return api('POST', `${repo}/releases`, {
    tag_name: tag,
    name,
    target_commitish: sha,
    body,
  });
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const release = await createRelease(
    request,
    git(['rev-parse', 'HEAD']).trim(),
    readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
  );
  console.log(`GitHub release ${release.html_url}`);
}
