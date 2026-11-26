import Anthropic from '@anthropic-ai/sdk';
import { pool } from './db.js';

// One place that talks to the AI provider. Every feature asks for a
// "purpose" (draft, mark, ask) and gets the model configured for it:
//
//   AI_PROVIDER=anthropic|openai       (default anthropic)
//   AI_MODEL=...        exam drafting, Talent Insights narratives, AI drafts
//   AI_MARK_MODEL=...   marking suggestions (single and bulk), falls back to AI_MODEL
//   AI_ASK_MODEL=...    Ask AI
//   ANTHROPIC_API_KEY / OPENAI_API_KEY
//
// Callers pass Anthropic-style content (a string, or blocks of type text /
// image / document); the OpenAI path translates them. Tools are declared in
// Anthropic's {name, description, input_schema} shape and translated too.
export const PROVIDER = (process.env.AI_PROVIDER || 'anthropic').toLowerCase() === 'openai' ? 'openai' : 'anthropic';

const DEFAULTS = {
  anthropic: { draft: 'claude-opus-5', mark: 'claude-opus-5', ask: 'claude-sonnet-5' },
  openai: { draft: 'gpt-5.6-terra', mark: 'gpt-5.6-luna', ask: 'gpt-5.6-luna' },
};

export function modelFor(purpose) {
  const d = DEFAULTS[PROVIDER];
  if (purpose === 'ask') return process.env.AI_ASK_MODEL || d.ask;
  if (purpose === 'mark') return process.env.AI_MARK_MODEL || process.env.AI_MODEL || d.mark;
  return process.env.AI_MODEL || d.draft;
}

export function configured() {
  return PROVIDER === 'openai' ? !!process.env.OPENAI_API_KEY : !!process.env.ANTHROPIC_API_KEY;
}

export function describe() {
  return { provider: PROVIDER, models: { draft: modelFor('draft'), mark: modelFor('mark'), ask: modelFor('ask') } };
}

export class AIError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const usageOf = (u) => ({ input_tokens: u?.input_tokens ?? 0, output_tokens: u?.output_tokens ?? 0 });

// ---------------- Billing: prices, usage log, monthly budget ----------------
// Prices are USD per million tokens. OpenAI values come from their model
// pages; Anthropic ones must be set by the superadmin (left empty here so no
// wrong number is ever shown as fact).
export const DEFAULT_PRICES = {
  'gpt-5.6-luna': { in: 0.2, out: 1.2 },
  'gpt-5.6-terra': { in: 2, out: 12 },
  'gpt-5.6-sol': null,
  'claude-opus-5': null,
  'claude-sonnet-5': null,
  'claude-haiku-4-5-20251001': null,
};

let settingsCache = { at: 0, value: null };
export async function billingSettings(fresh = false) {
  if (!fresh && settingsCache.value && Date.now() - settingsCache.at < 30000) return settingsCache.value;
  let v = {};
  try {
    const [[row]] = await pool.query("SELECT v FROM platform_settings WHERE k = 'ai_billing'");
    if (row?.v) v = typeof row.v === 'string' ? JSON.parse(row.v) : row.v;
  } catch { /* table may not exist yet on first boot */ }
  const value = {
    monthly_budget_usd: Number.isFinite(Number(v.monthly_budget_usd)) && Number(v.monthly_budget_usd) > 0 ? Number(v.monthly_budget_usd) : null,
    prices: { ...DEFAULT_PRICES, ...(v.prices || {}) },
  };
  settingsCache = { at: Date.now(), value };
  return value;
}

export async function saveBillingSettings(patch) {
  const current = await billingSettings(true);
  const next = {
    monthly_budget_usd: patch.monthly_budget_usd === undefined ? current.monthly_budget_usd : (Number(patch.monthly_budget_usd) > 0 ? Number(patch.monthly_budget_usd) : null),
    prices: { ...current.prices },
  };
  for (const [model, p] of Object.entries(patch.prices || {})) {
    if (!p || !(Number(p.in) >= 0) || !(Number(p.out) >= 0)) next.prices[model] = null;
    else next.prices[model] = { in: Number(p.in), out: Number(p.out) };
  }
  await pool.query(
    "INSERT INTO platform_settings (k, v) VALUES ('ai_billing', ?) ON DUPLICATE KEY UPDATE v = VALUES(v)",
    [JSON.stringify(next)]
  );
  settingsCache = { at: 0, value: null };
  return billingSettings(true);
}

