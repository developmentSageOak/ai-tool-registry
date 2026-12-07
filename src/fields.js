// One definition of every editable tool field. The admin form, input validation,
// the ClickUp import and the public projection all read from this list.

const STATUSES = ['Unverified', 'Under Review', 'Approved - Limited', 'Approved', 'Not Approved', 'Retired'];

const OPTIONS = {
  lane: ['Operational', 'Instructional', 'Both'],
  tool_type: ['Standalone AI tool', 'Embedded AI feature'],
  account_type: ['District SSO', 'District-managed account', 'Inside another platform', 'Personal account', 'Unknown'],
  who_may_use: ['All staff', 'ELT/Cabinet', 'Teachers', 'Licensed users only', 'IT', 'Students K-5', 'Students 6-8', 'Students 9-12'],
  data_environment: ['Closed', 'Open', 'Unknown'],
  max_data_allowed: ['No PII', 'Staff internal data, no student PII', 'Student data (DPA required)', 'Unknown'],
  trains_on_data: ['No', 'Opt-out set', 'Yes', 'Unknown'],
  zdr_status: ['ZDR in place', 'Not requested', 'Not offered', 'Unknown'],
  dpa_status: ['Signed (CSDPA/NDPA)', 'In progress', 'Vendor terms only', 'None', 'Not required', 'Unknown'],
};

// type: text | textarea | select | multi | date | money | url | bool | int
// clickup: the custom field name in the ClickUp list, for import
const FIELDS = [
  // Staff dashboard
  { key: 'name', label: 'Registry name', type: 'text', group: 'Basics', required: true },
  { key: 'status', label: 'Approval status', type: 'select', options: STATUSES, group: 'Basics', required: true },
  { key: 'show_on_dashboard', label: 'Show on staff dashboard', type: 'bool', group: 'Staff dashboard', public: true },
  { key: 'public_name', label: 'Name staff see', type: 'text', group: 'Staff dashboard', public: true, hint: 'Leave blank to use the registry name.' },
  { key: 'public_description', label: 'What staff see', type: 'textarea', group: 'Staff dashboard', public: true },
  { key: 'limited_group', label: 'Who has access (Approved - Limited)', type: 'text', group: 'Staff dashboard', public: true },
  { key: 'sort', label: 'Sort order', type: 'int', group: 'Staff dashboard', public: true, hint: 'Lower numbers show first.' },

  // Governance
  { key: 'vendor', label: 'Vendor', type: 'text', group: 'Governance', clickup: 'Vendor' },
  { key: 'lane', label: 'Lane', type: 'select', options: OPTIONS.lane, group: 'Governance', clickup: 'Lane' },
  { key: 'tool_type', label: 'Tool type', type: 'select', options: OPTIONS.tool_type, group: 'Governance', clickup: 'Tool Type', public: true },
  { key: 'account_type', label: 'Account type', type: 'select', options: OPTIONS.account_type, group: 'Governance', clickup: 'Account Type' },
  { key: 'who_may_use', label: 'Who may use (ClickUp labels)', type: 'multi', options: OPTIONS.who_may_use, group: 'Governance', clickup: 'Who May Use' },
  { key: 'approved_uses', label: 'Approved uses', type: 'textarea', group: 'Governance', clickup: 'Approved Uses' },
  { key: 'conditions', label: 'Conditions', type: 'textarea', group: 'Governance', clickup: 'Conditions' },
  { key: 'approved_by', label: 'Approved by', type: 'text', group: 'Governance', clickup: 'Approved By' },
  { key: 'approval_date', label: 'Approval date', type: 'date', group: 'Governance', clickup: 'Approval Date' },
  { key: 'next_review_date', label: 'Next review date', type: 'date', group: 'Governance', clickup: 'Next Review Date' },
  { key: 'business_owner', label: 'Business owner', type: 'text', group: 'Governance', clickup: 'Business Owner' },
  { key: 'it_owner', label: 'IT owner', type: 'text', group: 'Governance', clickup: 'IT Owner' },

  // Data and privacy
  { key: 'data_environment', label: 'Data environment', type: 'select', options: OPTIONS.data_environment, group: 'Data and privacy', clickup: 'Data Environment' },
  { key: 'max_data_allowed', label: 'Max data allowed', type: 'select', options: OPTIONS.max_data_allowed, group: 'Data and privacy', clickup: 'Max Data Allowed' },
  { key: 'trains_on_data', label: 'Trains on our data', type: 'select', options: OPTIONS.trains_on_data, group: 'Data and privacy', clickup: 'Trains on Our Data' },
  { key: 'zdr_status', label: 'ZDR status', type: 'select', options: OPTIONS.zdr_status, group: 'Data and privacy', clickup: 'ZDR Status' },
  { key: 'dpa_status', label: 'DPA status', type: 'select', options: OPTIONS.dpa_status, group: 'Data and privacy', clickup: 'DPA Status' },
  { key: 'data_retention', label: 'Data retention', type: 'textarea', group: 'Data and privacy', clickup: 'Data Retention' },
  { key: 'model_providers', label: 'Model providers', type: 'textarea', group: 'Data and privacy', clickup: 'Model Providers' },
  { key: 'coppa_age_limits', label: 'COPPA / age limits', type: 'textarea', group: 'Data and privacy', clickup: 'COPPA / Age Limits' },

  // Licensing (never public)
  { key: 'licensing_seats', label: 'Licensing / seats', type: 'textarea', group: 'Licensing and cost', clickup: 'Licensing / Seats' },
  { key: 'annual_cost', label: 'Annual cost (USD)', type: 'money', group: 'Licensing and cost', clickup: 'Annual Cost' },
  { key: 'renewal_date', label: 'Renewal date', type: 'date', group: 'Licensing and cost', clickup: 'Renewal Date' },

  // Links
  { key: 'dpa_link', label: 'DPA link', type: 'url', group: 'Links', clickup: 'DPA Link' },
  { key: 'learnplatform_link', label: 'LearnPlatform link', type: 'url', group: 'Links', clickup: 'LearnPlatform Link' },
  { key: 'evidence_link', label: 'Evidence link', type: 'url', group: 'Links', clickup: 'Evidence Link' },
  { key: 'vendor_terms_link', label: 'Vendor terms link', type: 'url', group: 'Links', clickup: 'Vendor Terms Link' },

  { key: 'it_notes', label: 'IT notes (why listed, source, open items)', type: 'textarea', group: 'IT notes', rows: 10 },
];

