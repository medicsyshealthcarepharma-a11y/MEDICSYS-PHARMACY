# Medicsys Pharmacy — Engineering Rules for New Features

Every new feature, refactor, or bug fix in **Medicsys Pharmacy** MUST adhere to all rules below before work is considered complete.

---

## 1. Architecture & Single-Source Configuration

- **Frontend vs Worker Separation**: Client code under `src/` must NEVER import from `worker/` or `scripts/`. All authenticated mutations, external API calls, payments, and database writes must go through Cloudflare Worker `/api/*` routes.
- **Single D1 Configuration (`wrangler.jsonc`)**:
  - Maintain a single `DB` entry in `wrangler.jsonc` (`d1_databases[0]`) with `migrations_dir: "migrations"`.
  - Never duplicate `database_name` in package scripts or ad-hoc helpers; manage D1 through `scripts/configure-d1.mjs` (`npm run db:config`, `npm run db:setup`).
  - Any schema change in `migrations/` MUST also be updated idempotently in `scripts/sql/d1_complete_setup.sql` and `worker/lib/db.js`.
- **Single-Run Supabase Schema**: Any new Supabase table, constraint, index, Storage bucket, RLS policy, or column MUST be added cleanly to BOTH modular files in `supabase/sql/` AND idempotently to `supabase/sql/00_complete_setup.sql`.

---

## 2. Zero Env / Secret Leaks & Privacy Isolation

- **Server-Only Secrets**: `SUPABASE_SECRET_KEY`, `AUTH_SESSION_SECRET`, `TURNSTILE_SECRET_KEY`, `MAILJET_API_KEY`, `MAILJET_SECRET_KEY`, `RAZORPAY_KEY_SECRET`, `razorpay_test_secret`, and `CLOUDFLARE_API_TOKEN` must NEVER appear in `src/`, `VITE_*` variables, client bundles, error payloads, or docs/SQL.
- **Public Env Whitelist**: Only `VITE_TURNSTILE_SITE_KEY` is permitted under `import.meta.env` in client code.
- **Placeholder Hygiene**: Never commit real `.env` values, raw JWTs (`eyJ...`), live Razorpay keys (`rzp_live_...`), Turnstile tokens, or long project URLs into any file, test fixture, SQL script, or `.md` doc (`env.example` excluded).
- **Zero Vendor Leakage in UI**: Never expose internal infrastructure words (`Supabase`, `Mailjet`, `Turnstile`, `Postgres`, `wrangler`, `D1`, bucket names) inside end-user JSX strings or API error messages.
- **Response Redaction**: Never serialize `password_hash`, `otp_hash`, `otp_salt`, `token_hash`, or raw secret tokens in API JSON responses.
- **Private Prescription Storage**: `medicsys-prescriptions` must always remain `public = false` without public Storage read policies. Serve images only through authenticated owner/admin Worker endpoints with `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`.

---

## 3. Domain, Payment & Slot-Locking Invariants

- **Server-Computed Totals**: Always recompute product subtotals, doctor fees, lab test fees, and delivery fees server-side from Supabase catalog/service prices (`paise` integers) before calling Razorpay. Never trust client-supplied prices or totals.
- **Razorpay Verification**: Always verify both `verifyRazorpayPaymentSignature` (`HMAC-SHA256`) and `verifyCheckoutIntegrityToken` (`checkoutToken`) before marking any order or booking `paid`.
- **Satanpur 5 km Boundary**: Home delivery (orders, prescriptions, lab home collection) is strictly limited to `Satanpur` (`village_name` case-insensitive `'satanpur'`), address `>= 5` chars, and `0 < distance_km <= 5` at `₹20/km`. Keep UI, Worker validation, and SQL `CHECK` constraints synchronized.
- **Single-Booking Slot Locks**: Doctor & Lab slot reservations MUST conditionally claim `is_booked=eq.false` atomically and roll back to `is_booked=false` if booking insertion fails.
- **Admin & Staff Isolation**:
  - Admins use separate `admins`/`admin_sessions` D1 tables, `medicsys_admin_session` cookie (`HttpOnly; SameSite=Strict`), CSRF origin verification (`verifySameOriginMutation`), Turnstile (`admin_login`), and 5-attempt lockout. Never expose public admin signup.
  - `/scan-qr` and `/api/qr/*` are restricted to Admins or active `delivery_staff` rows with `can_scan_qr = true`.

---

## 4. Design System & Mobile-First Responsiveness

- **No Hardcoded Hex Colors in `.jsx`**: All colors inside `src/components/` and `src/pages/` MUST consume tokens defined in `src/theme/theme.js`, `src/theme/ThemeProvider.jsx`, and `src/theme/tokens.css` via `var(--...)` CSS variables in `src/styles/*.css`.
- **Viewport & Overflow Safety**:
  - Every new UI layout must be responsive across desktop (`1440px`), tablet (`960px`–`1180px`), mobile (`640px`), and narrow smartphones (`320px`–`380px`).
  - Maintain `overflow-x: hidden` / `clip` without cutting off interactive controls; wrap action rows with `flex-wrap: wrap` and wrap data tables with `overflow-x: auto`.
- **Image Integrity**: Never use `object-fit: cover` on product, category, or clinical service artwork containers (`object-fit: contain` prevents bottle/label cropping). Compress user uploads on client (`src/utils/imageCompression.js`) and respect the 5 MB bucket limit.
- **Live Catalog Only**: Never reintroduce hardcoded mock catalog arrays into `catalogDefaults.js` (`STARTER_CATEGORIES = []`, `STARTER_PRODUCTS = []`). Storefront shows Admin-created Supabase data or clean empty states.

---

## 5. Build Performance & Verification Gates

- **Lazy Route Splitting**: Keep `Home` eager in `src/App.jsx`, and wrap every new non-home route page with React `lazy(...)` + `<Suspense>` so the initial landing bundle stays compact and free of >500 kB chunk warnings.
- **Keep Loopback Dev Proxy Guardrails**: Preserve `listen(0, '127.0.0.1'` and `MAX_DEV_PROXY_BODY_BYTES` in `vite.config.js`.
- **Mandatory Micro-Feature Tests**: Every new micro-feature MUST add automated regression tests in `tests/` (covering happy path, boundary/validation errors, auth/RBAC isolation, and zero env leaks).
- **Mandatory Gate Before Finishing Any Change**:
  1. Run `npm test` — confirm **0 failures** across all suites (unit, API, auth, catalog/Razorpay, services/QR, admin, responsive/security, and browser responsive checks).
  2. Run `npm run build` — confirm **exit code 0** and **zero chunk-size warnings**.
