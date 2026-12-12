-- ============================================================================
-- 4_orders.sql — Run FOURTH in Supabase SQL Editor (after 2_products.sql)
-- Stores Store Pickup & Satanpur-only Home Delivery (₹20/km, <= 5 km) orders.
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

-- RLS enabled with no public/anon policies: all order creation & admin reads go
-- through the Cloudflare Worker using SUPABASE_SECRET_KEY.
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL PRIVILEGES ON TABLE public.orders, public.order_items TO service_role;