export function costOf(model, usage, prices) {
  const p = prices?.[model];
  if (!p) return null;
  return (usage.input_tokens * p.in + usage.output_tokens * p.out) / 1e6;
}

// Estimated spend so far this calendar month (UTC), in USD
export async function monthSpend() {
  const [[r]] = await pool.query(
    `SELECT COALESCE(SUM(cost_usd), 0) AS usd, COUNT(*) AS calls, SUM(cost_usd IS NULL) AS unpriced
     FROM ai_usage WHERE created_at >= DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-01')`
  );
  return { usd: Number(r.usd), calls: Number(r.calls), unpriced: Number(r.unpriced) };
}

// The gate: true when a monthly budget is set and estimated spend reached it
export async function budgetExceeded() {
  const s = await billingSettings();
  if (!s.monthly_budget_usd) return false;
  return (await monthSpend()).usd >= s.monthly_budget_usd;
}
export const BUDGET_MESSAGE = 'The AI monthly budget set by the platform administrator has been reached. Ask them to raise it in Platform administration, AI billing.';

async function record(meta, model, usage) {
  if (!meta) return;
  try {
    const { prices } = await billingSettings();
    await pool.query(
      'INSERT INTO ai_usage (company_id, user_id, feature, provider, model, input_tokens, output_tokens, cost_usd) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [meta.company_id ?? null, meta.user_id ?? null, String(meta.feature || 'other').slice(0, 30), PROVIDER, model, usage.input_tokens, usage.output_tokens, costOf(model, usage, prices)]
    );
  } catch (e) { console.error('ai_usage insert failed:', e.message); }
}

// ---------------- Anthropic ----------------
let anthropic = null;
function claude() {
  if (!anthropic) anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return anthropic;
}

function mapAnthropicError(e) {
  if (/credit balance|purchase credits|billing/i.test(e?.message || '')) {
    return new AIError(503, 'The AI account has no credits left. Add credits on the Anthropic billing page, then try again.');
  }
  if (e instanceof Anthropic.AuthenticationError) return new AIError(503, 'AI key is invalid, contact the platform administrator');
  if (e instanceof Anthropic.RateLimitError) return new AIError(429, 'AI is busy, try again in a moment');
  if (e instanceof Anthropic.APIError) return new AIError(502, `AI request failed (${e.status}): ${e.message}`);
  return e;
}

async function anthropicComplete({ model, system, messages, maxTokens, effort }) {
  const params = { model, max_tokens: maxTokens, system, messages, ...(effort ? { output_config: { effort } } : {}) };
  try {
    // long outputs must stream to stay within the SDK's request time limits
    const msg = maxTokens > 8000
      ? await claude().messages.stream(params).finalMessage()
      : await claude().messages.create(params);
    return { text: msg.content.filter((b) => b.type === 'text').map((b) => b.text).join(''), model: msg.model, usage: usageOf(msg.usage) };
  } catch (e) { throw mapAnthropicError(e); }
}

async function anthropicChat({ model, system, messages, tools, runTool, maxTokens, maxIterations, effort }) {
  const base = { model, max_tokens: maxTokens, system, tools, ...(effort ? { output_config: { effort } } : {}) };
  const usage = { input_tokens: 0, output_tokens: 0 };
  const convo = [...messages];
  try {
    let response = await claude().messages.create({ ...base, messages: convo });
    let iterations = 0;
    usage.input_tokens += response.usage?.input_tokens || 0; usage.output_tokens += response.usage?.output_tokens || 0;
    while (response.stop_reason === 'tool_use' && iterations < maxIterations) {
      iterations++;
      convo.push({ role: 'assistant', content: response.content });
      const results = [];
      for (const block of response.content) {
        if (block.type !== 'tool_use') continue;
        let result;
        try { result = await runTool(block.name, block.input); } catch (e) { result = `Tool error: ${e.message}`; }
        results.push({ type: 'tool_result', tool_use_id: block.id, content: typeof result === 'string' ? result : JSON.stringify(result) });
      }
      convo.push({ role: 'user', content: results });
      response = await claude().messages.create({ ...base, messages: convo });
      usage.input_tokens += response.usage?.input_tokens || 0; usage.output_tokens += response.usage?.output_tokens || 0;
    }
    return { text: response.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim(), model: response.model, usage };
  } catch (e) { throw mapAnthropicError(e); }
}

// ---------------- OpenAI (Responses API) ----------------
const OPENAI_URL = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';

