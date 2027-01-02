import { accessSync, constants } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { Activation, ConnectorDescriptor, Event, GenerationUsage, Invocation } from './contracts.ts';
import type { Connector } from './sdk.ts';
import { createProcessActivator } from './process-activator.ts';
import { readJsonLines } from './jsonl.ts';
import { parseInvocation } from './validation.ts';
import {
  ANTIGRAVITY_MAX_FRAME_BYTES,
  decodeAntigravityFrame,
  encodeAntigravityUserFrame,
} from './antigravity-frames.ts';

export type AntigravityEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface AntigravityConfig {
  activationId: string;
  executable: string;
  cwd: string;
  env: Readonly<Record<string, string>>;
  model?: string | null;
  effort?: AntigravityEffort | null;
  conversationId?: string | null;
  disableSlashCommands?: boolean;
  noServer?: boolean;
  maxFrameBytes?: number;
  maxPromptBytes?: number;
  turnTimeoutMs?: number;
  graceMs?: number;
  /** Optional extra host-supplied fixed args (never `--dangerously-skip-permissions`). */
  extraArgs?: readonly string[];
  /** Optional label reported as `servedModel` when `agy` does not report one. */
  servedModelLabel?: string;
}

export const ANTIGRAVITY_DESCRIPTOR: ConnectorDescriptor = Object.freeze({
  schemaVersion: 'connector/v1',
  id: 'antigravity',
  version: '0.1.0',
  ports: Object.freeze(['discovery', 'activation', 'invocation', 'events', 'control'] as const),
});

