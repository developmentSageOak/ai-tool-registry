-- AI Tool Registry schema. Safe to run on every boot (idempotent).

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT,
  password_hash TEXT,                       -- null for Google-only accounts
  role          TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('admin','editor')),
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS roles (
  id         TEXT PRIMARY KEY,               -- slug, e.g. 'teachers'
  name       TEXT NOT NULL,
  who        TEXT,                           -- "Classroom and home-study teachers"
  note       TEXT,                           -- summary shown under the role's pass
  sort       INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tools (
  id                 SERIAL PRIMARY KEY,
  clickup_id         TEXT UNIQUE,            -- source task in the ClickUp list, if imported
  name               TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'Unverified'
                     CHECK (status IN ('Unverified','Under Review','Approved - Limited','Approved','Not Approved','Retired')),

  -- Staff dashboard (public)
  show_on_dashboard  BOOLEAN NOT NULL DEFAULT FALSE,
  public_name        TEXT,                   -- defaults to name
  public_description TEXT,
  limited_group      TEXT,                   -- "Who has access" for Approved - Limited tools
  sort               INT NOT NULL DEFAULT 100,

  -- Governance (IT only)
  vendor             TEXT,
  lane               TEXT,
  tool_type          TEXT,
  account_type       TEXT,
  who_may_use        TEXT[] NOT NULL DEFAULT '{}',
  approved_uses      TEXT,
  conditions         TEXT,
  approved_by        TEXT,
  business_owner     TEXT,
  it_owner           TEXT,
  approval_date      DATE,
  next_review_date   DATE,

  -- Data and privacy (IT only)
  data_environment   TEXT,
  max_data_allowed   TEXT,
  trains_on_data     TEXT,
  zdr_status         TEXT,
  dpa_status         TEXT,
  data_retention     TEXT,
  model_providers    TEXT,
  coppa_age_limits   TEXT,

  -- Licensing and cost (IT only, never public)
  licensing_seats    TEXT,
  annual_cost        NUMERIC(12,2),
  renewal_date       DATE,

  -- Links (IT only)
  dpa_link           TEXT,
  learnplatform_link TEXT,
  evidence_link      TEXT,
  vendor_terms_link  TEXT,

  it_notes           TEXT,                   -- the ClickUp description (why listed, source, open items)

  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by         TEXT
);

-- Per-role access for tools shown on the role tabs.
CREATE TABLE IF NOT EXISTS role_access (
  tool_id     INT  NOT NULL REFERENCES tools(id) ON DELETE CASCADE,
  role_id     TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE ON UPDATE CASCADE,
  level       TEXT NOT NULL DEFAULT 'no' CHECK (level IN ('yes','limited','no')),
  label       TEXT,                          -- override text, e.g. "Until January"
  until_date  DATE,                          -- after this date the dashboard shows "Not available"
  PRIMARY KEY (tool_id, role_id)
);

-- Editable page text for the staff dashboard.
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_log (
  id         BIGSERIAL PRIMARY KEY,
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_email TEXT,
  action     TEXT NOT NULL,                  -- create | update | delete | import | login
  entity     TEXT NOT NULL,                  -- tool | role | settings | user | session
  entity_id  TEXT,
  summary    TEXT,
  changes    JSONB
);
CREATE INDEX IF NOT EXISTS audit_log_at_idx ON audit_log (at DESC);

-- Session store (connect-pg-simple)
CREATE TABLE IF NOT EXISTS "session" (
  "sid"    VARCHAR NOT NULL PRIMARY KEY,
  "sess"   JSON NOT NULL,
  "expire" TIMESTAMP(6) NOT NULL
);
CREATE INDEX IF NOT EXISTS "IDX_session_expire" ON "session" ("expire");
