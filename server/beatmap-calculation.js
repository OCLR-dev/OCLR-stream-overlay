import { fork } from 'node:child_process';

export const TEST_MODS = ['NM', 'HD', 'HR', 'DT', 'EZ', 'HT', 'FL'];
export const testModForCategory = mod => {
  if (mod === 'NC') return 'DT';
  return TEST_MODS.includes(mod) ? mod : 'NM';
};
export const STAR_ENGINE = '@tosuapp/lazer-calculator-prebuilt@0.6.1-20260729-main.0';

// The pool queue starts the next job only after this process has closed.
export function calculateBeatmap(body, mod, {
  worker = new URL('./beatmap-calculation-worker.js', import.meta.url), timeout = 5000,
} = {}) {
  if (!TEST_MODS.includes(mod)) return Promise.reject(new Error('INVALID_CALCULATION_MOD'));
  return new Promise((resolve, reject) => {
    const child = fork(worker, {
      windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      execArgv: ['--max-old-space-size=128'],
    });
    let base, stars, failure;
    const stop = reason => {
      failure = reason;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => stop('CALCULATION_TIMEOUT'), timeout);
    child.on('message', message => {
      if (message.base) base = message.base;
      else if (message.error) failure = message.error;
      else stars = message.stars;
    });
    child.on('error', error => { failure ??= error.code; });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (code !== 0 || stars === undefined) failure ??= signal || 'CALCULATION_EXITED';
      if (!base) return reject(new Error(failure));
      resolve({ mod, ...base, ruleset: 'stable', engine: STAR_ENGINE, stars: failure ? null : stars,
        ...(failure && { error: failure }) });
    });
    child.send({ body, mod });
  });
}
