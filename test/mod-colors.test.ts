import assert from 'node:assert/strict';
import test from 'node:test';
import { MOD_COLORS } from '../ui/modColors.ts';

function luminance(hex: string): number {
  const channels = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255);
  const [red, green, blue] = channels.map(channel => channel <= 0.04045
    ? channel / 12.92
    : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

test('mod text has at least 4.5:1 contrast on its badge background', () => {
  for (const [mod, { bg, color }] of Object.entries(MOD_COLORS)) {
    const foreground = luminance(color);
    const background = luminance(bg);
    const ratio = (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
    assert.ok(ratio >= 4.5, `${mod} ${color} on ${bg} has only ${ratio.toFixed(2)}:1 contrast`);
  }
});
