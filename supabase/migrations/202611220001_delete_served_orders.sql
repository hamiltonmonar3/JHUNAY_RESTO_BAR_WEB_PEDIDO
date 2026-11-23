CREATE SCHEMA IF NOT EXISTS private;
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE TABLE private.order_deletion_key (
  id boolean PRIMARY KEY DEFAULT true CHECK (id IS TRUE),
  key_hash text NOT NULL,
  configured_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE private.order_deletion_key ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE private.order_deletion_key FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.delete_served_order(
  p_order_id integer,
  p_key text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_staff_id integer;
  v_order record;
  v_key_hash text;
  v_item record;
  v_track_stock boolean;
BEGIN
  v_staff_id := public.current_staff_id();
  IF v_staff_id IS NULL OR public.current_staff_role() IS DISTINCT FROM 'Administrador' THEN
    RAISE EXCEPTION 'Se requiere una cuenta de administrador activa.' USING ERRCODE = '42501';
  END IF;

  IF p_key IS NULL OR char_length(btrim(p_key)) = 0
    OR octet_length(p_key) NOT BETWEEN 16 AND 72 THEN
    RAISE EXCEPTION 'La clave de eliminación no es válida.';
  END IF;

  SELECT key_hash INTO v_key_hash
  FROM private.order_deletion_key
  WHERE id IS TRUE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'La clave de eliminación no está configurada en Supabase.';
  END IF;
  IF extensions.crypt(p_key, v_key_hash) IS DISTINCT FROM v_key_hash THEN
    RAISE EXCEPTION 'La clave de eliminación no es válida.';
  END IF;

  SELECT id, status, table_id
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No se encontró el pedido.';
  END IF;
  IF v_order.status IS DISTINCT FROM 'servido' THEN
    RAISE EXCEPTION 'Solo se pueden eliminar pedidos en estado Servido.';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.order_payment_groups
    WHERE order_id = p_order_id
  ) OR EXISTS (
    SELECT 1
    FROM public.order_payment_corrections
    WHERE order_id = p_order_id
  ) THEN
    RAISE EXCEPTION 'No se pueden eliminar pedidos con historial de pagos.';
  END IF;

  FOR v_item IN
    SELECT product_id, quantity
    FROM public.order_items
    WHERE order_id = p_order_id
    ORDER BY id
  LOOP
    IF v_item.product_id IS NULL THEN
      CONTINUE;
    END IF;

    SELECT COALESCE(track_stock, false) INTO v_track_stock
    FROM public.products
    WHERE id = v_item.product_id
    FOR UPDATE;
    IF FOUND AND v_track_stock THEN
      UPDATE public.products
      SET current_stock = COALESCE(current_stock, 0) + v_item.quantity
      WHERE id = v_item.product_id;

      INSERT INTO public.inventory_movements (product_id, user_id, movement_type, quantity, reason)
      VALUES (
        v_item.product_id,
        v_staff_id,
        'entrada',
        v_item.quantity,
        'Eliminación de pedido servido ' || p_order_id
      );
    END IF;
  END LOOP;

  DELETE FROM public.order_items WHERE order_id = p_order_id;
  DELETE FROM public.orders WHERE id = p_order_id;

  IF v_order.table_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.orders
    WHERE table_id = v_order.table_id AND status IN ('armado', 'en_preparacion', 'servido')
  ) THEN
    UPDATE public.restaurant_tables
    SET status = 'disponible'
    WHERE id = v_order.table_id AND status = 'ocupada';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_served_order(integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_served_order(integer, text) TO authenticated;
