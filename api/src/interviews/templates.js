// Interview templates maintained by the superadmin (company_id NULL,
// is_template = 1). A company creates an interview from one of these; the
// superadmin can edit them in the platform Interviews tab. Seeded once on
// first boot by ensureInterviewTemplates() in interviewRoutes.js.

export const DEFAULT_EMAIL_SUBJECT = 'Interview invitation from {organization}';
export const DEFAULT_EMAIL_BODY = `Hello {name},

You are invited to complete a short interview for {organization}: "{interview}".

{how_line}{closing_line}

Sign in and it will open on your dashboard: {link}

We look forward to hearing from you.

{organization}`;

// The same invitation in French, sent to people who read French when the organisation kept the standard wording
export const DEFAULT_EMAIL_SUBJECT_FR = 'Invitation à un entretien de {organization}';
export const DEFAULT_EMAIL_BODY_FR = `Bonjour {name},

{organization} vous invite à passer un court entretien : « {interview} ».

{how_line}{closing_line}

Connectez-vous et il s'ouvrira sur votre tableau de bord : {link}

Dans l'attente de votre participation.

{organization}`;

export const DEFAULT_THANKS = 'Thank you for completing the interview. The team will review your answers and be in touch.';

// Each template: a competency rubric and a few questions mapped to a competency.
export const TEMPLATES = {
  behavioural: {
    name: 'General behavioural interview',
    mode: 'ai',
    answer_type: 'either',
    description: 'A short set of behavioural questions suitable for most roles.',
    competencies: [
      { name: 'Communication', description: 'Explains clearly and structures the answer well.' },
      { name: 'Problem solving', description: 'Breaks a problem down and reasons towards a solution.' },
      { name: 'Teamwork', description: 'Works with others and handles disagreement constructively.' },
      { name: 'Ownership', description: 'Takes responsibility and follows through to a result.' },
    ],
    questions: [
      { prompt: 'Tell us briefly about yourself and why this role interests you.', competency: 'Communication' },
      { prompt: 'Describe a difficult problem you solved recently. What did you do, and what was the result?', competency: 'Problem solving' },
      { prompt: 'Tell us about a time you disagreed with a teammate. How did you handle it?', competency: 'Teamwork' },
      { prompt: 'Describe something you were responsible for that did not go as planned. What did you do about it?', competency: 'Ownership' },
    ],
  },
  leadership: {
    name: 'Leadership and management',
    mode: 'ai',
    answer_type: 'either',
    description: 'For team lead, supervisor and manager roles.',
    competencies: [
      { name: 'People leadership', description: 'Motivates, develops and supports a team.' },
      { name: 'Decision making', description: 'Makes sound decisions with incomplete information.' },
      { name: 'Delivery', description: 'Plans, prioritises and delivers results through others.' },
      { name: 'Handling conflict', description: 'Addresses difficult situations and underperformance fairly.' },
    ],
    questions: [
      { prompt: 'Describe how you have helped a team member grow or improve. What did you do?', competency: 'People leadership' },
      { prompt: 'Tell us about a hard decision you made without all the information you wanted.', competency: 'Decision making' },
      { prompt: 'How do you plan and keep a team on track when priorities change? Give an example.', competency: 'Delivery' },
      { prompt: 'Describe a time you had to address poor performance or a conflict on your team.', competency: 'Handling conflict' },
    ],
  },
  service: {
    name: 'Customer service and support',
    mode: 'ai',
    answer_type: 'either',
    description: 'For front-line, support and client-facing roles.',
    competencies: [
      { name: 'Empathy', description: 'Understands the customer and responds with care.' },
      { name: 'Problem resolution', description: 'Resolves issues calmly and effectively.' },
      { name: 'Communication', description: 'Clear, polite and professional under pressure.' },
    ],
    questions: [
      { prompt: 'Tell us about a time you turned an unhappy customer into a satisfied one.', competency: 'Empathy' },
      { prompt: 'Describe a difficult complaint you handled. What steps did you take?', competency: 'Problem resolution' },
      { prompt: 'How do you stay calm and clear when a customer is upset? Give an example.', competency: 'Communication' },
    ],
  },
};
