UPDATE public.orders AS orders
SET invoice_requested = TRUE,
    invoice_requested_at = COALESCE(orders.invoice_requested_at, invoices.requested_at)
FROM (
  SELECT order_id, MIN(requested_at) AS requested_at
  FROM public.order_invoices
  GROUP BY order_id
) AS invoices
WHERE orders.id = invoices.order_id
  AND (
    orders.invoice_requested IS DISTINCT FROM TRUE
    OR orders.invoice_requested_at IS NULL
  );

CREATE OR REPLACE FUNCTION public.request_order_invoice(
  p_order_id integer,
  p_buyer_id_type text,
  p_buyer_id_number text,
  p_buyer_name text,
  p_buyer_email text,
  p_buyer_address text,
  p_card_payment_kind text DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_staff_id integer;
  v_order_status text;
  v_invoice public.order_invoices%ROWTYPE;
BEGIN
  v_staff_id := public.current_staff_id();
  IF v_staff_id IS NULL
    OR COALESCE(public.current_staff_role(), '') NOT IN ('Administrador', 'Operador') THEN
    RAISE EXCEPTION 'Se requiere una cuenta activa de Administrador u Operador.'
      USING ERRCODE = '42501';
  END IF;

  IF COALESCE(p_buyer_id_type, '') NOT IN ('04', '05', '06', '07', '08')
    OR char_length(btrim(COALESCE(p_buyer_id_number, ''))) NOT BETWEEN 1 AND 20
    OR char_length(btrim(COALESCE(p_buyer_name, ''))) NOT BETWEEN 1 AND 300
    OR char_length(btrim(COALESCE(p_buyer_email, ''))) NOT BETWEEN 3 AND 254
    OR p_buyer_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    OR char_length(btrim(COALESCE(p_buyer_address, ''))) NOT BETWEEN 1 AND 300
    OR (p_buyer_id_type = '04' AND btrim(p_buyer_id_number) !~ '^[0-9]{13}$')
    OR (p_buyer_id_type = '05' AND btrim(p_buyer_id_number) !~ '^[0-9]{10}$')
    OR (p_buyer_id_type = '07' AND btrim(p_buyer_id_number) <> '9999999999999')
    OR (p_card_payment_kind IS NOT NULL AND p_card_payment_kind NOT IN ('credito', 'debito')) THEN
    RAISE EXCEPTION 'Los datos del cliente para la factura no son válidos.';
  END IF;

  SELECT status
  INTO v_order_status
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No se encontró el pedido.';
  END IF;
  IF v_order_status IS DISTINCT FROM 'pagado' THEN
    RAISE EXCEPTION 'Solo se puede emitir una factura para un pedido completamente pagado.';
  END IF;

  UPDATE public.orders
  SET invoice_requested = TRUE,
      invoice_requested_at = COALESCE(invoice_requested_at, CURRENT_TIMESTAMP),
      updated_at = CURRENT_TIMESTAMP
  WHERE id = p_order_id;

  SELECT *
  INTO v_invoice
  FROM public.order_invoices
  WHERE order_id = p_order_id
    AND status IN ('pendiente', 'firmada', 'transmitiendo', 'en_proceso', 'error')
  ORDER BY id DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    IF v_invoice.access_key IS NULL THEN
      UPDATE public.order_invoices
      SET buyer_id_type = p_buyer_id_type,
          buyer_id_number = btrim(p_buyer_id_number),
          buyer_name = btrim(p_buyer_name),
          buyer_email = btrim(p_buyer_email),
          buyer_address = btrim(p_buyer_address),
          card_payment_kind = p_card_payment_kind,
          requested_by = v_staff_id,
          error_message = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = v_invoice.id;
    END IF;
    RETURN v_invoice.id;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.order_invoices
    WHERE order_id = p_order_id AND status = 'autorizada'
  ) THEN
    RAISE EXCEPTION 'Este pedido ya tiene una factura autorizada.';
  END IF;

  INSERT INTO public.order_invoices (
    order_id, buyer_id_type, buyer_id_number, buyer_name, buyer_email,
    buyer_address, card_payment_kind, requested_by
  )
  VALUES (
    p_order_id, p_buyer_id_type, btrim(p_buyer_id_number), btrim(p_buyer_name),
    btrim(p_buyer_email), btrim(p_buyer_address), p_card_payment_kind, v_staff_id
  )
  RETURNING id INTO v_invoice.id;

  RETURN v_invoice.id;
END;
$$;
