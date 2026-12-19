import { Injectable, inject } from '@angular/core';
import { SupabaseService } from '../../core/supabase/supabase.service';

export interface SaleRecord {
  id: number;
  total_amount: number;
  payment_method: string | null;
  paid_at: string;
  created_at: string;
  invoice_requested: boolean;
  customer_name: string | null;
  restaurant_tables: { table_number: number } | { table_number: number }[] | null;
  users: { full_name: string } | { full_name: string }[] | null;
}

export interface ServedOrder {
  id: number;
  total_amount: number;
  created_at: string;
  table_id: number | null;
  invoice_requested: boolean;
  restaurant_tables: { table_number: number } | { table_number: number }[] | null;
  users: { full_name: string } | { full_name: string }[] | null;
}

export interface InvoiceRequestedOrder {
  id: number;
  status: string;
  total_amount: number;
  created_at: string;
  paid_at: string | null;
  payment_method: string | null;
  invoice_requested_at: string | null;
  invoice_requested: boolean;
  customer_name: string | null;
  users: { full_name: string } | { full_name: string }[] | null;
}

export interface DailyOrderNumberRecord {
  id: number;
  created_at: string;
}

export interface ExpenseRecord {
  id: number;
  amount: number;
  description: string;
  category: string;
  payment_method: 'efectivo' | 'transferencia';
  expense_period: 'day' | 'week' | 'month';
  created_at: string;
  user_id: number | null;
  users?: { full_name: string } | { full_name: string }[] | null;
}

export interface CashClosure {
  id: number;
  user_id: number | null;
  opening_amount: number;
  total_cash_sales: number;
  total_card_sales: number;
  total_other_sales: number;
  total_expenses: number;
  additional_cash_income: number;
  additional_transfer_income: number;
  expected_cash: number;
  counted_cash: number;
  difference: number;
  requires_manual_review: boolean;
  notes: string | null;
  status: 'abierta' | 'cerrada';
  opened_at: string;
  closed_at: string | null;
  users?: { full_name: string } | { full_name: string }[] | null;
}

export interface CashClosureIncomeEntry {
  id: number;
  cash_closure_id: number | null;
  reservation_id: number | null;
  user_id: number | null;
  source: 'manual' | 'reserva' | 'cobro_persona';
  payment_method: 'efectivo' | 'transferencia';
  expense_period: 'day' | 'week' | 'month';
  amount: number;
  description: string;
  created_at: string;
}

export type SalePaymentMethod = 'efectivo' | 'tarjeta' | 'transferencia';

export interface SplitPaymentInput {
  payer_name: string | null;
  items: { order_item_id: number; quantity: number }[];
  tenders: { payment_method: SalePaymentMethod; amount: number }[];
}

export interface OrderPaymentGroup {
  id: number;
  payer_name: string | null;
  group_amount: number;
  order_payment_group_items: {
    order_item_id: number;
    quantity: number;
    unit_price: number;
    subtotal: number;
    order_items: { products: { name: string } | { name: string }[] | null } | { products: { name: string } | { name: string }[] | null }[] | null;
  }[];
  order_payment_tenders: { payment_method: SalePaymentMethod; amount: number }[];
}

export interface SplitTenderSale {
  order_id: number;
  payment_method: SalePaymentMethod;
  amount: number;
}

export interface PaymentCorrectionTender {
  payment_method: SalePaymentMethod;
  amount: number;
}

export type OrderInvoiceStatus = 'pendiente' | 'firmada' | 'transmitiendo' | 'en_proceso' | 'autorizada' | 'rechazada' | 'error' | 'externa';

