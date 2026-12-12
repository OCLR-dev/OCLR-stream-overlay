# 分数与自动流程架构重构（Schema v3 后端契约）

## 一、设计目标

拆除原强耦合的 `rounds` 状态机（`prepared → playing → ranking → recorded / void`）、`incident` 全局阻塞锁、`seriesAdjustment` 派生差值、`poolMarks` 双轨覆盖层及配套恢复补丁模块（`spectator-recovery.js`、`ready-return-recovery.js`、`series-correction.js`、`roomReview()`、`winnerTimer`）。

核心原则：

- **扁平状态**：系列比分、Ban/Pick 标记与逐图战报各自独立持久化，任一环节的人工修改都不被其他状态阻塞。
- **非阻塞自动观察**：连续性状态仅保存在内存 volatile 中，断线、重启、中途 abort 或结算续变均自动建立新基线或非阻塞撤回，不引入全局锁。
- **OCLR 特色解耦叠加**：EX 4v4→3v3 6 路计分与剩余次数、FM EZ × 1.5、Roll 驱动的 S11 BP 顺位游标、表演赛赛制、Winner 战报与 OBS 录像自动打点均作为不阻塞主流程的独立能力保留。

---

## 二、Schema v3 会话状态契约

### 1. 持久化字段

```ts
interface SessionV3 {
  schema: 3;
  id: string;
  version: number;
  match: MatchMetadata;              // title, edition, fixtureId, poolId, provenance, stage, mode, source, teams, roundName?, exhibition?
  pool: PoolEntry[];

  // 一等系列比分与图池单一真相源
  series: { a: number; b: number };
  bans: { a: [string | null, string | null]; b: [string | null, string | null] };
  emptyBans: { a: [boolean, boolean]; b: [boolean, boolean] };
  picks: Record<string, { team: 'a' | 'b'; at: string; source: 'manual' | 'room-map' }>;
  activePick: { entryId: string; team: 'a' | 'b'; at: string; started: boolean } | null;

  // 逐图战报
  mapResults: MapResult[];

  // 轻量 BP 顺位游标（永不阻塞人工操作）
  bpCursor: {
    mode: 'roll' | 'manual';
    banFirst: 'a' | 'b' | null;
    pickFirst: 'a' | 'b' | null;
    current: BpAction | null;
    queue: BpAction[];
    nextPair: number;
  } | null;

  // EX、暂停、胜方与一次性跳过自动计胜
  ex: { team: 'a' | 'b' | null; remaining: { a: number; b: number } };
  pauseType: 'normal' | 'technical' | 'tactical';
  pauseTeam: 'a' | 'b' | null;
  winner: 'a' | 'b' | null;
  winnerConfirmed: boolean;
  winnerForced?: boolean;
  skipNextAutoAward: boolean;

  // 通用播出与会话字段
  ready: { a: boolean; b: boolean };
  roll: { a: number | null; b: number | null; winner: 'a' | 'b' | null; pickFirst: 'a' | 'b' | null; banFirst: 'a' | 'b' | null };
  warmup: boolean;
  scene: 'waiting' | 'roll' | 'mappool' | 'playing' | 'victory' | 'pause';
  returnScene: string | null;
  paused: boolean;
  pauseTimer: { durationSeconds: number; endsAt: number } | null;
  resumeAt: number | null;
  sceneOverride: { scene: string; until: 'next-match-event' } | null;
  auto: {
    bp: boolean;
    scenes: boolean;
    results: boolean;
    profile: 'unverified' | 'stable-tourney';
    left: string;
    right: string;
    mapDebounceMs: number;
    rankingDebounceMs: number;
  };
  history: HistoryEntry[];
  undo: UndoEntry[];
  commandIds: string[];
}

interface MapResult {
  id: string;
  entryId: string | null;
  beatmapId: number | null;
  mod: string | null;
  label: string;
  title: string;
  pickedBy: 'a' | 'b' | null;
  winner: 'a' | 'b' | null;          // 表演赛 count_as_draw 时可为 null
  exTeam: 'a' | 'b' | null;
  finalScore: { a: number; b: number } | null;
  scoreCalculation?: ScoreCalculation;
  source: 'tosu' | 'manual';
  counted: boolean;                  // 本条战报是否对 series[winner] 贡献了 +1
  exDeducted: 'a' | 'b' | null;      // 本条战报是否自动扣除了对应队伍 1 次 EX
  at: string;
}

interface BpAction {
  kind: 'ban' | 'pick';
  team: 'a' | 'b';
  slot: 0 | 1 | null;
  ordinal?: number;
}
```

