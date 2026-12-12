# Medicsys Pharmacy — Complete Replication & Deployment Guide

Follow this guide step by step to replicate **Medicsys Pharmacy** from scratch into your own independent Cloudflare, Supabase, Mailjet, Turnstile, and Razorpay accounts.

> [!IMPORTANT]
> Never commit `.env`, `.dev.vars`, or live API secrets to Git. For production deployments, all server-side credentials must be stored using `npx wrangler secret put <VARIABLE_NAME>`.

---

## Step 1: Prerequisites & Dependencies

Install the required tooling on Windows, macOS, or Linux:

1. **Node.js 20+ (LTS recommended)** and **npm 10+**
2. **Git**
3. **Python 3.10+ + Playwright Chromium** *(only required if you want to run browser viewport suites locally)*

Clone the repository and install all JavaScript dependencies (React 19, Vite 8, `@cloudflare/vite-plugin`, `wrangler`, `lucide-react`, `jsqr`, `qrcode`, `@playwright/test`):

```bash
git clone <your-repo-url> medicsys-pharmacy
cd medicsys-pharmacy
npm install
```

Verify key installed packages (`package.json`):
- **Frontend**: `react` (`^19.2.4`), `react-dom` (`^19.2.4`), `lucide-react`, `jsqr`, `qrcode`
- **Build & Cloudflare Runtime**: `vite` (`^8.0.8`), `@vitejs/plugin-react`, `@cloudflare/vite-plugin`, `wrangler`

---

## Step 2: Configure Environment File (`.env`)

