ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS invoice_requested boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS invoice_requested_at timestamptz;

CREATE INDEX IF NOT EXISTS orders_invoice_requested_at_idx
  ON public.orders (invoice_requested_at DESC)
  WHERE invoice_requested IS TRUE;

CREATE OR REPLACE FUNCTION public.record_order_split_payment(
  p_order_id integer,
  p_groups jsonb,
  p_request_invoice boolean
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_request_invoice IS NULL THEN
    RAISE EXCEPTION 'Invoice request selection is required.';
  END IF;

  IF p_request_invoice THEN
    IF public.current_staff_id() IS NULL
      OR COALESCE(public.current_staff_role(), '') NOT IN ('Administrador', 'Operador') THEN
      RAISE EXCEPTION 'Active restaurant staff is required' USING ERRCODE = '42501';
    END IF;

    UPDATE public.orders
    SET invoice_requested = true,
        invoice_requested_at = COALESCE(invoice_requested_at, CURRENT_TIMESTAMP),
        updated_at = CURRENT_TIMESTAMP
    WHERE id = p_order_id;
  END IF;

  RETURN public.record_order_split_payment(p_order_id, p_groups);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_order_payment(
  p_order_id integer,
  p_payment_method text,
  p_request_invoice boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_request_invoice IS NULL THEN
    RAISE EXCEPTION 'Invoice request selection is required.';
  END IF;

  IF p_request_invoice THEN
    IF public.current_staff_id() IS NULL THEN
      RAISE EXCEPTION 'Active restaurant staff is required' USING ERRCODE = '42501';
    END IF;

    UPDATE public.orders
    SET invoice_requested = true,
        invoice_requested_at = COALESCE(invoice_requested_at, CURRENT_TIMESTAMP),
        updated_at = CURRENT_TIMESTAMP
    WHERE id = p_order_id;
  END IF;

  PERFORM public.record_order_payment(p_order_id, p_payment_method);
END;
$$;

REVOKE ALL ON FUNCTION public.record_order_split_payment(integer, jsonb, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_order_split_payment(integer, jsonb, boolean)
  TO authenticated;

REVOKE ALL ON FUNCTION public.record_order_payment(integer, text, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_order_payment(integer, text, boolean)
  TO authenticated;
