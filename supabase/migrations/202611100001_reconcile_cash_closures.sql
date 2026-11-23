ALTER TABLE public.cash_closures
  ADD COLUMN requires_manual_review boolean NOT NULL DEFAULT false;

CREATE TABLE public.cash_closure_reconciliation_backup (
  cash_closure_id integer PRIMARY KEY REFERENCES public.cash_closures(id),
  expected_cash numeric NOT NULL,
  difference numeric NOT NULL,
  total_other_sales numeric NOT NULL,
  total_expenses numeric NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

REVOKE ALL ON TABLE public.cash_closure_reconciliation_backup FROM PUBLIC, anon, authenticated;

INSERT INTO public.cash_closure_reconciliation_backup (
  cash_closure_id, expected_cash, difference, total_other_sales, total_expenses
)
SELECT id, expected_cash, difference, total_other_sales, total_expenses
FROM public.cash_closures
WHERE status = 'cerrada';

WITH history AS (
  SELECT c.*,
    count(*) OVER (PARTITION BY (c.opened_at AT TIME ZONE 'America/Guayaquil')::date) AS closures_on_day,
    (((c.opened_at AT TIME ZONE 'America/Guayaquil')::date)::timestamp
      AT TIME ZONE 'America/Guayaquil') AS day_start,
    ((((c.opened_at AT TIME ZONE 'America/Guayaquil')::date + 1)::timestamp)
      AT TIME ZONE 'America/Guayaquil') AS day_end
  FROM public.cash_closures c
  WHERE c.status = 'cerrada'
), figures AS (
  SELECT c.*,
    expenses.cash_expenses, expenses.transfer_expenses, expenses.all_expenses,
    sales.cash_sales, sales.card_sales, sales.transfer_sales,
    EXISTS (
      SELECT 1 FROM public.cash_closure_income_entries i
      WHERE i.expense_period IN ('week', 'month')
        AND i.created_at >= c.day_start AND i.created_at < c.day_end
    ) AS has_periodic_income
  FROM history c
  CROSS JOIN LATERAL (
    SELECT
      COALESCE(sum(e.amount) FILTER (WHERE e.expense_period = 'day' AND e.payment_method = 'efectivo'), 0) AS cash_expenses,
      COALESCE(sum(e.amount) FILTER (WHERE e.expense_period = 'day' AND e.payment_method = 'transferencia'), 0) AS transfer_expenses,
      COALESCE(sum(e.amount), 0) AS all_expenses
    FROM public.expenses e
    WHERE e.created_at >= c.day_start AND e.created_at < c.day_end
  ) expenses
  CROSS JOIN LATERAL (
    SELECT
      COALESCE(sum(amount) FILTER (WHERE payment_method = 'efectivo'), 0) AS cash_sales,
      COALESCE(sum(amount) FILTER (WHERE payment_method = 'tarjeta'), 0) AS card_sales,
      COALESCE(sum(amount) FILTER (WHERE payment_method = 'transferencia'), 0) AS transfer_sales
    FROM (
      SELECT o.payment_method, o.total_amount AS amount
      FROM public.orders o
      WHERE o.status = 'pagado' AND o.payment_method IN ('efectivo', 'tarjeta', 'transferencia')
        AND o.paid_at >= c.opened_at AND o.paid_at <= c.closed_at
      UNION ALL
      SELECT t.payment_method, t.amount
      FROM public.order_payment_tenders t
      JOIN public.order_payment_groups g ON g.id = t.payment_group_id
      JOIN public.orders o ON o.id = g.order_id
      WHERE o.status = 'pagado' AND o.payment_method = 'mixto'
        AND o.paid_at >= c.opened_at AND o.paid_at <= c.closed_at
    ) movements
  ) sales
), checked AS (
  SELECT *,
    closures_on_day <> 1 OR closed_at IS NULL
      OR all_expenses <> cash_expenses + transfer_expenses
      OR all_expenses <> total_expenses
      OR has_periodic_income
      OR cash_sales <> total_cash_sales OR card_sales <> total_card_sales
      OR total_other_sales NOT IN (
        transfer_sales + additional_transfer_income,
        transfer_sales + additional_transfer_income - transfer_expenses
      ) AS manual_review
  FROM figures
)
UPDATE public.cash_closures c
SET requires_manual_review = x.manual_review,
    expected_cash = CASE WHEN x.manual_review THEN c.expected_cash
      ELSE c.opening_amount + c.total_cash_sales + c.additional_cash_income - x.cash_expenses END,
    difference = CASE WHEN x.manual_review THEN c.difference
      ELSE c.counted_cash - (c.opening_amount + c.total_cash_sales + c.additional_cash_income - x.cash_expenses) END,
    total_other_sales = CASE WHEN x.manual_review THEN c.total_other_sales
      ELSE x.transfer_sales + c.additional_transfer_income - x.transfer_expenses END
FROM checked x
WHERE c.id = x.id;

CREATE OR REPLACE FUNCTION public.close_cash_closure(
  p_counted_cash numeric,
  p_notes text DEFAULT NULL,
  p_additional_cash_income numeric DEFAULT 0,
  p_additional_transfer_income numeric DEFAULT 0
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_staff_id integer;
  v_closure public.cash_closures%ROWTYPE;
  v_cash_sales numeric(10, 2);
  v_card_sales numeric(10, 2);
  v_transfer_sales numeric(10, 2);
  v_total_expenses numeric(10, 2);
  v_cash_expenses numeric(10, 2);
  v_transfer_expenses numeric(10, 2);
  v_additional_cash numeric(10, 2);
  v_additional_transfer numeric(10, 2);
  v_expected_cash numeric(10, 2);
  v_day_start timestamptz;
  v_day_end timestamptz;
BEGIN
  v_staff_id := public.current_staff_id();
  IF v_staff_id IS NULL OR COALESCE(public.current_staff_role(), '') NOT IN ('Administrador', 'Operador') THEN
    RAISE EXCEPTION 'Active restaurant staff is required' USING ERRCODE = '42501';
  END IF;
  IF p_counted_cash IS NULL OR p_counted_cash < 0 THEN
    RAISE EXCEPTION 'Counted cash must be zero or greater';
  END IF;
  IF p_additional_cash_income IS NULL OR p_additional_cash_income < 0
    OR p_additional_transfer_income IS NULL OR p_additional_transfer_income < 0 THEN
    RAISE EXCEPTION 'Additional income must be zero or greater';
  END IF;

  SELECT * INTO v_closure FROM public.cash_closures
  WHERE status = 'abierta' ORDER BY opened_at LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'There is no open cash register';
  END IF;

  v_day_start := (((v_closure.opened_at AT TIME ZONE 'America/Guayaquil')::date)::timestamp
    AT TIME ZONE 'America/Guayaquil');
  v_day_end := ((((v_closure.opened_at AT TIME ZONE 'America/Guayaquil')::date + 1)::timestamp)
    AT TIME ZONE 'America/Guayaquil');

  SELECT
    COALESCE(sum(amount) FILTER (WHERE payment_method = 'efectivo'), 0),
    COALESCE(sum(amount) FILTER (WHERE payment_method = 'tarjeta'), 0),
    COALESCE(sum(amount) FILTER (WHERE payment_method = 'transferencia'), 0)
  INTO v_cash_sales, v_card_sales, v_transfer_sales
  FROM (
    SELECT o.payment_method, o.total_amount AS amount
    FROM public.orders o
    WHERE o.status = 'pagado' AND o.payment_method IN ('efectivo', 'tarjeta', 'transferencia')
      AND o.paid_at >= v_closure.opened_at AND o.paid_at <= CURRENT_TIMESTAMP
    UNION ALL
    SELECT t.payment_method, t.amount
    FROM public.order_payment_tenders t
    JOIN public.order_payment_groups g ON g.id = t.payment_group_id
    JOIN public.orders o ON o.id = g.order_id
    WHERE o.status = 'pagado' AND o.payment_method = 'mixto'
      AND o.paid_at >= v_closure.opened_at AND o.paid_at <= CURRENT_TIMESTAMP
  ) movements;

  SELECT COALESCE(sum(amount), 0),
    COALESCE(sum(amount) FILTER (WHERE payment_method = 'efectivo'), 0),
    COALESCE(sum(amount) FILTER (WHERE payment_method = 'transferencia'), 0)
  INTO v_total_expenses, v_cash_expenses, v_transfer_expenses
  FROM public.expenses
  WHERE expense_period = 'day' AND created_at >= v_day_start AND created_at < v_day_end;

  v_additional_cash := v_closure.additional_cash_income + p_additional_cash_income;
  v_additional_transfer := v_closure.additional_transfer_income + p_additional_transfer_income;
  v_expected_cash := v_closure.opening_amount + v_cash_sales + v_additional_cash - v_cash_expenses;

  UPDATE public.cash_closures
  SET total_cash_sales = v_cash_sales,
      total_card_sales = v_card_sales,
      total_other_sales = v_transfer_sales + v_additional_transfer - v_transfer_expenses,
      total_expenses = v_total_expenses,
      additional_cash_income = v_additional_cash,
      additional_transfer_income = v_additional_transfer,
      expected_cash = v_expected_cash,
      counted_cash = p_counted_cash,
      difference = p_counted_cash - v_expected_cash,
      notes = NULLIF(btrim(p_notes), ''),
      status = 'cerrada',
      closed_at = CURRENT_TIMESTAMP
  WHERE id = v_closure.id;
  RETURN v_closure.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_additional_income_entry(
  p_entry_id bigint, p_amount numeric, p_description text, p_payment_method text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_entry public.cash_closure_income_entries%ROWTYPE;
  v_closure public.cash_closures%ROWTYPE;
  v_cash_delta numeric(10, 2) := 0;
  v_transfer_delta numeric(10, 2) := 0;
BEGIN
  IF public.current_staff_id() IS NULL OR COALESCE(public.current_staff_role(), '') NOT IN ('Administrador', 'Operador') THEN
    RAISE EXCEPTION 'Active restaurant staff is required' USING ERRCODE = '42501';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Income amount must be greater than zero';
  END IF;
  IF p_description IS NULL OR btrim(p_description) = '' THEN
    RAISE EXCEPTION 'Income description is required';
  END IF;
  IF p_payment_method IS NULL OR p_payment_method NOT IN ('efectivo', 'transferencia') THEN
    RAISE EXCEPTION 'Invalid income payment method';
  END IF;
  SELECT * INTO v_entry FROM public.cash_closure_income_entries WHERE id = p_entry_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Additional income entry not found'; END IF;
  IF v_entry.source <> 'manual' THEN RAISE EXCEPTION 'Reservation deposits cannot be edited here'; END IF;

  v_cash_delta := CASE WHEN p_payment_method = 'efectivo' THEN p_amount ELSE 0 END
    - CASE WHEN v_entry.payment_method = 'efectivo' THEN v_entry.amount ELSE 0 END;
  v_transfer_delta := CASE WHEN p_payment_method = 'transferencia' THEN p_amount ELSE 0 END
    - CASE WHEN v_entry.payment_method = 'transferencia' THEN v_entry.amount ELSE 0 END;
  IF v_entry.cash_closure_id IS NOT NULL THEN
    SELECT * INTO v_closure FROM public.cash_closures WHERE id = v_entry.cash_closure_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Related cash closure not found'; END IF;
    UPDATE public.cash_closures
    SET additional_cash_income = additional_cash_income + v_cash_delta,
        additional_transfer_income = additional_transfer_income + v_transfer_delta,
        total_other_sales = total_other_sales + CASE WHEN status = 'cerrada' THEN v_transfer_delta ELSE 0 END,
        expected_cash = expected_cash + CASE WHEN status = 'cerrada' THEN v_cash_delta ELSE 0 END,
        difference = difference - CASE WHEN status = 'cerrada' THEN v_cash_delta ELSE 0 END
    WHERE id = v_entry.cash_closure_id;
  END IF;
  UPDATE public.cash_closure_income_entries
  SET amount = p_amount, description = btrim(p_description), payment_method = p_payment_method
  WHERE id = p_entry_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_additional_income_entry(p_entry_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_entry public.cash_closure_income_entries%ROWTYPE;
  v_closure public.cash_closures%ROWTYPE;
  v_cash_delta numeric(10, 2);
  v_transfer_delta numeric(10, 2);
BEGIN
  IF public.current_staff_id() IS NULL OR COALESCE(public.current_staff_role(), '') NOT IN ('Administrador', 'Operador') THEN
    RAISE EXCEPTION 'Active restaurant staff is required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_entry FROM public.cash_closure_income_entries WHERE id = p_entry_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Additional income entry not found'; END IF;
  IF v_entry.source <> 'manual' THEN RAISE EXCEPTION 'Reservation deposits cannot be deleted here'; END IF;
  v_cash_delta := CASE WHEN v_entry.payment_method = 'efectivo' THEN -v_entry.amount ELSE 0 END;
  v_transfer_delta := CASE WHEN v_entry.payment_method = 'transferencia' THEN -v_entry.amount ELSE 0 END;
  IF v_entry.cash_closure_id IS NOT NULL THEN
    SELECT * INTO v_closure FROM public.cash_closures WHERE id = v_entry.cash_closure_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Related cash closure not found'; END IF;
    UPDATE public.cash_closures
    SET additional_cash_income = additional_cash_income + v_cash_delta,
        additional_transfer_income = additional_transfer_income + v_transfer_delta,
        total_other_sales = total_other_sales + CASE WHEN status = 'cerrada' THEN v_transfer_delta ELSE 0 END,
        expected_cash = expected_cash + CASE WHEN status = 'cerrada' THEN v_cash_delta ELSE 0 END,
        difference = difference - CASE WHEN status = 'cerrada' THEN v_cash_delta ELSE 0 END
    WHERE id = v_entry.cash_closure_id;
  END IF;
  DELETE FROM public.cash_closure_income_entries WHERE id = p_entry_id;
END;
$$;
