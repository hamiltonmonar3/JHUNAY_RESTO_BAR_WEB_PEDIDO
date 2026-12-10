DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.promotions'::regclass
      AND conname = 'promotions_promo_days_required'
  ) THEN
    ALTER TABLE public.promotions
      ADD CONSTRAINT promotions_promo_days_required
      CHECK (cardinality(promo_days) BETWEEN 1 AND 7)
      NOT VALID;
  END IF;
END;
$$;
