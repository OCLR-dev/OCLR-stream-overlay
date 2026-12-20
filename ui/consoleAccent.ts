const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function parseHex(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

function toHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

function mixHex(hexA: string, hexB: string, weightA: number): string {
  const [r1, g1, b1] = parseHex(hexA);
  const [r2, g2, b2] = parseHex(hexB);
  const w = Math.max(0, Math.min(1, weightA));
  return toHex(r1 * w + r2 * (1 - w), g1 * w + g2 * (1 - w), b1 * w + b2 * (1 - w));
}

function saturation(hex: string): number {
  const [r, g, b] = parseHex(hex);
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  return max === 0 ? 0 : (max - min) / max;
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex);
  const lin = (c: number) => {
    const n = c / 255;
    return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const light = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (light + 0.05) / (dark + 0.05);
}

function ensureContrast(hex: string, bgHex: string, towardHex: string, minRatio = 4.6): string {
  if (contrastRatio(hex, bgHex) >= minRatio) return hex;
  let lo = 0;
  let hi = 1;
  let best = towardHex;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    const candidate = mixHex(hex, towardHex, 1 - mid);
    if (contrastRatio(candidate, bgHex) >= minRatio) {
      best = candidate;
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return best;
}

function normalizeHex(rawHex?: string | null): string {
  return rawHex && HEX_COLOR.test(rawHex) ? rawHex.toLowerCase() : '#d9483b';
}

const CONSOLE_ACCENT_KEYS = ['--accent', '--accent-bg', '--accent-bg-hover', '--accent-ink'] as const;

export function consoleAccentVars(rawHex?: string | null): Record<(typeof CONSOLE_ACCENT_KEYS)[number], string> {
  const hex = normalizeHex(rawHex);
  const lum = relativeLuminance(hex);
  if (lum < 0.06) {
    return {
      '--accent': '#ded8cc',
      '--accent-bg': '#323742',
      '--accent-bg-hover': '#3d4452',
      '--accent-ink': '#f6f3ec',
    };
  }
  if (lum > 0.30) {
    const bg = ensureContrast(hex, '#14161a', '#ffffff', 4.6);
    const hover = ensureContrast(mixHex(bg, '#101216', 0.88), '#14161a', '#ffffff', 4.6);
    return {
      '--accent': ensureContrast(hex, '#171a20', '#ffffff', 4.6),
      '--accent-bg': bg,
      '--accent-bg-hover': hover,
      '--accent-ink': '#14161a',
    };
  }
  const bg = ensureContrast(hex, '#ffffff', '#14161a', 4.55);
  const lighterHover = mixHex(bg, '#ffffff', 0.88);
  const hover = contrastRatio(lighterHover, '#ffffff') >= 4.55
    ? lighterHover
    : mixHex(bg, '#14161a', 0.86);
  return {
    '--accent': ensureContrast(mixHex(hex, '#ffffff', 0.76), '#171a20', '#ffffff', 4.6),
    '--accent-bg': bg,
    '--accent-bg-hover': hover,
    '--accent-ink': '#ffffff',
  };
}

export function broadcastAccentVars(rawHex?: string | null): Record<'--accent' | '--accent-on-light' | '--accent-on-dark', string> {
  const hex = normalizeHex(rawHex);
  const lum = relativeLuminance(hex);
  const onLight = ensureContrast(hex, '#f3f1ec', '#14161a', 4.6);
  const onDark = lum < 0.08 && saturation(hex) < 0.30
    ? '#f0b443'
    : ensureContrast(hex, '#14161a', '#ffffff', 4.6);
  return {
    '--accent': hex,
    '--accent-on-light': onLight,
    '--accent-on-dark': onDark,
  };
}

export function applyConsoleAccent(rawHex?: string | null) {
  const vars = consoleAccentVars(rawHex);
  for (const key of CONSOLE_ACCENT_KEYS) {
    document.body.style.setProperty(key, vars[key]);
  }
}

export function clearConsoleAccent() {
  for (const key of CONSOLE_ACCENT_KEYS) {
    document.body.style.removeProperty(key);
  }
}
