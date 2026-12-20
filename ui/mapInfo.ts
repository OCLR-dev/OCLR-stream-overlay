import type { BeatmapStats, PoolEntry } from './session';
import type { ParameterMode } from './mapParameters';

export type DisplayMap = (PoolEntry & { checksum?: never }) |
  (Omit<PoolEntry, 'beatmapId'> & { beatmapId: null; checksum: string });

// Both outputs use this presentation contract; competition state stays in its adapter.
export interface MapInfoSource {
  shared: boolean;
  emptyTitle?: string;
  metadataEnabled?: boolean;
  artworkUrl?: string | null;
  currentMap: DisplayMap | null;
  pool?: ReadonlyArray<{ mod?: string | null }>;
  mod?: string;
  parameterMode: ParameterMode;
  mapParameters: { id: number | null; checksum?: string | null; stats: BeatmapStats | null; time: { lastObject: number | null } } | null;
  pickTeam?: string | null;
  pickTeamName?: string | null;
  warmup?: boolean;
  ex?: boolean;
  exTeam?: string;
  exLabel?: string;
  exTitle?: string;
}
