# Sage Oak AI Tool Registry

The registry of AI tools Sage Oak uses, with two faces:

- **Staff dashboard** (`/`): which AI tools each role can use, what data can go in them, what's not approved or under review, and how to ask for a new tool. It updates on its own a second or two after an admin saves a change.
- **Admin area** (`/admin`): add and edit tools, per-role access, page wording, roles and admin users. Every change is logged under Activity.

This app is the source of truth for the registry (decided Dec 7, 2026). The ClickUp "AI Tool Registry" list was imported once and is kept read-only for history.

## How it works

- Node 20+, Express, Postgres. No front-end build step.
- Admin sign-in is email and password (bcrypt, sessions stored in Postgres, 8-hour idle timeout). Admins manage users, roles, imports and deletes. Editors edit tools and page text.
- Live updates use Postgres `LISTEN/NOTIFY` and server-sent events, so they also work if Railway runs more than one instance. Dashboards fall back to a 5-minute refresh if a network blocks the live stream.
- The public API (`/api/dashboard`) returns staff-safe fields only. Cost, licensing, DPA and vendor terms, retention, links and IT notes never leave the admin API. A test checks this.
- Brand colors are from the Sage Oak Brand Colors sheet: navy `#1c476c` and sage `#80938a`, with the green, neutral and callout tones from the same sheet. To show the logo, add the brand PNG as `public/logo.png`. Until then the header shows the school name as text.

## Environment variables

| Variable | Required | Notes |
| --- | --- | --- |
| `DATABASE_URL` | yes | Railway sets this when you add Postgres and reference it. |
| `SESSION_SECRET` | yes in production | 32+ random characters. Generate it with `openssl rand -hex 32`. |
| `NODE_ENV` | yes | `production` on Railway, so cookies are only sent over HTTPS. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | first boot | Creates the first admin when no users exist. Password must be 12+ characters. Remove both after the first sign-in. |
| `DASHBOARD_ACCESS` | no | `public` (default, anyone with the link), `google` (Sage Oak Google accounts), or `admin` (admins and editors only). |
| `BASE_URL` | no | Defaults to `https://$RAILWAY_PUBLIC_DOMAIN`. Set it if you add a custom domain. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | later | Turns on "Sign in with Google". |
| `GOOGLE_ALLOWED_DOMAINS` | no | Comma-separated. Default `sageoak.education`. |
| `CLICKUP_API_TOKEN`, `CLICKUP_LIST_ID` | no | Only for the ClickUp import. List id defaults to `1600650000003043`. |

## Deploy to Railway

1. New project, then **Deploy from GitHub repo** and pick this repository.
2. Add a **Postgres** database to the project. On the app service, add the variable `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`.
3. Add `NODE_ENV=production`, `SESSION_SECRET`, `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
4. Under the service's Networking settings, generate a domain. Set the healthcheck path to `/healthz`.
5. Deploy. The app creates its tables and loads the starting data on first boot.
6. Sign in at `/admin`, then delete `ADMIN_PASSWORD` from Railway (the account stays).
7. To fill the IT fields from ClickUp without giving the server a token, sign in as an admin, open **Import**, and upload a ClickUp export file (`{ "tasks": [...] }`, ClickUp task JSON with custom fields). Same matching and rules as below.
8. Optional alternative: set `CLICKUP_API_TOKEN` and run **Import** once to pull every IT field (cost, licensing, DPA, retention, links and notes) from ClickUp. The import matches on ClickUp task id and never touches staff dashboard fields or role access. Remove the token afterward.

Railway's start command is `npm start`. No build command is needed.

## Turning on Google sign-in later

1. In Google Cloud Console, under the Sage Oak organization, create an OAuth client of type **Web application**.
2. Authorized redirect URI: `https://<your-domain>/auth/google/callback`.
3. OAuth consent screen: user type **Internal**, so only Sage Oak accounts can sign in.
4. In Railway set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `DASHBOARD_ACCESS=google`.

The app checks that each account is verified and belongs to an allowed Google Workspace domain (the `hd` claim), not just that the email ends in the domain. Staff who sign in become dashboard viewers. An admin or editor who signs in with Google gets their admin role, so you can remove their passwords once Google sign-in works.

## Run locally

```bash
npm install
DATABASE_URL=postgres://localhost/registry ADMIN_EMAIL=you@sageoak.education ADMIN_PASSWORD='a-long-local-password' npm run dev
# tests use a throwaway database that gets wiped
TEST_DATABASE_URL=postgres://localhost/registry_test npm test
```

## Data model

- `tools`: one row per tool. Staff fields (shown name, description, who has access for limited tools, sort, show on dashboard) and IT fields mirroring the ClickUp custom fields.
- `role_access`: per tool and role, `yes`, `limited` or `no`, an optional label ("Until January") and an optional end date after which the dashboard shows Not available.
- `roles`, `settings` (page wording), `users`, `audit_log`, `session`.

How tools land on the dashboard (only those with **Show on staff dashboard** checked):

| Status | Where it appears |
| --- | --- |
| Approved | Role tabs and the all-roles matrix, using role access |
| Approved - Limited | "Approved for specific groups" table |
| Under Review | "Being reviewed" |
| Unverified, embedded AI feature | Grouped as "AI inside tools we already use" |
| Unverified, standalone | "Being reviewed" |
| Not Approved | "Not approved" |
| Retired | Never shown |
