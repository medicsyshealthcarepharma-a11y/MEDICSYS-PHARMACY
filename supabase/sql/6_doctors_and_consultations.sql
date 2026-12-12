-- ============================================================================
-- 6_doctors_and_consultations.sql — Run SIXTH in Supabase SQL Editor
-- Creates `public.doctors`, `public.doctor_slots`, and `public.doctor_bookings`
-- with single-booking slot enforcement and QR verification support.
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

CREATE INDEX IF NOT EXISTS idx_doctor_bookings_created
  ON public.doctor_bookings (created_at DESC);

DROP TRIGGER IF EXISTS trg_doctor_bookings_updated_at ON public.doctor_bookings;
CREATE TRIGGER trg_doctor_bookings_updated_at
  BEFORE UPDATE ON public.doctor_bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.doctors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.doctor_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.doctor_bookings ENABLE ROW LEVEL SECURITY;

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

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT SELECT ON TABLE public.doctors, public.doctor_slots TO anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.doctors, public.doctor_slots, public.doctor_bookings TO service_role;
