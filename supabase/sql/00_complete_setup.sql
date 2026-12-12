-- ============================================================================
-- 00_complete_setup.sql — Medicsys Pharmacy All-in-One Supabase Setup Script
-- ============================================================================
-- Run this SINGLE script once inside Supabase Dashboard -> SQL Editor -> New Query.
-- It is 100% idempotent and safe on both fresh projects and existing databases:
--   1. Enables `pgcrypto` and creates `public.set_updated_at()`
--   2. Creates all 12 core tables (Catalog, Orders, Doctors, Lab Tests,
--      Prescriptions, and Delivery Staff) with constraints & triggers
--   3. Upgrades older existing tables cleanly with missing columns/constraints
--   4. Configures both Storage buckets:
--        - `medicsys-catalog` (public read, 5 MB, JPEG/PNG/WebP/SVG)
--        - `medicsys-prescriptions` (private bucket, Worker-only access)
--   5. Configures Row Level Security (RLS), public read policies, and GRANTs
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ============================================================================
-- 1. Categories & Products
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 80),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  badge text NOT NULL DEFAULT 'Essential Care',
  subtitle text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  image_url text NOT NULL DEFAULT '/images/products/tablets-capsules.svg',
  image_path text NOT NULL DEFAULT '',
  display_order integer NOT NULL DEFAULT 10,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_categories_active_order
  ON public.categories (is_active, display_order, created_at);

DROP TRIGGER IF EXISTS trg_categories_updated_at ON public.categories;
CREATE TRIGGER trg_categories_updated_at
  BEFORE UPDATE ON public.categories
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id uuid NOT NULL REFERENCES public.categories(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  sku text NOT NULL UNIQUE,
  brand text NOT NULL DEFAULT 'Medicsys Care',
  dosage_form text NOT NULL DEFAULT 'Tablet',
  pack_size text NOT NULL DEFAULT '',
  price numeric(10, 2) NOT NULL CHECK (price > 0),
  mrp numeric(10, 2) NOT NULL CHECK (mrp >= price),
  stock_count integer NOT NULL DEFAULT 0 CHECK (stock_count >= 0),
  requires_prescription boolean NOT NULL DEFAULT false,
  image_url text NOT NULL DEFAULT '/images/products/tablets-capsules.svg',
  image_path text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_products_category_active
  ON public.products (category_id, is_active, created_at DESC);

DROP TRIGGER IF EXISTS trg_products_updated_at ON public.products;
CREATE TRIGGER trg_products_updated_at
  BEFORE UPDATE ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 2. Pharmacy Orders & Line Items (Store Pickup + Satanpur <= 5 km Delivery)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number text NOT NULL UNIQUE,
  user_id text,
  customer_name text NOT NULL CHECK (char_length(trim(customer_name)) BETWEEN 2 AND 100),
  customer_phone text NOT NULL CHECK (char_length(trim(customer_phone)) >= 8),
  customer_email text NOT NULL DEFAULT '',
  fulfillment_type text NOT NULL CHECK (fulfillment_type IN ('pickup', 'delivery')),
  payment_method text NOT NULL CHECK (payment_method IN ('razorpay', 'upi_razorpay_mock', 'offline')),
  payment_status text NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending', 'mock_paid', 'paid', 'failed')),
  payment_reference text NOT NULL DEFAULT '',
  razorpay_order_id text NOT NULL DEFAULT '',
  qr_token text NOT NULL DEFAULT '',
  delivery_verified_at timestamptz,
  assigned_delivery_email text NOT NULL DEFAULT '',
  assigned_delivery_name text NOT NULL DEFAULT '',
  delivery_verified_by text NOT NULL DEFAULT '',
  village_name text NOT NULL DEFAULT '',
  address_line text NOT NULL DEFAULT '',
  landmark text NOT NULL DEFAULT '',
  distance_km numeric(4, 2) NOT NULL DEFAULT 0 CHECK (distance_km >= 0 AND distance_km <= 5),
  subtotal_inr numeric(10, 2) NOT NULL CHECK (subtotal_inr >= 0),
  delivery_fee_inr numeric(10, 2) NOT NULL DEFAULT 0 CHECK (delivery_fee_inr >= 0),
  total_inr numeric(10, 2) NOT NULL CHECK (total_inr >= 0),
  order_status text NOT NULL DEFAULT 'placed' CHECK (order_status IN ('placed', 'confirmed', 'ready_for_pickup', 'out_for_delivery', 'completed', 'cancelled')),
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_satanpur_delivery_rule CHECK (
    fulfillment_type = 'pickup'
    OR (
      lower(trim(village_name)) = 'satanpur'
      AND char_length(trim(address_line)) >= 5
      AND distance_km > 0
      AND distance_km <= 5
    )
  )
);

