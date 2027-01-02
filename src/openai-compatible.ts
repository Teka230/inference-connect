export interface OpenAICompatibleMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface OpenAICompatibleBaseConfig {
  baseUrl: string;
  apiKey?: string | null;
  timeoutMs?: number;
  fetchImpl?: typeof globalThis.fetch;
}

export interface OpenAICompatibleChatInput extends OpenAICompatibleBaseConfig {
  model: string;
  messages: OpenAICompatibleMessage[];
  onDelta?: (delta: string, accumulated: string) => void;
}

export interface OpenAICompatibleModelEntry {
  id: string;
  ownedBy?: string;
}

export function normalizeOpenAICompatibleBaseUrl(baseUrl: string): string {
  const trimmed = String(baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s]+$/i.test(trimmed)) {
    throw new TypeError('invalid_openai_compatible_base_url');
  }
  return trimmed;
}

function buildHeaders(apiKey?: string | null): Record<string, string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const cleanKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (cleanKey) headers.authorization = `Bearer ${cleanKey}`;
  return headers;
}

export async function listOpenAICompatibleModels(
  config: OpenAICompatibleBaseConfig,
): Promise<OpenAICompatibleModelEntry[]> {
  const fetchImpl = config.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('fetch_unavailable');
  const baseUrl = normalizeOpenAICompatibleBaseUrl(config.baseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? 5000);
  try {
    const res = await fetchImpl(`${baseUrl}/models`, {
      method: 'GET',
      headers: buildHeaders(config.apiKey),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const json = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: unknown; owned_by?: unknown }> };
    const items = Array.isArray(json?.data) ? json.data : [];
    return items
      .filter((entry) => typeof entry?.id === 'string' && entry.id.trim().length > 0)
      .map((entry) => ({
        id: String(entry.id).trim(),
        ownedBy: typeof entry.owned_by === 'string' ? entry.owned_by : undefined,
      }));
  } finally {
    clearTimeout(timer);
  }
}

export async function streamOpenAICompatibleChat(
  input: OpenAICompatibleChatInput,
): Promise<{ text: string; model: string }> {
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('fetch_unavailable');
  const baseUrl = normalizeOpenAICompatibleBaseUrl(input.baseUrl);
  const model = String(input.model ?? '').trim();
  if (!model) throw new TypeError('openai_compatible_model_required');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 120_000);
  let accumulated = '';
  const handleSseLine = (line: string): void => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    let parsed: { choices?: Array<{ delta?: { content?: unknown }; message?: { content?: unknown } }> };
    try {
      parsed = JSON.parse(payload) as typeof parsed;
    } catch {
      return;
    }
    const choice = parsed?.choices?.[0];
    const delta = typeof choice?.delta?.content === 'string'
      ? choice.delta.content
      : (typeof choice?.message?.content === 'string' ? choice.message.content : '');
    if (delta) {
      accumulated += delta;
      input.onDelta?.(delta, accumulated);
    }
  };

  try {
    const res = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: buildHeaders(input.apiKey),
      body: JSON.stringify({ model, messages: input.messages, stream: true }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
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
        for (const line of lines) handleSseLine(line);
      }
      if (buffer.trim()) handleSseLine(buffer);
    } else {
      const raw = await res.text();
      if (raw.includes('data:')) {
        for (const line of raw.split(/\r?\n/)) handleSseLine(line);
      } else {
        const parsed = JSON.parse(raw) as { choices?: Array<{ message?: { content?: unknown } }> };
        const content = parsed?.choices?.[0]?.message?.content;
        if (typeof content === 'string') {
          accumulated = content;
          input.onDelta?.(content, accumulated);
        }
      }
    }
    return { text: accumulated, model };
  } finally {
    clearTimeout(timer);
  }
}
