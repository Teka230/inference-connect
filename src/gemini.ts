export interface GeminiMessage {
  role: 'user' | 'model';
  content: string;
}

export interface GeminiBaseConfig {
  baseUrl?: string;
  apiKey: string;
  timeoutMs?: number;
  fetchImpl?: typeof globalThis.fetch;
}

export interface GeminiChatInput extends GeminiBaseConfig {
  model: string;
  messages: GeminiMessage[];
  onDelta?: (delta: string, accumulated: string) => void;
}

export const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com';

function normalizeBaseUrl(baseUrl?: string): string {
  const raw = (baseUrl && baseUrl.trim() ? baseUrl.trim() : DEFAULT_GEMINI_BASE_URL).replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s]+$/i.test(raw)) throw new TypeError('invalid_gemini_base_url');
  return raw;
}

export async function listGeminiModels(
  config: GeminiBaseConfig,
): Promise<Array<{ id: string; displayName?: string }>> {
  const fetchImpl = config.fetchImpl ?? globalThis.fetch;
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const key = String(config.apiKey ?? '').trim();
  if (!key) throw new TypeError('gemini_api_key_required');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? 5000);
  try {
    const res = await fetchImpl(`${baseUrl}/v1beta/models?key=${encodeURIComponent(key)}`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = (await res.json().catch(() => ({}))) as { models?: Array<{ name?: unknown; displayName?: unknown }> };
    return (Array.isArray(json?.models) ? json.models : [])
      .filter((m) => typeof m?.name === 'string' && m.name.trim())
      .map((m) => ({
        id: String(m.name).replace(/^models\//, '').trim(),
        displayName: typeof m.displayName === 'string' ? m.displayName : undefined,
      }));
  } finally {
    clearTimeout(timer);
  }
}

export async function streamGeminiChat(
  input: GeminiChatInput,
): Promise<{ text: string; model: string }> {
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const key = String(input.apiKey ?? '').trim();
  if (!key) throw new TypeError('gemini_api_key_required');
  const model = String(input.model ?? '').replace(/^models\//, '').trim();
  if (!model) throw new TypeError('gemini_model_required');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 120_000);
  let accumulated = '';
  const handleLine = (line: string): void => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (!payload) return;
    let parsed: { candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }> };
    try { parsed = JSON.parse(payload) as typeof parsed; } catch { return; }
    const parts = parsed?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return;
    for (const part of parts) {
      if (typeof part?.text === 'string' && part.text) {
        accumulated += part.text;
        input.onDelta?.(part.text, accumulated);
      }
    }
  };
  try {
    const url = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(key)}`;
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: input.messages.map((m) => ({
          role: m.role,
          parts: [{ text: m.content }],
        })),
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
