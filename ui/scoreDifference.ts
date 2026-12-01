// Square-root display scale: 1,000,000 points fills the 620px half-track.
// A real tie stays at zero; the teams' total scores never affect length.
const FULL_SCALE_DIFFERENCE = 1_000_000;

export function scoreDifference(left: string, right: string) {
  const parse = (value: string) => {
    const raw = value.trim();
    if (!/^\d+(?:'\d{3})*$/.test(raw)) return null;
    const score = Number(raw.replaceAll("'", ''));
    return Number.isSafeInteger(score) ? score : null;
  };
  const a = parse(left);
  const b = parse(right);
  if (a === null || b === null) return { delta: null, scale: 0 };
  const delta = a - b;
  const magnitude = Math.sqrt(Math.min(Math.abs(delta), FULL_SCALE_DIFFERENCE) / FULL_SCALE_DIFFERENCE);
  const scale = -Math.sign(delta) * magnitude;
  return { delta, scale: scale === 0 ? 0 : scale };
}
