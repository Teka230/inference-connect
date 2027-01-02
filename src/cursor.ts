import { accessSync, constants } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { Activation, ConnectorDescriptor, Event, GenerationUsage, Invocation } from './contracts.ts';
import type { Connector } from './sdk.ts';
import { createProcessActivator } from './process-activator.ts';
import { readJsonLines } from './jsonl.ts';
import { parseInvocation } from './validation.ts';
import { CURSOR_MAX_FRAME_BYTES, CURSOR_MAX_TEXT_BYTES, decodeCursorFrame } from './cursor-frames.ts';

export interface CursorConfig {
  activationId: string;
  executable: string;
  cwd: string;
  env: Readonly<Record<string, string>>;
  model?: string | null;
  conversationId?: string | null;
  maxFrameBytes?: number;
  maxPromptBytes?: number;
  turnTimeoutMs?: number;
  graceMs?: number;
  servedModelLabel?: string;
}

export const CURSOR_DESCRIPTOR: ConnectorDescriptor = Object.freeze({
  schemaVersion: 'connector/v1',
  id: 'cursor',
  version: '0.1.0',
  ports: Object.freeze(['discovery', 'activation', 'invocation', 'events', 'control'] as const),
});

const CAPABILITIES = Object.freeze(['input.text', 'output.text', 'execution.streaming'] as const);
const MAX_STDERR_BYTES = 16_384;
const bounded = (n: number, min: number, max: number) => Number.isSafeInteger(n) && n >= min && n <= max;
const SESSION_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

function buildArgs(config: CursorConfig): string[] {
  const args = [
    '--print',
    '--output-format', 'stream-json',
    '--stream-partial-output',
    '--mode', 'ask',
    '--trust',
    '--workspace', config.cwd,
  ];
  if (config.model) args.push('--model', config.model);
  if (config.conversationId) args.push('--resume', config.conversationId);
  return args;
}

function validateConfig(config: CursorConfig): Required<Pick<CursorConfig, 'maxFrameBytes' | 'maxPromptBytes' | 'turnTimeoutMs' | 'graceMs' | 'servedModelLabel'>> & { args: string[] } {
  if (!config || typeof config !== 'object') throw Error('invalid Cursor config');
  if (!/^[a-zA-Z0-9._-]{1,128}$/.test(config.activationId)) throw Error('invalid Cursor activationId');
  if (typeof config.executable !== 'string' || !isAbsolute(config.executable)) throw Error('invalid Cursor executable');
  if (typeof config.cwd !== 'string' || !isAbsolute(config.cwd)) throw Error('invalid Cursor cwd');
  if (!config.env || typeof config.env !== 'object') throw Error('invalid Cursor env');
  if (config.model !== undefined && config.model !== null && (typeof config.model !== 'string' || !config.model.trim() || config.model.startsWith('-') || config.model.includes('\0'))) {
    throw Error('invalid Cursor model');
  }
  if (config.conversationId !== undefined && config.conversationId !== null && (typeof config.conversationId !== 'string' || !SESSION_ID.test(config.conversationId))) {
    throw Error('invalid Cursor conversationId');
  }
  const maxFrameBytes = config.maxFrameBytes ?? CURSOR_MAX_FRAME_BYTES;
  const maxPromptBytes = config.maxPromptBytes ?? 32_768;
  const turnTimeoutMs = config.turnTimeoutMs ?? 120_000;
  const graceMs = config.graceMs ?? 1_000;
  if (!bounded(maxFrameBytes, 1024, 8_388_608)) throw Error('invalid Cursor maxFrameBytes');
  if (!bounded(maxPromptBytes, 1, 262_144)) throw Error('invalid Cursor maxPromptBytes');
  if (!bounded(turnTimeoutMs, 1, 600_000)) throw Error('invalid Cursor turnTimeoutMs');
  if (!bounded(graceMs, 1, 10_000)) throw Error('invalid Cursor graceMs');
  const servedModelLabel = config.servedModelLabel?.trim() || config.model?.trim() || 'cursor-agent';
  return { maxFrameBytes, maxPromptBytes, turnTimeoutMs, graceMs, servedModelLabel, args: buildArgs(config) };
}

