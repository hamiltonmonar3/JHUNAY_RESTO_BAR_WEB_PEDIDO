ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS is_visible_in_digital_menu boolean NOT NULL DEFAULT true;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS is_visible_in_digital_menu boolean NOT NULL DEFAULT true;

DROP POLICY IF EXISTS categories_public_read ON public.categories;
CREATE POLICY categories_public_read
  ON public.categories FOR SELECT TO anon
  USING (
    is_available_for_orders IS TRUE
    AND is_visible_in_digital_menu IS TRUE
  );

DROP POLICY IF EXISTS categories_authenticated_read ON public.categories;
CREATE POLICY categories_authenticated_read
  ON public.categories FOR SELECT TO authenticated
  USING (true);

DROP POLICY IF EXISTS products_public_read ON public.products;
CREATE POLICY products_public_read
  ON public.products FOR SELECT TO anon
  USING (
    is_available IS TRUE
    AND is_visible_in_digital_menu IS TRUE
    AND EXISTS (
      SELECT 1
      FROM public.categories AS category
      WHERE category.id = products.category_id
        AND category.is_available_for_orders IS TRUE
        AND category.is_visible_in_digital_menu IS TRUE
    )
  );
