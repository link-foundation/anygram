#!/usr/bin/env node
import { git, getPrComparison } from './pr-comparison.mjs';

const { mergeBase, head } = getPrComparison();
function version(ref) {
  const { version: value } = JSON.parse(git(['show', `${ref}:package.json`]));
  if (typeof value !== 'string' || !value) {
    throw new Error('Missing package version');
  }
  return value;
}
// This repository versions directly in the release job. No PR branch name
// authorizes a manual version change, including a manual changeset request.
if (version(mergeBase) !== version(head)) {
  throw new Error(
    'Manual version change in package.json. Add a changeset instead.'
  );
}
console.log('Package version unchanged');
