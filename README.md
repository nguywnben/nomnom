# NomNom — Nền tảng đặt và giao đồ ăn ba vai trò

NomNom là nền tảng đặt món gồm Khách hàng, Nhà hàng và Admin, với giao diện hiện đại và
quy trình đơn hàng có kiểm soát. Nhà hàng tự giao hoặc thuê đơn vị vận chuyển bên ngoài NomNom.

## Academic Project

NomNom is a graduation project developed at **FPT Polytechnic** by a six-member student team.

| Team member | Role |
|---|---|
| **Nguyễn Công Ben** | Team Leader |
| Hồ Minh Nhật | Team Member |
| Nguyễn Văn Dĩ Khang | Team Member |
| Ong Tuấn Nghĩa | Team Member |
| Trần Minh Được | Team Member |
| Nguyễn Thị Như Ngọc | Team Member |

> [!NOTE]
> This repository is an educational graduation project. It is suitable for learning, evaluation, and local demonstrations. The PAND-10 production-readiness audit (Slices 1–10: dependency/security fixes, HttpOnly cookie auth + CSRF, payment concurrency, VNPay reconciliation, migration runner, standalone worker, WCAG 2.2 AA + Playwright E2E/axe gate) is implemented on `main`; the `v1.0.0` tag is pushed only after explicit human sign-off.

## Features

### Customer

- Email registration, OTP verification, JWT authentication, and profile management
- Restaurant discovery, search, menu browsing, addresses, and persistent carts
- COD and VNPay checkout, server-validated vouchers, order history, live status polling, reorder, and restaurant reviews

### Merchant

- Restaurant onboarding and approval workflow
- KPI dashboard, order board, and order status transitions
- Menu category and item management with image uploads
- Restaurant-scoped promotion management and public review replies
- Wallet, payout requests, restaurant settings, notification inbox, and order-context chat

### Administration

- User administration and merchant application approval
- Platform overview with operational metrics
- Global order audit/refund operations and review moderation
- Merchant payout review, financial reporting, platform configuration, notifications, and support chat

## Project Status

| Area | Status |
|---|---|
| Waves 1-3: discovery, COD ordering, merchant operations | Complete |
| Wave 4: VNPay, vouchers, merchant promotions, moderation | Implementation complete; sandbox acceptance pending credentials |
| Wave 5: merchant finance, configuration, notifications, and chat | Complete and locally verified |
| Final three-role scope and delivery flow | Complete and locally verified |
| v1.0.0 production hardening (PAND-10 Slices 1–10) | Implemented; release tag pending human sign-off |

See [completed-wave documentation](./docs/README.md), the [Wave 4 report](./docs/wave-4-completed.md), and the [Wave 5 report](./docs/wave-5-completed.md) for verified scope and remaining acceptance checks.

## Repository Structure

Monorepo: React client + Express API + MySQL.

```
nomnom/
├── client/          # React/Vite frontend
├── server/          # Express API (see server/README.md)
├── database/        # Schema + seed (nomnom.sql)
└── docs/            # Project documentation (see docs/README.md)
```

| Path | Description |
|------|-------------|
| [client/](./client) | Customer, Merchant, and Admin UI |
| [server/](./server) | REST API, auth, uploads, admin |
| [database/](./database) | MySQL schema and seed data |
| [docs/](./docs) | Auth guide, planning waves, ERD, use cases |

## Tech Stack

- **Frontend**: React 19, Vite, Tailwind CSS, React Router, Context API
- **Backend**: Node.js, Express, MySQL 8, JWT, Cloudinary
- **Integrations**: Nodemailer, Cloudinary, Railway, Vercel, and VNPay sandbox
- **Product language**: Vietnamese

## Architecture

```mermaid
flowchart LR
    U["Customer / Merchant / Admin"] --> C["React + Vite client"]
    C -->|"REST /api/v1"| A["Express API"]
    A --> D[("MySQL 8")]
    A --> I["Cloudinary"]
    A --> M["SMTP email"]
    A --> V["VNPay sandbox"]
```

The application is a monorepo with role-oriented frontend modules and a single REST API. MySQL stores identity, catalog, cart, order, review, and financial records. See the [project overview](./docs/analysis/project-overview.md), [ERD](./docs/analysis/erd.md), and [use cases](./docs/analysis/usecase.md).

## Prerequisites

- Node.js 22 or newer
- npm 10 or newer (bundled with Node 22)
- MySQL 8
- Optional: Cloudinary account for uploads and SMTP credentials for real email delivery

## Quick Start

### 1. Clone and install

```bash
git clone https://github.com/nguywnben/nomnom.git
cd nomnom
cd server && npm ci
cd ../client && npm ci
cd ..
```

