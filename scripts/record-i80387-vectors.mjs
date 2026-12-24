#!/usr/bin/env node
/*
 * Record what the x87 unit of this host does with the cases of the 80387 test.
 *
 *   gcc -O1 -mno-red-zone -o oracle scripts/i80387-host-oracle.c
 *   node scripts/record-i80387-vectors.mjs ./oracle test/fixtures/i80387-host-vectors.bin.gz
 */
import {spawnSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {i80387Cases} from './lib/i80387-cases.mjs';

const [oracle, output] = process.argv.slice(2);
if (!oracle || !output) throw new Error('usage: record-i80387-vectors.mjs ORACLE OUTPUT');
const {input} = i80387Cases(4000, 387);
const {status, stdout, error} = spawnSync(oracle, {input, maxBuffer: 1 << 26});
if (error || status !== 0) throw error ?? new Error(`the oracle ended with status ${status}`);
// Most output bytes repeat the input, which the test generates again.
for (let i = 0; i < stdout.length / 96; i++) for (let j = 0; j < 80; j++) stdout[96 * i + 6 + j] ^= input[108 * i + 6 + j];
for (let i = 0; i < stdout.length / 96; i++) for (let j = 0; j < 10; j++) stdout[96 * i + 86 + j] ^= input[108 * i + 88 + j];
writeFileSync(output, gzipSync(stdout, {level: 9}));