-- Upgrade existing `orders` tables created before QR / delivery staff columns
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS razorpay_order_id text NOT NULL DEFAULT '';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS qr_token text NOT NULL DEFAULT '';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS delivery_verified_at timestamptz;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS assigned_delivery_email text NOT NULL DEFAULT '';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS assigned_delivery_name text NOT NULL DEFAULT '';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS delivery_verified_by text NOT NULL DEFAULT '';

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_payment_method_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_payment_method_check
  CHECK (payment_method IN ('razorpay', 'upi_razorpay_mock', 'offline'));

CREATE INDEX IF NOT EXISTS idx_orders_created_at
  ON public.orders (created_at DESC);

DROP TRIGGER IF EXISTS trg_orders_updated_at ON public.orders;
CREATE TRIGGER trg_orders_updated_at
  BEFORE UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  product_id uuid REFERENCES public.products(id) ON DELETE SET NULL,
  product_name text NOT NULL,
  category_name text NOT NULL DEFAULT '',
  unit_price_inr numeric(10, 2) NOT NULL CHECK (unit_price_inr >= 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  line_total_inr numeric(10, 2) NOT NULL CHECK (line_total_inr >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_items_order_id
  ON public.order_items (order_id);

-- ============================================================================
-- 3. Doctor Consultancy (Doctors, Single-Booking Slots, Bookings)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.doctors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name text NOT NULL CHECK (char_length(trim(full_name)) BETWEEN 2 AND 100),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  specialty text NOT NULL DEFAULT 'General Physician',
  qualification text NOT NULL DEFAULT 'MBBS',
  experience_years integer NOT NULL DEFAULT 0 CHECK (experience_years >= 0 AND experience_years <= 80),
  consultation_fee_inr numeric(10, 2) NOT NULL CHECK (consultation_fee_inr > 0),
  service_scope text NOT NULL DEFAULT 'both' CHECK (service_scope IN ('consultation', 'lab_test', 'both')),
  bio text NOT NULL DEFAULT '',
  image_url text NOT NULL DEFAULT '/images/doctor.png',
  image_path text NOT NULL DEFAULT '',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_doctors_active
  ON public.doctors (is_active, created_at DESC);

DROP TRIGGER IF EXISTS trg_doctors_updated_at ON public.doctors;
CREATE TRIGGER trg_doctors_updated_at
  BEFORE UPDATE ON public.doctors
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.doctor_slots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doctor_id uuid NOT NULL REFERENCES public.doctors(id) ON DELETE CASCADE,
  slot_date date NOT NULL,
  slot_time text NOT NULL CHECK (char_length(trim(slot_time)) BETWEEN 3 AND 60),
  is_booked boolean NOT NULL DEFAULT false,
  booked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (doctor_id, slot_date, slot_time)
);

CREATE INDEX IF NOT EXISTS idx_doctor_slots_lookup
  ON public.doctor_slots (doctor_id, slot_date, is_booked);

CREATE TABLE IF NOT EXISTS public.doctor_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_number text NOT NULL UNIQUE,
  doctor_id uuid NOT NULL REFERENCES public.doctors(id) ON DELETE RESTRICT,
  slot_id uuid NOT NULL UNIQUE REFERENCES public.doctor_slots(id) ON DELETE RESTRICT,
  patient_name text NOT NULL CHECK (char_length(trim(patient_name)) BETWEEN 2 AND 100),
  patient_phone text NOT NULL CHECK (char_length(trim(patient_phone)) >= 8),
  patient_email text NOT NULL DEFAULT '',
  patient_age integer CHECK (patient_age IS NULL OR (patient_age >= 0 AND patient_age <= 120)),
  consultation_mode text NOT NULL DEFAULT 'clinic' CHECK (consultation_mode IN ('clinic', 'online')),
  notes text NOT NULL DEFAULT '',
  fee_inr numeric(10, 2) NOT NULL CHECK (fee_inr > 0),
  payment_method text NOT NULL CHECK (payment_method IN ('razorpay', 'offline')),
  payment_status text NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending', 'paid', 'failed')),
  payment_reference text NOT NULL DEFAULT '',
  razorpay_order_id text NOT NULL DEFAULT '',
  qr_token text NOT NULL DEFAULT '',
  booking_status text NOT NULL DEFAULT 'confirmed' CHECK (booking_status IN ('confirmed', 'completed', 'cancelled')),
  verified_at timestamptz,
  verified_by text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.doctor_bookings ADD COLUMN IF NOT EXISTS verified_by text NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_doctor_bookings_created
  ON public.doctor_bookings (created_at DESC);

DROP TRIGGER IF EXISTS trg_doctor_bookings_updated_at ON public.doctor_bookings;
CREATE TRIGGER trg_doctor_bookings_updated_at
  BEFORE UPDATE ON public.doctor_bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 4. Lab Tests & Home Sample Collection
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.lab_tests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doctor_id uuid REFERENCES public.doctors(id) ON DELETE SET NULL,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  category text NOT NULL DEFAULT 'Diagnostic Test',
  sample_type text NOT NULL DEFAULT 'Blood Sample',
  price_inr numeric(10, 2) NOT NULL CHECK (price_inr > 0),
  mrp_inr numeric(10, 2) NOT NULL CHECK (mrp_inr >= price_inr),
  report_time text NOT NULL DEFAULT 'Same Day (6-8 hrs)',
  preparation text NOT NULL DEFAULT 'No special preparation required',
  description text NOT NULL DEFAULT '',
  image_url text NOT NULL DEFAULT '/images/products/medical-devices.svg',
  image_path text NOT NULL DEFAULT '',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lab_tests_active
  ON public.lab_tests (is_active, created_at DESC);

DROP TRIGGER IF EXISTS trg_lab_tests_updated_at ON public.lab_tests;
CREATE TRIGGER trg_lab_tests_updated_at
  BEFORE UPDATE ON public.lab_tests
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.lab_test_slots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_test_id uuid NOT NULL REFERENCES public.lab_tests(id) ON DELETE CASCADE,
  doctor_id uuid REFERENCES public.doctors(id) ON DELETE SET NULL,
  slot_date date NOT NULL,
  slot_time text NOT NULL CHECK (char_length(trim(slot_time)) BETWEEN 3 AND 60),
  is_booked boolean NOT NULL DEFAULT false,
  booked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (lab_test_id, slot_date, slot_time)
);

