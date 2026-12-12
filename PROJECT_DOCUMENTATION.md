# Medicsys Pharmacy — Complete Project & Feature Documentation

**Medicsys Pharmacy** (`medicsyspharmacy.in`, Satanpur, Samastipur, Bihar) is a full-stack community pharmacy, diagnostic booking, tele/clinic doctor consultation, prescription review, and verified local delivery platform built with **React 19 + Vite 8**, **Cloudflare Workers + D1**, **Supabase Postgres + Storage**, **Razorpay**, **Mailjet v3.1**, and **Cloudflare Turnstile**.

---

## 1. Architecture Overview

```text
+-------------------------------------------------------------------------+
| React 19 + Vite 8 Frontend (src/)                                       |
| - Lazy-loaded routes (<Route> / RouterContext)                          |
| - Centralized CSS tokens (ThemeProvider.jsx + tokens.css)               |
| - Browser Turnstile widget, client-side WebP/JPEG compression, jsQR     |
+-----------------------------------+-------------------------------------+
                                    | HTTPS (/api/* & /admin*)
                                    v
+-------------------------------------------------------------------------+
| Cloudflare Worker Gateway (worker/index.js)                             |
| - Runs before static assets for `/api/*`, `/admin`, `/admin/*`          |
| - Enforces HMAC cookies, Turnstile verify, Razorpay signatures, QR sign |
+------------------+----------------------------------+-------------------+
                   |                                  |
                   v                                  v
+----------------------------------+  +-----------------------------------+
| Cloudflare D1 (SQLite)           |  | Supabase Postgres & Storage       |
| Binding: `DB` (`wrangler.jsonc`) |  | - 12 domain tables + RLS          |
| - users, otp_challenges, sessions|  | - medicsys-catalog (public imgs)  |
| - admins, admin_sessions         |  | - medicsys-prescriptions (private)|
+----------------------------------+  +-----------------------------------+
                   |
                   v
+-------------------------------------------------------------------------+
| External Service Integrations (Worker Server-Side Only)                 |
| - Mailjet v3.1: OTP verification, order/booking emails, PDF invoices    |
| - Razorpay Orders API: order creation (paise) + HMAC-SHA256 verification|
| - Cloudflare Turnstile: server `/siteverify` token verification         |
+-------------------------------------------------------------------------+
```

### Core Repository Structure

- [worker/index.js](file:///c:/MEDICSYS-PHARMACY/worker/index.js) — Request router dispatching `/api/admin*`, catalog/order routes, consultancy/lab/prescription/QR routes, `/api/auth*`, `/admin*` HTML guard, and `ASSETS` SPA fallback.
- `worker/routes/` — API handlers (`auth.js`, `admin.js`, `catalog.js`, `services.js`).
- `worker/lib/` — Domain utilities (`db.js`, `crypto.js`, `http.js`, `validation.js`, `turnstile.js`, `razorpay.js`, `mailjet.js`, `invoicePdf.js`, `qr.js`, `supabase.js`).
- `src/` — React frontend (`pages/`, `components/`, `services/`, `theme/`, `data/`, `router/`, `utils/`).
- `migrations/` — Incremental Cloudflare D1 SQLite migrations (`0001_init.sql`, `0002_admin_portal.sql`).
- `scripts/` — Unified CLI tools:
  - [configure-d1.mjs](file:///c:/MEDICSYS-PHARMACY/scripts/configure-d1.mjs) — Single-place D1 configuration, creation, migration, and schema verification.
  - [create-admin.mjs](file:///c:/MEDICSYS-PHARMACY/scripts/create-admin.mjs) — Admin account provisioning CLI.
  - [build.mjs](file:///c:/MEDICSYS-PHARMACY/scripts/build.mjs) — Parallel multi-core Vite 8 production build runner.
  - [d1_complete_setup.sql](file:///c:/MEDICSYS-PHARMACY/scripts/sql/d1_complete_setup.sql) — Consolidated D1 schema SQL.
- `supabase/sql/` — [00_complete_setup.sql](file:///c:/MEDICSYS-PHARMACY/supabase/sql/00_complete_setup.sql) (all-in-one script) plus modular scripts `1_`–`10_` and `fix_permissions.sql`.
- `tests/` — Automated Node (`node --test`) and Playwright suites covering backend APIs, crypto, auth, catalog, services, QR, admin, security/secret hygiene, and mobile responsiveness.

---

## 2. How Every Feature & Micro-Feature Works

### A. Public Storefront, Catalog & Product Discovery

1. **Storefront Homepage (`/`, `src/pages/Home.jsx`)**:
   - Displays `Hero` (pharmacy branding, CTAs, 3 clinical highlights), `WhyChooseUs` (4 trust benefits), `Services` (6 care pathways + conditional QR scanner entry for authorized staff), `FeaturedProducts` (live Admin-created categories only, showing 6 on desktop / 4 on mobile with expand toggle), `PopularProducts`, `HealthTips` (4 interactive health tip modals), `TrustSection` (5 clinical pillars), and `FAQ` (6 expandable questions).
   - **Admin-Only Catalog Guarantee**: `src/data/catalogDefaults.js` sets `STARTER_CATEGORIES = []` and `STARTER_PRODUCTS = []`. When Supabase has no categories or products yet, the storefront displays clean empty states rather than mock items.
2. **Global Search Overlay (`SearchModal` in `src/components/FrontendOverlays.jsx`)**:
   - Searches live categories, medicines/products, services, and health tips; supports quick add-to-cart directly from results.
3. **Catalog & Category Filtering (`/products`, `/category/:slug`, `src/pages/CategoryPage.jsx`)**:
   - Filters active products by category slug, search keyword, in-stock status, prescription requirement, or price sorting, with instant cart quantity controls.
4. **Product Detail Page (`/product/:slug`, `src/pages/ProductDetailPage.jsx`)**:
   - Shows medicine composition/pack size, brand, dosage form, MRP vs selling price savings, live stock badge, Rx badge, quantity selector, `Add to Cart`, and `Buy Now` direct checkout navigation.
5. **Service Guides & Policies (`/otc-health-products`, `/wellness-nutrition`, `/baby-care-products`, `/privacy-policy`, `/terms-and-conditions`, `/cookie-policy`, `/refund-policy`, `/shipping-policy`)**:
   - Renders clinical guidance (`serviceGuidesData.js`) alongside filtered matching catalog items and legal/compliance pages (`policiesData.js`), including a direct cookie preference modal trigger on `/cookie-policy`.

### B. Shopping Cart, Local Delivery Rule & Razorpay Checkout

6. **Persistent Cart Drawer (`CartDrawer` + `localStorage` state in `src/App.jsx`)**:
   - Stores line items cleanly (`medicsys_cart_v1`), increments/decrements quantities, removes items, and routes cleanly to `/checkout`.
7. **Satanpur 5 km Delivery Boundary & Fee Engine (`worker/routes/catalog.js` & `CheckoutPage.jsx`)**:
   - Supports two fulfillment modes:
     - **Store Pickup** (`fulfillment_type = 'pickup'`): ₹0 delivery fee.
     - **Home Delivery** (`fulfillment_type = 'delivery'`): Strictly restricted to **Satanpur** (`village_name` normalized case-insensitively to `satanpur`), requires an address >= 5 characters, and enforces `0 < distance_km <= 5` (checked in frontend UI, Worker validation, AND PostgreSQL `chk_satanpur_delivery_rule`). Fee is `Math.round(distanceKm * 20 * 100) / 100` (₹20/km).
8. **Razorpay Order Creation & HMAC Signature Verification (`worker/lib/razorpay.js`)**:
   - Client requests `POST /api/payments/razorpay/order` with cart items and fulfillment options.
   - Server loads authoritative product prices & active catalog state directly from Supabase (never trusting client totals!), computes total INR in integer paise, calls `https://api.razorpay.com/v1/orders` with Basic Auth (`RAZORPAY_KEY_ID` / `razorpay_test_api` + secret), and returns `{ orderId, amountPaise, keyId, checkoutToken }`.
   - `checkoutToken` is created by `createCheckoutIntegrityToken` and verified by `verifyCheckoutIntegrityToken` using `AUTH_SESSION_SECRET` / `RAZORPAY_KEY_SECRET`.
   - On `POST /api/orders`, Worker verifies `razorpay_signature` via `verifyRazorpayPaymentSignature` (`HMAC-SHA256` with constant-time comparison `timingSafeEqualStrings`) and checks `checkoutToken` before inserting into `public.orders` and `public.order_items`, generating a signed `qr_token` for Home Delivery orders, and emailing a Razorpay confirmation + PDF invoice when a customer email is provided.
   - Also supports `offline` (pay at pharmacy counter / pay on delivery) and legacy/mock enum checks in DB constraints (`razorpay`, `offline`, `upi_razorpay_mock`).
   - During local `vite dev`, [vite.config.js](file:///c:/MEDICSYS-PHARMACY/vite.config.js) launches a loopback-only (`127.0.0.1`) proxy so Windows local `workerd` avoids IPv6 `ENETUNREACH` errors when talking to Turnstile and Razorpay.

### C. Customer Authentication, Security & Account Portal

9. **Cloudflare Turnstile Bot Protection (`TurnstileWidget.jsx` & `worker/lib/turnstile.js`)**:
   - Public Site Key is served via `VITE_TURNSTILE_SITE_KEY` or `/api/auth/config` (`TURNSTILE_SITE_KEY` fallback).
   - Server validates tokens against `https://challenges.cloudflare.com/turnstile/v0/siteverify` before issuing signup OTPs, login checks, or password resets whenever `TURNSTILE_SECRET_KEY` is configured.
10. **Signup with Email OTP (`/signup`, `/api/auth/signup/request-otp`, `/api/auth/signup/verify-otp`)**:
    - Validates full name, email, phone, and password length (`8–128` characters via `validatePassword` in `validation.js`).
    - Hashes password with per-user PBKDF2-SHA256 salt (`100,000` iterations via Web Crypto `worker/lib/crypto.js`).
    - Stores pending signup payload inside `otp_challenges` with HMAC-SHA256 salted OTP hash (`max_attempts = 5`, expiry enforced), sends 6-digit OTP via Mailjet, and on verification inserts the verified row into D1 `users` and sets an `HttpOnly`, `SameSite=Lax`, `Secure` (on HTTPS) session cookie (`medicsys_session`).
11. **Multi-Mode Sign In (`/login`)**:
    - **Password Login**: `POST /api/auth/login/password` accepts email or phone + password, verifies PBKDF2 hash in constant time.
    - **Passwordless Email OTP Login**: `POST /api/auth/login/request-otp` + `POST /api/auth/login/verify-otp`.
    - **Password Reset via OTP**: `POST /api/auth/password-reset/request-otp` + `POST /api/auth/password-reset/confirm` rotates `password_hash` and clears stale sessions.
12. **Customer Account Portal (`/account` & `/profile`, `PUT /api/account/profile`)**:
    - Displays verified customer profile, lets signed-in users update `full_name`, `address_line`, `city`, `state`, `pincode`, `order_alerts`, and `health_tips_digest`, and shows prescription submissions (`GET /api/prescriptions/my`).

### D. Transactional Emails & PDF Invoices

13. **Mailjet v3.1 Delivery (`worker/lib/mailjet.js`)**:
    - `sendOtpEmail` delivers 6-digit verification codes for Signup, Login, and Password Reset.
    - `sendPaymentInvoiceEmail` delivers confirmation emails with the PDF invoice attachment when online Razorpay payments complete across Medicine Orders, Doctor Consultations, and Lab Tests.
14. **Single-Page PDF 1.4 Receipt Attachments (`worker/lib/invoicePdf.js`)**:
    - Pure-JS zero-dependency generator (`buildPaymentInvoicePdfBytes` + `uint8ArrayToBase64`) creating downloadable/emailed itemized PDF invoices with customer details, invoice/reference number, timestamp, itemized charges, payment details, and QR pass context.

### E. Doctor Consultancy, Lab Tests & Prescription Services

15. **Doctor Consultancy (`/doctor-consultancy`, `/api/consultations*`)**:
    - Lists active doctors from Supabase `doctors` plus unbooked upcoming `doctor_slots`.
    - Supports `clinic` and `online` consultation modes plus `razorpay` or `offline` payment.
    - **Atomic Single-Booking Slot Lock**: Marks `doctor_slots.is_booked = true` atomically before inserting into `doctor_bookings`; rolls back `is_booked = false` if booking insertion or validation fails so two patients can never double-book the same slot (`slot_id` is also `UNIQUE` in Postgres).
16. **Diagnostic Lab Tests (`/lab-tests`, `/api/lab-tests*`)**:
    - Lists active tests from `lab_tests` and open `lab_test_slots`.
    - Supports `lab_visit` (₹0 collection fee) and Satanpur `home_collection` (`<= 5 km` at ₹20/km).
    - Uses identical single-booking `is_booked` atomic slot locking + Razorpay/offline support + signed QR pass + PDF invoice.
17. **Prescription Medicines Upload & Review (`/prescription-medicines`, `/api/prescriptions*`)**:
    - Client compresses uploaded Rx photos using `src/utils/imageCompression.js` (JPEG/WebP resize & compression under upload limits) and submits via `multipart/form-data`.
    - Worker stores the image inside the **private** `medicsys-prescriptions` Supabase Storage bucket (never given a public URL) and records a row in `prescriptions`.
    - Private images are streamed only after authentication via `GET /api/prescriptions/:id/image` (owner customer or admin) and `GET /api/admin/prescriptions/:id/image` (admin only).

### F. Signed QR Passes & Delivery/Clinic Staff Scanner

18. **Customer QR Pass Card (`QrPassCard.jsx` & `worker/lib/qr.js`)**:
    - Generates compact tamper-evident HMAC verification tokens (`createQrVerificationToken` / `verifyQrVerificationToken` producing `MQR-...` tokens) and scannable URLs (`buildQrScanUrl`, `/scan-qr?type=...&id=...&name=...&token=...`) + SVG rendering (`generateQrSvgMarkup`) for home delivery orders, doctor bookings, and lab bookings.
    - Customers can inspect and download their QR pass directly after booking/checkout.
19. **Staff-Gated QR Verification Scanner (`/scan-qr`, `ScanQrPage.jsx`, `/api/qr/*`)**:
    - Access-controlled on both frontend and Worker: only authenticated Admins OR signed-in users listed in `delivery_staff` (`is_active = true` and `can_scan_qr = true`) can view `/api/qr/deliveries`, `POST /api/qr/lookup`, or `POST /api/qr/complete`.
    - Supports live camera scanning (`jsqr`), uploaded QR photo decoding, and manual `(name, refNumber)` lookup, recording `delivery_verified_at` / `verified_at` and `delivery_verified_by` / `verified_by`.

### G. Isolated Admin Portal & Delivery Staff Management

20. **Admin Authentication Isolation (`/admin`, `/admin/login`, `worker/routes/admin.js`)**:
    - Completely separate D1 tables (`admins`, `admin_sessions`) and cookie (`medicsys_admin_session`).
    - Public signup is disabled; accounts are provisioned via CLI (`scripts/create-admin.mjs`).
    - Includes progressive lockout (`failed_login_attempts` / `locked_until`, 5 failed logins lock account temporarily).
    - `GET /admin*` on SSR/Worker serves no-store headers and redirects unauthenticated requests before rendering the Admin console.
21. **8 Admin Management Sections (`src/pages/AdminConsolePage.jsx`)**:
    - **Overview**: KPI counters for categories, products, orders, doctors, lab tests, prescriptions, and staff.
    - **Categories**: Create categories with compressed/uploaded catalog image (`medicsys-catalog` bucket) and delete safely.
    - **Products**: Create/delete medicines/products with SKU, pricing/MRP, stock, Rx toggle, and image upload.
    - **Doctors & Slots**: Add/remove doctors (`service_scope` = `consultation` / `lab_test` / `both`), create batch time slots, delete unbooked slots.
    - **Lab Tests & Slots**: Add/remove diagnostic tests linked optionally to a doctor, manage test slots.
    - **Prescriptions**: Inspect uploaded private Rx images securely via `/api/admin/prescriptions/:id/image`, update status (`submitted`, `under_review`, `approved`, `ready`, `completed`, `rejected`), quote price (`quoted_total_inr`), and add `admin_notes`.
    - **Delivery Staff**: Grant/revoke `/scan-qr` and delivery roles (`delivery_partner`, `clinic_staff`, `manager`) by customer email (`POST/PATCH/DELETE /api/admin/delivery-staff`).
    - **Orders & Dispatch**: Inspect all medicine orders and assign orders (`PATCH /api/admin/orders/:id/delivery`) to active delivery staff with order status updates.

### H. Responsive Design System & Engineering Controls

22. **Tokenized Design System (`src/theme/theme.js`, `src/theme/ThemeProvider.jsx`, `src/styles/*.css`)**:
    - 60-30-10 visual system (`#FFFFFF` / `#F8FCF8` / `#EFF9F0` light surfaces, `#078A3D` Pharmacy Green primary, `#F3272F` Tomato Red accent highlights) exposed via `--color-*` custom properties. Zero `#hex` literals inside `.jsx` UI components.
    - Responsive across desktop (`1440px`), tablet (`960px`–`1180px`), mobile (`640px`), and compact phones (`360px`–`380px` and narrow `320px` viewports) with `overflow-x: hidden`/`clip`, clean flex wrapping, and uncropped `object-fit: contain` artwork.

---

## 3. Complete Worker API Surface

| Domain | Method & Path | Access | Purpose |
| --- | --- | --- | --- |
| **Health** | `GET /api/health` | Public | Worker & dependency availability status |
| **Auth Config** | `GET /api/auth/config` | Public | Exposes Turnstile public site key & delivery metadata |
| **Auth** | `GET /api/auth/me`, `POST /api/auth/logout` | Session | Inspect or clear customer session cookie |
| **Signup** | `POST /api/auth/signup/request-otp`, `.../verify-otp` | Public + Turnstile | Send OTP & create verified customer user |
| **Login / Reset** | `POST /api/auth/login/password`, `.../request-otp`, `.../verify-otp`, `POST /api/auth/password-reset/request-otp`, `.../confirm` | Public + Turnstile | Password login, OTP login, password reset |
| **Account** | `PUT /api/account/profile` | Customer Session | Update profile address & notification flags |
| **Catalog & Orders** | `GET /api/catalog`, `POST /api/payments/razorpay/order`, `POST /api/orders` | Public / Checkout | Live catalog read, Razorpay order prep, verified checkout |
| **Consultations** | `GET /api/consultations`, `POST /api/consultations/razorpay/order`, `POST /api/consultations/book` | Public / Booking | Active doctors & slots, payment prep, slot-locked booking |
| **Lab Tests** | `GET /api/lab-tests`, `POST /api/lab-tests/razorpay/order`, `POST /api/lab-tests/book` | Public / Booking | Active lab tests & slots, home collection fee, booking |
| **Prescriptions** | `POST /api/prescriptions`, `GET /api/prescriptions/my`, `GET /api/prescriptions/:id/image` | Customer Session (for `/my` & `/:id/image`) | Compressed Rx upload, customer history, private image stream |
| **QR Scanner** | `GET /api/qr/deliveries`, `POST /api/qr/lookup`, `POST /api/qr/complete` | Staff / Admin Only | List assigned deliveries, verify QR token, mark fulfilled |
| **Admin Auth** | `GET /api/admin/config`, `GET /api/admin/me`, `POST /api/admin/login`, `POST /api/admin/logout` | Public / Admin | Isolated Admin login & session verification |
| **Admin Ops** | `GET /api/admin/overview`, `POST/DELETE /api/admin/categories*`, `.../products*`, `.../doctors*`, `.../lab-tests*`, `.../prescriptions*`, `.../delivery-staff*`, `PATCH /api/admin/orders/:id/delivery` | Admin Session | Full CRUD catalog, clinical schedule, Rx review, staff & dispatch |

---

## 4. Database Schema Summary

- **Cloudflare D1 (`migrations/` + `scripts/sql/d1_complete_setup.sql`)**:
  - `users`, `otp_challenges`, `sessions`, `admins`, `admin_sessions`.
- **Supabase Postgres (`supabase/sql/00_complete_setup.sql`)**:
  - `categories`, `products`, `orders`, `order_items`, `doctors`, `doctor_slots`, `doctor_bookings`, `lab_tests`, `lab_test_slots`, `lab_test_bookings`, `prescriptions`, `delivery_staff`.
- **Supabase Storage Buckets**:
  - `medicsys-catalog` (public read, 5 MB limit) for category, product, doctor, and lab test artwork.
  - `medicsys-prescriptions` (private bucket, 5 MB limit) for uploaded patient prescriptions.
