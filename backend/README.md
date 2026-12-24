# ProofLayer private backend

Private, single-owner QA workspace API. It is intentionally limited to one administrator account: there is no public registration, team access, or paid plan.

## Features

- Owner-only email/password sign-in with bcrypt password verification and short-lived JWTs.
- Protected project, test-case, bug, and test-run endpoints.
- SQLite storage with foreign keys and cascading project deletion.
- Rate-limited login, Helmet security headers, strict CORS origin allow-list, request-size limit.
- No credentials or database files belong in Git.

## Run locally

Requirements: Node.js 20+ and a C++ build toolchain if a prebuilt `better-sqlite3` binary is unavailable.

```sh
cd backend
npm install
cp .env.example .env
```

Generate a password hash and paste the output into `ADMIN_PASSWORD_HASH` in your local `.env`:

```sh
printf '%s' 'choose-a-long-password' | npm run hash-password
```

Set a unique `JWT_SECRET` (at least 32 characters), your owner email, and `FRONTEND_ORIGIN`. For local frontend development, use the exact local origin, such as `http://localhost:5500`.

```sh
npm run dev
```

Health check: `GET http://localhost:4000/api/health`.

## Deploy

Deploy this folder as a Node web service on a host that supports persistent disks (for example, Render). Set the service root directory to `backend`, build command to `npm install`, and start command to `npm start`. Attach a persistent disk and set `DB_PATH` to a path on that disk. Add the environment variables from `.env.example` in the host dashboard. Use your actual frontend origin in `FRONTEND_ORIGIN`; never use a wildcard. Keep the service private through the application login; do not expose secrets in the frontend or GitHub.

The API is not live merely because its source is in GitHub. A hosting service, environment variables, and persistent disk must be configured before it can accept requests. The frontend also needs to be connected to this API before the dashboard can use it.

## API

All routes except health and login require `Authorization: Bearer <token>`.

- `POST /api/auth/login` — body: `{ "email": "...", "password": "..." }`
- `GET /api/auth/me`
- `GET|POST /api/projects`
- `PATCH|DELETE /api/projects/:id`
- `GET|POST /api/projects/:id/test-cases`
- `PATCH|DELETE /api/test-cases/:id`
- `GET|POST /api/projects/:id/bugs`
- `PATCH|DELETE /api/bugs/:id`
- `GET|POST /api/projects/:id/runs`

## Important

This is an initial private single-user API foundation, not a completed SaaS product. It does not run browser automation, inspect live websites, execute smart-contract tests, send email, or provide backups by itself. Configure automated database backups with the hosting provider before storing important QA records.
