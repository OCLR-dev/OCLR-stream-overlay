import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { calculateBeatmap, STAR_ENGINE } from '../server/beatmap-calculation.js';
import { calculationFixture } from './calculation-fixture.js';

test('Stable Classic stars and adjusted attributes, including unsupported hosts', async () => {
  const expected = { NM: 6.62757849, HD: 6.74851828, HR: 6.97419136, DT: 9.54775721 };
  for (const [mod, stars] of Object.entries(expected)) {
    const value = await calculateBeatmap(calculationFixture(), mod);
    assert.equal(value.engine, STAR_ENGINE);
    assert.equal(value.ruleset, 'stable');
    if (process.platform === 'win32' && process.arch === 'x64' || value.stars !== null) {
      assert.ok(Math.abs(value.stars - stars) < .0001, JSON.stringify(value));
    } else assert.ok(value.error);
    assert.equal(value.clockRate, mod === 'DT' ? 1.5 : 1);
    assert.ok(Math.abs(value.cs - (mod === 'HR' ? 5.2 : 4)) < .001);
    assert.equal(value.hp, mod === 'HR' ? 7 : 5);
    if (mod === 'HR') assert.equal(value.ar, 10);
    if (mod === 'DT') {
      assert.ok(Math.abs(value.ar - 10.33333333) < .001);
      assert.ok(value.od > 10);
    }
  }
});

test('timeout and native exit preserve flushed attributes, reap children and release the next map', async t => {
  const dir = await mkdtemp(join(tmpdir(), '计算 故障 '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const worker = join(dir, 'worker.cjs');
  await writeFile(worker, `process.once('message', ({body}) => {
    process.send({base:{cs:4,pid:process.pid}}, () => {
      if (body === 'crash') process.exit(7);
      setInterval(() => {}, 1000);
    });
  });`);
  for (const body of ['hang', 'crash']) {
    const result = await calculateBeatmap(body, 'HD', { worker, timeout: 1200 });
    assert.equal(result.stars, null);
    assert.equal(result.cs, 4);
    assert.equal(result.error, body === 'hang' ? 'CALCULATION_TIMEOUT' : 'CALCULATION_EXITED');
    assert.throws(() => process.kill(result.pid, 0), { code: 'ESRCH' });
  }
  await assert.rejects(calculateBeatmap('invalid', 'HR'));
  await assert.rejects(calculateBeatmap(calculationFixture(), 'HRDT'), /INVALID_CALCULATION_MOD/);
  assert.equal((await calculateBeatmap(calculationFixture(), 'HD')).cs, 4);
});
