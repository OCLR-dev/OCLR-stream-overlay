import type { Session } from './session';
import type { Scene } from './model';

function tiedScore(scores?: { left: number | null; right: number | null } | null) {
  if (!scores) return false;
  return typeof scores.left === 'number' && typeof scores.right === 'number' &&
    Number.isSafeInteger(scores.left) && scores.left >= 0 && scores.left === scores.right;
}

// Describe the observed state, independently of the page the operator selected.
// These hints guide direct, non-blocking v3 actions without inferring a match.
export function operatorNextStep(
  s: Session | undefined,
  panel: Scene,
  connection: string,
  hasScores: boolean,
  target: number,
  selectedMap?: string,
  ipc?: number | null,
  roomScores?: { left: number | null; right: number | null } | null,
) {
  if (connection !== 'synced' || !s) return '控制台正在重连，请等连接恢复后核对最近操作。';
  if (s.paused) return '播出已暂停，准备好后点击「返回原画面」。';
  if (panel === 'pause') return '当前展示暂停画面，可按现场情况切回所需画面。';
  if (panel === 'waiting') return '队伍名单按 tosu 房间 UID 匹配自动高亮；就绪由导播确认，按现场安排开始 Roll。';
  if (panel === 'roll' && s.match.stage === 'exhibition') {
    if (s.bpCursor?.mode === 'manual' || s.bpCursor?.current?.kind === 'ban') {
      return '本场已调整禁选顺序，可到图池查看当前顺位。';
    }
    return s.roll.pickFirst
      ? `表演赛默认轮流选图，先选队伍为${s.match.teams[s.roll.pickFirst].name}。`
      : '表演赛默认轮流选图，请按 Roll 结果选择先 Pick 的队伍。';
  }
  if (panel === 'roll') {
    return s.roll.pickFirst && s.roll.banFirst
      ? '先手已记录，可切到图池进行 Ban／Pick。'
      : '记录 Roll 点数与先 Ban、先 Pick 队伍，已有比赛可直接切到现场画面。';
  }
  if (panel === 'victory') {
    if (s.winnerConfirmed) {
      if (s.winner === null) return '表演赛平局已确认并展示，核对无误后可存档并准备下一场。';
      return `已确认 ${s.match.teams[s.winner].name} 为胜方${s.winnerForced ? '（强制确认）' : ''}，核对无误后可存档并准备下一场。`;
    }
    return '核对最终比分与胜方，确认后展示 Winner；如对手弃赛可使用强制确认。';
  }

  const matchPanel = panel === 'playing' || panel === 'mappool';
  const exEnabled = s.match.custom
    ? s.match.exEnabled === true && Number.parseInt(s.match.mode, 10) >= 2
    : !s.exhibition;
  const regularReachedTarget = !s.exhibition && target > 0 && Object.values(s.series).some(score => score >= target);
  const tiebreakerScore = !s.exhibition && target > 0 && s.series.a === target - 1 && s.series.b === target - 1;

  if (ipc === 3) {
    if (panel === 'mappool') return '本图正在比赛，可切到 Playing 查看实时队分，结束后再继续 Ban／Pick。';
    if (s.skipNextAutoAward) return '本图正在比赛（已跳过本局自动计胜），结束后请在下方手动记录赛果或调整系列分。';
    return exEnabled
      ? '本图正在比赛，等待正常结算；也可随时调整系列分、开关 EX 或跳过本局自动计胜。'
      : '本图正在比赛，等待正常结算；也可随时调整系列分或跳过本局自动计胜。';
  }

  if (ipc === 4) {
    if (tiedScore(roomScores)) {
      if (s.match.exhibition?.tiedMapPolicy === 'count_as_draw') {
        return '本图队分相同，本场允许逐图平局。请与裁判核对后，在 Playing 点击「记录本图平局」。';
      }
      return '本图队分相同，暂不自动计胜。请按裁判决定重新开打，或手动记录本图赛果。';
    }
    if (s.skipNextAutoAward) return '本图已结束（已跳过自动计胜），请在 Playing 手动记录赛果或调整系列比分。';
    if (matchPanel && s.exhibition?.complete) {
      return s.exhibition.draw || s.exhibition.winner
        ? '表演赛已达到结束条件，请核对后展示最终结果。'
        : '已完成指定图数，赛制未允许全场平局，请按裁判结果核对比分。';
    }
    if (matchPanel && regularReachedTarget) return '系列比分已到先胜目标，请核对后展示 Winner。';
    if (!s.activePick && s.mapResults.length > 0 && panel === 'playing' && s.auto.scenes) {
      return '结算展示中，房间回到准备后将自动回到图池；发现误判可改分、删分或一键重赛。';
    }
    if (s.match.exhibition && !s.match.exhibition.autoResults) {
      return '本图已结束，请在 Playing 按裁判核对的结果手动记分或调整系列比分。';
    }
    return s.auto.results
      ? '本图已结束，等待自动计胜；需要修正时可直接调整系列分或手动记录单图战报。'
      : '本图已结束，自动计胜已关闭，请在 Playing 核对后手动记胜或调整系列比分。';
  }

  if (matchPanel && s.exhibition?.complete) {
    return s.exhibition.draw || s.exhibition.winner
      ? '表演赛已达到结束条件，请核对后展示最终结果。'
      : '已完成指定图数，赛制未允许全场平局，请按裁判结果核对比分。';
  }
  if (matchPanel && regularReachedTarget) return '系列比分已到先胜目标，请核对后展示 Winner。';

  if (tiebreakerScore) {
    return exEnabled
      ? '已达决胜比分，停止普通 Pick 分配；裁判在房间载入 TB 开打后自动切屏并计胜（TB 禁 EX）。'
      : '已达决胜比分，停止普通 Pick 分配；裁判在房间载入 TB 开打后自动切屏并计胜。';
  }

  if (s.activePick) {
    const picked = s.pool.find(e => e.id === s.activePick!.entryId);
    const label = picked?.label || '本图';
    const teamName = s.match.teams[s.activePick.team].name;
    if (s.activePick.started) {
      return panel === 'mappool'
        ? `${label}（${teamName} Pick）已开打，可切到 Playing 查看队分。`
        : exEnabled
          ? `${label}（${teamName} Pick）进行中，可在下方随时记录战报、调整系列分或开关 EX。`
          : `${label}（${teamName} Pick）进行中，可在下方随时记录战报或调整系列分。`;
    }
    return exEnabled
      ? `已选 ${label}（${teamName} Pick），等待开打；开打前可直接更换选图或开启 EX。`
      : `已选 ${label}（${teamName} Pick），等待开打；开打前可直接更换选图。`;
  }

  if (panel === 'mappool') {
    if (!s.pool.length) return '本场尚无图池，请在「比赛配置」选择或录入本场图池。';
    if (s.pool.find(e => e.id === selectedMap)?.mod === 'TB') {
      return 'TB 不可 Ban 也不需标记普通 Pick；达到决胜比分后在房间载入 TB 开打即可。';
    }
    if (s.bpCursor?.current) {
      const action = s.bpCursor.current;
      const actionText = action.kind === 'ban'
        ? `Ban${action.slot == null ? '' : ` ${action.slot + 1}`}`
        : 'Pick';
      return `当前 BP 顺位：${s.match.teams[action.team].name} ${actionText}；房间换图自动记录，也可点击任意谱面直接操作。`;
    }
    return '点击任意谱面可直接 Ban / Pick / 清除，中途加入无需补录之前的操作。';
  }

  if (hasScores) return '房间队分正在显示，可继续播出，结束后记录战报或直接调整系列比分。';
  return '等待比赛开始；需要选图时切到图池点击谱面，或随时在下方调整系列比分与战报。';
}