// Anthropic-style content -> Responses API input content parts
function toOpenAIParts(content, role) {
  const text = role === 'assistant' ? 'output_text' : 'input_text';
  if (typeof content === 'string') return [{ type: text, text: content }];
  const parts = [];
  for (const b of content) {
    if (b.type === 'text') parts.push({ type: text, text: b.text });
    else if (b.type === 'image' && b.source?.type === 'base64') {
      parts.push({ type: 'input_image', image_url: `data:${b.source.media_type};base64,${b.source.data}`, detail: 'auto' });
    } else if (b.type === 'document' && b.source?.type === 'base64') {
      parts.push({ type: 'input_file', filename: b.filename || 'attachment.pdf', file_data: `data:${b.source.media_type};base64,${b.source.data}` });
    }
  }
  return parts;
}

async function openaiRequest(body, { allowReasoningRetry = true } = {}) {
  let res;
  try {
    res = await fetch(`${OPENAI_URL}/responses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10 * 60 * 1000),
    });
  } catch (e) {
    // network / TLS / timeout: never a raw 500, always a clear message
    const why = e?.cause?.code || e?.name || e?.message || 'network error';
    throw new AIError(502, `Could not reach the AI provider (${why}). Check the server's internet access and try again.`);
  }
  if (res.ok) return res.json();
  let msg = '', code = '';
  try { const err = (await res.json())?.error; msg = err?.message || ''; code = err?.code || err?.type || ''; } catch { /* no body */ }
  if (res.status === 429 && /quota|credit|billing/i.test(`${code} ${msg}`)) {
    throw new AIError(503, 'The AI account has no credits left. Add credits in the OpenAI billing page, then try again.');
  }
  // A model that does not take the reasoning parameter: retry once without it
  if (res.status === 400 && allowReasoningRetry && body.reasoning && /reasoning/i.test(msg)) {
    const { reasoning, ...rest } = body;
    return openaiRequest(rest, { allowReasoningRetry: false });
  }
  if (res.status === 401) throw new AIError(503, 'AI key is invalid, contact the platform administrator');
  if (res.status === 429) throw new AIError(429, 'AI is busy, try again in a moment');
  throw new AIError(502, `AI request failed (${res.status}): ${msg || res.statusText}`);
}

const openaiText = (r) => (r.output || [])
  .filter((o) => o.type === 'message')
  .flatMap((o) => o.content || [])
  .filter((c) => c.type === 'output_text')
  .map((c) => c.text).join('');

async function openaiComplete({ model, system, messages, maxTokens, effort }) {
  const input = messages.map((m) => ({ role: m.role, content: toOpenAIParts(m.content, m.role) }));
  const r = await openaiRequest({
    model, instructions: system, input, max_output_tokens: maxTokens, store: false,
    ...(effort ? { reasoning: { effort } } : {}),
  });
  return { text: openaiText(r), model: r.model, usage: usageOf(r.usage) };
}

async function openaiChat({ model, system, messages, tools, runTool, maxTokens, maxIterations, effort }) {
  const fnTools = tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.input_schema }));
  const input = messages.map((m) => ({ role: m.role, content: toOpenAIParts(m.content, m.role) }));
  const base = {
    model, instructions: system, tools: fnTools, max_output_tokens: maxTokens, store: false,
    include: ['reasoning.encrypted_content'], ...(effort ? { reasoning: { effort } } : {}),
  };
  const usage = { input_tokens: 0, output_tokens: 0 };
  let r = await openaiRequest({ ...base, input });
  usage.input_tokens += r.usage?.input_tokens || 0; usage.output_tokens += r.usage?.output_tokens || 0;
  let iterations = 0;
  while (iterations < maxIterations) {
    const calls = (r.output || []).filter((o) => o.type === 'function_call');
    if (!calls.length) break;
    iterations++;
    // stateless continuation: echo every output item back, then the results
    input.push(...(r.output || []));
    for (const c of calls) {
      let args = {};
      try { args = JSON.parse(c.arguments || '{}'); } catch { /* malformed args */ }
      let result;
      try { result = await runTool(c.name, args); } catch (e) { result = `Tool error: ${e.message}`; }
      input.push({ type: 'function_call_output', call_id: c.call_id, output: typeof result === 'string' ? result : JSON.stringify(result) });
    }
    r = await openaiRequest({ ...base, input });
    usage.input_tokens += r.usage?.input_tokens || 0; usage.output_tokens += r.usage?.output_tokens || 0;
  }
  return { text: openaiText(r).trim(), model: r.model, usage };
}

