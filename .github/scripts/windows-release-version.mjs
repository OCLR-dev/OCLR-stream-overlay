import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The release workflow serializes allocation through publication. Re-running
// an older commit reuses its tag, even after newer versions have shipped.
export function windowsReleaseVersion(commit, cwd = process.cwd()) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('Expected an exact release commit SHA');
  const git = args => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const { version } = JSON.parse(git(['show', `${commit}:package.json`]));
  const parsed = typeof version === 'string' && /^((?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))\.(0|[1-9][0-9]*)$/.exec(version);
  if (!parsed) throw new Error('Expected a numeric Windows release version in package.json');
  const [, series, firstPatch] = parsed;
  const prefix = `v${series}.`;
  const tags = args => git(['tag', ...args]).split(/\r?\n/);
  const highest = values => values.reduce((max, tag) => {
    const patch = tag.slice(prefix.length);
    if (!tag.startsWith(prefix) || !/^(0|[1-9][0-9]*)$/.test(patch)) return max;
    const number = Number(patch);
    if (!Number.isSafeInteger(number)) throw new Error('Windows release version exceeds the supported range');
    return Math.max(max, number);
  }, -1);
  const existing = highest(tags(['--points-at', commit]));
  const number = existing >= 0 ? existing : Math.max(Number(firstPatch), highest(tags(['--list', `${prefix}*`])) + 1);
  if (!Number.isSafeInteger(number)) throw new Error('Windows release version exceeds the supported range');
  return `${series}.${number}`;
}

export function windowsReleaseReplacement(commit, cwd = process.cwd()) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('Expected an exact release commit SHA');
  const git = args => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const trailer = git(['show', '-s', '--format=%(trailers:key=Windows-Republish,valueonly)', commit]);
  if (!trailer) return null;
  const request = /^v((?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)) ([0-9a-f]{40})$/.exec(trailer);
  if (!request) throw new Error('Windows-Republish requires an existing vMAJOR.MINOR.PATCH tag and its previous commit SHA');
  const [, version, previous] = request;
  const tagged = git(['rev-parse', '--verify', `refs/tags/v${version}^{commit}`]);
  if (tagged !== previous && tagged !== commit) throw new Error('The Windows release tag moved unexpectedly');
  git(['merge-base', '--is-ancestor', previous, commit]);
  return { version, previous };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const commit = process.env.GITHUB_SHA;
  const replacement = windowsReleaseReplacement(commit);
  const version = replacement?.version ?? windowsReleaseVersion(commit);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\nrepublish-from=${replacement?.previous ?? ''}\n`);
  }
  process.stdout.write(`${version}\n`);
}
