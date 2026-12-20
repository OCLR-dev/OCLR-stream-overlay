<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ArrowDown, ArrowUp, Plus, RotateCcw, Trash2 } from '@lucide/vue';
import ControlSelect from './ControlSelect.vue';
import {
  BP_RULE_TEMPLATES,
  MAX_BP_RULE_LINES,
  parseBpRuleText,
  serializeBpRuleModel,
  suggestNextActor,
  type BpActor,
  type BpRuleTemplate,
  type BpStep,
  type BpStepKind,
} from '../bpRuleBuilder';

const props = defineProps<{
  modelValue: string;
  disabled?: boolean;
  hint?: string;
  banCount?: number;
  redName?: string;
  blueName?: string;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: string];
  commit: [immediate: boolean];
}>();

const rawOpen = ref(false);
const parsed = computed(() => parseBpRuleText(props.modelValue));
const steps = computed(() => parsed.value.steps);
const alternate = computed(() => parsed.value.alternate);
const totalLines = computed(() => steps.value.length + (alternate.value ? 1 : 0));
const canAddStep = computed(() => !props.disabled && parsed.value.valid && totalLines.value < MAX_BP_RULE_LINES);

watch(() => parsed.value.valid, valid => {
  if (!valid) rawOpen.value = true;
});

const actorOptions = computed(() => {
  const redLabel = props.redName?.trim() ? `红队（${props.redName.trim()}）` : '红队';
  const blueLabel = props.blueName?.trim() ? `蓝队（${props.blueName.trim()}）` : '蓝队';
  return [
    { value: 'ban-first' as BpActor, label: '先 Ban 方（Roll）' },
    { value: 'other-ban' as BpActor, label: '后 Ban 方（Roll）' },
    { value: 'pick-first' as BpActor, label: '先 Pick 方（Roll）' },
    { value: 'other-pick' as BpActor, label: '后 Pick 方（Roll）' },
    { value: 'red' as BpActor, label: redLabel },
    { value: 'blue' as BpActor, label: blueLabel },
  ];
});

function applyModel(nextSteps: BpStep[], nextAlternate: BpActor | '') {
  emit('update:modelValue', serializeBpRuleModel(nextSteps, nextAlternate));
  emit('commit', true);
}

function addStep(kind: BpStepKind) {
  if (!canAddStep.value) return;
  const actor = suggestNextActor(kind, steps.value);
  applyModel([...steps.value, { kind, actor }], alternate.value);
}

function updateStepKind(index: number, value: string | number) {
  const kind = String(value);
  if (kind !== 'ban' && kind !== 'pick') return;
  const next: BpStep[] = steps.value.map((step, i) => (i === index ? { ...step, kind } : step));
  applyModel(next, alternate.value);
}

function updateStepActor(index: number, value: string | number) {
  const actor = String(value);
  if (!actorOptions.value.some(opt => opt.value === actor)) return;
  const next: BpStep[] = steps.value.map((step, i) => (i === index ? { ...step, actor: actor as BpActor } : step));
  applyModel(next, alternate.value);
}

function moveStep(index: number, delta: -1 | 1) {
  const target = index + delta;
  if (target < 0 || target >= steps.value.length) return;
  const next = [...steps.value];
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved!);
  applyModel(next, alternate.value);
}

function removeStep(index: number) {
  applyModel(steps.value.filter((_, i) => i !== index), alternate.value);
}

function setAlternate(value: string | number) {
  const text = String(value);
  const next = text === '' ? '' : (text as BpActor);
  if (next && !alternate.value && steps.value.length >= MAX_BP_RULE_LINES) return;
  applyModel([...steps.value], next);
}

function applyTemplate(template: BpRuleTemplate) {
  if (props.disabled) return;
  applyModel(template.steps.map(step => ({ ...step })), template.alternate);
}

function clearRule() {
  if (props.disabled) return;
  applyModel([], '');
}

function onRawInput(event: Event) {
  emit('update:modelValue', (event.target as HTMLTextAreaElement).value);
  emit('commit', false);
}

function onRawBlur() {
  emit('commit', true);
}
</script>

