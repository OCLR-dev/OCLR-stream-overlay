import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BP_RULE_TEMPLATES,
  describeBpRule,
  parseBpRuleText,
  serializeBpRuleModel,
  suggestNextActor,
} from '../ui/bpRuleBuilder.ts';
import { parseBpRule } from '../server/session/custom-rules.js';

test('parseBpRuleText and serializeBpRuleModel round-trip with server parseBpRule', () => {
  const raw = 'ban ban-first\nban other-ban\npick red\npick blue\nalternate pick-first';
  const parsed = parseBpRuleText(raw);
  assert.equal(parsed.valid, true);
  assert.deepEqual(parsed.steps, [
    { kind: 'ban', actor: 'ban-first' },
    { kind: 'ban', actor: 'other-ban' },
    { kind: 'pick', actor: 'red' },
    { kind: 'pick', actor: 'blue' },
  ]);
  assert.equal(parsed.alternate, 'pick-first');

  const serialized = serializeBpRuleModel(parsed.steps, parsed.alternate);
  assert.equal(serialized, raw);
  assert.deepEqual(parseBpRule(serialized), [
    { kind: 'ban', actor: 'ban-first' },
    { kind: 'ban', actor: 'other-ban' },
    { kind: 'pick', actor: 'red' },
    { kind: 'pick', actor: 'blue' },
    { kind: 'alternate', actor: 'pick-first' },
  ]);
});

test('all built-in BP templates serialize to valid backend rules', () => {
  for (const tpl of BP_RULE_TEMPLATES) {
    const text = serializeBpRuleModel(tpl.steps, tpl.alternate);
    assert.doesNotThrow(() => parseBpRule(text), tpl.id);
    const reparsed = parseBpRuleText(text);
    assert.equal(reparsed.valid, true, tpl.id);
    assert.deepEqual(reparsed.steps, tpl.steps);
    assert.equal(reparsed.alternate, tpl.alternate);
  }
});

test('parseBpRuleText rejects invalid text without throwing', () => {
  for (const bad of ['alternate red\nban blue', 'ban unknown', 'foo red', 'ban red extra']) {
    assert.equal(parseBpRuleText(bad).valid, false, bad);
    assert.equal(describeBpRule(bad), '文本格式待核对');
  }
});

test('suggestNextActor alternates opposing actors per action kind', () => {
  assert.equal(suggestNextActor('ban', []), 'ban-first');
  assert.equal(suggestNextActor('ban', [{ kind: 'ban', actor: 'ban-first' }]), 'other-ban');
  assert.equal(suggestNextActor('ban', [{ kind: 'ban', actor: 'red' }]), 'blue');
  assert.equal(suggestNextActor('pick', [{ kind: 'ban', actor: 'ban-first' }]), 'pick-first');
  assert.equal(suggestNextActor('pick', [{ kind: 'pick', actor: 'pick-first' }]), 'other-pick');
});

test('describeBpRule summarizes empty, fixed, and alternating rules', () => {
  assert.equal(describeBpRule(''), '未配置');
  assert.equal(describeBpRule('alternate pick-first'), '交替 Pick');
  assert.equal(describeBpRule('ban ban-first\nban other-ban'), '2 步固定顺序');
  assert.equal(describeBpRule('ban ban-first\nban other-ban\nalternate pick-first'), '2 步 + 交替 Pick');
});
