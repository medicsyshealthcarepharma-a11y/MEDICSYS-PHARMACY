# Medicsys Pharmacy — Supabase SQL Setup Guide

## Option A (Recommended): One-Click Complete Setup

Run a single idempotent SQL file inside your Supabase Dashboard (**SQL Editor -> New Query**):

1. Open [00_complete_setup.sql](file:///c:/MEDICSYS-PHARMACY/supabase/sql/00_complete_setup.sql)
2. Copy its entire contents into **Supabase SQL Editor -> New Query** and click **Run**

This single script creates and configures everything at once:
- `pgcrypto` extension and `public.set_updated_at()` trigger function
- All 12 tables (`categories`, `products`, `orders`, `order_items`, `doctors`, `doctor_slots`, `doctor_bookings`, `lab_tests`, `lab_test_slots`, `lab_test_bookings`, `prescriptions`, `delivery_staff`)
- Both Storage buckets (`medicsys-catalog` public 5 MB, `medicsys-prescriptions` private 5 MB)
- Safe upgrade columns and constraints on older `orders`, `doctor_bookings`, and `lab_test_bookings` tables
- Row Level Security (RLS) policies and `anon` / `authenticated` / `service_role` grants

---

## Option B: Modular Setup Order

If you prefer running tables step by step instead of `00_complete_setup.sql`, run these in order:

1. `1_categories.sql` — `public.categories` + `set_updated_at()` + RLS
2. `2_products.sql` — `public.products` linked to `categories` + RLS
3. `3_storage_bucket.sql` — Public `medicsys-catalog` Storage bucket (5 MB, JPEG/PNG/WebP/SVG)
4. `4_orders.sql` — `public.orders` and `public.order_items` (Satanpur `<= 5 km` delivery check + QR columns)
5. `6_doctors_and_consultations.sql` — `public.doctors`, `doctor_slots`, `doctor_bookings`
6. `7_lab_tests.sql` — `public.lab_tests`, `lab_test_slots`, `lab_test_bookings`
7. `10_prescriptions_and_delivery_staff.sql` — Private `medicsys-prescriptions` bucket, `prescriptions`, `delivery_staff`, and staff audit columns

Other utility scripts in `supabase/sql/`:
- `fix_permissions.sql` — Idempotent permission/RLS/bucket repair script covering all 12 tables and both buckets
- `8_orders_qr_verification.sql` — Legacy column upgrade helper (already included in `00_complete_setup.sql` and `4_orders.sql`)
- `9_clear_seeded_catalog.sql` — Optional cleanup removing old starter seed rows so only Admin-added catalog entries remain
- `5_seed_categories_and_products.sql` — Reference starter seed script (not required for live Admin-managed storefronts)

---

## Required Environment Keys

Set your Supabase credentials in `.env` (for local dev) and via `npx wrangler secret put` (for production):

```env
SUPABASE_URL="https://<project-ref>.supabase.co"
SUPABASE_PUBLISHABLE_KEY="sb_publishable_your_publishable_key"
SUPABASE_SECRET_KEY="sb_secret_your_secret_key"
```

Note: Local `.env` also accepts lowercase aliases `supabase_url` and `supabase_api`, while Cloudflare Worker production deployments should set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SECRET_KEY` via `npx wrangler secret put`.