Create a local `.env` file by copying [env.example](file:///c:/MEDICSYS-PHARMACY/env.example):

```bash
cp env.example .env
```

On Windows PowerShell:

```powershell
Copy-Item env.example .env
```

Generate a strong 64-character hex secret for `AUTH_SESSION_SECRET` (signs HMAC session cookies, OTP challenges, payment integrity tokens, and QR passes):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Keep `.env` populated as you complete Steps 3–7 below. Never prefix any server secret with `VITE_` — only `VITE_TURNSTILE_SITE_KEY` is exposed to the browser bundle.

---

## Step 3: Cloudflare Workers & Unified D1 Setup

1. Authenticate Wrangler with your Cloudflare account:

```bash
npx wrangler login
```

Or add `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` to `.env`.

2. Inspect the single unified D1 configuration stored in [wrangler.jsonc](file:///c:/MEDICSYS-PHARMACY/wrangler.jsonc):

```bash
npm run db:config
```

3. Create your own fresh Cloudflare D1 database, automatically update `wrangler.jsonc` and `.env`, apply all D1 migrations (`migrations/0001_init.sql` and `migrations/0002_admin_portal.sql`), and verify all 5 tables (`users`, `otp_challenges`, `sessions`, `admins`, `admin_sessions`):

```bash
node scripts/configure-d1.mjs --name my-medicsys-db --create --both --setup
```

If you already created a D1 database manually in the Cloudflare Dashboard, bind its UUID in one step and set up schemas cleanly:

```bash
node scripts/configure-d1.mjs --name my-medicsys-db --database-id <your-d1-uuid> --both --setup
```

Daily shortcuts once bound:
- Apply migrations locally and verify tables: `npm run db:setup`
- Apply migrations to production remote D1 and verify tables: `npm run db:setup:remote`
- Check table health anytime: `npm run db:verify` / `npm run db:verify:remote`
- Consolidated single-file SQL reference (if running manually via dashboard): [d1_complete_setup.sql](file:///c:/MEDICSYS-PHARMACY/scripts/sql/d1_complete_setup.sql)

---

## Step 4: Cloudflare Turnstile Setup

1. Open **Cloudflare Dashboard -> Turnstile -> Add widget**.
2. Choose **Managed** mode and add your domains:
   - Your production domain (e.g., `medicsyspharmacy.in`, `*.pages.dev` or `*.workers.dev`)
   - For local testing: add `localhost` and `127.0.0.1` (or use Cloudflare's documented Turnstile test keys only in dev).
3. Put keys into `.env`:
   - `VITE_TURNSTILE_SITE_KEY="<your_turnstile_site_key>"`
   - `TURNSTILE_SITE_KEY="<your_turnstile_site_key>"`
   - `TURNSTILE_SECRET_KEY="<your_turnstile_secret_key>"`

---

## Step 5: Mailjet Email Setup (OTP & PDF Invoice Emails)

1. Create a Mailjet account and verify your sending domain (add Mailjet's SPF & DKIM TXT records in Cloudflare DNS) and sender address (e.g., `no-reply@yourdomain.com`).
2. Locate your **API Key** and **Secret Key** under **Account Settings -> REST API -> API Key Management**.
3. Set these variables in `.env`:

```env
MAILJET_API_KEY="your_mailjet_api_key"
MAILJET_SECRET_KEY="your_mailjet_secret_key"
MAILJET_FROM_EMAIL="no-reply@yourdomain.com"
MAILJET_ACCOUNT_EMAIL="account@yourdomain.com"
MAILJET_FROM_NAME="Medicsys Pharmacy"
```

---

## Step 6: Supabase Postgres & Storage Setup (All-in-One SQL)

1. Create a new Supabase project.
2. Open **Supabase Dashboard -> SQL Editor -> New Query**.
3. Copy the entire contents of [00_complete_setup.sql](file:///c:/MEDICSYS-PHARMACY/supabase/sql/00_complete_setup.sql) and click **Run** once.
   This automatically provisions:
   - All 12 Postgres tables (`categories`, `products`, `orders`, `order_items`, `doctors`, `doctor_slots`, `doctor_bookings`, `lab_tests`, `lab_test_slots`, `lab_test_bookings`, `prescriptions`, `delivery_staff`)
   - Triggers, Satanpur 5 km constraint, and single-booking slot locks
   - Public `medicsys-catalog` Storage bucket (5 MB) + private `medicsys-prescriptions` Storage bucket (5 MB)
   - Complete Row Level Security policies and table grants
4. Copy your project API keys from **Supabase Dashboard -> Project Settings -> API Keys** into `.env`:

```env
SUPABASE_URL="https://<project-ref>.supabase.co"
SUPABASE_PUBLISHABLE_KEY="sb_publishable_your_publishable_key"
SUPABASE_SECRET_KEY="sb_secret_your_secret_key"
```

*(Local `.env` also supports `supabase_url` and `supabase_api` aliases.)*

---

## Step 7: Razorpay Setup (Test & Live Payments)

1. Create a Razorpay account and switch to **Test Mode** first under **Account & Settings -> API Keys -> Generate Test Key**.
2. Add keys to `.env`:

```env
RAZORPAY_KEY_ID="rzp_test_your_key_id"
RAZORPAY_KEY_SECRET="your_razorpay_key_secret"
```

*(Local development also recognizes `razorpay_test_api` and `razorpay_test_secret` in `.env`.)*

3. Once Razorpay KYC is approved and ready for real transactions, generate **Live Mode** keys (`rzp_live_...`) and update your Worker secrets. Never hardcode live keys in Git.

---

## Step 8: Provision First Admin & Assign Initial Staff

Admin accounts are completely isolated from customer signups and can only be provisioned via CLI:

1. Create an Admin in local D1 emulator:

```bash
npm run admin:add -- --email admin@yourdomain.com --name "Primary Admin"
```

2. Create an Admin in remote production Cloudflare D1:

```bash
npm run admin:add:remote -- --email admin@yourdomain.com --name "Primary Admin"
```

3. Useful Admin management flags:
   - List admins: `npm run admin:list` / `npm run admin:list:remote`
   - Rotate password & unlock: `node scripts/create-admin.mjs --remote --update-password --email admin@yourdomain.com`
   - Disable/re-enable admin: `--deactivate` / `--activate`

4. Sign in at `/admin/login`:
   - Add your real pharmacy **Categories** and **Products** (live storefront stays empty until Admin creates catalog entries).
   - Add **Doctors + Consultation Slots** and **Lab Tests + Slots**.
   - Assign **Delivery Staff** emails under the **Delivery Staff** tab so staff can access `/scan-qr` after signing in with their customer account.

---

## Step 9: Local Development, Testing & Production Deployment

### Local Development

```bash
npm run dev
```

Notice [vite.config.js](file:///c:/MEDICSYS-PHARMACY/vite.config.js) automatically starts a loopback `127.0.0.1` external API proxy so local `workerd` talks reliably to Turnstile and Razorpay on Windows without IPv6 errors.

### Run Automated Verification

```bash
npm test
npm run build
```

### Deploy to Cloudflare Workers Production

1. Push all required runtime secrets to Cloudflare Workers (every secret stays off Git and outside `wrangler.jsonc`):

```bash
npx wrangler secret put AUTH_SESSION_SECRET
npx wrangler secret put TURNSTILE_SECRET_KEY
npx wrangler secret put TURNSTILE_SITE_KEY
npx wrangler secret put MAILJET_API_KEY
npx wrangler secret put MAILJET_SECRET_KEY
npx wrangler secret put MAILJET_FROM_EMAIL
npx wrangler secret put MAILJET_ACCOUNT_EMAIL
npx wrangler secret put MAILJET_FROM_NAME
npx wrangler secret put SUPABASE_URL
npx wrangler secret put SUPABASE_PUBLISHABLE_KEY
npx wrangler secret put SUPABASE_SECRET_KEY
npx wrangler secret put RAZORPAY_KEY_ID
npx wrangler secret put RAZORPAY_KEY_SECRET
```

2. Ensure remote D1 schema and admin account exist (`npm run db:setup:remote` + `npm run admin:add:remote`).
3. Build client & Worker in parallel and deploy:

```bash
npm run deploy
```

4. Post-deploy smoke verification:
   - Check `/api/health` returns `200 OK`
   - Check `/` loads storefront & categories without console errors
   - Sign up or request OTP on `/login` and confirm Mailjet email arrives
   - Sign into `/admin/login` and verify catalog & order management work end to end
