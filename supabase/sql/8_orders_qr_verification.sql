-- ============================================================================
-- 8_orders_qr_verification.sql — Legacy Upgrade Helper (Already in 00 & 4)
-- Adds Razorpay order ID, delivery QR verification token, and verification
-- columns to older `public.orders` tables without data loss.
-- ============================================================================

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS razorpay_order_id text NOT NULL DEFAULT '';

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS qr_token text NOT NULL DEFAULT '';

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_verified_at timestamptz;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS assigned_delivery_email text NOT NULL DEFAULT '';

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS assigned_delivery_name text NOT NULL DEFAULT '';

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_verified_by text NOT NULL DEFAULT '';
