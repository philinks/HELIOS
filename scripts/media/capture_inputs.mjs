// Build the input list from the same files the recorder verifies.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash, projectIdentity } from './helios_capture_contract.mjs';

const root = fs.realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const [target, ...extra] = process.argv.slice(2);
assert(target && !extra.length, 'Usage: node scripts/media/capture_inputs.mjs <new-external-file.tsv>');
const output = path.join(fs.realpathSync(path.dirname(path.resolve(target))), path.basename(target));
const relative = path.relative(root, output);
assert(relative.startsWith('..' + path.sep) || path.isAbsolute(relative), 'Use a directory outside this checkout');
const python = process.env.PYTHON_BIN || 'python';
const { canonical, fixtureSources, build } = projectIdentity(root, python);
const [header, ...engine] = canonical.trimEnd().split('\n');
const fixtures = fixtureSources.map(row => [row.file, row.bytes, row.sha256].join('\t'));
const files = [...engine, ...fixtures].sort();
const data = [header, ...files, ''].join('\n');
fs.writeFileSync(output, data, { encoding: 'utf8', flag: 'wx' });
const digest = hash(data);
const verified = projectIdentity(root, python, output, true, digest);
assert.deepEqual(verified.build, build, 'Workbench changed while reading the input list');
console.log(JSON.stringify({ version: build.version, files: files.length,
  manifestSha256: digest, sourceSha256: build.sourceSha256 }, null, 2));