CREATE INDEX IF NOT EXISTS idx_lab_test_slots_lookup
  ON public.lab_test_slots (lab_test_id, slot_date, is_booked);

CREATE TABLE IF NOT EXISTS public.lab_test_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_number text NOT NULL UNIQUE,
  lab_test_id uuid NOT NULL REFERENCES public.lab_tests(id) ON DELETE RESTRICT,
  slot_id uuid NOT NULL UNIQUE REFERENCES public.lab_test_slots(id) ON DELETE RESTRICT,
  doctor_id uuid REFERENCES public.doctors(id) ON DELETE SET NULL,
  patient_name text NOT NULL CHECK (char_length(trim(patient_name)) BETWEEN 2 AND 100),
  patient_phone text NOT NULL CHECK (char_length(trim(patient_phone)) >= 8),
  patient_email text NOT NULL DEFAULT '',
  patient_age integer CHECK (patient_age IS NULL OR (patient_age >= 0 AND patient_age <= 120)),
  collection_mode text NOT NULL DEFAULT 'lab_visit' CHECK (collection_mode IN ('lab_visit', 'home_collection')),
  village_name text NOT NULL DEFAULT 'Satanpur',
  address_line text NOT NULL DEFAULT '',
  distance_km numeric(4, 2) NOT NULL DEFAULT 0 CHECK (distance_km >= 0 AND distance_km <= 5),
  test_fee_inr numeric(10, 2) NOT NULL CHECK (test_fee_inr > 0),
  collection_fee_inr numeric(10, 2) NOT NULL DEFAULT 0 CHECK (collection_fee_inr >= 0),
  total_inr numeric(10, 2) NOT NULL CHECK (total_inr > 0),
  notes text NOT NULL DEFAULT '',
  payment_method text NOT NULL CHECK (payment_method IN ('razorpay', 'offline')),
  payment_status text NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending', 'paid', 'failed')),
  payment_reference text NOT NULL DEFAULT '',
  razorpay_order_id text NOT NULL DEFAULT '',
  qr_token text NOT NULL DEFAULT '',
  booking_status text NOT NULL DEFAULT 'confirmed' CHECK (booking_status IN ('confirmed', 'completed', 'cancelled')),
  verified_at timestamptz,
  verified_by text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.lab_test_bookings ADD COLUMN IF NOT EXISTS verified_by text NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_lab_test_bookings_created
  ON public.lab_test_bookings (created_at DESC);