export interface OrderInvoice {
  id: number;
  order_id: number;
  status: OrderInvoiceStatus;
  buyer_id_type: string;
  buyer_id_number: string;
  buyer_name: string;
  buyer_email: string;
  buyer_address: string;
  card_payment_kind: 'credito' | 'debito' | null;
  requested_at: string;
  sequence_number: number | null;
  establishment: string | null;
  emission_point: string | null;
  access_key: string | null;
  authorization_number: string | null;
  authorized_at: string | null;
  environment: string | null;
  signed_xml_path: string | null;
  authorized_xml_path: string | null;
  ride_pdf_path: string | null;
  updated_at: string;
  sri_messages: { identificador?: string; mensaje?: string; tipo?: string; informacionAdicional?: string }[];
  error_message: string | null;
  created_at: string;
}

export interface OrderInvoiceRequest {
  orderId: number;
  buyerIdType: string;
  buyerIdNumber: string;
  buyerName: string;
  buyerEmail: string;
  buyerAddress: string;
  cardPaymentKind: 'credito' | 'debito' | null;
}

export interface OrderInvoiceEmissionResult {
  invoiceId: number;
  status: OrderInvoiceStatus;
  error?: string;
  messages?: { identificador?: string; mensaje?: string; tipo?: string; informacionAdicional?: string }[];
}

@Injectable({ providedIn: 'root' })
export class SalesService {
  private readonly supabase = inject(SupabaseService);
  private readonly pageSize = 1000;

