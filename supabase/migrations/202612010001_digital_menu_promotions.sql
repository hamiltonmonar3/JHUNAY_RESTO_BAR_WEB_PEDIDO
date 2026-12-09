ALTER TABLE public.promotions
  ADD COLUMN IF NOT EXISTS price numeric(10, 2),
  ADD COLUMN IF NOT EXISTS promo_days smallint[] NOT NULL DEFAULT '{}'::smallint[],
  ADD COLUMN IF NOT EXISTS is_visible boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.promotions'::regclass
      AND conname = 'promotions_price_positive'
  ) THEN
    ALTER TABLE public.promotions
      ADD CONSTRAINT promotions_price_positive
      CHECK (price IS NULL OR price > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.promotions'::regclass
      AND conname = 'promotions_promo_days_valid'
  ) THEN
    ALTER TABLE public.promotions
      ADD CONSTRAINT promotions_promo_days_valid
      CHECK (promo_days <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::smallint[]);
  END IF;
END;
$$;

DROP POLICY IF EXISTS promotions_public_read ON public.promotions;
CREATE POLICY promotions_public_read
  ON public.promotions FOR SELECT TO anon, authenticated
  USING (
    (is_active IS TRUE AND is_visible IS TRUE)
    OR public.current_staff_role() = 'Administrador'
  );