### 2. Create the database

```bash
mysql -u root -p -e "CREATE DATABASE IF NOT EXISTS nomnom"
mysql -u root -p nomnom < database/nomnom.sql
```

The canonical dump already contains the current schema. Apply the versioned migrations
(pre-deploy step, idempotent — safe to re-run):

```bash
cd server && npm run db:migrate && npm run db:migrate:status
```

The API does not run DDL at boot; migrations are tracked in the `schema_migrations` table
under an advisory lock. See [database migrations](./database/migrations/) and
[docs/RELEASE_RUNBOOK.md](./docs/RELEASE_RUNBOOK.md).

### 3. Configure and run the API

```bash
cd server
cp .env.example .env
# Update database settings and replace JWT_SECRET.
npm run dev
```

The API starts at `http://localhost:3000`; `GET /api/health` returns the health status.

### 4. Configure and run the client

```bash
cd client
cp .env.example .env
npm run dev
```

Open `http://localhost:5173`.

## Environment Variables

Copy the committed example files; never commit real `.env` files.

### Server

| Variable | Required | Purpose |
|---|---|---|
| `PORT` | No | API port; defaults to `3000` |
| `MYSQL_URL` | Alternative | Full MySQL connection URL, recommended on Railway |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | Yes locally | Individual MySQL connection settings |
| `CORS_ORIGIN` | Yes | Allowed frontend origin |
| `JWT_SECRET` | Yes | JWT signing secret; replace the example value |
| `JWT_ACCESS_TTL`, `JWT_REFRESH_DAYS`, `JWT_REFRESH_SESSION_DAYS` | No | Token lifetimes |
| `CLOUDINARY_*` | For uploads | Cloudinary credentials |
| `SMTP_*` | For real email | SMTP transport; development logs OTP when omitted |
| `VNPAY_TMN_CODE`, `VNPAY_HASH_SECRET` | For VNPay | Sandbox merchant credentials; never commit them |
| `VNPAY_URL` | For VNPay | Checkout redirect URL (payment page) |
| `VNPAY_API_URL`, `VNPAY_RETURN_URL` | For VNPay | Refund/QueryDR endpoint and browser return URL |
| `VNPAY_IPN_URL` | For VNPay | IPN callback URL — configured in the VNPay merchant portal (not read in `server/src/`); must point to `/api/v1/payments/vnpay/ipn` |
| `RESEND_API_KEY`, `RESEND_FROM` | No | Resend email transport alternative to SMTP |
| `ORS_API_KEY`, `ORS_API_BASE_URL` | No | OpenRouteService routing for delivery quotes; empty = Haversine estimate |
| `DEMO_MODE`, `ALLOW_PROD_DEMO` | No | Opt-in demo mode (default off); production boot refuses it without `ALLOW_PROD_DEMO=true` |
| `TRUST_PROXY` | No | Proxy hops for correct `req.ip`; empty = 1 in production, false locally |
| `COOKIE_SAMESITE`, `COOKIE_SECURE` | No | Refresh/CSRF cookie attributes (`lax` default; `none` requires Secure) |
| `ORDER_EXPIRY_BATCH_SIZE` | No | Worker batch size, defaults to 100 and caps at 500 |
| `ENABLE_INLINE_WORKER` | No | `true`/`false` override for running order sweeps in the web process; empty = false in production (run `npm run start:worker` separately), true in dev |
| `WORKER_INTERVAL_MS` | No | Worker tick interval in ms, defaults to 60000 (min 250) |
| `WORKER_REFUND_BATCH_SIZE`, `WORKER_REFUND_DEADLINE_MS` | No | VNPay initiated-refund reconciliation batch per tick (default 20) and start budget in ms (default 45000; 0 starts no new attempts) |
| `SHUTDOWN_TIMEOUT_MS` | No | Graceful SIGTERM/SIGINT budget for web and worker processes, defaults to 15000 |

### Client

| Variable | Required | Purpose |
|---|---|---|
| `VITE_API_URL` | No locally | API origin; empty uses the Vite `/api` proxy |
| `VITE_DEMO_MODE` | No | `true` shows DemoBanner + login quick-login (default off) |

See [server/.env.example](./server/.env.example), [client/.env.example](./client/.env.example), and the [authentication guide](./docs/AUTH.md).

## Available Commands

Run commands from the relevant package directory.