DROP TRIGGER IF EXISTS trg_lab_test_bookings_updated_at ON public.lab_test_bookings;
CREATE TRIGGER trg_lab_test_bookings_updated_at
  BEFORE UPDATE ON public.lab_test_bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 5. Prescriptions & Admin-Assigned Delivery Staff (QR Access Control)
-- ============================================================================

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

-- ============================================================================
-- 6. Storage Buckets (Public Catalog + Private Prescriptions)
-- ============================================================================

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

-- Ensure no accidental public read policy exposes private prescription uploads
DROP POLICY IF EXISTS "Public read medicsys prescriptions" ON storage.objects;

-- ============================================================================
-- 7. Row Level Security (RLS) & Table Privileges
-- ============================================================================

ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.doctors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.doctor_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.doctor_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lab_tests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lab_test_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lab_test_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prescriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_staff ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read active categories" ON public.categories;
CREATE POLICY "Public read active categories"
  ON public.categories
  FOR SELECT
  TO anon, authenticated
  USING (is_active = true);

DROP POLICY IF EXISTS "Public read active products" ON public.products;
CREATE POLICY "Public read active products"
  ON public.products
  FOR SELECT
  TO anon, authenticated
  USING (is_active = true);

DROP POLICY IF EXISTS "Public read active doctors" ON public.doctors;
CREATE POLICY "Public read active doctors"
  ON public.doctors
  FOR SELECT
  TO anon, authenticated
  USING (is_active = true);

DROP POLICY IF EXISTS "Public read doctor slots" ON public.doctor_slots;
CREATE POLICY "Public read doctor slots"
  ON public.doctor_slots
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Public read active lab tests" ON public.lab_tests;
CREATE POLICY "Public read active lab tests"
  ON public.lab_tests
  FOR SELECT
  TO anon, authenticated
  USING (is_active = true);

DROP POLICY IF EXISTS "Public read lab test slots" ON public.lab_test_slots;
CREATE POLICY "Public read lab test slots"
  ON public.lab_test_slots
  FOR SELECT
  TO anon, authenticated
  USING (true);

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

GRANT SELECT ON TABLE
  public.categories,
  public.products,
  public.doctors,
  public.doctor_slots,
  public.lab_tests,
  public.lab_test_slots
TO anon, authenticated;

GRANT ALL PRIVILEGES ON TABLE
  public.categories,
  public.products,
  public.orders,
  public.order_items,
  public.doctors,
  public.doctor_slots,
  public.doctor_bookings,
  public.lab_tests,
  public.lab_test_slots,
  public.lab_test_bookings,
  public.prescriptions,
  public.delivery_staff
TO service_role;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT ALL ON TABLES TO service_role;
