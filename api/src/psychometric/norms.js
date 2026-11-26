// Norms for standard Talent Insights instruments.
//
// A norm is the distribution of per-dimension scores (1..10, one decimal) of
// everyone in a norm group who completed one exact version of the instrument.
// From it a raw score becomes a percentile ("higher than 82% of the group")
// and a sten (1..10, mean 5.5, sd 2). Norms are computed and switched on by
// the superadmin; below NORM_MIN_N they can only be activated as provisional.
import { pool } from '../db.js';

export const NORM_MIN_N = Math.max(1, Number(process.env.NORM_MIN_N) || 200);

const key = (x) => (Math.round(x * 10) / 10).toFixed(1);

// Percentile of x within a distribution {score: count}: share below plus half of ties
export function percentileOf(dist, n, x) {
  if (!n) return null;
  const k = Number(key(x));
  let below = 0, equal = 0;
  for (const [s, c] of Object.entries(dist)) {
    const v = Number(s);
    if (v < k) below += c; else if (v === k) equal += c;
  }
  return Math.round(((below + 0.5 * equal) / n) * 100);
}

export function stenOf(mean, sd, x) {
  if (sd == null || sd === 0) return 5;
  return Math.max(1, Math.min(10, Math.round(5.5 + (2 * (x - mean)) / sd)));
}

// Band on the normed scale: bottom 3 stens low, top 3 high
export const stenBand = (sten) => (sten == null ? 'n/a' : sten <= 3 ? 'low' : sten >= 8 ? 'high' : 'moderate');

// Build (or rebuild) the norm tables of one group from every submitted result
export async function computeNorm(testId, groupId) {
  const [rows] = await pool.query(
    `SELECT r.scores FROM psychometric_results r
     JOIN psychometric_invites v ON v.id = r.invite_id
     WHERE v.test_id = ? AND v.norm_group_id = ? AND v.status = 'submitted'`, [testId, groupId]
  );
  const [dims] = await pool.query('SELECT id FROM psychometric_dimensions WHERE test_id = ?', [testId]);
  const perDim = new Map(dims.map((d) => [d.id, []]));
  for (const r of rows) {
    const scores = typeof r.scores === 'string' ? JSON.parse(r.scores) : r.scores;
    for (const d of dims) {
      const s = scores?.[d.id]?.score10;
      if (typeof s === 'number') perDim.get(d.id).push(s);
    }
  }
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('DELETE FROM psychometric_norms WHERE test_id = ? AND norm_group_id = ?', [testId, groupId]);
    for (const [dimId, vals] of perDim) {
      const n = vals.length;
      const mean = n ? vals.reduce((a, b) => a + b, 0) / n : null;
      const sd = n > 1 ? Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
      const dist = {};
      for (const v of vals) dist[key(v)] = (dist[key(v)] || 0) + 1;
      await conn.query(
        'INSERT INTO psychometric_norms (test_id, norm_group_id, dimension_id, n, mean, sd, dist) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [testId, groupId, dimId, n, mean != null ? Math.round(mean * 1000) / 1000 : null, Math.round(sd * 1000) / 1000, JSON.stringify(dist)]
      );
    }
    await conn.query('UPDATE psychometric_norm_groups SET n_last = ?, computed_at = NOW() WHERE id = ?', [rows.length, groupId]);
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  return { n: rows.length, dimensions: dims.length };
}

// The active norm of a group, as a map dimension -> {n, mean, sd, dist}, or null
export async function loadActiveNorm(testId, groupId) {
  if (!groupId) return null;
  const [[g]] = await pool.query(
    'SELECT id, name, active, provisional, n_last, computed_at FROM psychometric_norm_groups WHERE id = ? AND test_id = ?', [groupId, testId]
  );
  if (!g || !g.active) return null;
  const [rows] = await pool.query('SELECT dimension_id, n, mean, sd, dist FROM psychometric_norms WHERE test_id = ? AND norm_group_id = ?', [testId, groupId]);
  if (!rows.length) return null;
  const byDim = {};
  for (const r of rows) byDim[r.dimension_id] = { n: r.n, mean: r.mean == null ? null : Number(r.mean), sd: Number(r.sd), dist: typeof r.dist === 'string' ? JSON.parse(r.dist) : r.dist };
  return { group: { id: g.id, name: g.name, n: g.n_last, provisional: !!g.provisional, computed_at: g.computed_at }, byDim };
}

// Normed values for one participant's scores: dimension -> {percentile, sten, band}
export function applyNorm(norm, scores) {
  if (!norm) return null;
  const out = {};
  for (const [dimId, t] of Object.entries(norm.byDim)) {
    const s = scores?.[dimId]?.score10;
    if (typeof s !== 'number' || !t.n) continue;
    const sten = stenOf(t.mean, t.sd, s);
    out[dimId] = { percentile: percentileOf(t.dist, t.n, s), sten, band: stenBand(sten) };
  }
  return out;
}
