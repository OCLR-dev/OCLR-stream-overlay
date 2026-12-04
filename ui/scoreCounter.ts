// Presentation-only interpolation. The target always remains the exact shared
// score; no intermediate value is ever used for results or match automation.
export const parseCounterScore = (text: string) => {
  if (!/^\d+(?:'\d{3})*$/.test(text)) return null;
  const value = Number(text.replaceAll("'", ''));
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
};
export class ScoreCounter {
  value: number | null = null;
  target: number | null = null;
  private from = 0;
  private started = 0;
  private active = false;
  // Retarget from the number currently on screen, never queue old updates.
  // A lead can narrow naturally; ordinary team totals still snap on corrections.
  update(target: number | null, now: number, animate: boolean, animateDecrease = false) {
    if (!animate || target === null || this.value === null || this.target === null || (!animateDecrease && target < this.target)) {
      this.value = target; this.target = target; this.active = false; return;
    }
    if (target === this.target) return;
    this.from = this.value; this.started = now; this.target = target; this.active = true;
  }
  tick(now: number) {
    if (!this.active || this.target === null) return false;
    const progress = Math.min(1, Math.max(0, (now - this.started) / 120));
    this.value = progress === 1 ? this.target : this.from + (this.target - this.from) * progress;
    this.active = progress < 1;
    return this.active;
  }
}
