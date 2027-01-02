import type { GenerationUsage } from './contracts.ts';

export const ANTIGRAVITY_MAX_TEXT_BYTES = 262_144;
export const ANTIGRAVITY_MAX_FRAME_BYTES = 262_144;

export type DecodedAntigravityFrame =
  | { kind: 'init'; conversationId: string; permissionMode: string | null }
  | { kind: 'user_input'; conversationId: string; stepIndex: number | null; state: string }
  | {
      kind: 'agent_response';
      conversationId: string;
      stepIndex: number | null;
      state: string;
      textDelta: string;
      thinkingDelta: string;
      usage: GenerationUsage;
    }
  | {
      kind: 'result';
      conversationId: string;
      status: 'SUCCESS' | 'ERROR' | 'CANCELLED' | string;
      response: string;
      error: string | null;
      finishReason: string | null;
      durationSeconds: number | null;
      usage: GenerationUsage;
    }
  | { kind: 'unsupported'; event: string; stepType: string | null };

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNonNegInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function readUsage(raw: unknown): GenerationUsage {
  if (!isObj(raw)) return {};
  const usage: GenerationUsage = {};
  if (raw.input_tokens !== undefined) {
    if (!isNonNegInt(raw.input_tokens)) throw Error('invalid Antigravity input_tokens');
    usage.inputTokens = raw.input_tokens;
  }
  if (raw.output_tokens !== undefined) {
    if (!isNonNegInt(raw.output_tokens)) throw Error('invalid Antigravity output_tokens');
    usage.outputTokens = raw.output_tokens;
  }
  if (raw.cache_read_tokens !== undefined) {
    if (!isNonNegInt(raw.cache_read_tokens)) throw Error('invalid Antigravity cache_read_tokens');
    usage.cachedInputTokens = raw.cache_read_tokens;
  }
  return usage;
}

function readDurationNs(rawSeconds: unknown): number | undefined {
  if (rawSeconds === undefined || rawSeconds === null) return undefined;
  if (typeof rawSeconds !== 'number' || !Number.isFinite(rawSeconds) || rawSeconds < 0) {
    throw Error('invalid Antigravity duration_seconds');
  }
  return Math.round(rawSeconds * 1_000_000_000);
}

function readBoundedText(value: unknown, label: string): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > ANTIGRAVITY_MAX_TEXT_BYTES) {
    throw Error(`invalid Antigravity ${label}`);
  }
  return value;
}

function readConversationId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256 || value.includes('\0')) {
    throw Error('invalid Antigravity conversation_id');
  }
  return value;
}

/** Encode one user turn for `agy --input-format stream-json`. */
export function encodeAntigravityUserFrame(prompt: string, maxPromptBytes = 32_768): string {
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.includes('\0')) {
    throw Error('invalid Antigravity prompt');
  }
  if (Buffer.byteLength(prompt, 'utf8') > maxPromptBytes) {
    throw Error('Antigravity prompt too large');
  }
  return `${JSON.stringify({ event: 'user', message: { role: 'user', content: prompt } })}\n`;
}

/** Strict fail-closed decoder for `agy --output-format stream-json` NDJSON frames. */
export function decodeAntigravityFrame(raw: unknown): DecodedAntigravityFrame {
  if (!isObj(raw) || typeof raw.event !== 'string' || !raw.event) {
    throw Error('invalid Antigravity stream frame');
  }

  if (raw.event === 'init') {
    const conversationId = readConversationId(raw.conversation_id);
    const init = isObj(raw.init) ? raw.init : null;
    const permissionMode = init && typeof init.permission_mode === 'string' ? init.permission_mode : null;
    return { kind: 'init', conversationId, permissionMode };
  }

  if (raw.event === 'step_update') {
    if (!isObj(raw.step_update)) throw Error('invalid Antigravity step_update');
    const step = raw.step_update;
    const conversationId = readConversationId(step.conversation_id);
    const stepIndex = step.step_index === undefined ? null : (isNonNegInt(step.step_index) ? step.step_index : null);
    const state = typeof step.state === 'string' ? step.state : '';
    const stepType = typeof step.step_type === 'string' ? step.step_type : null;

    if (stepType === 'user_input') {
      return { kind: 'user_input', conversationId, stepIndex, state };
    }
    if (stepType === 'agent_response') {
      const usage = readUsage(step.usage);
      const durNs = readDurationNs(step.duration_seconds);
      if (durNs !== undefined) usage.totalDurationNs = durNs;
      return {
        kind: 'agent_response',
        conversationId,
        stepIndex,
        state,
        textDelta: readBoundedText(step.text_delta, 'text_delta'),
        thinkingDelta: readBoundedText(step.thinking_delta, 'thinking_delta'),
        usage,
      };
    }
    return { kind: 'unsupported', event: 'step_update', stepType };
  }

  if (raw.event === 'result') {
    if (!isObj(raw.result)) throw Error('invalid Antigravity result frame');
    const res = raw.result;
    const conversationId = readConversationId(res.conversation_id);
    const status = typeof res.status === 'string' ? res.status : '';
    if (!status) throw Error('invalid Antigravity result status');
    const usage = readUsage(res.usage);
    const durNs = readDurationNs(res.duration_seconds);
    if (durNs !== undefined) usage.totalDurationNs = durNs;
    const durationSeconds = typeof res.duration_seconds === 'number' && Number.isFinite(res.duration_seconds)
      ? res.duration_seconds
      : null;
    const error = typeof res.error === 'string' && res.error ? res.error : null;
    const finishReason = typeof res.finished_reason === 'string' && res.finished_reason
      ? res.finished_reason
      : (status === 'SUCCESS' ? 'stop' : status.toLowerCase());
    return {
      kind: 'result',
      conversationId,
      status,
      response: readBoundedText(res.response, 'response'),
      error,
      finishReason,
      durationSeconds,
      usage,
    };
  }

  return { kind: 'unsupported', event: raw.event, stepType: null };
}
