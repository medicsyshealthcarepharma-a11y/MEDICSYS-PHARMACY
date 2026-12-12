-- ============================================================================
-- 10_prescriptions_and_delivery_staff.sql — Run TENTH in Supabase SQL Editor
-- 1. Creates the private `medicsys-prescriptions` Storage bucket for Rx uploads.
-- 2. Creates `public.prescriptions` for customer-submitted prescription requests.
-- 3. Creates `public.delivery_staff` for Admin-assigned QR & delivery partners.
-- 4. Adds delivery assignment & verification columns on `orders`,
--    `doctor_bookings`, and `lab_test_bookings`.
-- ============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'medicsys-prescriptions',
  'medicsys-prescriptions',
  false,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/svg+xml']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Ensure no public read policy exists on the private prescriptions bucket
DROP POLICY IF EXISTS "Public read medicsys prescriptions" ON storage.objects;

CREATE TABLE IF NOT EXISTS public.prescriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_number text NOT NULL UNIQUE,
  user_id text NOT NULL DEFAULT '',
  patient_name text NOT NULL CHECK (char_length(trim(patient_name)) BETWEEN 2 AND 100),
  patient_phone text NOT NULL CHECK (char_length(trim(patient_phone)) >= 8),
  patient_email text NOT NULL DEFAULT '',
  fulfillment_type text NOT NULL DEFAULT 'pickup' CHECK (fulfillment_type IN ('pickup', 'delivery')),
  village_name text NOT NULL DEFAULT 'Satanpur',
  address_line text NOT NULL DEFAULT '',
  distance_km numeric(4, 2) NOT NULL DEFAULT 0 CHECK (distance_km >= 0 AND distance_km <= 5),
  notes text NOT NULL DEFAULT '',
  image_bucket text NOT NULL DEFAULT 'medicsys-prescriptions',
  image_path text NOT NULL,
  image_url text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'under_review', 'approved', 'ready', 'completed', 'rejected')),
  quoted_total_inr numeric(10, 2),
  admin_notes text NOT NULL DEFAULT '',
  reviewed_by text NOT NULL DEFAULT '',
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_prescriptions_created_at
  ON public.prescriptions (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_prescriptions_user_id
  ON public.prescriptions (user_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_prescriptions_updated_at ON public.prescriptions;
CREATE TRIGGER trg_prescriptions_updated_at
  BEFORE UPDATE ON public.prescriptions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.prescriptions ENABLE ROW LEVEL SECURITY;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL PRIVILEGES ON TABLE public.prescriptions TO service_role;

CREATE TABLE IF NOT EXISTS public.delivery_staff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL DEFAULT '',
  email text NOT NULL UNIQUE,
  full_name text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  role text NOT NULL DEFAULT 'delivery_partner' CHECK (role IN ('delivery_partner', 'clinic_staff', 'manager')),
  can_scan_qr boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  assigned_by text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_delivery_staff_email_active
  ON public.delivery_staff (email, is_active);

DROP TRIGGER IF EXISTS trg_delivery_staff_updated_at ON public.delivery_staff;
CREATE TRIGGER trg_delivery_staff_updated_at
  BEFORE UPDATE ON public.delivery_staff
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.delivery_staff ENABLE ROW LEVEL SECURITY;

GRANT ALL PRIVILEGES ON TABLE public.delivery_staff TO service_role;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS assigned_delivery_email text NOT NULL DEFAULT '';

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS assigned_delivery_name text NOT NULL DEFAULT '';

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_verified_by text NOT NULL DEFAULT '';

ALTER TABLE public.doctor_bookings
  ADD COLUMN IF NOT EXISTS verified_by text NOT NULL DEFAULT '';

ALTER TABLE public.lab_test_bookings
  ADD COLUMN IF NOT EXISTS verified_by text NOT NULL DEFAULT '';