| Package | Command | Description |
|---|---|---|
| Client | `npm run dev` | Start the Vite development server |
| Client | `npm run build` | Create a production build |
| Client | `npm run lint` | Run ESLint |
| Client | `npm test` | Run focused Node regression tests |
| Client | `npm run preview` | Preview the production build |
| Client | `npm run test:e2e` | Playwright E2E journeys + axe WCAG 2.2 AA (needs API + MySQL running) |
| Server | `npm run dev` | Start the API with Node watch mode |
| Server | `npm start` | Start the API without watch mode |
| Server | `npm test` | Run auth/CSRF, security-limit, concurrency, migration, worker, VNPay and voucher tests (207) |
| Server | `npm run smoke:roles` | Verify three-role access and cross-role denial |
| Server | `npm run db:migrate` / `db:migrate:status` | Apply / inspect versioned SQL migrations |
| Server | `npm run start:worker` | Standalone order-lifecycle + refund-reconciliation worker |
| Server | `npm run backup:db` | Create a consistent SQL backup in `backups/` |

## Demo Accounts

After importing `database/nomnom.sql`, all documented demo accounts use the password `password123`.

| Role | Email | Entry point |
|---|---|---|
| Admin | `admin@nomnom.local` | `/admin` |
| Customer | `khachhang@nomnom.local` | `/app` |
| Merchant | `nhahang@nomnom.local` | `/merchant` |

No permanent public demo URL is guaranteed yet. Local setup is the supported demonstration path.

## Testing and Quality Checks

Run the full local quality gate before opening a pull request:

```bash
cd client
npm test
npm run lint
npm run build

cd ../server
npm test
Get-ChildItem src -Recurse -Filter *.js | ForEach-Object { node --check $_.FullName }
```

Regression tests cover checkout validation/idempotency, order transitions, VNPay signatures/refund
contracts, vouchers, payout, security limits and upload ownership. Also smoke-test all three authenticated
role flows. Live VNPay payment and refund checks require sandbox credentials.

Browser E2E (Playwright + axe WCAG 2.2 AA, Chromium) covers landing, three-role login, the customer
browse→restaurant→add-to-cart→dish→checkout journey, and merchant/admin orders pages. It runs against
the production build with a live API + MySQL:

```bash
# terminal 1: API (cd server; cp .env.example .env; npm run db:migrate; npm run dev)
cd client
npx playwright install chromium   # first run only
npm run test:e2e
```

CI (`.github/workflows/quality-gate.yml`) runs client, server (incl. `smoke:roles`), and E2E/axe jobs.

For the final local gate, set `NOMNOM_DEMO_PASSWORD` without committing it and run:

```bash
node scripts/verify-release.mjs --rounds 2 --smoke
# add --e2e to also run the Playwright/axe suite each round (API must be running)
```

See [release operations](./docs/RELEASE_RUNBOOK.md), the [8–12 minute demo](./docs/DEMO_RUNBOOK.md),
and [known limitations](./docs/KNOWN_LIMITATIONS.md) before the defense.

## API and Project Documentation

- [Server endpoints](./server/README.md)
- [Authentication and seed users](./docs/AUTH.md)
- [Project documentation index](./docs/README.md)
- [Wave 4 completion report](./docs/wave-4-completed.md)
- [ERD and database design](./docs/analysis/erd.md)
- [Use-case analysis](./docs/analysis/usecase.md)
- [Railway deployment](./docs/RAILWAY.md)

## Deployment

- The React client includes SPA rewrites for Vercel in [client/vercel.json](./client/vercel.json).
- The Express API and MySQL deployment process is documented for Railway in [docs/RAILWAY.md](./docs/RAILWAY.md).
- Production deployments must use unique secrets, HTTPS, a restricted `CORS_ORIGIN`, and non-demo accounts.

## Roadmap

- Browser matrix (Firefox/WebKit) and broader concurrency/load coverage
- Observability and deployment hardening beyond the v1.0.0 gate

Detailed planning lives in [docs/planning](./docs/planning/).

## Contributing

Contributions are welcome for educational and project-improvement purposes. Read [CONTRIBUTING.md](./CONTRIBUTING.md), follow the [Code of Conduct](./CODE_OF_CONDUCT.md), and use the pull request template.

## Security

Do not open public issues for vulnerabilities or include secrets, personal data, or production credentials in reports. Follow [SECURITY.md](./SECURITY.md) for private reporting instructions.

## License

This project is available under the [MIT License](./LICENSE).

## Acknowledgements

NomNom uses or integrates with React, Vite, Tailwind CSS, Express, MySQL, Cloudinary, Nodemailer, Leaflet, Recharts, DiceBear, Unsplash, the Vietnam Provinces Open API, Vercel, and Railway. Their respective names and assets remain subject to their own licenses and terms.

---
© 2026 NomNom. Graduation project by the NomNom team at FPT Polytechnic.
