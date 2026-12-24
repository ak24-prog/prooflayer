# ProofLayer — private QA workspace

ProofLayer is a single-owner QA workspace for projects, test cases, bugs, and test-run records.

## Deployment architecture (free tiers)

- Website: GitHub Pages.
- API: Cloudflare Workers.
- Database: Cloudflare D1.
- Access: one owner account configured by environment variables. There is no public registration or team access.
- Price to use: free. Cloudflare free-plan limits apply.

## Deploy the API

You need a free Cloudflare account and Node.js 20+ on your computer. From a terminal:

```sh
cd cloudflare
npm install
npx wrangler login
npx wrangler d1 create prooflayer-db
```

The D1 command prints a database ID. Copy it into `cloudflare/wrangler.toml`, replacing `REPLACE_WITH_D1_DATABASE_ID`.

Initialize the database:

```sh
npx wrangler d1 execute prooflayer-db --remote --file=./schema.sql
```

Set the public configuration values (the origin is the GitHub Pages origin, not the full page URL):

```sh
npx wrangler secret put ADMIN_EMAIL
npx wrangler secret put ADMIN_PASSWORD_HASH
npx wrangler secret put JWT_SECRET
npx wrangler secret put FRONTEND_ORIGIN
```

For `ADMIN_PASSWORD_HASH`, generate the PBKDF2 hash locally. Do not use your actual password in a command that will be saved in shell history. One option is to run:

```sh
node scripts/hash-password.mjs
```

The script currently accepts the password as an argument. For better shell-history hygiene, run it in a private terminal session and clear the command history afterwards. Paste the resulting `salt:hash` value into the Cloudflare secret prompt.

Set `JWT_SECRET` to a unique random string of at least 32 characters. Set `FRONTEND_ORIGIN` to exactly:

```
https://ak24-prog.github.io
```

Deploy:

```sh
npx wrangler deploy
```

Wrangler prints the Worker URL, typically `https://prooflayer-api.<your-account-subdomain>.workers.dev`.

## Connect the private workspace

Open the repository's `app.html` and replace the `API` constant near the start of its script with your exact Worker URL (no trailing slash). Commit that change. Then open:

`https://ak24-prog.github.io/prooflayer/app.html`

Sign in with the email and password you configured. The API stores projects, test cases, bugs, and test runs in D1. Login returns a short-lived 8-hour token.

## API endpoints

- `GET /api/health` (public health check)
- `POST /api/auth/login` (owner sign-in)
- `GET /api/auth/me`
- `GET|POST /api/projects`
- `PATCH|DELETE /api/projects/:id`
- `GET|POST /api/projects/:id/test-cases`
- `PATCH|DELETE /api/test-cases/:id`
- `GET|POST /api/projects/:id/bugs`
- `PATCH|DELETE /api/bugs/:id`
- `GET|POST /api/projects/:id/runs`

Every endpoint except health and login requires a valid bearer token.

## Important security and product notes

- Never commit secrets, passwords, tokens, or database credentials.
- Keep the GitHub repository private if you also want the source code itself to be private. The application login does not hide a public repository's source.
- Configure Cloudflare account security and review its current free-plan quotas before production use.
- Export/back up important D1 data periodically. Free service does not mean guaranteed backups or zero downtime.
- This MVP records QA work; it does not execute Playwright/Selenium tests, scan live websites, or run smart-contract security analysis.
- The older `backend/` Express implementation is retained as a local alternative/reference. The free deployment path is `cloudflare/`.

## Frontend

- `index.html`: ProofLayer landing page and local checklist demo.
- `app.html`: private owner workspace UI.
