import test from 'node:test';
import assert from 'node:assert/strict';
import { broadcastAccentVars, consoleAccentVars, contrastRatio } from '../ui/consoleAccent.ts';

const PRESET_COLORS = [
  '#d9483b',
  '#c96442',
  '#1d4ed8',
  '#0f766e',
  '#b45309',
  '#be185d',
  '#14161a',
];

const EXTREME_COLORS = [
  '#000000',
  '#ffffff',
  '#eab308',
  '#00d4ff',
  '#22d3ee',
  '#f59e0b',
  '#22c55e',
];

test('consoleAccentVars guarantees WCAG >= 4.5:1 across all presets and extreme colors', () => {
  for (const hex of [...PRESET_COLORS, ...EXTREME_COLORS, null, undefined, 'invalid']) {
    const vars = consoleAccentVars(hex);
    const btnContrast = contrastRatio(vars['--accent-bg'], vars['--accent-ink']);
    const hoverContrast = contrastRatio(vars['--accent-bg-hover'], vars['--accent-ink']);
    const surfaceContrast = contrastRatio(vars['--accent'], '#171a20');
    assert.ok(btnContrast >= 4.5, `console button contrast for ${hex}: ${btnContrast.toFixed(2)}`);
    assert.ok(hoverContrast >= 4.5, `console hover contrast for ${hex}: ${hoverContrast.toFixed(2)}`);
    assert.ok(surfaceContrast >= 4.5, `console surface accent contrast for ${hex}: ${surfaceContrast.toFixed(2)}`);
  }

  for (const bright of ['#00d4ff', '#22d3ee', '#eab308', '#f59e0b', '#22c55e', '#ffffff']) {
    assert.equal(consoleAccentVars(bright)['--accent-ink'], '#14161a', `${bright} must use dark ink on buttons`);
  }
  for (const mid of ['#d9483b', '#c96442', '#1d4ed8', '#0f766e', '#b45309', '#be185d']) {
    assert.equal(consoleAccentVars(mid)['--accent-ink'], '#ffffff', `${mid} keeps white ink on buttons`);
  }
});

test('broadcastAccentVars guarantees WCAG >= 4.5:1 on warm clay paper and charcoal ink surfaces', () => {
  for (const hex of [...PRESET_COLORS, ...EXTREME_COLORS, null, undefined, 'bad']) {
    const vars = broadcastAccentVars(hex);
    const onPaper2 = contrastRatio(vars['--accent-on-light'], '#d5c9b6');
    const onPaper = contrastRatio(vars['--accent-on-light'], '#e1d7c6');
    const onSurface = contrastRatio(vars['--accent-on-light'], '#ebe3d5');
    const onInk = contrastRatio(vars['--accent-on-dark'], '#1c1916');
    assert.ok(onPaper2 >= 4.5, `broadcast on-paper-2 contrast for ${hex}: ${onPaper2.toFixed(2)}`);
    assert.ok(onPaper >= 4.5, `broadcast on-paper contrast for ${hex}: ${onPaper.toFixed(2)}`);
    assert.ok(onSurface >= 4.5, `broadcast on-surface contrast for ${hex}: ${onSurface.toFixed(2)}`);
    assert.ok(onInk >= 4.5, `broadcast on-ink contrast for ${hex}: ${onInk.toFixed(2)}`);
  }

  // Official ink preset #14161a must not vanish on charcoal #14161a panels.
  const ink = broadcastAccentVars('#14161a');
  assert.notEqual(ink['--accent-on-dark'], '#14161a');
  assert.equal(ink['--accent-on-light'], '#14161a');

  // Pure white must darken on paper surfaces while staying crisp on dark surfaces.
  const white = broadcastAccentVars('#ffffff');
  assert.notEqual(white['--accent-on-light'], '#ffffff');
  assert.equal(white['--accent-on-dark'], '#ffffff');
});
