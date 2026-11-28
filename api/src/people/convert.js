// A hired candidate becomes an employee (the recruiter's "Convert to employee"
// button). The same sign-in account is kept; the profile is filled in from the
// application, the candidate's details and the accepted offer; and the files we
// already hold are filed in the employee's documents:
//   Recruitment : the CV and what was uploaded with the application
//   Contracts   : the signed offer letter and the signed contract
import fsp from 'node:fs/promises';
import { pool } from '../db.js';
import { saveUpload, uploadPath } from '../uploads.js';
import { ensureCandidateAccount } from '../careers/candidates.js';
import { ensureFolders, json, day } from './core.js';

const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

async function fileCopy({ companyId, employeeId, folderId, from, name, ext, source, user }) {
  let buffer;
  try { buffer = await fsp.readFile(uploadPath(from)); } catch { return false; } // the original is gone: skip it
  const rel = await saveUpload({ companyId, kind: 'employee-files', buffer, ext });
  await pool.query('INSERT INTO employee_files (employee_id, folder_id, name, path, ext, size, source, uploaded_by, uploaded_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [employeeId, folderId, String(name).slice(0, 190), rel, ext, buffer.length, source, user.id, user.name || user.email]);
  return true;
}

export async function convertApplicant({ user, applicantId, createEmployee }) {
  const [[a]] = await pool.query(
    `SELECT a.*, j.title AS job_title, cl.id AS client_id, j.offer_salary, ps.kind AS stage_kind
     FROM applicants a LEFT JOIN jobs j ON j.id = a.job_id LEFT JOIN clients cl ON cl.id = j.client_id AND cl.deleted_at IS NULL
     LEFT JOIN pipeline_stages ps ON ps.id = a.stage_id WHERE a.id = ? AND a.company_id = ?`, [applicantId, user.company_id]); // a deleted client: the organisation itself becomes the employer
  if (!a) throw fail(404, 'Applicant not found');
  if (a.stage_kind !== 'hired') throw fail(409, 'Only a hired candidate can become an employee. Move them to Hired first.');
  const [[already]] = await pool.query('SELECT id FROM employees WHERE company_id = ? AND (applicant_id = ? OR email = ?) AND deleted_at IS NULL', [user.company_id, a.id, String(a.email).toLowerCase()]);
  if (already) throw fail(409, `${a.name} is already an employee`, { employee_id: already.id });

  // the same account: the candidate's, created now if they never had one
  const account = await ensureCandidateAccount({ applicant: a, actor: user });
  const answers = json(a.answers), record = json(a.record);
  const [offers] = await pool.query(
    `SELECT o.kind, o.salary, DATE_FORMAT(o.start_date, '%Y-%m-%d') AS start_date, d.title, d.status, d.signed_path FROM offers o JOIN sign_documents d ON d.id = o.document_id AND d.deleted_at IS NULL
     WHERE o.applicant_id = ? ORDER BY o.id DESC`, [a.id]);
  const agreed = offers.find((o) => o.status === 'completed' || o.status === 'sent');
  const parts = String(a.name).trim().split(/\s+/);
  const body = {
    first_name: parts[0], last_name: parts.slice(1).join(' ') || parts[0], email: a.email, phone: a.phone, job_title: a.job_title, client_id: a.client_id,
    joining_date: day(record.start_date) || day(agreed?.start_date),
    personal: { gender: answers.gender, date_of_birth: answers.date_of_birth, address: answers.address, education_level: answers.highest_qualification || answers.diploma },
    identification: { citizenship: answers.nationality },
    work: { probation_end_date: record.probation_end_date, salary: agreed?.salary || a.offer_salary, employment_type: answers.employment_type },
  };
  const employeeId = await createEmployee(user, body, { status: 'active', extra: { user_id: account.user_id, applicant_id: a.id } });

  const folders = await ensureFolders(employeeId);
  let files = 0;
  const put = async (folder, from, name, ext, source) => { if (from && await fileCopy({ companyId: user.company_id, employeeId, folderId: folders[folder], from, name, ext, source, user })) files++; };
  await put('Recruitment', a.cv_path, a.cv_name || `CV.${a.cv_ext || 'pdf'}`, a.cv_ext || 'pdf', 'application');
  let extra = []; try { extra = JSON.parse(a.files || '[]'); } catch { /* none */ }
  for (const f of extra) await put('Recruitment', f.path, f.name || `${f.label || f.key}.${f.ext}`, f.ext, 'application');
  for (const o of offers) if (o.signed_path) await put('Contracts', o.signed_path, `${o.title} (signed).pdf`, 'pdf', o.kind === 'contract' ? 'contract' : 'offer');
  return { employee_id: employeeId, name: a.name, files, account_created: !!account.created };
}