<template>
  <div class="bp-rule-builder">
    <div class="bp-template-bar" role="group" aria-label="常见 BP 顺序模板">
      <span class="bp-template-label">快速填入</span>
      <button
        v-for="tpl in BP_RULE_TEMPLATES"
        :key="tpl.id"
        type="button"
        class="bp-template-btn"
        :disabled="disabled || (banCount !== undefined && tpl.minBans > banCount)"
        :title="banCount !== undefined && tpl.minBans > banCount ? `需要每队至少 ${tpl.minBans} 个 Ban 位` : ''"
        @click="applyTemplate(tpl)"
      >
        {{ tpl.label }}
      </button>
      <button
        v-if="modelValue.trim()"
        type="button"
        class="bp-template-btn bp-clear-btn"
        :disabled="disabled"
        @click="clearRule"
      >
        <RotateCcw :size="13" aria-hidden="true" />清空
      </button>
    </div>

    <p v-if="!parsed.valid" class="operator-error" role="alert">
      当前原始文本格式无法解析，请在下方「原始文本」修正或点上方「清空」重新编排。
    </p>

    <template v-else>
      <div v-if="steps.length" class="bp-step-list" role="list" aria-label="BP 固定步骤">
        <div v-for="(step, index) in steps" :key="index" class="bp-step-row" role="listitem">
          <span class="bp-step-index" aria-hidden="true">{{ index + 1 }}</span>
          <ControlSelect
            :value="step.kind"
            :aria-label="`第 ${index + 1} 步动作`"
            :disabled="disabled"
            @change="value => updateStepKind(index, value)"
          >
            <option value="ban">Ban（禁图）</option>
            <option value="pick">Pick（选图）</option>
          </ControlSelect>
          <ControlSelect
            :value="step.actor"
            :aria-label="`第 ${index + 1} 步执行方`"
            :disabled="disabled"
            @change="value => updateStepActor(index, value)"
          >
            <option v-for="opt in actorOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
          </ControlSelect>
          <div class="bp-step-actions">
            <button
              type="button"
              class="bp-icon-btn"
              :disabled="disabled || index === 0"
              :aria-label="`将第 ${index + 1} 步上移`"
              title="上移"
              @click="moveStep(index, -1)"
            >
              <ArrowUp :size="14" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="bp-icon-btn"
              :disabled="disabled || index === steps.length - 1"
              :aria-label="`将第 ${index + 1} 步下移`"
              title="下移"
              @click="moveStep(index, 1)"
            >
              <ArrowDown :size="14" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="bp-icon-btn bp-icon-danger"
              :disabled="disabled"
              :aria-label="`删除第 ${index + 1} 步`"
              title="删除"
              @click="removeStep(index)"
            >
              <Trash2 :size="14" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
      <p v-else class="bp-empty-note">当前未添加固定步骤；可点下方按钮逐条编排，或选用上方模板。</p>

      <div class="bp-add-bar">
        <button type="button" class="bp-add-btn" :disabled="!canAddStep" @click="addStep('ban')">
          <Plus :size="14" aria-hidden="true" />添加 Ban
        </button>
        <button type="button" class="bp-add-btn" :disabled="!canAddStep" @click="addStep('pick')">
          <Plus :size="14" aria-hidden="true" />添加 Pick
        </button>
        <span class="bp-step-count">{{ totalLines }} / {{ MAX_BP_RULE_LINES }} 步</span>
      </div>

      <label class="bp-alternate-field">
        以上步骤完成后
        <ControlSelect
          :value="alternate"
          aria-label="固定步骤完成后的循环方式"
          :disabled="disabled || (!alternate && steps.length >= MAX_BP_RULE_LINES)"
          @change="setAlternate"
        >
          <option value="">不循环（固定步骤用尽后等待）</option>
          <option v-for="opt in actorOptions" :key="opt.value" :value="opt.value">
            从「{{ opt.label }}」起自动交替 Pick
          </option>
        </ControlSelect>
      </label>
    </template>

    <span class="operator-hint">{{ hint || '未配置时自由操作，不套用固定默认顺序。' }}</span>

    <details class="bp-raw-details" :open="rawOpen" @toggle="rawOpen = ($event.target as HTMLDetailsElement).open">
      <summary>查看 / 粘贴原始文本规则</summary>
      <p class="operator-hint">每行一个动作：ban、pick，后接 red、blue、ban-first、other-ban、pick-first 或 other-pick；最后一行可用 alternate 加队伍。</p>
      <textarea
        :value="modelValue"
        aria-label="BP 顺序原始文本"
        rows="5"
        maxlength="4000"
        spellcheck="false"
        placeholder="等待赛事规则；此处没有默认顺序"
        :disabled="disabled"
        @input="onRawInput"
        @blur="onRawBlur"
      />
    </details>
  </div>
</template>

<style scoped>
.bp-rule-builder {
  display: grid;
  gap: 10px;
}

.bp-template-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.bp-template-label {
  font-size: 12px;
  color: var(--op-muted);
  margin-right: 2px;
}

.bp-template-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 9px;
  font-size: 12px;
  min-height: 28px;
}

.bp-clear-btn {
  margin-left: auto;
}

.bp-step-list {
  display: grid;
  gap: 6px;
}

.bp-step-row {
  display: grid;
  grid-template-columns: 28px minmax(112px, 0.7fr) minmax(150px, 1.3fr) auto;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid var(--op-line);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.025);
}

.bp-step-index {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--op-purple, #e8675b) 16%, transparent);
  color: var(--op-purple, #e8675b);
  font-size: 12px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.bp-step-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.bp-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  min-height: 30px;
  padding: 0;
}

.bp-icon-danger:hover:not(:disabled) {
  border-color: rgba(245, 117, 138, 0.55);
  color: #ffb8c5;
}

.bp-empty-note {
  margin: 0;
  padding: 10px 12px;
  border: 1px dashed var(--op-line);
  border-radius: 8px;
  font-size: 12px;
  color: var(--op-muted);
}

.bp-add-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.bp-add-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 11px;
  font-size: 12px;
  min-height: 30px;
}

.bp-step-count {
  margin-left: auto;
  font-size: 12px;
  color: var(--op-muted);
  font-variant-numeric: tabular-nums;
}

.bp-alternate-field {
  margin: 0;
}

.bp-raw-details {
  border-top: 1px solid var(--op-line);
  padding-top: 8px;
}

.bp-raw-details summary {
  cursor: pointer;
  font-size: 12px;
  color: var(--op-muted);
  user-select: none;
}

.bp-raw-details > p {
  margin: 8px 0 6px;
}

@media (max-width: 680px) {
  .bp-step-row {
    grid-template-columns: 24px 1fr;
  }
  .bp-step-actions {
    grid-column: 1 / -1;
    justify-content: flex-end;
  }
}
</style>
