-- ============================================================================
-- 7_lab_tests.sql — Run SEVENTH in Supabase SQL Editor (after 6_doctors_and_consultations.sql)
-- Creates `public.lab_tests`, `public.lab_test_slots`, and `public.lab_test_bookings`
-- with single-booking slot blocking and QR verification support.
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

CREATE INDEX IF NOT EXISTS idx_lab_test_bookings_created
  ON public.lab_test_bookings (created_at DESC);

DROP TRIGGER IF EXISTS trg_lab_test_bookings_updated_at ON public.lab_test_bookings;
CREATE TRIGGER trg_lab_test_bookings_updated_at
  BEFORE UPDATE ON public.lab_test_bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.lab_tests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lab_test_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lab_test_bookings ENABLE ROW LEVEL SECURITY;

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
GRANT SELECT ON TABLE public.lab_tests, public.lab_test_slots TO anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.lab_tests, public.lab_test_slots, public.lab_test_bookings TO service_role;
