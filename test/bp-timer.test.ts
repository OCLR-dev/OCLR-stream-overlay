import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceRoomChatCursor, buildDefaultPickTimer, createRoomChatCursor, evaluateRoomTimer, formatBpTimer, parseRoomTimerCommand, pickTimerKey } from '../ui/bpTimer.ts';

test('parseRoomTimerCommand recognizes referee !mp timer/start/abort and ignores players', () => {
  assert.deepEqual(
    parseRoomTimerCommand({ team: 'unknown', name: '[SHK]comgrat', message: '!mp timer 90', timestamp: '21:30' }),
    { kind: 'start', durationSeconds: 90 },
  );
  assert.deepEqual(
    parseRoomTimerCommand({ team: 'unknown', name: '[SHK]comgrat', message: '!mp timer', timestamp: '21:30' }),
    { kind: 'start', durationSeconds: 120 },
  );
  assert.deepEqual(
    parseRoomTimerCommand({ team: 'unknown', name: '[SHK]comgrat', message: '!mp start 10', timestamp: '21:31' }),
    { kind: 'start', durationSeconds: 10 },
  );
  assert.deepEqual(
    parseRoomTimerCommand({ team: 'unknown', name: '[SHK]comgrat', message: '!mp aborttimer', timestamp: '21:31' }),
    { kind: 'clear' },
  );
  assert.deepEqual(
    parseRoomTimerCommand({ team: 'unknown', name: '[SHK]comgrat', message: '!mp timer 0', timestamp: '21:31' }),
    { kind: 'clear' },
  );
  assert.deepEqual(
    parseRoomTimerCommand({ team: 'bot', name: 'BanchoBot', message: 'Countdown finished', timestamp: '21:32' }),
    { kind: 'clear' },
  );
  assert.equal(
    parseRoomTimerCommand({ team: 'left', name: 'PlayerA', message: '!mp timer 5', timestamp: '21:30' }),
    null,
  );
  assert.equal(
    parseRoomTimerCommand({ team: 'right', name: 'PlayerB', message: '!mp aborttimer', timestamp: '21:30' }),
    null,
  );
  assert.equal(
    parseRoomTimerCommand({ team: 'unknown', name: '[SHK]comgrat', message: '!mp timer 9999', timestamp: '21:30' }),
    null,
  );
});

test('evaluateRoomTimer computes progress, urgency, M:SS clock, and clears after expired hold', () => {
  const timer = { durationSeconds: 90, startedAt: 1000, endsAt: 91000 };
  const mid = evaluateRoomTimer(timer, 46000);
  assert.equal(mid?.clock, '0:45');
  assert.equal(mid?.progress, 0.5);
  assert.equal(mid?.urgent, false);
  assert.equal(mid?.expired, false);

  const urgent = evaluateRoomTimer(timer, 81000);
  assert.equal(urgent?.clock, '0:10');
  assert.equal(urgent?.urgent, true);

  const expired = evaluateRoomTimer(timer, 92500);
  assert.equal(expired?.clock, '0:00');
  assert.equal(expired?.expired, true);
  assert.equal(expired?.progress, 0);

  assert.equal(evaluateRoomTimer(timer, 95000), null);
  assert.equal(formatBpTimer(120), '2:00');
});

test('buildDefaultPickTimer starts a 120s countdown from activePick.at and skips started or expired picks', () => {
  const pickAt = '2026-12-20T12:00:00.000Z';
  const baseMs = Date.parse(pickAt);
  const fresh = buildDefaultPickTimer({ entryId: 'NM3', at: pickAt, started: false }, baseMs + 15_000);
  assert.equal(fresh?.durationSeconds, 120);
  assert.equal(evaluateRoomTimer(fresh, baseMs + 15_000)?.clock, '1:45');
  assert.equal(pickTimerKey({ entryId: 'NM3', at: pickAt }), `NM3:${pickAt}`);

  assert.equal(buildDefaultPickTimer({ entryId: 'NM3', at: pickAt, started: true }, baseMs + 15_000), null);
  assert.equal(buildDefaultPickTimer({ entryId: 'NM3', at: pickAt, started: false }, baseMs + 130_000), null);
});

test('advanceRoomChatCursor keeps detecting new !mp timer lines after the 100-line sliding cap', () => {
  const cursor = createRoomChatCursor();
  const initial = Array.from({ length: 100 }, (_, i) => ({
    id: `msg-${i + 1}`,
    team: 'unknown',
    name: '[SHK]comgrat',
    message: i === 50 ? '!mp timer 90' : `line ${i + 1}`,
  }));

  // First call establishes a silent baseline without replaying old lines.
  assert.deepEqual(advanceRoomChatCursor(cursor, initial), []);

  // Sliding window stays at length 100 while two new messages arrive at the tail.
  const shifted = [
    ...initial.slice(2),
    { id: 'msg-101', team: 'unknown', name: '[SHK]comgrat', message: '!mp timer 90' },
    { id: 'msg-102', team: 'left', name: '-PSC-', message: 'hd2' },
  ];
  assert.equal(shifted.length, 100);
  const added = advanceRoomChatCursor(cursor, shifted);
  assert.deepEqual(added.map(line => line.id), ['msg-101', 'msg-102']);
  assert.deepEqual(parseRoomTimerCommand(added[0]), { kind: 'start', durationSeconds: 90 });

  // No-op when nothing new arrives.
  assert.deepEqual(advanceRoomChatCursor(cursor, shifted), []);
});
