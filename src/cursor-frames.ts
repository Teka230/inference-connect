import type { GenerationUsage } from './contracts.ts';

export const CURSOR_MAX_TEXT_BYTES = 262_144;
export const CURSOR_MAX_FRAME_BYTES = 8_388_608;

export type DecodedCursorFrame =
  | { kind: 'init'; sessionId: string; model: string | null }
  | { kind: 'user' }
  | { kind: 'thinking_delta'; sessionId: string | null; text: string }
  | { kind: 'thinking_done' }
  | { kind: 'assistant'; sessionId: string | null; text: string; partial: boolean }
  | { kind: 'tool' }
  | { kind: 'notice' }
  | {
    kind: 'result';
    sessionId: string | null;
    status: 'success' | 'error' | string;
    isError: boolean;
    text: string;
    usage: GenerationUsage;
  }
  | { kind: 'unsupported'; type: string };

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNonNegInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function readSessionId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length === 0 || value.length > 128 || value.includes('\0')) {
    throw Error('invalid Cursor session_id');
  }
  return value;
}

function readText(value: unknown, label: string): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > CURSOR_MAX_TEXT_BYTES) {
    throw Error(`invalid Cursor ${label}`);
  }
  return value;
}

function readUsage(raw: unknown): GenerationUsage {
  if (!isObj(raw)) return {};
  const usage: GenerationUsage = {};
  if (raw.inputTokens !== undefined) {
    if (!isNonNegInt(raw.inputTokens)) throw Error('invalid Cursor inputTokens');
    usage.inputTokens = raw.inputTokens;
  }
  if (raw.outputTokens !== undefined) {
    if (!isNonNegInt(raw.outputTokens)) throw Error('invalid Cursor outputTokens');
    usage.outputTokens = raw.outputTokens;
  }
  if (raw.cacheReadTokens !== undefined) {
    if (!isNonNegInt(raw.cacheReadTokens)) throw Error('invalid Cursor cacheReadTokens');
    usage.cachedInputTokens = raw.cacheReadTokens;
  }
  return usage;
}

function assistantText(message: unknown): string {
  if (!isObj(message) || !Array.isArray(message.content)) throw Error('invalid Cursor assistant message');
  let text = '';
  for (const block of message.content) {
    if (!isObj(block) || block.type !== 'text') throw Error('invalid Cursor assistant block');
    text += readText(block.text, 'assistant text');
  }
  return text;
}

/** Decode one Cursor Agent `--output-format stream-json` line. */
export function decodeCursorFrame(raw: unknown): DecodedCursorFrame {
  if (!isObj(raw) || typeof raw.type !== 'string' || !raw.type) {
    throw Error('invalid Cursor frame');
  }
  const sessionId = readSessionId(raw.session_id);
  if (raw.type === 'system' && raw.subtype === 'init') {
    if (!sessionId) throw Error('invalid Cursor session_id');
    const model = raw.model === undefined || raw.model === null ? null : readText(raw.model, 'model') || null;
    return { kind: 'init', sessionId, model };
  }
  if (raw.type === 'user') return { kind: 'user' };
  if (raw.type === 'thinking' && raw.subtype === 'delta') {
    return { kind: 'thinking_delta', sessionId, text: readText(raw.text, 'thinking') };
  }
  if (raw.type === 'thinking' && raw.subtype === 'completed') return { kind: 'thinking_done' };
  if (raw.type === 'assistant') {
    // With --stream-partial-output only deltas carry timestamp_ms and no model_call_id;
    // every other assistant frame repeats text already streamed.
    const partial = typeof raw.timestamp_ms === 'number' && raw.model_call_id === undefined;
    return { kind: 'assistant', sessionId, text: assistantText(raw.message), partial };
  }
  // Ask mode is read-only: tool and transport frames are informational.
  if (raw.type === 'tool_call') return { kind: 'tool' };
  if (raw.type === 'connection' || raw.type === 'retry' || raw.type === 'system') return { kind: 'notice' };
  if (raw.type === 'result') {
    const status = typeof raw.subtype === 'string' && raw.subtype ? raw.subtype : (raw.is_error === true ? 'error' : 'success');
    return {
      kind: 'result',
      sessionId,
      status,
      isError: raw.is_error === true || status !== 'success',
      text: readText(raw.result, 'result'),
      usage: readUsage(raw.usage),
    };
  }
  return { kind: 'unsupported', type: raw.type };
}
