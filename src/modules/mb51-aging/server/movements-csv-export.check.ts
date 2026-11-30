import assert from 'node:assert/strict';
import { buildMb51MovementsWhere } from './movements-csv-export';

const { where, params, next } = buildMb51MovementsWhere('imp-1', {
  dateFrom: 40000,
  plants: ['1182'],
  q: 'call',
});
assert.ok(where.includes('import_id = $1'));
assert.ok(where.includes('posting_date_serial >= $2'));
assert.ok(where.includes('plant = ANY($3)'));
assert.equal(params[0], 'imp-1');
assert.equal(params[1], 40000);
assert.deepEqual(params[2], ['1182']);
assert.ok(String(params[3]).includes('call'));
assert.equal(next, 5);

console.log('mb51 movements-csv-export check: ok');
