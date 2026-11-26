// Text helpers shared by every AI feature: HTML stripping, the house rule
// against em/en dashes, and lenient JSON extraction from model output.

export const stripHtml = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

// House rule: no em/en dashes in any AI-produced text. Replace a spaced dash
// with a comma, an unspaced one with nothing (word-join), leaving plain
// hyphens in ranges/codes (e.g. 20-29, WAS-002) untouched.
export const NO_DASH_RULE = 'Never use an em dash or en dash (— or –) anywhere in your reply. Use a comma, a full stop, or a colon instead. Plain hyphens in codes or ranges are fine.';
export function noDash(text) {
  if (text == null) return text;
  return String(text)
    .replace(/\s+[—–]\s+/g, ', ')  // spaced dash → comma
    .replace(/[—–]/g, ', ');       // any remaining em/en dash → comma
}

// Pull the first JSON object/array out of a model response
export function parseJson(text) {
  const start = Math.min(...['{', '['].map((c) => {
    const i = text.indexOf(c); return i === -1 ? Infinity : i;
  }));
  if (!Number.isFinite(start)) throw new Error('No JSON found in AI response');
  const candidate = text.slice(start).replace(/```$/m, '').trim();
  // walk back from the end until it parses (handles trailing prose)
  for (let end = candidate.length; end > 0; end--) {
    const ch = candidate[end - 1];
    if (ch !== '}' && ch !== ']') continue;
    try { return JSON.parse(candidate.slice(0, end)); } catch { /* keep walking */ }
  }
  throw new Error('AI response was not valid JSON');
}