const CAPABILITIES = Object.freeze(['input.text', 'output.text', 'execution.streaming', 'model.reasoning_effort'] as const);
const EFFORTS: readonly AntigravityEffort[] = Object.freeze(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
const MAX_STDERR_BYTES = 16_384;
const bounded = (n: number, min: number, max: number) => Number.isSafeInteger(n) && n >= min && n <= max;

function buildArgs(config: AntigravityConfig): string[] {
  const args = [
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
  ];
  if (config.disableSlashCommands !== false) args.push('--disable-slash-commands');
  if (config.noServer === true) args.push('--no-server');
  if (config.model) args.push('--model', config.model);
  if (config.effort) args.push('--effort', config.effort);
  if (config.conversationId) args.push('--conversation', config.conversationId);
  const timeoutSec = Math.max(1, Math.ceil((config.turnTimeoutMs ?? 120_000) / 1000));
  args.push('--print-timeout', `${timeoutSec}s`);
  if (Array.isArray(config.extraArgs)) {
    for (const arg of config.extraArgs) {
      if (arg === '--dangerously-skip-permissions') {
        throw Error('Antigravity connector forbids --dangerously-skip-permissions');
      }
      if (typeof arg !== 'string' || arg.includes('\0') || arg.length > 8192) {
        throw Error('invalid Antigravity extraArgs');
      }
      args.push(arg);
    }
  }
  // Attach empty value to --print last so it never consumes another flag.
  args.push('--print=');
  return args;
}

function validateConfig(config: AntigravityConfig): Required<Pick<AntigravityConfig, 'maxFrameBytes' | 'maxPromptBytes' | 'turnTimeoutMs' | 'graceMs' | 'servedModelLabel'>> & { args: string[] } {
  if (!config || typeof config !== 'object') throw Error('invalid Antigravity config');
  if (!/^[a-zA-Z0-9._-]{1,128}$/.test(config.activationId)) throw Error('invalid Antigravity activationId');
  if (typeof config.executable !== 'string' || !isAbsolute(config.executable)) throw Error('invalid Antigravity executable');
  if (typeof config.cwd !== 'string' || !isAbsolute(config.cwd)) throw Error('invalid Antigravity cwd');
  if (!config.env || typeof config.env !== 'object') throw Error('invalid Antigravity env');
  if (config.model !== undefined && config.model !== null && (typeof config.model !== 'string' || !config.model.trim() || config.model.includes('\0'))) {
    throw Error('invalid Antigravity model');
  }
  if (config.effort !== undefined && config.effort !== null && !EFFORTS.includes(config.effort)) {
    throw Error('invalid Antigravity effort');
  }
  if (config.conversationId !== undefined && config.conversationId !== null && (typeof config.conversationId !== 'string' || !/^[a-zA-Z0-9._-]{1,128}$/.test(config.conversationId))) {
    throw Error('invalid Antigravity conversationId');
  }
  const maxFrameBytes = config.maxFrameBytes ?? ANTIGRAVITY_MAX_FRAME_BYTES;
  const maxPromptBytes = config.maxPromptBytes ?? 32_768;
  const turnTimeoutMs = config.turnTimeoutMs ?? 120_000;
  const graceMs = config.graceMs ?? 1_000;
  if (!bounded(maxFrameBytes, 1024, 8_388_608)) throw Error('invalid Antigravity maxFrameBytes');
  if (!bounded(maxPromptBytes, 1, 262_144)) throw Error('invalid Antigravity maxPromptBytes');
  if (!bounded(turnTimeoutMs, 1, 600_000)) throw Error('invalid Antigravity turnTimeoutMs');
  if (!bounded(graceMs, 1, 10_000)) throw Error('invalid Antigravity graceMs');
  const servedModelLabel = config.servedModelLabel?.trim() || config.model?.trim() || 'antigravity-cli';
  return { maxFrameBytes, maxPromptBytes, turnTimeoutMs, graceMs, servedModelLabel, args: buildArgs(config) };
}

function validateRequest(request: Invocation, activationId: string, maxPromptBytes: number): void {
  if (request.binding.connectorId !== ANTIGRAVITY_DESCRIPTOR.id || request.binding.activationId !== activationId) {
    throw Error('Antigravity binding mismatch');
  }
  if (request.use.authentication !== 'native' || request.use.purpose !== 'agent-task') {
    throw Error('Antigravity requires native authentication and agent-task purpose');
  }
  if (
    request.contextRefs.length > 0
    || request.images !== undefined
    || request.embedding !== undefined
    || request.tools !== undefined
    || request.toolFollowUp !== undefined
    || request.generation !== undefined
    || (request.outputFormat !== undefined && request.outputFormat.kind !== 'text')
  ) {
    throw Error('unsupported Antigravity invocation field');
  }
  encodeAntigravityUserFrame(request.prompt, maxPromptBytes);
}

/**
 * Live stdio NDJSON connector for Google Antigravity (`agy --input-format stream-json --output-format stream-json`).
 * One activation spawns one owned `agy` process for one text turn. No auto-approve, no silent fallback.
 */
export function createAntigravityConnector(config: AntigravityConfig): Connector & { dispose(): Promise<void> } {
  const checked = validateConfig(config);
  const activator = createProcessActivator([{
    id: config.activationId,
    connectorId: ANTIGRAVITY_DESCRIPTOR.id,
    executable: config.executable,
    args: checked.args,
    cwd: config.cwd,
    env: config.env,
  }], checked.graceMs);

  type ActiveRun = {
    id: string;
    conversationId: string | null;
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
      descriptor: ANTIGRAVITY_DESCRIPTOR,
      capabilityIds: [...CAPABILITIES],
      reasoningControls: {
        state: 'known' as const,
        values: [...EFFORTS],
        default: config.effort ?? 'medium',
      },
      generationModes: ['chat' as const],
    };
  }

  return {
    descriptor: ANTIGRAVITY_DESCRIPTOR,
    ports: {
      discovery: { inspect },
      activation: {
        async activate(a: Activation, signal: AbortSignal) {
          if (
            disposed || quarantined || activating || lease || signal.aborted
            || a.schemaVersion !== 'activation/v1'
            || a.id !== config.activationId
            || a.connectorId !== ANTIGRAVITY_DESCRIPTOR.id
            || a.kind !== 'spawn'
            || a.transport !== 'stdio'
            || a.protocol !== 'agy-stream-json'
            || a.ownership !== 'owned'
          ) {
            throw Error('Antigravity activation rejected');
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
            throw Error('cannot release Antigravity before terminal event');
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
            throw Error('Antigravity invocation rejected');
          }
          const request = parseInvocation(raw);
          validateRequest(request, config.activationId, checked.maxPromptBytes);
          const payload = encodeAntigravityUserFrame(request.prompt, checked.maxPromptBytes);
          const child = activator.child(lease);
          if (!child.stdin || !child.stdout) throw Error('Antigravity stdio unavailable');

          starting = true;
          try {
            const run: ActiveRun = {
              id: request.id,
              conversationId: request.binding.sessionRef ?? null,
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
              child.stdin!.write(payload, 'utf8', (err) => {
                if (err) reject(err);
                else resolve();
              });
            });
            child.stdin.end();
            return { executionId: request.id, nativeSessionRef: run.conversationId, nativeTurnRef: null };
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
            throw Error('Antigravity event stream unavailable');
          }
          const run = activeRun;
          run.reading = true;
          const child = activator.child(lease);
          if (!child.stdout) throw Error('Antigravity stdout unavailable');
          let seq = afterSequence;
          const next = () => { seq += 1; return seq; };
          const at = () => new Date().toISOString();
          let lastUsage: GenerationUsage = {};

          try {
            for await (const raw of readJsonLines(child.stdout, checked.maxFrameBytes)) {
              if (signal.aborted) break;
              const frame = decodeAntigravityFrame(raw);
              if (frame.kind === 'init') {
                run.conversationId = frame.conversationId;
                continue;
              }
              if (frame.kind === 'user_input') {
                continue;
              }
              if (frame.kind === 'unsupported' && frame.event === 'step_update' && frame.stepType === 'system_message') {
                continue;
              }
              if (frame.kind === 'agent_response') {
                if (frame.thinkingDelta) {
                  run.reasoningObserved = true;
                  yield {
                    schemaVersion: 'execution-event/v1',
                    executionId,
                    seq: next(),
                    at: at(),
                    nativeRef: frame.conversationId,
                    nativeSessionRef: frame.conversationId,
                    kind: 'reasoning_delta',
                    text: frame.thinkingDelta,
                  };
                }
                if (frame.textDelta) {
                  yield {
                    schemaVersion: 'execution-event/v1',
                    executionId,
                    seq: next(),
                    at: at(),
                    nativeRef: frame.conversationId,
                    nativeSessionRef: frame.conversationId,
                    kind: 'text_delta',
                    text: frame.textDelta,
                  };
                }
                if (Object.keys(frame.usage).length > 0) lastUsage = frame.usage;
                continue;
              }
              if (frame.kind === 'result') {
                run.conversationId = frame.conversationId;
                if (Object.keys(frame.usage).length > 0) lastUsage = frame.usage;
                if (run.cancelRequested || frame.status === 'CANCELLED') {
                  run.terminalState = 'cancelled';
                  yield { schemaVersion: 'execution-event/v1', executionId, seq: next(), at: at(), nativeRef: frame.conversationId, nativeSessionRef: frame.conversationId, kind: 'cancelled' };
                } else if (frame.status === 'SUCCESS') {
                  run.terminalState = 'completed';
                  yield {
                    schemaVersion: 'execution-event/v1',
                    executionId,
                    seq: next(),
                    at: at(),
                    nativeRef: frame.conversationId,
                    nativeSessionRef: frame.conversationId,
                    kind: 'completed',
                    result: {
                      servedModel: checked.servedModelLabel,
                      finishReason: frame.finishReason ?? 'stop',
                      usage: lastUsage,
                      reasoningTraceObserved: run.reasoningObserved,
                    },
                  };
                } else {
                  run.terminalState = 'failed';
                  yield { schemaVersion: 'execution-event/v1', executionId, seq: next(), at: at(), nativeRef: frame.conversationId, nativeSessionRef: frame.conversationId, kind: 'failed' };
                }
                return;
              }
              // Unsupported frame (e.g. tool call / permission request): fail closed.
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
            run.reading = false;
          }

          if (run.terminalState === null) {
            if (run.cancelRequested) {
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
            throw Error('Antigravity interrupt rejected');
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
            throw Error('Antigravity reconcile rejected');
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
