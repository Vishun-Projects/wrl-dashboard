import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UNITS_COMMIT_BATCH } from '@/modules/warranty-provision/units-upload-client';

const dir = dirname(fileURLToPath(import.meta.url));
const clientSrc = readFileSync(join(dir, 'units-upload-client.ts'), 'utf8');
const pageSrc = readFileSync(join(dir, 'pages/WarrantyProvisionPageClient.tsx'), 'utf8');

assert.ok(UNITS_COMMIT_BATCH >= 500 && UNITS_COMMIT_BATCH <= 5_000);
assert.match(clientSrc, /gzipBlobForMisUpload/);
assert.match(clientSrc, /mode=units-commit/);
assert.match(clientSrc, /FUNCTION_PAYLOAD_TOO_LARGE/);
assert.match(pageSrc, /importWarrantyUnitsFile/);
assert.doesNotMatch(pageSrc, /mode=units-import/);

console.log('units-upload-client.check: ok');
