import assert from 'node:assert/strict';
import { parallelAppClients } from './db';

assert.equal(typeof parallelAppClients, 'function');
console.log('db-parallel ok');