  async countPaidToday(): Promise<number> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de consultar ventas.');

    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    const { count, error } = await client
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'pagado')
      .gte('paid_at', start.toISOString())
      .lt('paid_at', end.toISOString());

    if (error) throw error;
    return count ?? 0;
  }

  async listPaidOrders(startIso: string, endIso: string): Promise<SaleRecord[]> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de consultar ventas.');

    const sales: SaleRecord[] = [];
    for (let offset = 0; ; offset += this.pageSize) {
      const { data, error } = await client
        .from('orders')
        .select('id, total_amount, payment_method, paid_at, created_at, invoice_requested, customer_name, restaurant_tables(table_number), users(full_name)')
        .eq('status', 'pagado')
        .gte('paid_at', startIso)
        .lt('paid_at', endIso)
        .order('paid_at', { ascending: false })
        .range(offset, offset + this.pageSize - 1);

      if (error) throw error;
      const page = data as unknown as SaleRecord[];
      sales.push(...(page ?? []).map((sale) => ({ ...sale, total_amount: Number(sale.total_amount) })));
      if (!page || page.length < this.pageSize) break;
    }
    return sales;
  }

  async listSplitPaymentTenders(startIso: string, endIso: string): Promise<SplitTenderSale[]> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de consultar los medios de pago.');

    const { data, error } = await client
      .from('order_payment_tenders')
      .select('payment_method, amount, order_payment_groups!inner(order_id, orders!inner(status, paid_at, payment_method))')
      .eq('order_payment_groups.orders.status', 'pagado')
      .eq('order_payment_groups.orders.payment_method', 'mixto')
      .gte('order_payment_groups.orders.paid_at', startIso)
      .lt('order_payment_groups.orders.paid_at', endIso);
    if (error) throw error;

    const records = data as unknown as {
      payment_method: SalePaymentMethod;
      amount: number | string;
      order_payment_groups: { order_id: number } | { order_id: number }[];
    }[];
    return (records ?? []).map((record) => {
      const group = Array.isArray(record.order_payment_groups)
        ? record.order_payment_groups[0]
        : record.order_payment_groups;
      return {
        order_id: group.order_id,
        payment_method: record.payment_method,
        amount: Number(record.amount),
      };
    });
  }

  async listServedOrders(): Promise<ServedOrder[]> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de consultar pedidos por cobrar.');

    const orders: ServedOrder[] = [];
    for (let offset = 0; ; offset += this.pageSize) {
      const { data, error } = await client
        .from('orders')
        .select('id, total_amount, created_at, table_id, invoice_requested, restaurant_tables(table_number), users(full_name)')
        .eq('status', 'servido')
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(offset, offset + this.pageSize - 1);

      if (error) throw error;
      const page = data as unknown as ServedOrder[];
      orders.push(...(page ?? []).map((order) => ({ ...order, total_amount: Number(order.total_amount) })));
      if (!page || page.length < this.pageSize) break;
    }
    return orders;
  }

  async listDailyOrderNumbers(startIso: string, endIso: string): Promise<DailyOrderNumberRecord[]> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de consultar la numeración diaria.');

    const orders: DailyOrderNumberRecord[] = [];
    for (let offset = 0; ; offset += this.pageSize) {
      const { data, error } = await client
        .from('orders')
        .select('id, created_at')
        .gte('created_at', startIso)
        .lt('created_at', endIso)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(offset, offset + this.pageSize - 1);

      if (error) throw error;
      const page = data as DailyOrderNumberRecord[];
      orders.push(...(page ?? []));
      if (!page || page.length < this.pageSize) break;
    }
    return orders;
  }

  async recordPayment(
    orderId: number,
    method: 'efectivo' | 'tarjeta' | 'transferencia',
    requestInvoice = false,
  ): Promise<void> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de registrar cobros.');

    const { error } = await client.rpc('record_order_payment', {
      p_order_id: orderId,
      p_payment_method: method,
      p_request_invoice: requestInvoice,
    });
    if (error) throw error;
  }

  async recordSplitPayment(
    orderId: number,
    groups: SplitPaymentInput[],
    requestInvoice = false,
  ): Promise<boolean> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de registrar el cobro.');

    const { data, error } = await client.rpc('record_order_split_payment', {
      p_order_id: orderId,
      p_groups: groups,
      p_request_invoice: requestInvoice,
    });
    if (error) throw error;
    return data === true;
  }

  async listInvoiceRequestedOrders(): Promise<InvoiceRequestedOrder[]> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de consultar pedidos con factura solicitada.');

    const orders: InvoiceRequestedOrder[] = [];
    for (let offset = 0; ; offset += this.pageSize) {
      const { data, error } = await client
        .from('orders')
        .select('id, status, total_amount, created_at, paid_at, payment_method, invoice_requested_at, invoice_requested, customer_name, users(full_name)')
        .eq('invoice_requested', true)
        .order('invoice_requested_at', { ascending: false })
        .range(offset, offset + this.pageSize - 1);
      if (error) throw error;
      const page = (data ?? []) as InvoiceRequestedOrder[];
      orders.push(...page.map((order) => ({ ...order, total_amount: Number(order.total_amount) })));
      if (page.length < this.pageSize) break;
    }
    return orders;
  }

  async listPaymentGroups(orderId: number): Promise<OrderPaymentGroup[]> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de consultar el detalle del pago.');

    const { data, error } = await client
      .from('order_payment_groups')
      .select('id, payer_name, group_amount, order_payment_group_items(order_item_id, quantity, unit_price, subtotal, order_items(products(name))), order_payment_tenders(payment_method, amount)')
      .eq('order_id', orderId)
      .order('id');
    if (error) throw error;
    const groups = data as unknown as OrderPaymentGroup[];
    return (groups ?? []).map((group) => ({
      ...group,
      group_amount: Number(group.group_amount),
      order_payment_group_items: group.order_payment_group_items.map((item) => ({
        ...item,
        unit_price: Number(item.unit_price),
        subtotal: Number(item.subtotal),
      })),
      order_payment_tenders: group.order_payment_tenders.map((tender) => ({
        ...tender,
        amount: Number(tender.amount),
      })),
    }));
  }

  async listInvoices(): Promise<OrderInvoice[]> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de consultar facturas.');

    const invoices: OrderInvoice[] = [];
    for (let offset = 0; ; offset += this.pageSize) {
      const { data, error } = await client
        .from('order_invoices')
        .select('id, order_id, status, buyer_id_type, buyer_id_number, buyer_name, buyer_email, buyer_address, card_payment_kind, requested_at, sequence_number, establishment, emission_point, access_key, authorization_number, authorized_at, environment, signed_xml_path, authorized_xml_path, ride_pdf_path, sri_messages, error_message, created_at, updated_at')
        .order('created_at', { ascending: false })
        .range(offset, offset + this.pageSize - 1);
      if (error) throw error;
      const page = (data ?? []) as unknown as OrderInvoice[];
      invoices.push(...page);
      if (page.length < this.pageSize) break;
    }
    return invoices;
  }

  async listOrderInvoices(orderId: number): Promise<OrderInvoice[]> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de consultar las facturas del pedido.');

    const { data, error } = await client
      .from('order_invoices')
      .select('id, order_id, status, buyer_id_type, buyer_id_number, buyer_name, buyer_email, buyer_address, card_payment_kind, requested_at, sequence_number, establishment, emission_point, access_key, authorization_number, authorized_at, environment, signed_xml_path, authorized_xml_path, ride_pdf_path, sri_messages, error_message, created_at, updated_at')
      .eq('order_id', orderId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return (data ?? []) as unknown as OrderInvoice[];
  }

  async emitInvoice(input: OrderInvoiceRequest): Promise<OrderInvoiceEmissionResult> {
    return this.invokeInvoiceFunction({ action: 'emit', ...input });
  }

  async saveInvoiceRequest(input: OrderInvoiceRequest): Promise<number> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de guardar la solicitud de factura.');

    const { data, error } = await client.rpc('request_order_invoice', {
      p_order_id: input.orderId,
      p_buyer_id_type: input.buyerIdType,
      p_buyer_id_number: input.buyerIdNumber,
      p_buyer_name: input.buyerName,
      p_buyer_email: input.buyerEmail,
      p_buyer_address: input.buyerAddress,
      p_card_payment_kind: input.cardPaymentKind,
    });
    if (error) throw error;
    const invoiceId = Number(data);
    if (!Number.isSafeInteger(invoiceId) || invoiceId <= 0) {
      throw new Error('La base de datos no devolvió el identificador de la solicitud.');
    }
    return invoiceId;
  }

  async markInvoiceExternallyIssued(invoiceId: number): Promise<void> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de actualizar la solicitud de factura.');

    const { error } = await client.rpc('mark_order_invoice_external', {
      p_invoice_id: invoiceId,
    });
    if (error?.code === 'PGRST202' || error?.code === '42883') {
      throw new Error('La opción aún no está habilitada en Supabase. Aplica la migración 202612090002_external_invoice_status.sql y vuelve a cargar la página.');
    }
    if (error) throw error;
  }

  async retryInvoice(invoiceId: number): Promise<OrderInvoiceEmissionResult> {
    return this.invokeInvoiceFunction({ action: 'retry', invoiceId });
  }

  async invoiceDocumentUrl(path: string): Promise<string> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de descargar una factura.');

    const { data, error } = await client.storage
      .from('sri-invoices')
      .createSignedUrl(path, 60);
    if (error) throw error;
    return data.signedUrl;
  }

  async correctPaidOrderPayment(orderId: number, tenders: PaymentCorrectionTender[], reason: string): Promise<void> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase para corregir el cobro.');

    const { error } = await client.rpc('correct_paid_order_payment', {
      p_order_id: orderId,
      p_tenders: tenders,
      p_reason: reason.trim(),
    });
    if (error) throw error;
  }

  async listExpenses(
    startIso: string,
    endIso: string,
    periods?: ExpenseRecord['expense_period'][],
  ): Promise<ExpenseRecord[]> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de consultar egresos.');

    let query = client
      .from('expenses')
      .select('id, amount, description, category, payment_method, expense_period, created_at, user_id, users(full_name)')
      .gte('created_at', startIso)
      .lt('created_at', endIso)
      .order('created_at', { ascending: false });
    if (periods) query = query.in('expense_period', periods);

    const { data, error } = await query;
    if (error) throw error;
    const expenses = data as unknown as ExpenseRecord[];
    return (expenses ?? []).map((expense) => ({ ...expense, amount: Number(expense.amount) }));
  }

  async recordExpense(
    amount: number,
    description: string,
    category: string,
    expenseDateTime: string,
    paymentMethod: 'efectivo' | 'transferencia',
  ): Promise<void> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de registrar egresos.');

    const { error } = await client.rpc('record_expense', {
      p_amount: amount,
      p_description: description,
      p_category: category,
      p_expense_at: expenseDateTime,
      p_payment_method: paymentMethod,
    });
    if (error) throw error;
  }

  async deleteExpense(id: number): Promise<void> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de eliminar egresos.');

    const { error } = await client.rpc('delete_expense', { p_expense_id: id });
    if (error) throw error;
  }

  async updateExpense(
    id: number,
    amount: number,
    description: string,
    category: string,
    expenseDateTime: string,
    paymentMethod: 'efectivo' | 'transferencia',
  ): Promise<void> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de actualizar egresos.');

    const { error } = await client.rpc('update_expense_details', {
      p_expense_id: id,
      p_amount: amount,
      p_description: description,
      p_category: category,
      p_expense_at: expenseDateTime,
      p_payment_method: paymentMethod,
    });
    if (error) throw error;
  }

  async getOpenClosure(): Promise<CashClosure | null> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de consultar la caja.');

    const { data, error } = await client
      .from('cash_closures')
      .select('id, user_id, opening_amount, total_cash_sales, total_card_sales, total_other_sales, total_expenses, additional_cash_income, additional_transfer_income, expected_cash, counted_cash, difference, requires_manual_review, notes, status, opened_at, closed_at, users(full_name)')
      .eq('status', 'abierta')
      .maybeSingle();

    if (error) throw error;
    return data ? this.normalizeClosure(data as unknown as CashClosure) : null;
  }

  async listClosureHistory(): Promise<CashClosure[]> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de consultar la caja.');

    const closures: CashClosure[] = [];
    for (let offset = 0; ; offset += this.pageSize) {
      const { data, error } = await client
        .from('cash_closures')
        .select('id, user_id, opening_amount, total_cash_sales, total_card_sales, total_other_sales, total_expenses, additional_cash_income, additional_transfer_income, expected_cash, counted_cash, difference, requires_manual_review, notes, status, opened_at, closed_at, users(full_name)')
        .eq('status', 'cerrada')
        .order('closed_at', { ascending: false })
        .range(offset, offset + this.pageSize - 1);

      if (error) throw error;
      const page = data as unknown as CashClosure[];
      closures.push(...(page ?? []).map((closure) => this.normalizeClosure(closure)));
      if (!page || page.length < this.pageSize) break;
    }
    return closures;
  }

  async openClosure(openingAmount: number): Promise<void> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de abrir la caja.');

    const { error } = await client.rpc('open_cash_closure', { p_opening_amount: openingAmount });
    if (error) throw error;
  }

  async closeClosure(
    countedCash: number,
    notes: string | null,
  ): Promise<void> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de cerrar la caja.');

    const { error } = await client.rpc('close_cash_closure', {
      p_counted_cash: countedCash,
      p_notes: notes,
    });
    if (error) throw error;
  }

  async recordAdditionalIncome(
    additionalCashIncome: number,
    additionalTransferIncome: number,
    description: string,
    incomeDate: string,
    period: CashClosureIncomeEntry['expense_period'],
  ): Promise<void> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de registrar ingresos de caja.');

    const { error } = await client.rpc('record_cash_closure_additional_income', {
      p_additional_cash_income: additionalCashIncome,
      p_additional_transfer_income: additionalTransferIncome,
      p_description: description,
      p_income_date: incomeDate,
      p_expense_period: period,
    });
    if (error) throw error;
  }

  async updateAdditionalIncome(
    id: number,
    amount: number,
    description: string,
    paymentMethod: CashClosureIncomeEntry['payment_method'],
  ): Promise<void> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de editar ingresos adicionales.');

    const { error } = await client.rpc('update_additional_income_entry', {
      p_entry_id: id,
      p_amount: amount,
      p_description: description,
      p_payment_method: paymentMethod,
    });
    if (error) throw error;
  }

  async deleteAdditionalIncome(id: number): Promise<void> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de eliminar ingresos adicionales.');

    const { error } = await client.rpc('delete_additional_income_entry', {
      p_entry_id: id,
    });
    if (error) throw error;
  }

  async listAdditionalIncome(
    startIso: string,
    endIso: string,
    periods: CashClosureIncomeEntry['expense_period'][],
    cashClosureId?: number,
  ): Promise<CashClosureIncomeEntry[]> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de consultar ingresos adicionales.');

    let query = client
      .from('cash_closure_income_entries')
      .select('id, cash_closure_id, reservation_id, user_id, source, payment_method, expense_period, amount, description, created_at')
      .gte('created_at', startIso)
      .lt('created_at', endIso)
      .in('expense_period', periods)
      .order('created_at', { ascending: false });
    const { data, error } = await query;
    if (error) throw error;

    const { data: reservationData, error: reservationError } = await client
      .from('reservation_deposit_incomes')
      .select('id, reservation_id, user_id, payment_method, amount, description, created_at')
      .gte('created_at', startIso)
      .lt('created_at', endIso)
      .order('created_at', { ascending: false });
    if (reservationError) throw reservationError;

    const reservationEntries = (reservationData ?? []).map((entry) => ({
      id: Number(entry.id),
      cash_closure_id: null,
      reservation_id: Number(entry.reservation_id),
      user_id: entry.user_id === null ? null : Number(entry.user_id),
      source: 'reserva' as const,
      payment_method: entry.payment_method as 'efectivo' | 'transferencia',
      expense_period: 'day' as const,
      amount: Number(entry.amount),
      description: String(entry.description),
      created_at: String(entry.created_at),
    }));

    const entries = ((data ?? []) as unknown as CashClosureIncomeEntry[])
      .filter((entry) => cashClosureId === undefined
        || entry.expense_period !== 'day'
        || entry.cash_closure_id === cashClosureId
        || entry.cash_closure_id === null)
      .map((entry) => ({
        ...entry,
        amount: Number(entry.amount),
      }));

    return [...entries, ...reservationEntries]
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  private normalizeClosure(closure: CashClosure): CashClosure {
    return {
      ...closure,
      opening_amount: Number(closure.opening_amount),
      total_cash_sales: Number(closure.total_cash_sales),
      total_card_sales: Number(closure.total_card_sales),
      total_other_sales: Number(closure.total_other_sales),
      total_expenses: Number(closure.total_expenses),
      additional_cash_income: Number(closure.additional_cash_income),
      additional_transfer_income: Number(closure.additional_transfer_income),
      expected_cash: Number(closure.expected_cash),
      counted_cash: Number(closure.counted_cash),
      difference: Number(closure.difference),
    };
  }

  private async invokeInvoiceFunction(
    body: Record<string, unknown>,
  ): Promise<OrderInvoiceEmissionResult> {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase antes de emitir una factura.');

    const { data, error } = await client.functions.invoke('sri-invoice', { body });
    if (error) {
      const context = error.context;
      if (context instanceof Response) {
        let payload: unknown = null;
        try {
          payload = await context.clone().json();
        } catch {
          payload = null;
        }
        if (typeof payload === 'object' && payload !== null
          && 'error' in payload && typeof payload.error === 'string') {
          throw new Error(payload.error);
        }
      }
      throw new Error(error.message || 'No se pudo completar la emisión de la factura.');
    }
    if (typeof data !== 'object' || data === null
      || !('invoiceId' in data) || !('status' in data)) {
      throw new Error('La función de facturación devolvió una respuesta inválida.');
    }
    return data as OrderInvoiceEmissionResult;
  }
}