ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS is_available_for_orders boolean NOT NULL DEFAULT true;

DO $$
DECLARE
  v_general_category_id integer;
BEGIN
  IF EXISTS (SELECT 1 FROM public.products WHERE category_id IS NULL) THEN
    SELECT id
    INTO v_general_category_id
    FROM public.categories
    WHERE lower(name) = 'general'
    ORDER BY id
    LIMIT 1;

    IF v_general_category_id IS NULL THEN
      INSERT INTO public.categories (name, description, is_available_for_orders)
      VALUES ('General', 'Categoría asignada a productos que no tenían categoría.', true)
      RETURNING id INTO v_general_category_id;
    END IF;

    UPDATE public.products
    SET category_id = v_general_category_id
    WHERE category_id IS NULL;
  END IF;
END;
$$;

ALTER TABLE public.products
  ALTER COLUMN category_id SET NOT NULL;

ALTER TABLE public.products
  DROP CONSTRAINT IF EXISTS products_category_id_fkey;

ALTER TABLE public.products
  ADD CONSTRAINT products_category_id_fkey
  FOREIGN KEY (category_id)
  REFERENCES public.categories(id)
  ON DELETE RESTRICT;

DROP POLICY IF EXISTS products_public_read ON public.products;
CREATE POLICY products_public_read
  ON public.products FOR SELECT TO anon
  USING (
    is_available IS TRUE
    AND EXISTS (
      SELECT 1
      FROM public.categories AS category
      WHERE category.id = products.category_id
        AND category.is_available_for_orders IS TRUE
    )
  );

CREATE OR REPLACE FUNCTION public.require_orderable_product_category()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_product_available boolean;
  v_category_available boolean;
BEGIN
  SELECT product.is_available, category.is_available_for_orders
  INTO v_product_available, v_category_available
  FROM public.products AS product
  JOIN public.categories AS category ON category.id = product.category_id
  WHERE product.id = NEW.product_id
  FOR SHARE OF product, category;

  IF NOT FOUND
    OR v_product_available IS DISTINCT FROM TRUE
    OR v_category_available IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'A selected product or category is unavailable';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS order_items_require_orderable_category ON public.order_items;
CREATE TRIGGER order_items_require_orderable_category
  BEFORE INSERT OR UPDATE OF product_id ON public.order_items
  FOR EACH ROW
  EXECUTE FUNCTION public.require_orderable_product_category();
