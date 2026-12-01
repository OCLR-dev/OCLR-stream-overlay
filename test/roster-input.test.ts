import test from 'node:test';
import assert from 'node:assert/strict';
import { formatRosterInput, parseRosterInput } from '../ui/rosterInput.ts';

test('roster lines accept a username and UID together, or either one alone', () => {
  assert.deepEqual(parseRosterInput('Alice,12345\n67890\nBob\n,24680\nCarol，13579'), [
    { name: 'Alice', osuId: 12345 },
    { name: '67890', osuId: 67890 },
    { name: 'Bob', osuId: null },
    { name: '24680', osuId: 24680 },
    { name: 'Carol', osuId: 13579 },
  ]);
});

test('missing username falls back to UID; missing both stays visibly unknown', () => {
  assert.deepEqual(parseRosterInput(',24680\n,'), [
    { name: '24680', osuId: 24680 },
    { name: '未知', osuId: null },
  ]);
});

test('invalid UID and extra separators are rejected with the line number', () => {
  assert.throws(() => parseRosterInput('Alice,abc'), /第 1 行 UID 无效/);
  assert.throws(() => parseRosterInput('Alice,0'), /第 1 行 UID 无效/);
  assert.throws(() => parseRosterInput('Alice,123,1,extra'), /第 1 行格式应为/);
  assert.throws(() => parseRosterInput(Array.from({ length: 21 }, (_, i) => `P${i}`).join('\n')), /最多 20 人/);
});

test('third argument accepts captain aliases and every tier through 100, case-insensitively', () => {
  for (const alias of ['C', 'c', 'Cap', 'CAP', 'captain', 'CaPtAiN', '队长', '0']) {
    assert.deepEqual(parseRosterInput(` Alice ， 123 ， ${alias} `), [{ name: 'Alice', osuId: 123, tier: 0 }]);
  }
  for (let tier = 1; tier <= 100; tier++) {
    for (const alias of [String(tier), `tier${tier}`, `TiEr${tier}`, `t${tier}`, `T${tier}`]) {
      assert.deepEqual(parseRosterInput(`Alice,123, ${alias} `), [{ name: 'Alice', osuId: 123, tier }]);
    }
  }
});

test('blank tier remains unknown and missing names or UIDs keep existing fallbacks', () => {
  assert.deepEqual(parseRosterInput('Alice,123, \nBob,,T2\n,456,C\n,,100\nNumeric name,,3'), [
    { name: 'Alice', osuId: 123 },
    { name: 'Bob', osuId: null, tier: 2 },
    { name: '456', osuId: 456, tier: 0 },
    { name: '未知', osuId: null, tier: 100 },
    { name: 'Numeric name', osuId: null, tier: 3 },
  ]);
});

test('invalid tiers and a fourth parameter fail clearly on the correct line', () => {
  for (const tier of ['-1', '1.5', '101', 'tier101', 't101', 't0', 'tier0', 'unknown', 'NaN', '+1', '1e1']) {
    assert.throws(() => parseRosterInput(`Valid,1,C\nAlice,123,${tier}`), /第 2 行 Tier 无效.*1–100/);
  }
  for (const input of ['Alice,123,1,', 'Alice,123,,extra', 'Alice，123，1，2']) {
    assert.throws(() => parseRosterInput(input), /第 1 行格式应为.*最多三个参数/);
  }
});

test('tier-aware formatting round-trips captain, tiers, UID-only and name-only records', () => {
  const players = parseRosterInput('Alice,123,C\n,456,33\nBob,,100\n,,1\n123,,2\nLegacy');
  const formatted = formatRosterInput(players);
  assert.equal(formatted, 'Alice,123,C\n,456,33\nBob,,100\n未知,,1\n123,,2\nLegacy');
  assert.deepEqual(parseRosterInput(formatted), players);
  assert.deepEqual(parseRosterInput(formatRosterInput([
    { name: null, osuId: 789, tier: 0 },
    { name: null, osuId: null, tier: 100 },
  ])), [
    { name: '789', osuId: 789, tier: 0 },
    { name: '未知', osuId: null, tier: 100 },
  ]);
});

test('formatting keeps both values without repeating a UID-only name', () => {
  assert.equal(formatRosterInput([
    { name: 'Alice', osuId: 12345 },
    { name: '67890', osuId: 67890 },
    { name: 'Bob', osuId: null },
    { name: null, osuId: 24680 },
    { name: null, osuId: null },
  ]), 'Alice,12345\n67890\nBob\n24680\n未知');
});
