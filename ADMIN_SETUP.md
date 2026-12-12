# Medicsys Pharmacy — Admin Portal & CLI Setup Guide

The Medicsys Admin Portal lives at `/admin` (login gate at `/admin/login`) and is isolated from customer accounts:

- **No Admin Sign Up Page:** There is no public admin registration, OTP signup, or self-service password reset.
- **Cloudflare Turnstile Protection:** Every admin login requires a valid Turnstile verification token (`action="admin_login"`).
- **URL & Endpoint Security:**
  - Unauthenticated requests to `/admin` or `/admin/*` are redirected server-side (`302`) to `/admin/login` with `X-Robots-Tag: noindex, nofollow, noarchive`, `Cache-Control: no-store`, and `X-Frame-Options: DENY`.
  - Admin API routes (`/api/admin/*`) use a separate `HttpOnly; SameSite=Strict` cookie (`medicsys_admin_session`), separate `admins` / `admin_sessions` tables in Cloudflare D1, CSRF `Origin`/`Sec-Fetch-Site` enforcement, and 5-attempt lockout protection.
  - Regular customer sessions (`medicsys_session`) cannot access `/admin` or any `/api/admin/*` endpoint.

---

## 1. Apply Database Migrations

D1 configuration lives in one place inside [wrangler.jsonc](file:///c:/MEDICSYS-PHARMACY/wrangler.jsonc). Run in CMD or PowerShell from `C:\MEDICSYS-PHARMACY`:

**Local dev D1 (migrate + verify):**
```cmd
npm run db:setup
```

**Production remote D1 (migrate + verify):**
```cmd
npm run db:setup:remote
```

Or bind a custom D1 database name/ID directly:
```cmd
node scripts/configure-d1.mjs --name my-medicsys-db --create --both --setup
```

---

## 2. Add a New Admin via CMD

### Option A — Interactive CMD Prompt (Recommended — hides password while typing)

**For local development (`npm run dev`):**
```cmd
npm run admin:add
```

**For production live Cloudflare D1:**
```cmd
npm run admin:add:remote
```

You will be prompted for:
1. `Admin Email`
2. `Admin Name` (optional; defaults to `Medicsys Admin`)
3. `Admin Password` (minimum 8 characters; recommend 12+ mixed characters)
4. `Confirm Password`

### Option B — One-Line CMD Command

**Local D1:**
```cmd
node scripts/create-admin.mjs --email "admin@medicsyspharmacy.in" --password "YourStrongPassword123!" --name "Raju Kumar"
```

**Production Remote D1:**
```cmd
node scripts/create-admin.mjs --remote --email "admin@medicsyspharmacy.in" --password "YourStrongPassword123!" --name "Raju Kumar"
```

---

## 3. Manage Existing Admins via CMD

**List all admin accounts (local / remote):**
```cmd
npm run admin:list
npm run admin:list:remote
```

**Rotate / reset an admin's password (also revokes active admin sessions):**
```cmd
node scripts/create-admin.mjs --update-password --email "admin@medicsyspharmacy.in"
```
Add `--remote` for production D1.

**Deactivate or reactivate an admin account:**
```cmd
node scripts/create-admin.mjs --deactivate --email "admin@medicsyspharmacy.in"
node scripts/create-admin.mjs --activate --email "admin@medicsyspharmacy.in"
```

---

## 4. Logging In

1. Open `http://localhost:5173/admin` (or `https://medicsyspharmacy.in/admin`).
2. Unauthenticated requests automatically redirect to `/admin/login`.
3. Enter the admin email & password created in Step 2, complete the Cloudflare Turnstile check, and sign in.
4. Inside the Admin Console, **Add New Category** and **Add New Product** write directly to Supabase Postgres (`public.categories`, `public.products`) and the `medicsys-catalog` Storage bucket.
5. For the **live deployed Cloudflare Worker** (`npm run deploy`) to read & write Supabase (the live storefront stays empty until Admin creates categories and products), set **both** required Supabase secrets on Cloudflare:
   ```cmd
   npx wrangler secret put SUPABASE_URL
   npx wrangler secret put SUPABASE_SECRET_KEY
   ```
