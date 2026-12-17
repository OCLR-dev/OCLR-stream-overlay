export type BpStepKind = 'ban' | 'pick';
export type BpActor = 'ban-first' | 'other-ban' | 'pick-first' | 'other-pick' | 'red' | 'blue';

export interface BpStep {
  kind: BpStepKind;
  actor: BpActor;
}

export interface ParsedBpRuleModel {
  valid: boolean;
  steps: BpStep[];
  alternate: BpActor | '';
}

export interface BpRuleTemplate {
  id: string;
  label: string;
  minBans: number;
  steps: BpStep[];
  alternate: BpActor | '';
}

export const MAX_BP_RULE_LINES = 40;

export const BP_ACTORS: readonly BpActor[] = [
  'ban-first',
  'other-ban',
  'pick-first',
  'other-pick',
  'red',
  'blue',
];

export const BP_RULE_TEMPLATES: readonly BpRuleTemplate[] = [
  {
    id: '1ban-alt',
    label: '各 1 Ban → 交替 Pick',
    minBans: 1,
    steps: [
      { kind: 'ban', actor: 'ban-first' },
      { kind: 'ban', actor: 'other-ban' },
    ],
    alternate: 'pick-first',
  },
  {
    id: '2ban-alt',
    label: '各 2 Ban → 交替 Pick',
    minBans: 2,
    steps: [
      { kind: 'ban', actor: 'ban-first' },
      { kind: 'ban', actor: 'other-ban' },
      { kind: 'ban', actor: 'ban-first' },
      { kind: 'ban', actor: 'other-ban' },
    ],
    alternate: 'pick-first',
  },
  {
    id: '1ban-1pick-2ban-alt',
    label: '1 Ban → 1 Pick → 2 Ban → 交替 Pick',
    minBans: 2,
    steps: [
      { kind: 'ban', actor: 'ban-first' },
      { kind: 'ban', actor: 'other-ban' },
      { kind: 'pick', actor: 'pick-first' },
      { kind: 'pick', actor: 'other-pick' },
      { kind: 'ban', actor: 'ban-first' },
      { kind: 'ban', actor: 'other-ban' },
    ],
    alternate: 'pick-first',
  },
  {
    id: '0ban-alt',
    label: '0 Ban · 交替 Pick',
    minBans: 0,
    steps: [],
    alternate: 'pick-first',
  },
];

const ACTOR_SET = new Set<string>(BP_ACTORS);

export function parseBpRuleText(value: string): ParsedBpRuleModel {
  if (typeof value !== 'string' || value.length > 4000) {
    return { valid: false, steps: [], alternate: '' };
  }
  const lines = value.split('\n').map(line => line.trim()).filter(Boolean);
  if (lines.length > MAX_BP_RULE_LINES) {
    return { valid: false, steps: [], alternate: '' };
  }
  const steps: BpStep[] = [];
  let alternate: BpActor | '' = '';
  for (let index = 0; index < lines.length; index++) {
    const [kind, actor, extra] = lines[index]!.toLowerCase().split(/\s+/);
    if (!kind || !actor || extra || !ACTOR_SET.has(actor)) {
      return { valid: false, steps: [], alternate: '' };
    }
    if (kind === 'alternate') {
      if (index !== lines.length - 1) return { valid: false, steps: [], alternate: '' };
      alternate = actor as BpActor;
    } else if (kind === 'ban' || kind === 'pick') {
      steps.push({ kind, actor: actor as BpActor });
    } else {
      return { valid: false, steps: [], alternate: '' };
    }
  }
  return { valid: true, steps, alternate };
}

export function serializeBpRuleModel(steps: readonly BpStep[], alternate: BpActor | ''): string {
  const lines = steps.map(step => `${step.kind} ${step.actor}`);
  if (alternate) lines.push(`alternate ${alternate}`);
  return lines.join('\n');
}

const ACTOR_PAIR: Record<BpActor, BpActor> = {
  'ban-first': 'other-ban',
  'other-ban': 'ban-first',
  'pick-first': 'other-pick',
  'other-pick': 'pick-first',
  red: 'blue',
  blue: 'red',
};

export function suggestNextActor(kind: BpStepKind, steps: readonly BpStep[]): BpActor {
  for (let i = steps.length - 1; i >= 0; i--) {
    if (steps[i]!.kind === kind) return ACTOR_PAIR[steps[i]!.actor];
  }
  return kind === 'ban' ? 'ban-first' : 'pick-first';
}

export function describeBpRule(value: string): string {
  const parsed = parseBpRuleText(value);
  if (!parsed.valid) return '文本格式待核对';
  if (!parsed.steps.length && !parsed.alternate) return '未配置';
  if (!parsed.steps.length && parsed.alternate) return '交替 Pick';
  if (parsed.alternate) return `${parsed.steps.length} 步 + 交替 Pick`;
  return `${parsed.steps.length} 步固定顺序`;
}
