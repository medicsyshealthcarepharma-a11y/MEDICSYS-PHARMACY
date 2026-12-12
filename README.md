# Medicsys Pharmacy (`medicsyspharmacy.in`)

Full-stack digital pharmacy, clinical consultancy, diagnostic lab booking, prescription review, and verified local delivery platform built with **React 19 + Vite 8**, **Cloudflare Workers + D1**, **Supabase Postgres + Storage**, **Razorpay**, **Mailjet v3.1**, and **Cloudflare Turnstile**.

## Documentation & Guides

- [PROJECT_DOCUMENTATION.md](file:///c:/MEDICSYS-PHARMACY/PROJECT_DOCUMENTATION.md) — Architecture, Worker API reference, database overview, and end-to-end documentation of every feature and micro-feature.
- [REPLICATION_GUIDE.md](file:///c:/MEDICSYS-PHARMACY/REPLICATION_GUIDE.md) — Step-by-step instructions to clone and replicate the full stack into your own Cloudflare, Supabase, Mailjet, Turnstile, and Razorpay instances.
- [ADMIN_SETUP.md](file:///c:/MEDICSYS-PHARMACY/ADMIN_SETUP.md) — CLI admin provisioning, D1 migrations, and `/admin` isolation guide.
- [DESIGN_SYSTEM.md](file:///c:/MEDICSYS-PHARMACY/DESIGN_SYSTEM.md) — 60-30-10 visual tokens, typography, and component CSS standards.
- [supabase/README.md](file:///c:/MEDICSYS-PHARMACY/supabase/README.md) — Single-script (`00_complete_setup.sql`) and modular Supabase SQL setup.
- [AGENTS.md](file:///c:/MEDICSYS-PHARMACY/AGENTS.md) — Engineering rules and invariants for future features and edits.

## Common Commands

```bash
npm install               # Install frontend + Worker dependencies
npm run db:config         # Show active unified D1 config (wrangler.jsonc)
npm run db:setup          # Apply local D1 migrations & verify 5 tables
npm run admin:add         # Create local Admin account via CLI
npm run dev               # Start Vite + Cloudflare Worker dev server
npm test                  # Run full automated test suite
npm run build             # Parallel multi-core Vite 8 + Worker build
npm run deploy            # Build & deploy to Cloudflare Workers
```
