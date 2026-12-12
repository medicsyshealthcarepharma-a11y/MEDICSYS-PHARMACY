# Medicsys Pharmacy — Workspace Engineering Rules

Always enforce these principles whenever adding features or editing code in this repository:

1. **Architecture & Single Sources of Truth**: Keep `src/` strictly isolated from `worker/` and `scripts/`. Keep D1 configured in one entry inside `wrangler.jsonc` (`DB`) via `scripts/configure-d1.mjs`, and keep `supabase/sql/00_complete_setup.sql` + `scripts/sql/d1_complete_setup.sql` aligned with all schema updates.
2. **Zero Secret Leaks**: Never place server keys (`SUPABASE_SECRET_KEY`, `MAILJET_*`, `RAZORPAY_KEY_SECRET`, `TURNSTILE_SECRET_KEY`, `AUTH_SESSION_SECRET`, `CLOUDFLARE_API_TOKEN`), real `*.supabase.co` URLs, JWTs, or backend vendor terms inside `src/`, client bundles, UI text, error messages, or docs. Only `VITE_TURNSTILE_SITE_KEY` is public.
3. **Payment, Delivery & Slot Integrity**: Recompute totals server-side in paise; verify Razorpay `HMAC-SHA256` signatures + `checkoutToken`; enforce Satanpur `<= 5 km` (`₹20/km`) across UI/Worker/SQL; lock doctor & lab slots atomically (`is_booked=eq.false`) with failure rollback; keep `medicsys-prescriptions` private; isolate `/admin*` and gate `/scan-qr` via `delivery_staff`.
4. **Design System & Mobile Responsiveness**: Never put `#hex` literals in `.jsx` files; use `theme.js` / `tokens.css` variables. Never use `object-fit: cover` on product/category cards (`object-fit: contain`). Guarantee zero horizontal overflow from `320px` to `1440px`.
5. **Lazy Routes & Parallel Build**: Keep `Home` eager and lazy-load all secondary pages in `src/App.jsx`; preserve `127.0.0.1` loopback proxy and `MAX_DEV_PROXY_BODY_BYTES` in `vite.config.js`.
6. **Verify Before Done**: Add micro-feature regression tests in `tests/` and verify both `npm test` and `npm run build` pass with zero errors or >500 kB chunk warnings.