### 2. 已移除字段与模块

- **移除字段**：`rounds`、`currentRoundId`、`currentSelectionId`、`selections`、`results`、`pendingResults`、`seriesAdjustment`、`incident`、`poolMarks`、`poolChoice`、`bpHistory`、`planVerification`、`winnerPending`、`exRevision`、`arrived`、`phase`、`action`、`queue`、`bpFlow`、`rules`、`automationVersion`。
- **删除模块**：`server/session/spectator-recovery.js`、`server/session/ready-return-recovery.js`、`server/session/series-correction.js`。
- **移除应用层状态**：`SessionApplication.roomReview()`、`SessionApplication.winnerTimer`、`snapshot().roomReview`、`snapshot().canConfirmReplayFinish`。

---

## 三、命令契约（`POST /api/session/command`）

### 1. 比分与战报命令

| 命令 | Payload | 行为 |
| --- | --- | --- |
| `set-series` | `{ a, b }` 或 `{ team, delta }` | 自动夹紧到赛制范围（正赛 `0..target`；表演赛 `fixed_maps` 满足 `a + b + drawnMaps <= count`），无需原因，不修改 `mapResults`；若不再满足已确认胜方条件，仅取消 `winnerConfirmed` 与 `winner`（不强制切场景）。 |
| `record-map-result` | `{ entryId?, beatmapId?, mod?, label?, title?, pickedBy?, winner, exTeam?, finalScore?, scoreCalculation? }` | 若 `entryId` 非空且 `mapResults` 已存在同 `entryId` 记录，先回退旧记录 `counted` 的 1 分与 `exDeducted` 的 1 次 EX 后覆盖；未达赛制终局时 `series[winner] + 1`（`counted: true`）；当前 `ex.team` 开启且剩余次数 > 0 时自动 `remaining - 1`（`exDeducted: ex.team`）；若 `bpCursor` 处于挂起状态则推进下一顺位。 |
| `update-map-result` | `{ id, winner?, pickedBy?, finalScore?, exTeam? }` | 修改单图胜方时，若原记录 `counted === true` 则旧胜方 `−1`、新胜方 `+1`（夹紧 `[0, target]`）；支持表演赛平局与胜方互转；同步校验 `winnerConfirmed`。 |
| `delete-map-result` | `{ id }` | 删除战报，并按 `counted` / `exDeducted` 退回 1 分与 1 次 EX，同步校验 `winnerConfirmed`。 |
| `replay-last-map` | `{}` | 弹出最后一条战报，退回 `counted` 1 分与 `exDeducted` 1 次 EX，恢复 `ex.team` 与未开打的 `activePick`（保留 `picks` 标记、不推进 `bpCursor`；若已推进则将 `bpCursor.current` 退回队列首部）。 |

### 2. 图池与 BP 游标命令

| 命令 | Payload | 行为 |
| --- | --- | --- |
| `apply-pool-action` | `{ entryId, action: 'ban' \| 'pick' \| 'clear', team?, slot? }` | 一击应用 Ban/Pick/清除，自动清理同图互斥标记（含旧 Ban 槽、`picks`、`activePick`）；Ban 校验 TB 禁止与同队 HD/HR/DT 不重复；Pick 更新 `picks` 与 `activePick` 并挂起匹配顺位的 `bpCursor.current`。 |
| `set-ban-slot` | `{ team, slot: 0 \| 1, entryId: string \| null, empty?: boolean }` | 直接写入或清空指定 Ban 槽（自动清理同图互斥标记），若命中当前 `bpCursor` Ban 动作则自动推进。 |
| `skip-ban` | `{ team?, slot?, reason? }` | 标记空 Ban（未传 `team/slot` 时取当前 `bpCursor` Ban 动作），无需强制填原因，命中游标时自动推进。 |
| `set-bp-cursor` | `{ clear: true }` 或 `{ current, queue?, mode?, banFirst?, pickFirst?, nextPair? }` | 手动设置或清空 BP 顺位游标。 |

