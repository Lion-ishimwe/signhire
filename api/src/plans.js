// Plans: a named bundle of module switches for an organisation. Exams and the
// item bank are part of every plan. Psychometric assessments are on in every
// plan because they are paid per use (see psychometric/requests.js).
//   Basic    Careers, Exams, Interviews, Documents for recruitment only (offers and contracts)
//   Premium  Basic + AI, Surveys, full Documents
//   Gold     Premium + People (employees and leave)
import { pool } from './db.js';

const base = { careers_enabled: 1, interviews_enabled: 1, psychometric_enabled: 1, documents_enabled: 1 };
export const PLANS = {
  basic: { label: 'Basic', switches: { ...base, documents_scope: 'recruitment', ai_enabled: 0, surveys_enabled: 0, people_enabled: 0 } },
  premium: { label: 'Premium', switches: { ...base, documents_scope: 'full', ai_enabled: 1, surveys_enabled: 1, people_enabled: 0 } },
  gold: { label: 'Gold', switches: { ...base, documents_scope: 'full', ai_enabled: 1, surveys_enabled: 1, people_enabled: 1 } },
};
export const PLAN_COLUMNS = 'plan, documents_scope';

// The plan a company is really on: its saved plan while every switch still matches it, otherwise "custom"
export function planOf(company) {
  const p = PLANS[company?.plan];
  if (!p) return company?.plan ? 'custom' : null;
  return Object.entries(p.switches).every(([k, v]) => (typeof v === 'number' ? Number(!!company[k]) === v : company[k] === v)) ? company.plan : 'custom';
}

export async function applyPlan(companyId, plan) {
  const p = PLANS[plan];
  if (!p) throw Object.assign(new Error('Choose Basic, Premium or Gold'), { status: 400 });
  const cols = Object.keys(p.switches);
  const [r] = await pool.query(`UPDATE companies SET plan = ?, ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [plan, ...cols.map((c) => p.switches[c]), companyId]);
  return r.affectedRows > 0;
}
