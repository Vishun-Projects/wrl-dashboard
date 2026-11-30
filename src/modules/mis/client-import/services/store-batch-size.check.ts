import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const storeSrc = readFileSync(join(__dirname, 'store.ts'), 'utf8');
const configSrc = readFileSync(join(__dirname, 'config.ts'), 'utf8');

assert.match(storeSrc, /INSERT_BATCH_SIZE = 2000/);
assert.match(storeSrc, /applyNewBatchRowStats/);
assert.doesNotMatch(storeSrc, /ON CONFLICT \(batch_id, call_key\)/);
assert.match(configSrc, /export async function applyNewBatchRowStats/);

console.log('store-batch-size.check: ok');