### 3. EX、播出控制与比赛配置命令

| 命令 | Payload | 行为 |
| --- | --- | --- |
| `set-ex` | `{ team?: 'a' \| 'b' \| null, remaining?: { a, b } }` | 非表演赛、非 TB 随时可开关 EX 并调整剩余次数（`0..2`）。 |
| `set-skip-auto-award` | `{ skip: boolean }` | 设置一次性跳过本局自动计胜；离开 Ranking 后自动复位为 `false`。 |
| `display` | `{ scene }` | 手动覆盖播出画面（`waiting \| roll \| mappool \| playing \| victory`），设置 `sceneOverride` 至下一次有效比赛事件。 |
| `pause` | `{ kind?: 'normal' \| 'technical' \| 'tactical', team?: 'a' \| 'b' \| null }` | 进入暂停并保留 `returnScene`；`tactical` 时记录 `pauseTeam`，其他类型清空 `pauseTeam = null`。 |
| `pause-timer` | `{ seconds }` 或 `{ clear: true }` | 设置或清除暂停倒计时（到期不自动返场）。 |
| `resume-soon` / `resume` | `{}` | 10 秒倒计时返场或立即返场，恢复 `returnScene` 并清空 `pauseTeam`。 |
| `warmup` | `{ enabled: boolean }` | 切换热身模式（热身期间暂停自动 BP、切屏与自动计胜）。 |
| `winner` | `{ team: 'a' \| 'b' \| null, force?: boolean }` | 确认胜方或表演赛平局并切至 `victory`，写入 `WinnerConfirmed` 事件；`force: true` 允许弃赛提前指定胜方。 |
| `ready` | `{ team, ready: boolean }` | 更新队伍就绪状态。 |
| `set-roll` | `{ a?, b?, winner?, pickFirst?, banFirst? }` | 更新 Roll 点数与先手；未开始 BP 且未切换为手动游标时，自动按规则生成 `bpCursor`（正赛 S11 `Ban1 → Pick1 → Ban2 → 交替 Pick`；表演赛仅交替 Pick）。 |
| `setting` / `set-stage` / `auto` / `setup` / `update-setup` / `import-streaming` / `clear-records` / `next-match` / `undo` | 同原配置语义 | 保留导入、设置同步、初始化存档与最多 20 步撤销；`import-streaming` 的初始化检查按 v3 字段判定。 |

---

## 四、非阻塞自动观察器与特色模块

### 1. `server/session/automation.js`（四条解耦管线）

所有连续性状态（`baseline`、`pendingMap`、`activeRun`、`scoreCandidate`、`presentation`、`suppressRoomReturn`）仅存内存，重启或断线重建基线且不阻塞流程：

1. **房间绑定**：收到 `tosuRoomTeams(frame)` 即同步 `auto.profile = 'stable-tourney'`、`auto.left/right` 及 `match.teams.a/b.name`，绝不触发 hold/incident。
2. **自动 BP（`auto.bp`，400ms 且 ≥ 2 帧防抖）**：
   - `Idle/Ready` 下若存在未开打的 `activePick`（`!activePick.started`）且房间换为图池内另一张可用非 TB 谱面，自动替换为新 `activePick` 与 `picks`、清空 `ex.team` 并重置 7.5 秒切屏计时。
   - 否则按 `bpCursor.current` 应用；达到正赛决胜比分（如 `5:5` / `6:6`）时停止普通 Pick 分配，TB 选图开打直接切 Playing 并自动计胜。
3. **自动切屏（`auto.scenes`）**：
   - `PickSceneDelay` 按 `activePick`（`!started`）驱动 7.5 秒自动切 Playing；大厅推送该谱面重置计时。
   - 进入 `Playing(3)` 标记 `activePick.started = true` 并切至 `playing`。
   - 离开 `Ranking(4)` 返回 `Idle/Ready(1/2)` 时：清空内存 `activeRun`、自动复位 `ex.team = null` 与 `skipNextAutoAward = false`、清空 `activePick`；未达终局时切回 `mappool` 并推进挂起的 `bpCursor`（若刚执行 `replay-last-map` 则抑制本次退出清理，保留恢复的 EX 与 `activePick`）。
