// Default design and application form of a company's careers site. The
// design has a GLOBAL part (brand, font, colours, navigation, footer) and one
// part per page (jobs, talent). Staff edit a DRAFT; Publish copies it to LIVE,
// which is what the public links show.

export const FONTS = ['System', 'Inter', 'Poppins', 'Roboto', 'Lato', 'Nunito', 'Merriweather', 'Playfair Display'];

export function defaultDesign(companyName) {
  return {
    global: {
      logo: null,
      accent: '#0055FF',
      font: 'System',
      nav: { links: [] },            // [{ label, url }]
      footer: { text: `© ${new Date().getFullYear()} ${companyName}`, links: [] },
    },
    pages: {
      jobs: {
        hero: { background: null, eyebrow: 'Unleash your potential', heading: `Build your career at ${companyName}`, body: 'Find opportunities that match your ambition and grow with confidence. Explore the roles below and apply in a few minutes.' },
        intro: { title: 'Shape the future with us', body: 'We are looking for people who care about doing things well. Have a look at our open positions, or leave your CV in our talent pool for future opportunities.', image: null },
        list: { title: `Jobs at ${companyName}`, showSearch: true, emptyText: 'There are no open positions right now. Join our talent pool and we will contact you when one opens.' },
      },
      talent: {
        hero: { background: null, eyebrow: 'Future opportunities', heading: `Join the talent pool of ${companyName}`, body: 'No open position fits you today? Share your CV and we will reach out when the right opportunity opens.' },
        intro: { title: 'Why join our talent pool', body: 'We review every profile. When a role matches your experience, we contact you directly.', image: null },
        form: { title: 'Share your CV' },
      },
    },
  };
}

// The application form: ordered fields. name, email and cv cannot be removed.
export function defaultForm() {
  return {
    fields: [
      { key: 'name', type: 'text', label: 'Full name', required: true, locked: true },
      { key: 'email', type: 'email', label: 'Email address', required: true, locked: true },
      { key: 'phone', type: 'tel', label: 'Phone number', required: false },
      { key: 'cv', type: 'file', label: 'CV / résumé (PDF or Word)', required: true, locked: true },
      { key: 'cover_letter', type: 'textarea', label: 'Cover letter', required: false },
    ],
  };
}

// Library the builder offers (besides "Create new")
export const FIELD_LIBRARY = [
  { key: 'cover_letter', type: 'textarea', label: 'Cover letter' },
  { key: 'gender', type: 'select', label: 'Gender', options: ['Female', 'Male', 'Prefer not to say'] },
  { key: 'date_of_birth', type: 'date', label: 'Date of birth' },
  { key: 'nationality', type: 'text', label: 'Nationality' },
  { key: 'address', type: 'text', label: 'Address' },
  { key: 'diploma', type: 'text', label: 'Highest diploma' },
  { key: 'university', type: 'text', label: 'University / school' },
  { key: 'current_company', type: 'text', label: 'Current company' },
  { key: 'current_position', type: 'text', label: 'Current position' },
  { key: 'experience_years', type: 'number', label: 'Years of experience' },
  { key: 'expected_salary', type: 'text', label: 'Expected salary' },
  { key: 'availability', type: 'date', label: 'Available from' },
  { key: 'linkedin', type: 'url', label: 'LinkedIn profile' },
  { key: 'portfolio', type: 'url', label: 'Portfolio / website' },
  { key: 'languages', type: 'text', label: 'Languages spoken' },
  { key: 'diploma_file', type: 'file', label: 'Diploma or certificate (PDF, Word or image)' },
  { key: 'id_document', type: 'file', label: 'ID document (PDF or image)' },
  { key: 'referral', type: 'text', label: 'How did you hear about us?' },
  // the rest of the candidate record (see careers/export.js): asked only if the organisation adds them
  { key: 'location', type: 'text', label: 'City / location' },
  { key: 'description', type: 'textarea', label: 'About you' },
  { key: 'skills', type: 'text', label: 'Skills' },
  { key: 'employment_status', type: 'select', label: 'Employment status', options: ['Employed', 'Self-employed', 'Unemployed', 'Student'] },
  { key: 'current_department', type: 'text', label: 'Current department' },
  { key: 'industry', type: 'text', label: 'Industry' },
  { key: 'current_salary', type: 'text', label: 'Current salary' },
  { key: 'current_benefits', type: 'text', label: 'Current benefits' },
  { key: 'expected_benefits', type: 'text', label: 'Expected benefits' },
  { key: 'notice_period', type: 'text', label: 'Notice period' },
  { key: 'highest_qualification', type: 'select', label: 'Highest qualification', options: ['Secondary school', 'Diploma', "Bachelor's degree", "Master's degree", 'Doctorate', 'Professional certification'] },
  { key: 'graduation_date', type: 'date', label: 'Graduation date' },
  { key: 'referrer_name', type: 'text', label: 'Referred by (name)' },
  { key: 'referrer_reference', type: 'text', label: 'Referrer employee number' },
];

export const FIELD_TYPES = ['text', 'textarea', 'email', 'tel', 'url', 'number', 'date', 'select', 'checkbox', 'file'];
export const LOCKED_KEYS = ['name', 'email', 'cv'];
