-- ============================================================================
-- fix_permissions.sql — Run ONCE in Supabase SQL Editor -> New Query
-- Repairs permissions, RLS policies, Storage buckets, and missing upgrade
-- columns across ALL 12 Medicsys Pharmacy tables and both Storage buckets.
-- (Note: `00_complete_setup.sql` already includes everything below.)
-- ============================================================================

-- 1. Schema & Table Grants (required before RLS is evaluated)
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

-- 2. Public Storage Bucket (`medicsys-catalog`) & Private Prescription Bucket (`medicsys-prescriptions`)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'medicsys-catalog',
  'medicsys-catalog',
  true,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/svg+xml']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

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

DROP POLICY IF EXISTS "Public read medicsys catalog images" ON storage.objects;
CREATE POLICY "Public read medicsys catalog images"
  ON storage.objects
  FOR SELECT
  TO public
  USING (bucket_id = 'medicsys-catalog');

DROP POLICY IF EXISTS "Public read medicsys prescriptions" ON storage.objects;

-- 3. Conditional Grants, RLS, and Safe Column/Constraint Upgrades Across All Tables
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'categories') THEN
    ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS "Public read active categories" ON public.categories;
    CREATE POLICY "Public read active categories"
      ON public.categories FOR SELECT TO anon, authenticated USING (is_active = true);
    GRANT SELECT ON TABLE public.categories TO anon, authenticated;
    GRANT ALL PRIVILEGES ON TABLE public.categories TO service_role;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'products') THEN
    ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS "Public read active products" ON public.products;
    CREATE POLICY "Public read active products"
      ON public.products FOR SELECT TO anon, authenticated USING (is_active = true);
    GRANT SELECT ON TABLE public.products TO anon, authenticated;
    GRANT ALL PRIVILEGES ON TABLE public.products TO service_role;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'orders') THEN
    ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_payment_method_check;
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_payment_method_check
      CHECK (payment_method IN ('razorpay', 'upi_razorpay_mock', 'offline'));
    ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS razorpay_order_id text NOT NULL DEFAULT '';
    ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS qr_token text NOT NULL DEFAULT '';
    ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS delivery_verified_at timestamptz;
    ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS assigned_delivery_email text NOT NULL DEFAULT '';
    ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS assigned_delivery_name text NOT NULL DEFAULT '';
    ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS delivery_verified_by text NOT NULL DEFAULT '';
    GRANT ALL PRIVILEGES ON TABLE public.orders TO service_role;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'order_items') THEN
    ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
    GRANT ALL PRIVILEGES ON TABLE public.order_items TO service_role;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'doctors') THEN
    ALTER TABLE public.doctors ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS "Public read active doctors" ON public.doctors;
    CREATE POLICY "Public read active doctors"
      ON public.doctors FOR SELECT TO anon, authenticated USING (is_active = true);
    GRANT SELECT ON TABLE public.doctors TO anon, authenticated;
    GRANT ALL PRIVILEGES ON TABLE public.doctors TO service_role;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'doctor_slots') THEN
    ALTER TABLE public.doctor_slots ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS "Public read doctor slots" ON public.doctor_slots;
    CREATE POLICY "Public read doctor slots"
      ON public.doctor_slots FOR SELECT TO anon, authenticated USING (true);
    GRANT SELECT ON TABLE public.doctor_slots TO anon, authenticated;
    GRANT ALL PRIVILEGES ON TABLE public.doctor_slots TO service_role;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'doctor_bookings') THEN
    ALTER TABLE public.doctor_bookings ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.doctor_bookings ADD COLUMN IF NOT EXISTS verified_by text NOT NULL DEFAULT '';
    GRANT ALL PRIVILEGES ON TABLE public.doctor_bookings TO service_role;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'lab_tests') THEN
    ALTER TABLE public.lab_tests ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS "Public read active lab tests" ON public.lab_tests;
    CREATE POLICY "Public read active lab tests"
      ON public.lab_tests FOR SELECT TO anon, authenticated USING (is_active = true);
    GRANT SELECT ON TABLE public.lab_tests TO anon, authenticated;
    GRANT ALL PRIVILEGES ON TABLE public.lab_tests TO service_role;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'lab_test_slots') THEN
    ALTER TABLE public.lab_test_slots ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS "Public read lab test slots" ON public.lab_test_slots;
    CREATE POLICY "Public read lab test slots"
      ON public.lab_test_slots FOR SELECT TO anon, authenticated USING (true);
    GRANT SELECT ON TABLE public.lab_test_slots TO anon, authenticated;
    GRANT ALL PRIVILEGES ON TABLE public.lab_test_slots TO service_role;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'lab_test_bookings') THEN
    ALTER TABLE public.lab_test_bookings ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.lab_test_bookings ADD COLUMN IF NOT EXISTS verified_by text NOT NULL DEFAULT '';
    GRANT ALL PRIVILEGES ON TABLE public.lab_test_bookings TO service_role;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'prescriptions') THEN
    ALTER TABLE public.prescriptions ENABLE ROW LEVEL SECURITY;
    GRANT ALL PRIVILEGES ON TABLE public.prescriptions TO service_role;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'delivery_staff') THEN
    ALTER TABLE public.delivery_staff ENABLE ROW LEVEL SECURITY;
    GRANT ALL PRIVILEGES ON TABLE public.delivery_staff TO service_role;
  END IF;
END $$;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT ALL ON TABLES TO service_role;
