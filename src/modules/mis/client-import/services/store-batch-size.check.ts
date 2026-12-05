import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const storeSrc = readFileSync(join(__dirname, 'store.ts'), 'utf8');
const configSrc = readFileSync(join(__dirname, 'config.ts'), 'utf8');
const normalizeSrc = readFileSync(join(__dirname, 'normalize.ts'), 'utf8');

assert.match(storeSrc, /INSERT_BATCH_SIZE = 5000/);
assert.match(storeSrc, /FROM unnest\(/);
assert.match(storeSrc, /applyNewBatchRowStats/);
assert.match(storeSrc, /void saveBatchFileBlob/);
assert.doesNotMatch(storeSrc, /ON CONFLICT \(batch_id, call_key\)/);
assert.match(configSrc, /export async function applyNewBatchRowStats/);
assert.match(configSrc, /isSnapshotImportSource/);
assert.match(normalizeSrc, /slimImportRaw/);

console.log('store-batch-size.check: ok');
