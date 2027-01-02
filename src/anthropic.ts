export interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AnthropicBaseConfig {
  baseUrl?: string;
  apiKey: string;
  timeoutMs?: number;
  fetchImpl?: typeof globalThis.fetch;
}

export interface AnthropicChatInput extends AnthropicBaseConfig {
  model: string;
  messages: AnthropicMessage[];
  system?: string;
  maxTokens?: number;
  onDelta?: (delta: string, accumulated: string) => void;
}

export const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
const ANTHROPIC_VERSION = '2023-06-01';

function normalizeBaseUrl(baseUrl?: string): string {
  const raw = (baseUrl && baseUrl.trim() ? baseUrl.trim() : DEFAULT_ANTHROPIC_BASE_URL).replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s]+$/i.test(raw)) throw new TypeError('invalid_anthropic_base_url');
  return raw;
}

function buildHeaders(apiKey: string): Record<string, string> {
  const key = String(apiKey ?? '').trim();
  if (!key) throw new TypeError('anthropic_api_key_required');
  return {
    'content-type': 'application/json',
    'x-api-key': key,
    'anthropic-version': ANTHROPIC_VERSION,
  };
}

export async function listAnthropicModels(
  config: AnthropicBaseConfig,
): Promise<Array<{ id: string; displayName?: string }>> {
  const fetchImpl = config.fetchImpl ?? globalThis.fetch;
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? 5000);
  try {
    const res = await fetchImpl(`${baseUrl}/v1/models`, {
      method: 'GET',
      headers: buildHeaders(config.apiKey),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: unknown; display_name?: unknown }> };
    return (Array.isArray(json?.data) ? json.data : [])
      .filter((m) => typeof m?.id === 'string' && m.id.trim())
      .map((m) => ({
        id: String(m.id).trim(),
        displayName: typeof m.display_name === 'string' ? m.display_name : undefined,
      }));
  } finally {
    clearTimeout(timer);
  }
}

export async function streamAnthropicChat(
  input: AnthropicChatInput,
): Promise<{ text: string; model: string }> {
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const model = String(input.model ?? '').trim();
  if (!model) throw new TypeError('anthropic_model_required');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 120_000);
  let accumulated = '';
  const handleLine = (line: string): void => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (!payload) return;
    let parsed: { type?: string; delta?: { type?: string; text?: unknown } };
    try { parsed = JSON.parse(payload) as typeof parsed; } catch { return; }
    if (parsed?.type === 'content_block_delta' && typeof parsed?.delta?.text === 'string') {
      accumulated += parsed.delta.text;
      input.onDelta?.(parsed.delta.text, accumulated);
    }
  };
  try {
    const res = await fetchImpl(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: buildHeaders(input.apiKey),
      body: JSON.stringify({
        model,
        max_tokens: input.maxTokens ?? 1024,
        stream: true,
        ...(input.system ? { system: input.system } : {}),
        messages: input.messages,
      }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) handleLine(line);
      }
      if (buffer.trim()) handleLine(buffer);
    } else {
      const raw = await res.text();
      for (const line of raw.split(/\r?\n/)) handleLine(line);
    }
    return { text: accumulated, model };
  } finally {
    clearTimeout(timer);
  }
}
