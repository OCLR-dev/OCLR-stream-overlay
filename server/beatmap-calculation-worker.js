import { createRequire } from 'node:module';
import { Beatmap, BeatmapAttributesBuilder, GameMode } from 'rosu-pp-js';

const flags = { NM: 0, EZ: 2, HD: 8, HR: 16, DT: 64, HT: 256, FL: 1024 };
const require = createRequire(import.meta.url);
const finish = result => process.send(result, () => process.exit(0));

process.once('message', ({ body, mod }) => {
  let map, attributes;
  try {
    map = new Beatmap(body);
    if (map.mode !== GameMode.Osu || !map.nObjects || map.isSuspicious()) throw new Error('UNSUPPORTED_CALCULATION_MAP');
    attributes = new BeatmapAttributesBuilder({ map, mods: flags[mod] }).build();
    const { cs, hp, ar, od, clockRate } = attributes;
    // Flush the base stats before loading native code. Even a fatal abort
    // inside the binding then loses only SR.
    process.send({ base: { cs, hp, ar, od, clockRate } }, () => {
      try {
        const { PlayBeatmap } = require('@tosuapp/lazer-calculator-prebuilt');
        const beatmap = PlayBeatmap.parse(body);
        const mods = mod === 'NM' ? ['CL'] : [mod, 'CL'];
        beatmap.applyMods(mods.map(acronym => ({ acronym, settings: new Map() })));
        const gradual = beatmap.createGradualDifficulty();
        gradual.skipToEnd();
        const { stars } = gradual.createDifficultyAttrs().getData();
        finish(Number.isFinite(stars) && stars >= 0 ? { stars } : { error: 'INVALID_STARS' });
      } catch (error) {
        finish({ error: error.code || 'STAR_CALCULATION_FAILED' });
      }
    });
  } catch {
    finish({ error: 'BEATMAP_CALCULATION_FAILED' });
  } finally {
    attributes?.free();
    map?.free();
  }
});