const FIELD_BY_KEY = Object.fromEntries(FIELDS.map((f) => [f.key, f]));

class ValidationError extends Error {}

// Turn untrusted input into column values. Unknown keys are ignored.
function cleanToolInput(input, { partial = false } = {}) {
  const out = {};
  for (const f of FIELDS) {
    if (!(f.key in input)) {
      if (!partial && f.required) throw new ValidationError(`${f.label} is required`);
      continue;
    }
    let v = input[f.key];
    if (typeof v === 'string') v = v.trim();
    if (v === '' || v === undefined) v = null;

    switch (f.type) {
      case 'bool':
        v = v === true || v === 'true' || v === 'on' || v === 1;
        break;
      case 'int':
        v = v === null ? 100 : Number.parseInt(v, 10);
        if (!Number.isFinite(v)) throw new ValidationError(`${f.label} must be a whole number`);
        break;
      case 'money':
        if (v !== null) {
          v = Number(String(v).replace(/[$,\s]/g, ''));
          if (!Number.isFinite(v) || v < 0) throw new ValidationError(`${f.label} must be a dollar amount`);
        }
        break;
      case 'date':
        if (v !== null && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new ValidationError(`${f.label} must be a date (YYYY-MM-DD)`);
        break;
      case 'url':
        if (v !== null && !/^https?:\/\/\S+$/i.test(v)) throw new ValidationError(`${f.label} must start with http:// or https://`);
        break;
      case 'select':
        if (v !== null && !f.options.includes(v)) throw new ValidationError(`${f.label}: "${v}" is not an allowed value`);
        break;
      case 'multi':
        v = Array.isArray(v) ? v : v === null ? [] : [v];
        for (const x of v) if (!f.options.includes(x)) throw new ValidationError(`${f.label}: "${x}" is not an allowed value`);
        break;
      default:
        if (v !== null && typeof v !== 'string') v = String(v);
        if (v !== null && v.length > 20000) throw new ValidationError(`${f.label} is too long`);
    }
    if (f.required && (v === null || v === '')) throw new ValidationError(`${f.label} is required`);
    out[f.key] = v;
  }
  return out;
}

const ACCESS_LEVELS = ['yes', 'limited', 'no'];

function cleanAccessInput(access, roleIds) {
  const out = [];
  if (!access || typeof access !== 'object') return out;
  for (const roleId of roleIds) {
    const a = access[roleId];
    if (!a) continue;
    const level = ACCESS_LEVELS.includes(a.level) ? a.level : 'no';
    const label = typeof a.label === 'string' && a.label.trim() ? a.label.trim().slice(0, 60) : null;
    let until = typeof a.until_date === 'string' && a.until_date.trim() ? a.until_date.trim() : null;
    if (until && !/^\d{4}-\d{2}-\d{2}$/.test(until)) throw new ValidationError('Access end date must be YYYY-MM-DD');
    out.push({ role_id: roleId, level, label, until_date: until });
  }
  return out;
}

module.exports = { STATUSES, OPTIONS, FIELDS, FIELD_BY_KEY, ACCESS_LEVELS, cleanToolInput, cleanAccessInput, ValidationError };