// ---------------- Public API ----------------
// One-shot completion (drafting, marking, narratives). Returns {text, model, usage}.
// meta = { feature, company_id, user_id } is logged to ai_usage for billing.
export async function complete({ purpose = 'draft', system, messages, maxTokens = 4000, effort = null, meta = null }) {
  if (!configured()) throw new AIError(503, 'AI is not configured on this server');
  const model = modelFor(purpose);
  const r = PROVIDER === 'openai'
    ? await openaiComplete({ model, system, messages, maxTokens, effort })
    : await anthropicComplete({ model, system, messages, maxTokens, effort });
  await record(meta, r.model || model, r.usage);
  return r;
}

// Tool-using conversation (Ask AI). runTool(name, input) returns a string or JSON-able value.
export async function chat({ purpose = 'ask', system, messages, tools = [], runTool, maxTokens = 8000, maxIterations = 12, effort = null, meta = null }) {
  if (!configured()) throw new AIError(503, 'AI is not configured on this server');
  const model = modelFor(purpose);
  const r = PROVIDER === 'openai'
    ? await openaiChat({ model, system, messages, tools, runTool, maxTokens, maxIterations, effort })
    : await anthropicChat({ model, system, messages, tools, runTool, maxTokens, maxIterations, effort });
  await record(meta, r.model || model, r.usage);
  return r;
}

// ---------------- Transcription (speech to text) ----------------
// Audio interview answers become text before AI scoring. Only OpenAI offers a
// transcription endpoint here, so this always uses the OpenAI key regardless of
// AI_PROVIDER. It is best-effort: the interview module catches AIError and lets
// a human review the audio when transcription is unavailable or unfunded.
export function canTranscribe() {
  return !!process.env.OPENAI_API_KEY;
}

export async function transcribe({ dataUrl, buffer, mime = 'audio/webm', language = null, prompt = null, meta = null }) {
  if (!process.env.OPENAI_API_KEY) throw new AIError(503, 'Transcription needs an OpenAI API key on the server');
  let bytes = buffer;
  if (!bytes && dataUrl) {
    const comma = dataUrl.indexOf(',');
    const m = /data:([^;]+)/.exec(dataUrl.slice(0, comma));
    if (m) mime = m[1].split(';')[0];
    bytes = Buffer.from(dataUrl.slice(comma + 1), 'base64');
  }
  if (!bytes || !bytes.length) throw new AIError(400, 'No audio to transcribe');
  const model = process.env.AI_TRANSCRIBE_MODEL || 'whisper-1';
  const ext = (mime.split(';')[0].split('/')[1] || 'webm').replace('mpeg', 'mp3').replace('x-m4a', 'm4a').replace('mp4', 'm4a');
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: mime }), `answer.${ext}`);
  form.append('model', model);
  if (language) form.append('language', language);
  if (prompt) form.append('prompt', String(prompt).slice(-400)); // continuity with the previous clip
  let res;
  try {
    res = await fetch(`${OPENAI_URL}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      body: form,
      signal: AbortSignal.timeout(5 * 60 * 1000),
    });
  } catch (e) {
    const why = e?.cause?.code || e?.name || e?.message || 'network error';
    throw new AIError(502, `Could not reach the transcription service (${why}).`);
  }
  if (!res.ok) {
    let msg = '', code = '';
    try { const err = (await res.json())?.error; msg = err?.message || ''; code = err?.code || err?.type || ''; } catch { /* no body */ }
    if (res.status === 429 && /quota|credit|billing/i.test(`${code} ${msg}`)) throw new AIError(503, 'The AI account has no credits left for transcription. Add credits on the OpenAI billing page.');
    if (res.status === 401) throw new AIError(503, 'AI key is invalid, contact the platform administrator');
    throw new AIError(502, `Transcription failed (${res.status}): ${msg || res.statusText}`);
  }
  const out = await res.json().catch(() => ({}));
  await record(meta, model, { input_tokens: 0, output_tokens: 0 });
  return { text: String(out.text || '').trim(), model };
}

// Masked view of the active key for the billing page
export function keyInfo() {
  const key = PROVIDER === 'openai' ? process.env.OPENAI_API_KEY : process.env.ANTHROPIC_API_KEY;
  return { configured: !!key, last4: key ? key.slice(-4) : null };
}
