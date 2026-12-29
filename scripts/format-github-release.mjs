#!/usr/bin/env node
import { repo, version, updateNotes } from './format-release-notes.mjs';
import { buildReleaseTag } from './release-naming.mjs';
await updateNotes(`${repo}/releases/tags/${buildReleaseTag(version)}`);
