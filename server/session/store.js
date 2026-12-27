import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { afterCommit } from './presentation.js';
import { scoringLive } from './scoring.js';
import { SessionApplication } from './application.js';
import { migrateToV3, validateSessionV3 } from './records.js';
import { comparePoolSlots, exhibitionProgress, streamingImportNeedsInitialization } from './model.js';

// Infrastructure owns serialization and publication, never competition rules.
export class SessionStore extends SessionApplication {
  constructor(options = {}) {
    super(options);
    // Transport order is local to this Store lifetime, not the persisted match
    // revision: live-only updates and repeated snapshots also need a total order.
    this.snapshotEpoch = randomUUID();
    this.snapshotSeq = 0;
    this.startupChoice = options.state ? randomUUID() : null;
    this.file = options.file ?? null;
    this.persistence = this.file ? 'ready' : 'memory';
    this.listeners = new Set();
    this.tail = Promise.resolve();
  }

  static async open(file, { initialState } = {}) {
    let state;
    let original;
    try {
      original = await readFile(file, 'utf8');
      state = JSON.parse(original);
      if (![1, 2, 3].includes(state.schema) || !Number.isSafeInteger(state.version) || !state.match || !Array.isArray(state.commandIds)) {
        throw new Error('INVALID_SESSION_FILE');
      }
      if (state.schema === 3) {
        validateSessionV3(state);
      } else if (!Array.isArray(state.rounds)) {
        throw new Error('INVALID_SESSION_FILE');
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('SESSION_RESTORE_FAILED');
      state = initialState?.();
    }

    if (state && (state.schema === 1 || state.schema === 2)) {
      // Preserve the original before any upgraded snapshot can replace it.
      validateSessionV3(migrateToV3(state));
      const hash = createHash('sha256').update(original).digest('hex').slice(0, 12);
      try {
        await writeFile(`${file}.schema-${state.schema}-${hash}.bak`, original, { mode: 0o600, flag: 'wx' });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
    return new SessionStore({ file, state });
  }

  snapshot() {
    const { undo, commandIds, pool, ...session } = this.state;
    const exhibition = exhibitionProgress(this.state);
    return structuredClone({
      snapshotOrder: { epoch: this.snapshotEpoch, seq: ++this.snapshotSeq },
      startupChoice: this.startupChoice,
      streamingImportNeedsInitialization: streamingImportNeedsInitialization(this.state),
      session: {
        ...session,
        pool: pool.toSorted(comparePoolSlots),
        ...(exhibition ? { exhibition } : {}),
        canUndo: undo.length > 0,
      },
      live: scoringLive(
        this.automation.scoringContext(this.state, this.live.tosu.data).state,
        this.live,
        this.exScoreEvidence,
        this.fmPlayingMods,
        this.automation.activeRun?.exMode ?? null,
        this.automation.activeRun?.id ?? null,
        this.automation.activeRun?.entryId ?? null,
        this.automation.activeRun?.players ?? null,
        this.automation.activeRun?.ldcLock ?? null,
      ),
      persistence: this.persistence,
      catalog: this.catalog || null,
    });
  }

  subscribe(listener) {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => this.listeners.delete(listener);
  }

  emit() {
    const value = this.snapshot();
    for (const listener of this.listeners) listener(value);
  }

  enqueue(fn) {
    const task = this.tail.then(fn);
    this.tail = task.catch(() => {});
    return task;
  }

  async archive() {
    if (!this.file) return;
    await mkdir(`${dirname(this.file)}/archive`, { recursive: true, mode: 0o700 });
    await writeFile(`${dirname(this.file)}/archive/${this.state.id}-${this.state.version}.json`, JSON.stringify(this.state), { mode: 0o600 });
  }

  async save(next, { allowPickScene = true } = {}) {
    if (this.file) {
      try {
        await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
        await writeFile(`${this.file}.tmp`, JSON.stringify(next), { mode: 0o600 });
        await rename(`${this.file}.tmp`, this.file);
      } catch {
        this.persistence = 'error';
        this.emit();
        throw new Error('会话保存失败，操作未应用，请检查本机存储');
      }
    }
    this.persistence = this.file ? 'ready' : 'memory';
    const before = this.state;
    this.state = next;
    afterCommit(this, before, next, allowPickScene);
  }
}