function validateRequest(request: Invocation, activationId: string, maxPromptBytes: number): void {
  if (request.binding.connectorId !== CURSOR_DESCRIPTOR.id || request.binding.activationId !== activationId) {
    throw Error('Cursor binding mismatch');
  }
  if (request.use.authentication !== 'native' || request.use.purpose !== 'agent-task') {
    throw Error('Cursor requires native authentication and agent-task purpose');
  }
  if (
    request.contextRefs.length > 0
    || request.images !== undefined
    || request.embedding !== undefined
    || request.tools !== undefined
    || request.toolFollowUp !== undefined
    || request.generation !== undefined
    || request.controls !== undefined
    || request.conversation !== undefined
    || (request.outputFormat !== undefined && request.outputFormat.kind !== 'text')
  ) {
    throw Error('unsupported Cursor invocation field');
  }
  if (typeof request.prompt !== 'string' || !request.prompt.trim() || request.prompt.includes('\0')) {
    throw Error('invalid Cursor prompt');
  }
  if (Buffer.byteLength(request.prompt, 'utf8') > maxPromptBytes) {
    throw Error('Cursor prompt too large');
  }
}

/**
 * Live stdio connector for Cursor Agent (`agent --print --output-format stream-json --mode ask`).
 * One activation spawns one owned process for one text turn. Ask mode stays read-only.
 */