4. **自动计胜（`auto.results`）**：
   - 非 Warm-up、非暂停、未达终局、`!skipNextAutoAward` 时，观测到连续 `Ready(1/2) → Playing(3) → Ranking(4)` 且 Ranking 与分数均稳定 ≥ 250ms（≥ 2 帧）即自动计胜。
   - 图池校验：`pool.length > 0` 时需匹配唯一图池条目（`activePick` 优先消歧），池外谱面跳过；`pool.length === 0` 时直接放行；漏标 Pick 照常计胜（`pickedBy: null`）。
   - 中途 abort（`Playing → Idle/Ready` 未进 Ranking）：重置内存 `activeRun`，保留 `ex.team` 与 `activePick`，重新开打零操作恢复。
   - 结算续变自动撤回：同一 Ranking 帧若在自动计胜后出现同批客户端新的正分数或 FM Mods 变化（排除 `scoreVisible: false` 且 `0:0` 的显示清理），自动撤回该次 1 分、战报与 `exDeducted` EX，写入非阻塞提示且不锁任何流程。

### 2. EX / FM EZ / OBS 录像打点

- **`server/session/ex-scoring.js`**：按 `mode === '4v4' && state.ex.team && entry?.mod !== 'TB'` 与当前内存 `activeRun` 观测开打清零（Client 0–2 / 4–6）与 Ranking 全员 `judgements === objectCount`，允许 ScoreV2 精度回落并拦截判定回退与清零残帧。房间切换至其他非 `activePick` `beatmapId`、TB 或离开 Ranking 时自动关闭 `ex.team = null`。
- **`server/session/scoring.js`**：按图池匹配（`activePick` 消歧）独立核算 FM EZ × 1.5（按人四舍五入），并与 EX 6 路计分叠加。
- **`server/obs/recording-timeline.js`**：按 `Ready(1/2) → Playing(3)`（允许中间经过 `Loading(0)`）结合图池匹配写入「`<标签> 开打`」；同房间同槽位在 Panic 后恢复时沿用首次打点。进入 Ranking、产生新的本图赛果或收到 `MapReplayRequested` 后，同图再次实际开打才标「`<标签> 重赛开打`」；按 `WinnerConfirmed` 写入「`Winner · <队名> a–b`」或「`全场平局 a–b`」。
- **`server/obs/controller.js` & `src/playing-layout.js`**：`currentPoolEntry(session, liveBeatmapId)` 优先读取 `activePick`，其次按实时 `beatmapId` 匹配图池，自动在 TB 时切回常规 8 路布局。

---

## 五、旧会话单向迁移（`server/session/records.js`）

- **`migrateToV3(input)`**：幂等升级 `schema: 1 / 2` 会话（连同 `undo` 栈逐项升级）：
  - `series` ← 原 `recorded` rounds 胜场 + `seriesAdjustment`。
  - `mapResults` ← 原 `recorded` rounds（若 v2 `selections[selectionId].consumption` 的 `revision` 与 `exRevision[team]` 仍一致则保留 `exDeducted: team`，未知或已人工改过剩余次数则记为 `exDeducted: null`）。
  - `bans` / `emptyBans` / `picks` ← 合并原 `bans`、非 `void` rounds 与 `poolMarks` 最终可见状态；`activePick` 取原 `prepared/playing` 的 `currentRound`。
  - `bpCursor` ← 原 `action` / `queue` / `bpFlow`；`ex.remaining` 保留；`winner / winnerConfirmed` 保留已确认结果并丢弃 `winnerPending`；旧 `locked` 显式暂停与 `map-result` 场景自动升级；所有废弃字段移除。
- **`validateSessionV3(session)`**：校验顶层与全部 `undo` 域结构，拒绝任何遗留废弃字段。
- **`SessionStore.open(file)`**：支持读取 `schema: 1 / 2 / 3`；对 `1 / 2` 文件在升级前写入 `.schema-<n>-<sha256前12位>.bak` 备份。
