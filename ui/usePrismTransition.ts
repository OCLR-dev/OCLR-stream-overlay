import { computed, onUnmounted, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue';
import type { Scene, Team } from './model.ts';
import {
  decidePrismTransition, evaluatePrismFrame, prismPhases,
  type PrismDirection, type PrismFrame,
} from './prismTransition.ts';
import type { PrismMapCallout } from './components/PrismSceneTransition.vue';
import { poolMetadata } from './mapMetadata.ts';
import { mapParameterDisplay, type ParameterMode, type TestMapMetadata } from './mapParameters.ts';
import type { MapInfoSource } from './mapInfo.ts';
import { starRatingDisplay } from './mapStats.ts';
import { displaySlotLabel } from './poolDisplay.ts';

export interface PrismCalloutSource {
  shared: boolean;
  warmup: boolean;
  ex: boolean;
  exTeam: 'none' | Team;
  exLabel: string;
  mod: string;
  mapType: 'normal' | 'tb';
  mapMod: string;
  names: Record<Team, string>;
  pickTeam: Team | null;
  currentMap: {
    beatmapId: number;
    mod: string;
    label: string;
    title?: string | null;
    artist?: string | null;
    difficulty?: string | null;
  } | null;
  pool?: ReadonlyArray<{ mod?: string | null }>;
  mapParameters: MapInfoSource['mapParameters'];
  parameterMode: ParameterMode;
}

const EMPTY_CALLOUT: PrismMapCallout = {
  hasMap: false,
  slot: '',
  mod: null,
  kicker: '',
  title: '',
  subtitle: '',
  stats: [],
  accentTone: 'neutral',
};

function stripDifficultySuffix(title: string, difficulty: string) {
  const marker = difficulty ? `[${difficulty}]` : '';
  const index = marker ? title.indexOf(marker) : -1;
  if (index < 0) return title;
  return [
    title.slice(0, index).trimEnd(),
    title.slice(index + marker.length).trimStart(),
  ].filter(Boolean).join(' ');
}

export function buildPrismCallout(source: PrismCalloutSource, metadata: TestMapMetadata | null = null): PrismMapCallout {
  if (!source.shared) {
    const mod = source.mapType === 'tb' ? 'TB' : source.mapMod;
    const isTb = mod === 'TB';
    const exTone = source.ex && (source.exTeam === 'a' || source.exTeam === 'b') ? source.exTeam : null;
    return {
      hasMap: true,
      slot: source.mod || mod,
      mod,
      kicker: isTb ? 'TIEBREAKER · 决胜图' : source.ex ? source.exLabel : 'UP NEXT',
      title: '谱面标题占位',
      subtitle: '难度',
      stats: [],
      accentTone: isTb ? 'tb' : exTone || 'neutral',
    };
  }

  const map = source.currentMap;
  if (!map) return { ...EMPTY_CALLOUT };

  const mod = map.mod || null;
  const isTb = mod === 'TB';
  const difficulty = map.difficulty?.trim() || metadata?.difficulty?.trim() || '';
  const rawTitle = map.title?.trim() || metadata?.title?.trim() || '';
  const title = stripDifficultySuffix(rawTitle, difficulty) || map.label || '谱面';

  const parameters = mapParameterDisplay(map.beatmapId ?? null, source.parameterMode, source.mapParameters, metadata, mod);
  const star = starRatingDisplay(parameters.stars);
  const bpmRow = parameters.rows.find(row => row.label === 'BPM');
  const stats: string[] = [];
  if (star.value && star.value !== '—') stats.push(`★ ${star.value}`);
  for (const key of ['CS', 'AR', 'OD', 'BPM', 'TIME'] as const) {
    const row = parameters.rows.find(item => item.label === key);
    if (row?.value && row.value !== '—') {
      stats.push(key === 'TIME' ? row.value : `${key} ${row.value}`);
    }
  }

  const parts: string[] = [];
  if (difficulty) parts.push(`[${difficulty}]`);
  else if (map.artist?.trim() || metadata?.artist?.trim()) parts.push((map.artist?.trim() || metadata?.artist?.trim())!);
  if (star.value && star.value !== '—') parts.push(`★ ${star.value}`);
  if (bpmRow?.value && bpmRow.value !== '—') parts.push(`${bpmRow.value} BPM`);

  const exTone = source.ex && (source.exTeam === 'a' || source.exTeam === 'b') ? source.exTeam : null;
  const accentTone: PrismMapCallout['accentTone'] = isTb
    ? 'tb'
    : exTone || source.pickTeam || 'neutral';

  let kicker = 'UP NEXT';
  if (source.warmup) kicker = 'WARM-UP · 热身图';
  else if (isTb) kicker = 'TIEBREAKER · 决胜图';
  else if (exTone) kicker = `${source.names[exTone]} · EX PICK`;
  else if (source.pickTeam) kicker = `${source.names[source.pickTeam]} · PICK`;

  return {
    hasMap: true,
    slot: displaySlotLabel(map, source.pool) || mod || 'MAP',
    mod,
    kicker,
    title,
    subtitle: parts.join(' · '),
    stats,
    accentTone,
  };
}

export function usePrismSceneTransition(options: {
  targetScene: Ref<Scene> | ComputedRef<Scene>;
  motionReady: Ref<boolean>;
  motionScope: Ref<string> | ComputedRef<string>;
  calloutSource: ComputedRef<PrismCalloutSource>;
}) {
  const displayedScene = ref<Scene>(options.targetScene.value);
  const active = ref(false);
  const direction = ref<PrismDirection>('to-playing');
  const frozen = shallowRef<PrismCalloutSource | null>(null);
  const callout = computed(() => {
    const source = frozen.value;
    if (!source) return EMPTY_CALLOUT;
    return buildPrismCallout(source, source.currentMap && source.parameterMode === 'official'
      ? poolMetadata(source.currentMap) : null);
  });

  // Keep per-frame animation values outside Vue reactivity so rAF ticks never
  // trigger root component re-renders or full-canvas style recalculations.
  let currentFrame: PrismFrame = evaluatePrismFrame('to-playing', 0);
  const frameListeners = new Set<(frame: PrismFrame) => void>();
  const getFrame = () => currentFrame;
  const subscribeFrame = (listener: (frame: PrismFrame) => void) => {
    frameListeners.add(listener);
    return () => { frameListeners.delete(listener); };
  };
  const notifyFrame = (next: PrismFrame) => {
    for (const listener of frameListeners) listener(next);
  };

  let rafId = 0;
  let startedAt = 0;
  let runToken = 0;

  let media: MediaQueryList | undefined;
  const reducedMotion = () => {
    if (typeof matchMedia !== 'function') return false;
    if (!media) {
      media = matchMedia('(prefers-reduced-motion: reduce)');
      media.addEventListener('change', onMediaChange);
    }
    return media.matches;
  };
  const onMediaChange = (event: MediaQueryListEvent) => {
    if (event.matches && active.value) cancel();
  };

  function cancel() {
    runToken += 1;
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
    rafId = 0;
    active.value = false;
    displayedScene.value = options.targetScene.value;
  }

  function start(nextDirection: PrismDirection, initialProgress = 0) {
    runToken += 1;
    const token = runToken;
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);

    direction.value = nextDirection;
    frozen.value = nextDirection === 'to-playing' ? options.calloutSource.value : null;

    const phases = prismPhases(nextDirection);
    const startProgress = Math.max(0, Math.min(1, initialProgress));
    const initial = evaluatePrismFrame(nextDirection, startProgress);
    currentFrame = initial;
    displayedScene.value = initial.displayedScene;
    active.value = true;
    notifyFrame(initial);
    const now0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    startedAt = now0 - startProgress * phases.totalMs;

    const tick = (now: number) => {
      if (token !== runToken || !active.value) return;
      const elapsed = Math.max(0, now - startedAt);
      const progress = Math.min(1, elapsed / phases.totalMs);
      const next = evaluatePrismFrame(nextDirection, progress);
      currentFrame = next;
      if (displayedScene.value !== next.displayedScene) displayedScene.value = next.displayedScene;
      notifyFrame(next);

      if (progress < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = 0;
        active.value = false;
        displayedScene.value = options.targetScene.value;
      }
    };

    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(tick);
    } else {
      cancel();
    }
  }

  watch(options.motionScope, () => {
    cancel();
  }, { flush: 'sync' });

  watch(options.targetScene, targetScene => {
    const decision = decidePrismTransition({
      displayedScene: displayedScene.value,
      targetScene,
      active: active.value,
      currentDirection: direction.value,
      currentFrame,
      motionReady: options.motionReady.value,
      reducedMotion: reducedMotion(),
    });
    if (decision.action === 'start') start(decision.direction, decision.initialProgress);
    else if (decision.action === 'cancel') cancel();
    else if (!active.value) displayedScene.value = targetScene;
  }, { flush: 'sync' });

  onUnmounted(() => {
    cancel();
    frameListeners.clear();
    media?.removeEventListener('change', onMediaChange);
  });

  return { displayedScene, active, direction, callout, getFrame, subscribeFrame };
}
