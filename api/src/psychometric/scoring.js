// Talent Insights scoring: scale labels and the deterministic per-dimension
// score (reverse items flipped, mean, mapped to 1..10). No AI involved.

const DEFAULT_LABELS = {
  5: ['Strongly disagree', 'Disagree', 'Neutral', 'Agree', 'Strongly agree'],
  4: ['Strongly disagree', 'Disagree', 'Agree', 'Strongly agree'],
  6: ['Strongly disagree', 'Disagree', 'Slightly disagree', 'Slightly agree', 'Agree', 'Strongly agree'],
  7: ['Strongly disagree', 'Disagree', 'Slightly disagree', 'Neutral', 'Slightly agree', 'Agree', 'Strongly agree'],
};

function parseLabels(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') { try { return JSON.parse(raw); } catch { return null; } }
  return null;
}

export function labelsFor(test) {
  const labels = parseLabels(test.scale_labels);
  if (labels && labels.length === test.scale_points) return labels;
  return DEFAULT_LABELS[test.scale_points] || Array.from({ length: test.scale_points }, (_, i) => String(i + 1));
}

// ---------------- Scoring ----------------
// Per dimension: flip reverse-worded items, average, then map the 1..points
// range linearly onto 1..10 (and 0..100). Exact arithmetic, no norms.
export function scoreResponses(test, dimensions, items, responses) {
  const P = test.scale_points;
  const byItem = new Map(responses.map((r) => [r.item_id, r.value]));
  const scores = {};
  for (const d of dimensions) {
    const vals = [];
    for (const it of items) {
      if (it.dimension_id !== d.id) continue;
      const v = byItem.get(it.id);
      if (v == null) continue;
      vals.push(it.reverse ? P + 1 - v : v);
    }
    if (!vals.length) { scores[d.id] = { raw: null, score10: null, pct: null, answered: 0 }; continue; }
    const raw = vals.reduce((a, b) => a + b, 0) / vals.length;
    const unit = P > 1 ? (raw - 1) / (P - 1) : 0;
    scores[d.id] = {
      raw: Math.round(raw * 100) / 100,
      score10: Math.max(1, Math.min(10, Math.round((unit * 9 + 1) * 10) / 10)),
      pct: Math.round(unit * 100),
      answered: vals.length,
    };
  }
  return scores;
}

export const band = (s) => (s == null ? 'n/a' : s < 3.5 ? 'low' : s < 7.5 ? 'moderate' : 'high');
export const round1 = (x) => Math.round(x * 10) / 10;