export function createCursorConnector(config: CursorConfig): Connector & { dispose(): Promise<void> } {
  const checked = validateConfig(config);
  const activator = createProcessActivator([{
    id: config.activationId,
    connectorId: CURSOR_DESCRIPTOR.id,
    executable: config.executable,
    args: checked.args,
    cwd: config.cwd,
    env: config.env,
  }], checked.graceMs);

  type ActiveRun = {
    id: string;
    sessionId: string | null;
    reading: boolean;
    terminalState: 'completed' | 'failed' | 'cancelled' | null;
    cancelRequested: boolean;
    reasoningObserved: boolean;
    stderrBytes: number;
  };

  let lease: string | null = null;
  let activating = false;
  let starting = false;
  let disposed = false;
  let quarantined = false;
  let activeRun: ActiveRun | null = null;

  async function inspect(signal: AbortSignal) {
    if (signal.aborted) throw Error('aborted');
    accessSync(config.executable, constants.X_OK);
    return {
      descriptor: CURSOR_DESCRIPTOR,
      capabilityIds: [...CAPABILITIES],
      generationModes: ['chat' as const],
    };
  }

  return {
    descriptor: CURSOR_DESCRIPTOR,
    ports: {
      discovery: { inspect },
      activation: {
        async activate(a: Activation, signal: AbortSignal) {
          if (
            disposed || quarantined || activating || lease || signal.aborted
            || a.schemaVersion !== 'activation/v1'
            || a.id !== config.activationId
            || a.connectorId !== CURSOR_DESCRIPTOR.id
            || a.kind !== 'spawn'
            || a.transport !== 'stdio'
            || a.protocol !== 'cursor-stream-json'
            || a.ownership !== 'owned'
          ) {
            throw Error('Cursor activation rejected');
          }
          activating = true;
          try {
            const ack = await activator.activate(a, signal);
            lease = ack.connectionRef;
            return ack;
          } finally {
            activating = false;
          }
        },
        async release(ref: string) {
          if (!lease || ref !== lease) return;
          if (activeRun && activeRun.terminalState === null) {
            throw Error('cannot release Cursor before terminal event');
          }
          try {
            await activator.release(ref);
          } catch (err) {
            quarantined = true;
            throw err;
          } finally {
            lease = null;
            activeRun = null;
          }
        },
      },
      invocation: {
        async start(raw: Invocation, signal: AbortSignal) {
          if (disposed || quarantined || !lease || starting || activeRun || signal.aborted) {
            throw Error('Cursor invocation rejected');
          }
          const request = parseInvocation(raw);
          validateRequest(request, config.activationId, checked.maxPromptBytes);
          const child = activator.child(lease);
          if (!child.stdin || !child.stdout) throw Error('Cursor stdio unavailable');

          starting = true;
          try {
            const run: ActiveRun = {
              id: request.id,
              sessionId: request.binding.sessionRef ?? config.conversationId ?? null,
              reading: false,
              terminalState: null,
              cancelRequested: false,
              reasoningObserved: false,
              stderrBytes: 0,
            };
            if (child.stderr) {
              child.stderr.on('data', (chunk: Buffer) => {
                run.stderrBytes = Math.min(MAX_STDERR_BYTES, run.stderrBytes + chunk.length);
              });
            }
            activeRun = run;
            await new Promise<void>((resolve, reject) => {
              child.stdin!.write(request.prompt, 'utf8', (err) => {
                if (err) reject(err);
                else resolve();
              });
            });
            child.stdin.end();
            return { executionId: request.id, nativeSessionRef: run.sessionId, nativeTurnRef: null };
          } catch (err) {
            activeRun = null;
            throw err;
          } finally {
            starting = false;
          }
        },
      },
      events: {
        async *events(executionId: string, afterSequence: number, signal: AbortSignal): AsyncIterable<Event> {
          if (!lease || !activeRun || activeRun.id !== executionId || activeRun.reading) {
            throw Error('Cursor event stream unavailable');
          }
          const run = activeRun;
          run.reading = true;
          const child = activator.child(lease);
          if (!child.stdout) throw Error('Cursor stdout unavailable');
          let seq = afterSequence;
          const next = () => { seq += 1; return seq; };
          const at = () => new Date().toISOString();
          let lastUsage: GenerationUsage = {};
          let servedModel = checked.servedModelLabel;
          let emitted = false;
          let streamedSegment = false;
          let separate = false;
          let outputBytes = 0;
          let timedOut = false;
          const timer = setTimeout(() => {
            timedOut = true;
            child.kill('SIGTERM');
            // Descendants may keep stdout open; unblocking the reader ends the turn.
            child.stdout?.destroy();
          }, checked.turnTimeoutMs);
          const textEvent = (text: string): Event => {
            const chunk = separate ? `\n\n${text}` : text;
            separate = false;
            emitted = true;
            outputBytes += Buffer.byteLength(chunk, 'utf8');
            if (outputBytes > CURSOR_MAX_TEXT_BYTES) throw Error('Cursor output too large');
            return { schemaVersion: 'execution-event/v1', executionId, seq: next(), at: at(), ...(run.sessionId ? { nativeRef: run.sessionId, nativeSessionRef: run.sessionId } : {}), kind: 'text_delta', text: chunk };
          };

          try {
            for await (const raw of readJsonLines(child.stdout, checked.maxFrameBytes)) {
              if (signal.aborted) break;
              const frame = decodeCursorFrame(raw);
              if (frame.kind === 'init') {
                run.sessionId = frame.sessionId;
                if (frame.model) servedModel = frame.model.slice(0, 1024);
                continue;
              }
              if (frame.kind === 'user' || frame.kind === 'thinking_done' || frame.kind === 'notice') continue;
              if (frame.kind === 'tool') {
                if (emitted) separate = true;
                streamedSegment = false;
                continue;
              }
              if (frame.kind === 'thinking_delta') {
                if (frame.sessionId) run.sessionId = frame.sessionId;
                if (frame.text) {
                  run.reasoningObserved = true;
                  yield {
                    schemaVersion: 'execution-event/v1',
                    executionId,
                    seq: next(),
                    at: at(),
                    ...(run.sessionId ? { nativeRef: run.sessionId, nativeSessionRef: run.sessionId } : {}),
                    kind: 'reasoning_delta',
                    text: frame.text,
                  };
                }
                continue;
              }
              if (frame.kind === 'assistant') {
                if (frame.sessionId) run.sessionId = frame.sessionId;
                if (frame.text) {
                  if (frame.partial) {
                    streamedSegment = true;
                    yield textEvent(frame.text);
                  } else if (streamedSegment) {
                    streamedSegment = false;
                  } else {
                    yield textEvent(frame.text);
                  }
                }
                continue;
              }
              if (frame.kind === 'result') {
                if (frame.sessionId) run.sessionId = frame.sessionId;
                if (Object.keys(frame.usage).length > 0) lastUsage = frame.usage;
                if (run.cancelRequested) {
                  run.terminalState = 'cancelled';
                  yield { schemaVersion: 'execution-event/v1', executionId, seq: next(), at: at(), ...(run.sessionId ? { nativeRef: run.sessionId, nativeSessionRef: run.sessionId } : {}), kind: 'cancelled' };
                } else if (!frame.isError && frame.status === 'success') {
                  if (!emitted && frame.text) yield textEvent(frame.text);
                  run.terminalState = 'completed';
                  yield {
                    schemaVersion: 'execution-event/v1',
                    executionId,
                    seq: next(),
                    at: at(),
                    ...(run.sessionId ? { nativeRef: run.sessionId, nativeSessionRef: run.sessionId } : {}),
                    kind: 'completed',
                    result: {
                      servedModel,
                      finishReason: 'stop',
                      usage: lastUsage,
                      reasoningTraceObserved: run.reasoningObserved,
                    },
                  };
                } else {
                  run.terminalState = 'failed';
                  yield { schemaVersion: 'execution-event/v1', executionId, seq: next(), at: at(), ...(run.sessionId ? { nativeRef: run.sessionId, nativeSessionRef: run.sessionId } : {}), kind: 'failed' };
                }
                return;
              }
              run.terminalState = 'failed';
              yield { schemaVersion: 'execution-event/v1', executionId, seq: next(), at: at(), kind: 'failed' };
              return;
            }
          } catch {
            if (run.terminalState === null) {
              run.terminalState = run.cancelRequested ? 'cancelled' : 'failed';
              yield {
                schemaVersion: 'execution-event/v1',
                executionId,
                seq: next(),
                at: at(),
                kind: run.cancelRequested ? 'cancelled' : 'failed',
              };
            }
            return;
          } finally {
            clearTimeout(timer);
            run.reading = false;
          }

          if (run.terminalState === null) {
            if (timedOut && !run.cancelRequested) {
              run.terminalState = 'failed';
              yield { schemaVersion: 'execution-event/v1', executionId, seq: next(), at: at(), kind: 'failed' };
            } else if (run.cancelRequested) {
              run.terminalState = 'cancelled';
              yield { schemaVersion: 'execution-event/v1', executionId, seq: next(), at: at(), kind: 'cancelled' };
            } else {
              yield { schemaVersion: 'execution-event/v1', executionId, seq: next(), at: at(), kind: 'disconnected' };
            }
          }
        },
      },
      control: {
        async interrupt(executionId: string, signal: AbortSignal) {
          if (signal.aborted || !lease || !activeRun || activeRun.id !== executionId) {
            throw Error('Cursor interrupt rejected');
          }
          activeRun.cancelRequested = true;
          try {
            const child = activator.child(lease);
            child.kill('SIGTERM');
          } catch {
            // Child already exited; let events/reconcile observe terminal state.
          }
        },
        async reconcile(executionId: string, afterSequence: number, signal: AbortSignal) {
          if (signal.aborted || !activeRun || activeRun.id !== executionId) {
            throw Error('Cursor reconcile rejected');
          }
          const status = lease ? activator.status(lease) : 'exited';
          const remoteState = activeRun.terminalState !== null
            ? activeRun.terminalState
            : (status === 'running' ? 'running' : (activeRun.cancelRequested ? 'cancelled' : 'failed'));
          return {
            schemaVersion: 'execution-event/v1',
            executionId,
            seq: afterSequence + 1,
            at: new Date().toISOString(),
            kind: 'reconciled',
            remoteState,
          };
        },
      },
    },
    async dispose() {
      disposed = true;
      if (lease) {
        await activator.release(lease).catch(() => { quarantined = true; });
        lease = null;
      }
      activeRun = null;
    },
  };
}
