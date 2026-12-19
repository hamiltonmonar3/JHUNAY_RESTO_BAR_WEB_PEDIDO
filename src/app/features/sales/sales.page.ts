import { Component, computed, HostListener, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { AuthService, StaffProfile } from '../../core/auth/auth.service';
import { CashClosure, CashClosureIncomeEntry, ExpenseRecord, InvoiceRequestedOrder, OrderInvoice, OrderInvoiceRequest, OrderInvoiceStatus, OrderPaymentGroup, PaymentCorrectionTender, SalePaymentMethod, SalesService, SaleRecord, ServedOrder, SplitPaymentInput, SplitTenderSale } from './sales.service';
import { OrderItemDetail, OrdersService } from '../orders/orders.service';
import { TablePaginationComponent, TablePaginationState } from '../../shared/table-pagination';
import { roundCurrencyForDisplay } from '../../shared/currency';

type SalesTab = 'ventas' | 'facturas' | 'ingresos' | 'egresos' | 'apertura' | 'cierre';
type InvoiceQueueStatus = 'pendiente_pago' | 'por_solicitar' | OrderInvoiceStatus;
type InvoiceQueueFilter = 'todos' | 'por_solicitar' | 'pendiente' | 'en_proceso' | 'autorizada' | 'rechazada_error';
type InvoiceBuyerIdType = '04' | '05' | '06' | '07' | '08';
type IncomePeriod = 'day' | 'week' | 'month';
type ExpenseAmountSort = 'none' | 'ascending' | 'descending';
type ClosureSortKey = 'closed_at' | 'opening_amount' | 'expected_cash' | 'counted_cash' | 'difference' | 'transfer' | 'total' | 'responsible';
type SortDirection = 'ascending' | 'descending';
type ExpenseCategory = 'insumos' | 'personal' | 'otros' | 'servicios' | 'inmueble' | 'apertura_caja';
type ExternalInvoiceConfirmation = { kind: 'new' } | { kind: 'saved'; invoice: OrderInvoice };

interface DraftTender {
  id: number;
  payment_method: SalePaymentMethod;
  amount: number;
}

interface DraftPaymentGroup {
  id: number;
  payer_name: string;
  quantities: Record<number, number>;
  unitIndexes: Record<number, number[]>;
  tenders: DraftTender[];
}

interface CorrectionTenderDraft extends PaymentCorrectionTender {
  id: number;
}

interface SaleDetailHeader {
  id: number;
  orderNumber?: number;
  totalAmount: number;
  date: string;
  paymentMethod: string | null;
  status: 'Pagado' | 'Servido';
  location: string;
  waiter: string;
  invoiceRequested: boolean;
}

interface InvoiceQueueRow {
  key: string;
  orderId: number;
  requestedAt: string;
  status: InvoiceQueueStatus;
  orderStatus: string | null;
  totalAmount: number;
  invoice: OrderInvoice | null;
  requestedOrder: InvoiceRequestedOrder | null;
}

function firstRelation<T>(relation: T | T[] | null): T | null {
  return Array.isArray(relation) ? relation[0] ?? null : relation;
}

function localDateValue(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseMoneyInput(value: string): number | null {
  const normalized = value.trim().replace(',', '.');
  if (!normalized) return null;
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(normalized)) return Number.NaN;
  return Number(normalized);
}

function businessDateValue(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Guayaquil',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values['year']}-${values['month']}-${values['day']}`;
}

function businessTimeValue(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Guayaquil',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values['hour']}:${values['minute']}`;
}

function businessDayRange(date: Date): { start: string; end: string } {
  const start = new Date(`${businessDateValue(date)}T00:00:00-05:00`);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 1);
  return { start: start.toISOString(), end: end.toISOString() };
}

function localDayRange(dateValue: string): { start: string; end: string } {
  const start = new Date(`${dateValue}T00:00:00`);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { start: start.toISOString(), end: end.toISOString() };
}

function incomeDateRange(dateValue: string, period: IncomePeriod): { start: string; end: string } {
  const start = new Date(`${dateValue}T00:00:00`);
  if (Number.isNaN(start.getTime())) throw new Error('Selecciona una fecha válida para consultar ingresos.');
  const end = new Date(start);
  if (period === 'month') {
    start.setDate(1);
    end.setMonth(end.getMonth() + 1, 1);
  } else if (period === 'week') {
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    end.setTime(start.getTime());
    end.setDate(end.getDate() + 7);
  } else {
    end.setDate(end.getDate() + 1);
  }
  return localDateRange(start, end);
}

function localDateRange(start: Date, end: Date): { start: string; end: string } {
  return { start: start.toISOString(), end: end.toISOString() };
}

function normalizeSearchText(value: string): string {
  return value.toLocaleLowerCase('es-EC').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function paymentErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (typeof error !== 'object' || error === null) return 'No se pudo registrar el cobro.';

  const response = error as Record<string, unknown>;
  if (response['code'] === 'PGRST202' || response['code'] === '42883') {
    return 'La función de cobro no está disponible o está desactualizada. Aplica la migración 202611230002_invoice_request_at_payment.sql y vuelve a cargar la página.';
  }

  return ['message', 'details', 'hint']
    .map((key) => response[key])
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .join(' — ') || 'No se pudo registrar el cobro.';
}

function paymentCorrectionErrorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error
    && (error.code === 'PGRST202' || error.code === '42883')) {
    return 'La corrección de cobros no está habilitada en la base de datos. Aplica la migración 202610252100_correct_paid_order_payment.sql.';
  }
  if (error instanceof Error) return error.message;
  return 'No se pudo corregir el cobro.';
}

function cashOpeningErrorMessage(error: unknown): string {
  const message = error instanceof Error
    ? error.message
    : typeof error === 'object' && error !== null && 'message' in error
      && typeof error.message === 'string'
      ? error.message
      : '';
  if (message.includes('Previous cash register must be closed')) {
    return 'Cierra la caja anterior antes de realizar la apertura de hoy.';
  }
  if (message.includes('Cash register has already been opened today')) {
    return 'La apertura de caja de hoy ya fue realizada.';
  }
  return message || 'No se pudo abrir la caja.';
}

function cashRegisterErrorMessage(error: unknown): string {
  if (typeof error !== 'object' || error === null) {
    return error instanceof Error ? error.message : 'No se pudo consultar la caja.';
  }

  const response = error as Record<string, unknown>;
  const code = typeof response['code'] === 'string' ? response['code'] : '';
  const message = [response['message'], response['details'], response['hint']]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .join(' — ');

  if (code === 'PGRST204' || code === '42703' || /column .* does not exist|could not find the .* column/i.test(message)) {
    return 'Falta actualizar la base de datos para el cierre de caja. Aplica la migración 202610251400_additional_cash_closure_income.sql en Supabase y vuelve a cargar la página.';
  }

  return message || 'No se pudo consultar la caja.';
}

@Component({
  imports: [FormsModule, TablePaginationComponent],
  selector: 'app-sales-page',
  styleUrl: './sales.page.scss',
  templateUrl: './sales.page.html',
})
export class SalesPage implements OnDestroy, OnInit {
  private readonly auth = inject(AuthService);
  private readonly salesService = inject(SalesService);
  private readonly ordersService = inject(OrdersService);
  private readonly money = new Intl.NumberFormat('es-EC', { style: 'currency', currency: 'USD' });
  private readonly dateTime = new Intl.DateTimeFormat('es-EC', { dateStyle: 'short', timeStyle: 'short' });
  private readonly businessDateTime = new Intl.DateTimeFormat('es-EC', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'America/Guayaquil',
  });
  private readonly servedDateFormatter = new Intl.DateTimeFormat('es-EC', { dateStyle: 'short' });
  private readonly servedTimeFormatter = new Intl.DateTimeFormat('es-EC', { hour: 'numeric', minute: '2-digit' });

  protected readonly profile = signal<StaffProfile | null>(null);
  protected readonly orderToDelete = signal<ServedOrder | null>(null);
  protected readonly deleteKey = signal('');
  protected readonly deleteError = signal('');
  protected readonly deletingOrderId = signal<number | null>(null);
  protected readonly paidOrders = signal<SaleRecord[]>([]);
  protected readonly splitPaymentTenders = signal<SplitTenderSale[]>([]);
  protected readonly servedOrders = signal<ServedOrder[]>([]);
  protected readonly servedOrdersPagination = new TablePaginationState();
  protected readonly paidOrdersPagination = new TablePaginationState();
  protected readonly expensesPagination = new TablePaginationState();
  protected readonly additionalIncomePagination = new TablePaginationState();
  protected readonly closureHistoryPagination = new TablePaginationState();
  protected readonly dailyOrderNumbers = signal<Map<number, number>>(new Map());
  protected readonly paidDailyOrderNumbers = signal<Map<number, number>>(new Map());
  protected readonly loading = signal(true);
  protected readonly refreshingServedOrders = signal(false);
  protected readonly payingOrderId = signal<number | null>(null);
  protected readonly errorMessage = signal('');
  protected readonly paymentMessage = signal('');
  protected readonly selectedDetail = signal<SaleDetailHeader | null>(null);
  protected readonly detailItems = signal<OrderItemDetail[]>([]);
  protected readonly detailLoading = signal(false);
  protected readonly detailError = signal('');
  protected readonly detailInvoices = signal<OrderInvoice[]>([]);
  protected readonly detailInvoiceLoading = signal(false);
  protected readonly detailInvoiceError = signal('');
  protected readonly invoiceFormOpen = signal(false);
  protected readonly invoiceSaving = signal(false);
  protected readonly invoiceDraftSaving = signal(false);
  protected readonly externalInvoiceConfirmation = signal<ExternalInvoiceConfirmation | null>(null);
  protected readonly invoiceError = signal('');
  protected readonly invoiceSuccess = signal('');
  protected readonly invoices = signal<OrderInvoice[]>([]);
  protected readonly invoiceRequestedOrders = signal<InvoiceRequestedOrder[]>([]);
  protected readonly invoicesLoading = signal(false);
  protected readonly invoicesError = signal('');
  protected readonly invoiceHelpOpen = signal(false);
  protected readonly invoiceQueueFilter = signal<InvoiceQueueFilter>('todos');
  protected readonly invoiceDateFrom = signal('');
  protected readonly invoiceDateTo = signal('');
  protected readonly invoiceQueueDateError = computed(() =>
    this.invoiceDateFrom() && this.invoiceDateTo() && this.invoiceDateFrom() > this.invoiceDateTo()
      ? 'La fecha inicial no puede ser posterior a la fecha final.'
      : '',
  );
  protected readonly invoiceQueueRows = computed<InvoiceQueueRow[]>(() => {
    const ordersById = new Map(this.invoiceRequestedOrders().map((order) => [order.id, order]));
    const invoices = this.invoices();
    const invoicesByOrder = new Map<number, OrderInvoice[]>();
    for (const invoice of invoices) {
      const orderInvoices = invoicesByOrder.get(invoice.order_id) ?? [];
      orderInvoices.push(invoice);
      invoicesByOrder.set(invoice.order_id, orderInvoices);
    }
    const rows: InvoiceQueueRow[] = invoices.map((invoice) => {
      const order = ordersById.get(invoice.order_id) ?? null;
      return {
        key: `invoice-${invoice.id}`,
        orderId: invoice.order_id,
        requestedAt: invoice.requested_at || invoice.created_at,
        status: invoice.status,
        orderStatus: order?.status ?? null,
        totalAmount: order?.total_amount ?? 0,
        invoice,
        requestedOrder: order,
      };
    });

    for (const order of this.invoiceRequestedOrders()) {
      const orderInvoices = invoicesByOrder.get(order.id) ?? [];
      const hasAuthorizedInvoice = orderInvoices.some((invoice) => invoice.status === 'autorizada');
      const hasOutstandingInvoice = orderInvoices.some((invoice) =>
        ['pendiente', 'firmada', 'transmitiendo', 'en_proceso', 'error', 'externa'].includes(invoice.status),
      );
      if (hasAuthorizedInvoice || hasOutstandingInvoice) continue;

      rows.push({
        key: `order-${order.id}`,
        orderId: order.id,
        requestedAt: order.invoice_requested_at || order.created_at,
        status: order.status === 'pagado' ? 'por_solicitar' : 'pendiente_pago',
        orderStatus: order.status,
        totalAmount: order.total_amount,
        invoice: null,
        requestedOrder: order,
      });
    }

    return rows.sort((first, second) =>
      new Date(second.requestedAt).getTime() - new Date(first.requestedAt).getTime(),
    );
  });
  protected readonly dateFilteredInvoiceQueueRows = computed(() => {
    if (this.invoiceQueueDateError()) return [];
    const from = this.invoiceDateFrom();
    const to = this.invoiceDateTo();
    return this.invoiceQueueRows().filter((row) => {
      const rowDate = businessDateValue(new Date(row.requestedAt));
      return (!from || rowDate >= from) && (!to || rowDate <= to);
    });
  });
  protected readonly filteredInvoiceQueueRows = computed(() =>
    this.dateFilteredInvoiceQueueRows().filter((row) =>
      this.matchesInvoiceQueueFilter(row.status, this.invoiceQueueFilter()),
    ),
  );
  protected readonly invoiceRequiresCardKind = computed(() => {
    const order = this.selectedDetail();
    if (order?.paymentMethod === 'tarjeta') return true;
    return this.savedPaymentGroups().some((group) =>
      group.order_payment_tenders.some((tender) => tender.payment_method === 'tarjeta'),
    );
  });
  protected readonly canManageInvoices = computed(() =>
    ['Administrador', 'Operador'].includes(this.profile()?.role ?? ''),
  );
  protected readonly hasPendingInvoice = computed(() =>
    this.detailInvoices().some((invoice) =>
      ['pendiente', 'firmada', 'transmitiendo', 'en_proceso'].includes(invoice.status),
    ),
  );
  protected readonly hasAuthorizedInvoice = computed(() =>
    this.detailInvoices().some((invoice) => invoice.status === 'autorizada'),
  );
  protected readonly hasExternallyIssuedInvoice = computed(() =>
    this.detailInvoices().some((invoice) => invoice.status === 'externa'),
  );
  protected invoiceBuyerIdType: InvoiceBuyerIdType = '05';
  protected invoiceBuyerIdNumber = '';
  protected invoiceBuyerName = '';
  protected invoiceBuyerEmail = '';
  protected invoiceBuyerAddress = '';
  protected invoiceCardPaymentKind: 'credito' | 'debito' | '' = '';
  protected readonly requestInvoiceWithPayment = signal(false);
  protected readonly paymentDetailError = signal('');
  protected readonly paymentMode = signal(false);
  protected readonly splitPaymentMode = signal(false);
  protected readonly splitPaymentNotice = signal('');
  protected readonly paymentGroups = signal<DraftPaymentGroup[]>([]);
  protected readonly openSplitItemPicker = signal<number | null>(null);
  protected readonly savedPaymentGroups = signal<OrderPaymentGroup[]>([]);
  protected readonly paymentSaving = signal(false);
  protected readonly paymentError = signal('');
  protected readonly paymentCorrectionMode = signal(false);
  protected readonly paymentCorrectionSaving = signal(false);
  protected readonly paymentCorrectionError = signal('');
  protected readonly correctionTenders = signal<CorrectionTenderDraft[]>([]);
  protected paymentCorrectionReason = '';
  protected readonly selectedDate = signal(localDateValue(new Date()));
  protected readonly totalSales = computed(() => this.paidOrders().reduce((total, sale) => total + sale.total_amount, 0));
  protected readonly additionalIncomeEntries = signal<CashClosureIncomeEntry[]>([]);
  protected readonly additionalIncomeLoading = signal(false);
  protected readonly additionalIncomeError = signal('');
  protected readonly additionalIncomeActionError = signal('');
  protected readonly additionalIncomeActionSuccess = signal('');
  protected readonly editingAdditionalIncome = signal<CashClosureIncomeEntry | null>(null);
  protected readonly deletingAdditionalIncome = signal<CashClosureIncomeEntry | null>(null);
  protected readonly savingAdditionalIncomeEdit = signal(false);
  protected readonly confirmingAdditionalIncomeDelete = signal(false);
  protected editAdditionalIncomeAmount = 0;
  protected editAdditionalIncomeDescription = '';
  protected editAdditionalIncomePaymentMethod: CashClosureIncomeEntry['payment_method'] = 'efectivo';
  protected readonly additionalIncomeCashTotal = computed(() =>
    this.roundMoney(this.additionalIncomeEntries()
      .filter((entry) => entry.payment_method === 'efectivo')
      .reduce((total, entry) => total + entry.amount, 0)),
  );
  protected readonly additionalIncomeTransferTotal = computed(() =>
    this.roundMoney(this.additionalIncomeEntries()
      .filter((entry) => entry.payment_method === 'transferencia')
      .reduce((total, entry) => total + entry.amount, 0)),
  );
  protected readonly additionalIncomeTotal = computed(() =>
    this.roundMoney(this.additionalIncomeCashTotal() + this.additionalIncomeTransferTotal()),
  );
  protected readonly additionalIncomeDate = signal(localDateValue(new Date()));
  protected readonly additionalIncomePeriod = signal<IncomePeriod>('day');
  protected additionalIncomeDescription = '';
  protected readonly averageSale = computed(() => {
    const sales = this.paidOrders();
    return sales.length ? this.totalSales() / sales.length : 0;
  });
  protected readonly paymentBreakdown = computed(() => {
    const groups = new Map<string, { orderIds: Set<number>; total: number }>();
    for (const sale of this.paidOrders()) {
      if (sale.payment_method === 'mixto') continue;
      const method = sale.payment_method || 'sin método';
      const group = groups.get(method) ?? { orderIds: new Set<number>(), total: 0 };
      group.orderIds.add(sale.id);
      group.total += sale.total_amount;
      groups.set(method, group);
    }
    for (const tender of this.splitPaymentTenders()) {
      const group = groups.get(tender.payment_method) ?? { orderIds: new Set<number>(), total: 0 };
      group.orderIds.add(tender.order_id);
      group.total += tender.amount;
      groups.set(tender.payment_method, group);
    }
    return [...groups.entries()].map(([method, values]) => ({
      method,
      count: values.orderIds.size,
      total: this.roundMoney(values.total),
    }));
  });
  protected readonly canCollect = signal(false);
  protected readonly paymentMethods: SalePaymentMethod[] = ['efectivo', 'transferencia', 'tarjeta'];
  private nextPaymentGroupId = 1;
  private nextTenderId = 1;
  private nextCorrectionTenderId = 1;
  protected readonly isAdmin = computed(() => this.profile()?.role === 'Administrador');

  protected requestDeleteServedOrder(order: ServedOrder): void {
    if (this.profile()?.role !== 'Administrador') return;
    this.orderToDelete.set(order);
    this.deleteKey.set('');
    this.deleteError.set('');
    setTimeout(() => {
      const dialog = document.querySelector<HTMLDialogElement>('.delete-served-dialog');
      if (dialog && !dialog.open) dialog.showModal();
    }, 0);
  }

  protected closeDeleteServedOrder(): void {
    if (this.deletingOrderId() !== null) return;
    document.querySelector<HTMLDialogElement>('.delete-served-dialog')?.close();
    this.orderToDelete.set(null);
    this.deleteKey.set('');
    this.deleteError.set('');
  }

  protected closeDeleteDialogFromBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.closeDeleteServedOrder();
  }

  protected cancelDeleteDialog(event: Event): void {
    event.preventDefault();
    this.closeDeleteServedOrder();
  }

  protected async confirmDeleteServedOrder(): Promise<void> {
    const order = this.orderToDelete();
    if (!order || this.deletingOrderId() !== null) return;
    if (!this.deleteKey()) {
      this.deleteError.set('Ingresa la clave de eliminación.');
      return;
    }

    this.deletingOrderId.set(order.id);
    this.deleteError.set('');
    try {
      await this.ordersService.deleteServedOrder(order.id, this.deleteKey());
      document.querySelector<HTMLDialogElement>('.delete-served-dialog')?.close();
      this.orderToDelete.set(null);
      this.deleteKey.set('');
      await this.refreshServedOrders();
    } catch (error) {
      if (error instanceof Error) {
        this.deleteError.set(error.message);
      } else if (typeof error === 'object' && error !== null) {
        const candidate = error as {
          message?: unknown;
          details?: unknown;
          error_description?: unknown;
          context?: { error?: unknown; statusText?: unknown };
        };
        const contextError = candidate.context?.error;
        const message = [candidate.message, candidate.details, candidate.error_description,
          typeof contextError === 'string' ? contextError : undefined]
          .find((value): value is string => typeof value === 'string' && value.trim().length > 0);
        this.deleteError.set(message ?? 'No se pudo eliminar el pedido.');
      } else {
        this.deleteError.set('No se pudo eliminar el pedido.');
      }
    } finally {
      this.deletingOrderId.set(null);
    }
  }

  protected readonly activeTab = signal<SalesTab>('ventas');

  protected readonly expenses = signal<ExpenseRecord[]>([]);
  protected readonly expenseAmountSort = signal<ExpenseAmountSort>('none');
  protected readonly sortedExpenses = computed(() => {
    const expenses = [...this.expenses()];
    const sort = this.expenseAmountSort();
    if (sort === 'none') return expenses;
    const direction = sort === 'ascending' ? 1 : -1;
    return expenses.sort((a, b) => (a.amount - b.amount) * direction);
  });
  protected readonly expensesLoading = signal(false);
  protected readonly savingExpense = signal(false);
  protected readonly savingExpenseEdit = signal(false);
  protected readonly expenseError = signal('');
  protected readonly editingExpense = signal<ExpenseRecord | null>(null);
  protected readonly deletingExpense = signal<ExpenseRecord | null>(null);
  protected readonly confirmingExpenseDelete = signal(false);
  protected readonly expenseDate = signal(localDateValue(new Date()));
  protected readonly newExpenseTime = signal(businessTimeValue(new Date()));
  protected readonly newExpensePaymentMethod = signal<'efectivo' | 'transferencia'>('efectivo');
  protected expenseAmountValue = 0;
  protected expenseDescription = '';
  protected expenseCategory: ExpenseCategory = 'insumos';
  protected editExpenseAmount = 0;
  protected editExpenseDescription = '';
  protected editExpenseCategory = 'insumos';
  protected editExpenseDate = localDateValue(new Date());
  protected editExpenseTime = businessTimeValue(new Date());
  protected editExpensePaymentMethod: 'efectivo' | 'transferencia' = 'efectivo';
  protected readonly totalExpenses = computed(() => this.expenses().reduce((total, expense) => total + expense.amount, 0));

  protected readonly openClosure = signal<CashClosure | null>(null);
  protected readonly closureHistory = signal<CashClosure[]>([]);
  protected readonly hasClosureManualReviews = computed(() =>
    this.closureHistory().some((closure) => closure.requires_manual_review),
  );
  private readonly closureHistorySearchIndex = computed(() => new Map(this.closureHistory().map((closure) => {
    const searchableValues = [
      closure.closed_at ? this.formatDate(closure.closed_at) : '',
      closure.closed_at ?? '',
      this.formatCurrency(closure.opening_amount),
      this.formatCurrency(closure.expected_cash),
      this.formatCurrency(closure.counted_cash),
      this.formatCurrency(this.closureDifference(closure)),
      this.formatCurrency(closure.total_other_sales),
      this.formatCurrency(this.closureTotalWithTransfer(closure)),
      closure.requires_manual_review ? 'Revisión manual' : '',
      this.closureAuthorName(closure),
    ];
    return [closure.id, normalizeSearchText(searchableValues.join(' '))] as const;
  })));
  protected readonly closureHistorySearch = signal('');
  protected readonly closureHistorySort = signal<{ key: ClosureSortKey; direction: SortDirection } | null>(null);
  protected readonly filteredClosureHistory = computed(() => {
    const query = normalizeSearchText(this.closureHistorySearch().trim());
    const searchIndex = this.closureHistorySearchIndex();
    const closures = this.closureHistory().filter((closure) => {
      if (!query) return true;
      return searchIndex.get(closure.id)?.includes(query) ?? false;
    });
    const sort = this.closureHistorySort();
    if (!sort) return closures;
    return closures.sort((a, b) => {
      const left = this.closureSortValue(a, sort.key);
      const right = this.closureSortValue(b, sort.key);
      const comparison = typeof left === 'number' && typeof right === 'number'
        ? left - right
        : String(left).localeCompare(String(right), 'es-EC', { numeric: true });
      return sort.direction === 'ascending' ? comparison : -comparison;
    });
  });
  protected readonly openingAlreadyDoneToday = computed(() => {
    const today = businessDateValue(new Date());
    return this.closureHistory().some((closure) => businessDateValue(new Date(closure.opened_at)) === today)
      || (!!this.openClosure()
        && businessDateValue(new Date(this.openClosure()!.opened_at)) === today);
  });
  protected readonly hasOpenCashRegisterToday = computed(() => {
    const closure = this.openClosure();
    return !!closure && businessDateValue(new Date(closure.opened_at)) === businessDateValue(new Date());
  });
  protected readonly closurePaidOrders = signal<SaleRecord[]>([]);
  protected readonly closurePreOpeningPaidOrders = signal<SaleRecord[]>([]);
  protected readonly closurePreOpeningSalesTotal = computed(() =>
    this.roundMoney(this.closurePreOpeningPaidOrders().reduce((total, order) => total + order.total_amount, 0)),
  );
  protected readonly closureSplitTenders = signal<SplitTenderSale[]>([]);
  protected readonly closureExpenses = signal<ExpenseRecord[]>([]);
  protected readonly closurePaymentSummary = computed(() => {
    const methods = new Map<string, { label: string; total: number; orderIds: Set<number> }>([
      ['efectivo', { label: 'Efectivo esperado', total: 0, orderIds: new Set() }],
      ['transferencia', { label: 'Transferencia', total: 0, orderIds: new Set() }],
      ['tarjeta', { label: 'Tarjeta', total: 0, orderIds: new Set() }],
    ]);
    const splitOrderIds = new Set(
      this.closurePaidOrders().filter((order) => order.payment_method === 'mixto').map((order) => order.id),
    );
    for (const order of this.closurePaidOrders()) {
      if (order.payment_method !== 'efectivo' && order.payment_method !== 'transferencia'
        && order.payment_method !== 'tarjeta') continue;
      const group = methods.get(order.payment_method)!;
      group.total += order.total_amount;
      group.orderIds.add(order.id);
    }
    for (const tender of this.closureSplitTenders()) {
      if (!splitOrderIds.has(tender.order_id)
        || (tender.payment_method !== 'efectivo' && tender.payment_method !== 'transferencia'
          && tender.payment_method !== 'tarjeta')) continue;
      const group = methods.get(tender.payment_method)!;
      group.total += tender.amount;
      group.orderIds.add(tender.order_id);
    }
    const additionalCashIncome = this.closureAdditionalCashIncome();
    const additionalTransferIncome = this.closureAdditionalTransferIncome();
    const transferExpenses = this.closureTransferExpenseTotal();
    methods.get('efectivo')!.total += additionalCashIncome;
    methods.get('transferencia')!.total += additionalTransferIncome;
    return [...methods.entries()].map(([method, value]) => ({
      method,
      label: value.label,
      total: method === 'efectivo'
        ? this.expectedClosureCash()
        : method === 'transferencia'
          ? this.roundMoney(value.total - transferExpenses)
          : this.roundMoney(value.total),
      count: value.orderIds.size
      + (method === 'efectivo' && additionalCashIncome > 0 ? 1 : 0)
      + (method === 'transferencia' && additionalTransferIncome > 0 ? 1 : 0),
    })).filter((method) => method.count > 0 || method.total !== 0
      || (method.method === 'efectivo' && this.openClosure() !== null));
  });
  protected readonly closurePaymentTotal = computed(() =>
    this.roundMoney(this.closurePaymentSummary().reduce((total, method) => total + method.total, 0)),
  );
  protected readonly closurePaymentCount = computed(() =>
    this.closurePaymentSummary().reduce((count, method) => count + method.count, 0),
  );
  protected readonly closureAdditionalCashIncome = computed(() =>
    this.roundMoney(this.openClosure()?.additional_cash_income ?? 0),
  );
  protected readonly closureAdditionalTransferIncome = computed(() =>
    this.roundMoney(this.openClosure()?.additional_transfer_income ?? 0),
  );
  protected readonly closureCashSales = computed(() =>
    this.roundMoney(
      this.closurePaidOrders()
        .filter((order) => order.payment_method === 'efectivo')
        .reduce((total, order) => total + order.total_amount, 0)
      + this.closureSplitTenders()
        .filter((tender) => tender.payment_method === 'efectivo')
        .reduce((total, tender) => total + tender.amount, 0),
    ),
  );
  protected readonly closureCashExpenseTotal = computed(() =>
    this.closureExpenses()
      .filter((expense) => expense.payment_method === 'efectivo')
      .reduce((total, expense) => total + expense.amount, 0),
  );
  protected readonly closureTransferExpenseTotal = computed(() =>
    this.closureExpenses()
      .filter((expense) => expense.payment_method === 'transferencia')
      .reduce((total, expense) => total + expense.amount, 0),
  );
  protected readonly closureExpenseTotal = computed(() =>
    this.closureExpenses().reduce((total, expense) => total + expense.amount, 0),
  );
  protected readonly expectedClosureCash = computed(() => {
    const openingAmount = this.openClosure()?.opening_amount ?? 0;
    return this.roundMoney(
      openingAmount + this.closureCashSales() + this.closureAdditionalCashIncome()
        - this.closureCashExpenseTotal(),
    );
  });
  protected readonly cashDifference = computed(() => this.countedCashValue() === null
    ? null
    : this.roundMoney(this.countedCashValue()! - this.expectedClosureCash()));
  protected readonly openingDifference = computed(() => this.openingCountedCashValue() === null
    ? null
    : this.roundMoney(this.openingCountedCashValue()! - this.openingAmountValue()));
  protected readonly closureLoading = signal(false);
  protected readonly closureBusy = signal(false);
  protected readonly closureError = signal('');
  protected readonly closureSuccess = signal('');
  protected readonly showCloseConfirm = signal(false);
  protected readonly openingAmountValue = signal(0);
  protected readonly openingCountedCashInput = signal('');
  protected readonly openingCountedCashValue = computed(() => parseMoneyInput(this.openingCountedCashInput()));
  protected readonly countedCashInput = signal('');
  protected readonly countedCashValue = computed(() => parseMoneyInput(this.countedCashInput()));
  protected readonly additionalCashIncomeInput = signal('');
  protected readonly additionalCashIncomeValue = computed(() => parseMoneyInput(this.additionalCashIncomeInput()) ?? 0);
  protected readonly additionalTransferIncomeInput = signal('');
  protected readonly additionalTransferIncomeValue = computed(() => parseMoneyInput(this.additionalTransferIncomeInput()) ?? 0);
  protected closingNotes = '';
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private paymentMessageTimer: ReturnType<typeof setTimeout> | null = null;
  private servedOrdersRefreshInProgress = false;

  ngOnInit(): void {
    void this.loadSales();
    void this.loadInvoices();
    void this.loadCashRegister().then(() => this.loadAdditionalIncome());
    this.refreshTimer = setInterval(() => {
      if (document.visibilityState === 'visible') void this.refreshServedOrders();
    }, 20_000);
  }

  ngOnDestroy(): void {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    if (this.paymentMessageTimer) clearTimeout(this.paymentMessageTimer);
  }

  @HostListener('window:focus')
  protected onWindowFocus(): void {
    void this.refreshServedOrders();
  }

  @HostListener('document:visibilitychange')
  protected onVisibilityChange(): void {
    if (document.visibilityState === 'visible') void this.refreshServedOrders();
  }

  @HostListener('document:click', ['$event'])
  protected onDocumentClick(event: MouseEvent): void {
    if (!(event.target instanceof Element) || !event.target.closest('.split-item-picker')) {
      this.openSplitItemPicker.set(null);
    }
  }

  protected onDetailModalClick(event: MouseEvent): void {
    if (!(event.target instanceof Element) || !event.target.closest('.split-item-picker')) {
      this.openSplitItemPicker.set(null);
    }
    event.stopPropagation();
  }

  protected async refreshServedOrders(): Promise<void> {
    if (this.servedOrdersRefreshInProgress) return;
    this.servedOrdersRefreshInProgress = true;
    this.refreshingServedOrders.set(true);
    try {
      const orders = await this.salesService.listServedOrders();
      this.servedOrders.set(orders);
      await this.loadDailyOrderNumbers();
    } catch (error) {
      this.errorMessage.set(error instanceof Error ? error.message : 'No se pudieron actualizar los pedidos por cobrar.');
    } finally {
      this.refreshingServedOrders.set(false);
      this.servedOrdersRefreshInProgress = false;
    }
  }

  protected async loadSales(): Promise<void> {
    this.loading.set(true);
    this.errorMessage.set('');
    try {
      const selectedDate = this.selectedDate();
      const today = localDateValue(new Date());
      const { start, end } = localDayRange(selectedDate);
      const dailyOrderNumbersPromise = this.loadDailyOrderNumbers();
      const paidDailyOrderNumbersPromise = selectedDate === today
        ? dailyOrderNumbersPromise.then(() => this.paidDailyOrderNumbers.set(new Map(this.dailyOrderNumbers())))
        : this.loadPaidDailyOrderNumbers(selectedDate);
      const splitPaymentTendersPromise = this.salesService.listSplitPaymentTenders(start, end).catch((error: unknown) => {
        this.errorMessage.set(
          `Se cargaron los pedidos, pero no el detalle de pagos divididos. Verifica que esté aplicada la migración de pagos divididos en Supabase. ${error instanceof Error ? error.message : ''}`.trim(),
        );
        return [];
      });
      void this.loadExpenses();
      const [profile, paidOrders, servedOrders, splitPaymentTenders] = await Promise.all([
        this.auth.getActiveStaffProfile(),
        this.salesService.listPaidOrders(start, end),
        this.salesService.listServedOrders(),
        splitPaymentTendersPromise,
        dailyOrderNumbersPromise,
        paidDailyOrderNumbersPromise,
      ]);
      this.profile.set(profile);
      this.canCollect.set(profile?.role === 'Administrador' || profile?.role === 'Operador');
      this.paidOrders.set(paidOrders);
      this.servedOrders.set(servedOrders);
      this.splitPaymentTenders.set(splitPaymentTenders);
    } catch (error) {
      this.errorMessage.set(error instanceof Error ? error.message : 'No se pudieron cargar las ventas.');
    } finally {
      this.loading.set(false);
    }
  }

  protected async loadAdditionalIncome(): Promise<void> {
    this.additionalIncomeLoading.set(true);
    this.additionalIncomeError.set('');
    this.additionalIncomePagination.page.set(1);
    try {
      const { start, end } = incomeDateRange(this.additionalIncomeDate(), this.additionalIncomePeriod());
      const periods: CashClosureIncomeEntry['expense_period'][] = ['day', 'week', 'month'];
      const currentClosureId = this.additionalIncomePeriod() === 'day'
        && this.isAdditionalIncomeToday()
        ? this.openClosure()?.id
        : undefined;
      this.additionalIncomeEntries.set(await this.salesService.listAdditionalIncome(
        start,
        end,
        periods,
        currentClosureId,
      ));
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : typeof error === 'object' && error !== null && 'message' in error
          && typeof error.message === 'string'
          ? error.message
          : '';
      this.additionalIncomeError.set(message || 'No se pudieron cargar los ingresos adicionales.');
    } finally {
      this.additionalIncomeLoading.set(false);
    }
  }

  protected openAdditionalIncomeTab(): void {
    this.activeTab.set('ingresos');
    void this.loadAdditionalIncome();
  }

  protected openInvoicesTab(): void {
    this.activeTab.set('facturas');
    if (!this.invoicesLoading()) void this.loadInvoices();
  }

  protected async loadInvoices(): Promise<void> {
    this.invoicesLoading.set(true);
    this.invoicesError.set('');
    try {
      const [invoices, requestedOrders] = await Promise.all([
        this.salesService.listInvoices(),
        this.salesService.listInvoiceRequestedOrders(),
      ]);
      this.invoices.set(invoices);
      this.invoiceRequestedOrders.set(requestedOrders);
    } catch (error) {
      this.invoicesError.set(error instanceof Error ? error.message : 'No se pudieron cargar las facturas.');
    } finally {
      this.invoicesLoading.set(false);
    }
  }

  protected invoiceQueueCount(filter: InvoiceQueueFilter): number {
    return this.dateFilteredInvoiceQueueRows()
      .filter((row) => this.matchesInvoiceQueueFilter(row.status, filter))
      .length;
  }

  protected invoiceQueueStatusLabel(status: InvoiceQueueStatus): string {
    if (status === 'pendiente_pago') return 'Pendiente de pago';
    if (status === 'por_solicitar') return 'Completar datos';
    return this.invoiceStatusLabel(status);
  }

  protected invoiceOrderWaiter(order: InvoiceRequestedOrder | null): string {
    return (order ? firstRelation(order.users)?.full_name : null) || 'Sin asignar';
  }

  protected onInvoiceDateFromChange(value: string): void {
    this.invoiceDateFrom.set(value);
  }

  protected onInvoiceDateToChange(value: string): void {
    this.invoiceDateTo.set(value);
  }

  protected clearInvoiceDateFilters(): void {
    this.invoiceDateFrom.set('');
    this.invoiceDateTo.set('');
  }

  protected async openInvoiceQueueOrder(row: InvoiceQueueRow): Promise<void> {
    const order = row.requestedOrder;
    if (!order) return;

    if (order.status === 'pagado') {
      await this.showSaleDetails({
        id: order.id,
        total_amount: order.total_amount,
        payment_method: order.payment_method,
        paid_at: order.paid_at || row.requestedAt,
        created_at: order.created_at,
        invoice_requested: true,
        customer_name: null,
        restaurant_tables: null,
        users: null,
      });
    } else if (order.status === 'servido') {
      await this.showServedDetails({
        id: order.id,
        total_amount: order.total_amount,
        created_at: order.created_at,
        table_id: null,
        invoice_requested: true,
        restaurant_tables: null,
        users: null,
      });
    }
  }

  protected async openInvoiceRequestDetails(row: InvoiceQueueRow): Promise<void> {
    const invoice = row.invoice;
    if (!invoice || !row.requestedOrder) return;
    await this.openInvoiceQueueOrder(row);
  }

  protected openInvoiceRequestEdit(invoice: OrderInvoice): void {
    if (!this.isInvoiceRequestEditable(invoice)) return;
    const buyerIdType = invoice.buyer_id_type;
    if (buyerIdType !== '04' && buyerIdType !== '05' && buyerIdType !== '06'
      && buyerIdType !== '07' && buyerIdType !== '08') {
      this.invoicesError.set('No se reconoce el tipo de identificación de esta solicitud.');
      return;
    }

    if (this.selectedDetail()?.id !== invoice.order_id) return;

    this.invoiceBuyerIdType = buyerIdType;
    this.invoiceBuyerIdNumber = invoice.buyer_id_number;
    this.invoiceBuyerName = invoice.buyer_name;
    this.invoiceBuyerEmail = invoice.buyer_email;
    this.invoiceBuyerAddress = invoice.buyer_address;
    this.invoiceCardPaymentKind = invoice.card_payment_kind ?? '';
    this.invoiceError.set('');
    this.invoiceSuccess.set('');
    this.invoiceFormOpen.set(true);
  }

  private matchesInvoiceQueueFilter(
    status: InvoiceQueueStatus,
    filter: InvoiceQueueFilter,
  ): boolean {
    if (filter === 'todos') return true;
    if (filter === 'en_proceso') {
      return ['firmada', 'transmitiendo', 'en_proceso'].includes(status);
    }
    if (filter === 'rechazada_error') return status === 'rechazada' || status === 'error';
    if (filter === 'autorizada') return status === 'autorizada' || status === 'externa';
    return status === filter;
  }

  protected invoiceStatusLabel(status: OrderInvoiceStatus): string {
    const labels: Record<OrderInvoiceStatus, string> = {
      pendiente: 'Pendiente',
      firmada: 'Firmada',
      transmitiendo: 'Enviando al SRI',
      en_proceso: 'En proceso SRI',
      autorizada: 'Autorizada',
      rechazada: 'Rechazada',
      error: 'Error',
      externa: 'Facturada en otro sistema',
    };
    return labels[status];
  }

  protected invoiceNumber(invoice: OrderInvoice): string {
    if (!invoice.sequence_number) return 'Sin secuencial';
    const establishment = invoice.establishment ?? '---';
    const point = invoice.emission_point ?? '---';
    return `${establishment}-${point}-${String(invoice.sequence_number).padStart(9, '0')}`;
  }

  protected invoiceEnvironmentLabel(invoice: OrderInvoice): string {
    if (invoice.environment === '1') return 'Pruebas SRI · sin validez tributaria';
    if (invoice.environment === '2') return 'Producción SRI';
    return 'Se asignará al emitir';
  }

  protected invoiceBuyerTypeLabel(type: string): string {
    const labels: Record<string, string> = {
      '04': 'RUC',
      '05': 'Cédula',
      '06': 'Pasaporte',
      '07': 'Consumidor final',
      '08': 'Identificación del exterior',
    };
    return labels[type] ?? type;
  }

  protected onInvoiceBuyerIdTypeChange(value: InvoiceBuyerIdType): void {
    this.invoiceBuyerIdType = value;
    this.invoiceBuyerIdNumber = value === '07' ? '9999999999999' : '';
    this.invoiceBuyerName = value === '07' ? 'CONSUMIDOR FINAL' : '';
  }

  protected startInvoiceRequest(): void {
    const order = this.selectedDetail();
    if (!order || order.status !== 'Pagado' || !this.canManageInvoices() || this.hasPendingInvoice()) return;
    this.invoiceBuyerIdType = '05';
    this.invoiceBuyerIdNumber = '';
    this.invoiceBuyerName = '';
    this.invoiceBuyerEmail = '';
    this.invoiceBuyerAddress = '';
    this.invoiceCardPaymentKind = '';
    this.invoiceError.set('');
    this.invoiceSuccess.set('');
    this.invoiceFormOpen.set(true);
  }

  protected async submitInvoiceRequest(): Promise<void> {
    await this.processInvoiceRequest('emit');
  }

  protected async saveInvoiceRequestForLater(form: NgForm): Promise<void> {
    if (form.invalid) {
      form.control.markAllAsTouched();
      this.invoiceError.set('Completa los campos obligatorios con datos válidos antes de guardar.');
      return;
    }
    await this.processInvoiceRequest('save');
  }

  protected async saveInvoiceRequestAsExternal(form: NgForm): Promise<void> {
    if (form.invalid) {
      form.control.markAllAsTouched();
      this.invoiceError.set('Completa los campos obligatorios con datos válidos antes de guardar.');
      return;
    }
    this.externalInvoiceConfirmation.set({ kind: 'new' });
  }

  protected markInvoiceExternallyIssued(invoice: OrderInvoice): void {
    this.externalInvoiceConfirmation.set({ kind: 'saved', invoice });
  }

  protected async confirmExternalInvoiceAction(): Promise<void> {
    const confirmation = this.externalInvoiceConfirmation();
    if (!confirmation || this.invoiceSaving()) return;

    this.externalInvoiceConfirmation.set(null);
    if (confirmation.kind === 'new') {
      await this.processInvoiceRequest('external');
      return;
    }

    await this.applyExternalInvoiceStatus(confirmation.invoice);
  }

  protected cancelExternalInvoiceConfirmation(): void {
    if (!this.invoiceSaving()) this.externalInvoiceConfirmation.set(null);
  }

  private async processInvoiceRequest(mode: 'emit' | 'save' | 'external'): Promise<void> {
    const order = this.selectedDetail();
    if (!order || order.status !== 'Pagado' || this.invoiceSaving()) return;
    if (!this.validateInvoiceRequest(order)) return;

    const request = this.createInvoiceRequest(order);
    this.invoiceSaving.set(true);
    this.invoiceDraftSaving.set(mode !== 'emit');
    this.invoiceError.set('');
    this.invoiceSuccess.set('');
    try {
      if (mode === 'save' || mode === 'external') {
        const invoiceId = await this.salesService.saveInvoiceRequest(request);
        if (mode === 'external') {
          await this.salesService.markInvoiceExternallyIssued(invoiceId);
        }
        this.invoiceFormOpen.set(false);
        this.invoiceSuccess.set(mode === 'external'
          ? 'Solicitud guardada y marcada como facturada en otro sistema. No se enviará al SRI.'
          : 'Datos guardados. Puedes emitir la factura más tarde desde la pestaña Facturas.');
      } else {
        const result = await this.salesService.emitInvoice(request);
        this.invoiceFormOpen.set(false);
        if (result.error) this.invoiceError.set(result.error);
        else this.invoiceSuccess.set(this.invoiceResultMessage(result.status));
      }
      await this.refreshOrderInvoices(order.id);
      await this.loadInvoices();
    } catch (error) {
      this.invoiceError.set(error instanceof Error
        ? error.message
        : mode === 'external'
          ? 'No se pudo guardar o marcar la solicitud como facturada en otro sistema.'
          : mode === 'save'
          ? 'No se pudo guardar la solicitud de factura.'
          : 'No se pudo emitir la factura.');
      await this.refreshOrderInvoices(order.id);
      await this.loadInvoices();
    } finally {
      this.invoiceSaving.set(false);
      this.invoiceDraftSaving.set(false);
    }
  }

  private validateInvoiceRequest(order: SaleDetailHeader): boolean {
    if (order.paymentMethod === 'mixto' && this.paymentDetailError()) {
      this.invoiceError.set('No se puede verificar el desglose de pagos mixtos. Recarga el detalle e inténtalo otra vez.');
      return false;
    }
    if (this.invoiceRequiresCardKind() && !this.invoiceCardPaymentKind) {
      this.invoiceError.set('Selecciona si el pago con tarjeta fue de crédito o débito.');
      return false;
    }
    return true;
  }

  private createInvoiceRequest(order: SaleDetailHeader): OrderInvoiceRequest {
    return {
      orderId: order.id,
      buyerIdType: this.invoiceBuyerIdType,
      buyerIdNumber: this.invoiceBuyerIdNumber.trim(),
      buyerName: this.invoiceBuyerName.trim(),
      buyerEmail: this.invoiceBuyerEmail.trim(),
      buyerAddress: this.invoiceBuyerAddress.trim(),
      cardPaymentKind: this.invoiceRequiresCardKind() ? this.invoiceCardPaymentKind || null : null,
    };
  }

  protected async retryInvoice(invoice: OrderInvoice): Promise<void> {
    this.invoiceSaving.set(true);
    this.invoicesError.set('');
    this.invoiceError.set('');
    this.invoiceSuccess.set('');
    try {
      const result = await this.salesService.retryInvoice(invoice.id);
      await this.loadInvoices();
      if (this.selectedDetail()?.id === invoice.order_id) {
        await this.refreshOrderInvoices(invoice.order_id);
        if (result.error) this.invoiceError.set(result.error);
        else this.invoiceSuccess.set(this.invoiceResultMessage(result.status));
      } else if (result.error) {
        this.invoicesError.set(result.error);
      } else {
        this.invoiceSuccess.set(this.invoiceResultMessage(result.status));
      }
    } catch (error) {
      await this.loadInvoices();
      const message = error instanceof Error ? error.message : 'No se pudo consultar la factura.';
      if (this.selectedDetail()?.id === invoice.order_id) {
        await this.refreshOrderInvoices(invoice.order_id);
        this.invoiceError.set(message);
      } else {
        this.invoicesError.set(message);
      }
    } finally {
      this.invoiceSaving.set(false);
    }
  }

  private async applyExternalInvoiceStatus(invoice: OrderInvoice): Promise<void> {
    this.invoiceSaving.set(true);
    this.invoiceError.set('');
    this.invoiceSuccess.set('');
    try {
      await this.salesService.markInvoiceExternallyIssued(invoice.id);
      await Promise.all([
        this.loadInvoices(),
        this.refreshOrderInvoices(invoice.order_id),
      ]);
      this.invoiceSuccess.set('Solicitud marcada como facturada en otro sistema. Se conservó su registro.');
    } catch (error) {
      this.invoiceError.set(error instanceof Error
        ? error.message
        : 'No se pudo marcar la solicitud como facturada en otro sistema.');
    } finally {
      this.invoiceSaving.set(false);
    }
  }

  protected async openInvoiceDocument(path: string | null): Promise<void> {
    if (!path) return;
    try {
      const url = await this.salesService.invoiceDocumentUrl(path);
      const fileResponse = await fetch(url);
      if (!fileResponse.ok) throw new Error('No se pudo descargar el documento de la factura.');
      const objectUrl = URL.createObjectURL(await fileResponse.blob());
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = path.split('/').at(-1) || 'factura';
      link.click();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (error) {
      this.invoiceError.set(error instanceof Error ? error.message : 'No se pudo abrir el documento.');
    }
  }

  protected isInvoiceRetryable(invoice: OrderInvoice): boolean {
    return ['pendiente', 'firmada', 'transmitiendo', 'en_proceso', 'error'].includes(invoice.status)
      || (invoice.status === 'autorizada' && !invoice.ride_pdf_path);
  }

  protected isInvoiceRequestEditable(invoice: OrderInvoice): boolean {
    return ['pendiente', 'error'].includes(invoice.status) && !invoice.access_key;
  }

  protected invoiceRetryLabel(invoice: OrderInvoice): string {
    if (invoice.status === 'autorizada') return 'Generar RIDE';
    if (invoice.status === 'en_proceso' || invoice.status === 'transmitiendo') return 'Consultar estado';
    if (invoice.status === 'pendiente') return 'Emitir factura';
    return 'Reintentar emisión';
  }

  private invoiceResultMessage(status: OrderInvoiceStatus): string {
    if (status === 'autorizada') return 'Factura autorizada por el SRI.';
    if (status === 'rechazada') return 'El SRI rechazó la factura. Revisa el motivo y corrige los datos antes de crear una nueva.';
    if (status === 'en_proceso' || status === 'firmada' || status === 'transmitiendo') return 'Comprobante enviado; el SRI aún no confirma la autorización. Puedes consultar su estado desde Facturas.';
    if (status === 'error') return 'No se pudo completar la emisión. Revisa el mensaje y vuelve a intentar.';
    return 'Solicitud de factura registrada.';
  }

  private async refreshOrderInvoices(orderId: number): Promise<void> {
    this.detailInvoiceLoading.set(true);
    this.detailInvoiceError.set('');
    try {
      this.detailInvoices.set(await this.salesService.listOrderInvoices(orderId));
    } catch (error) {
      this.detailInvoiceError.set(error instanceof Error ? error.message : 'No se pudieron cargar las facturas del pedido.');
    } finally {
      this.detailInvoiceLoading.set(false);
    }
  }

  protected selectAdditionalIncomePeriod(period: IncomePeriod): void {
    const date = new Date();
    this.additionalIncomeDate.set(localDateValue(date));
    this.additionalIncomePeriod.set(period);
    void this.loadAdditionalIncome();
  }

  protected onAdditionalIncomeDateChange(date: string): void {
    this.additionalIncomeDate.set(date);
    this.additionalIncomePeriod.set('day');
    void this.loadAdditionalIncome();
  }

  protected additionalIncomePeriodLabel(): string {
    switch (this.additionalIncomePeriod()) {
      case 'week': return 'Esta semana';
      case 'month': return 'Este mes';
      default: return this.additionalIncomeDate() === localDateValue(new Date())
        ? 'Hoy'
        : this.formatDate(`${this.additionalIncomeDate()}T12:00:00`);
    }
  }

  protected isAdditionalIncomeToday(): boolean {
    return this.additionalIncomeDate() === localDateValue(new Date());
  }

  protected isAdditionalIncomeFutureDate(): boolean {
    return this.additionalIncomeDate() > localDateValue(new Date());
  }

  protected canRecordAdditionalIncome(): boolean {
    return this.hasOpenCashRegisterToday();
  }

  protected additionalIncomeRecordPeriod(): CashClosureIncomeEntry['expense_period'] {
    return this.additionalIncomePeriod() === 'month'
      ? 'month'
      : this.additionalIncomePeriod() === 'week'
        ? 'week'
        : 'day';
  }

  protected additionalIncomeTypeLabel(period: CashClosureIncomeEntry['expense_period']): string {
    return period === 'month' ? 'Mensual' : period === 'week' ? 'Semanal' : 'Diario';
  }

  protected openEditAdditionalIncome(entry: CashClosureIncomeEntry): void {
    if (entry.source !== 'manual') return;
    this.editAdditionalIncomeAmount = entry.amount;
    this.editAdditionalIncomeDescription = entry.description;
    this.editAdditionalIncomePaymentMethod = entry.payment_method;
    this.additionalIncomeActionError.set('');
    this.editingAdditionalIncome.set(entry);
  }

  protected closeEditAdditionalIncome(): void {
    if (this.savingAdditionalIncomeEdit()) return;
    this.editingAdditionalIncome.set(null);
  }

  protected async saveAdditionalIncomeEdit(): Promise<void> {
    const entry = this.editingAdditionalIncome();
    const description = this.editAdditionalIncomeDescription.trim();
    if (!entry || !description || !Number.isFinite(this.editAdditionalIncomeAmount)
      || this.editAdditionalIncomeAmount <= 0) {
      this.additionalIncomeActionError.set('Ingresa un monto válido y una descripción para el ingreso.');
      return;
    }

    this.savingAdditionalIncomeEdit.set(true);
    this.additionalIncomeActionError.set('');
    try {
      await this.salesService.updateAdditionalIncome(
        entry.id,
        this.editAdditionalIncomeAmount,
        description,
        this.editAdditionalIncomePaymentMethod,
      );
      this.editingAdditionalIncome.set(null);
      await Promise.all([this.loadAdditionalIncome(), this.loadCashRegister()]);
      this.additionalIncomeActionSuccess.set('Ingreso adicional actualizado.');
    } catch (error) {
      this.additionalIncomeActionError.set(error instanceof Error
        ? error.message
        : 'No se pudo actualizar el ingreso adicional.');
    } finally {
      this.savingAdditionalIncomeEdit.set(false);
    }
  }

  protected requestDeleteAdditionalIncome(entry: CashClosureIncomeEntry): void {
    if (entry.source !== 'manual') return;
    this.additionalIncomeActionError.set('');
    this.deletingAdditionalIncome.set(entry);
  }

  protected cancelDeleteAdditionalIncome(): void {
    if (this.confirmingAdditionalIncomeDelete()) return;
    this.deletingAdditionalIncome.set(null);
  }

  protected async confirmDeleteAdditionalIncome(): Promise<void> {
    const entry = this.deletingAdditionalIncome();
    if (!entry || this.confirmingAdditionalIncomeDelete()) return;
    this.confirmingAdditionalIncomeDelete.set(true);
    this.additionalIncomeActionError.set('');
    try {
      await this.salesService.deleteAdditionalIncome(entry.id);
      this.deletingAdditionalIncome.set(null);
      await Promise.all([this.loadAdditionalIncome(), this.loadCashRegister()]);
      this.additionalIncomeActionSuccess.set('Ingreso adicional eliminado.');
    } catch (error) {
      this.additionalIncomeActionError.set(error instanceof Error
        ? error.message
        : 'No se pudo eliminar el ingreso adicional.');
    } finally {
      this.confirmingAdditionalIncomeDelete.set(false);
    }
  }

  protected additionalIncomeSourceLabel(source: CashClosureIncomeEntry['source']): string {
    return source === 'reserva'
      ? 'Abono de reserva'
      : source === 'cobro_persona'
        ? 'Cobro de saldo'
        : 'Ingreso manual';
  }

  protected async openPayment(order: ServedOrder): Promise<void> {
    if (this.payingOrderId() !== null) return;
    if (!this.hasOpenCashRegisterToday()) {
      this.errorMessage.set(this.cashRegisterRequiredMessage());
      return;
    }
    this.payingOrderId.set(order.id);
    try {
      await this.showServedDetails(order);
    } finally {
      this.payingOrderId.set(null);
    }
  }

  protected startWholePayment(): void {
    this.startPaymentDraft(false);
  }

  protected startSplitPayment(): void {
    this.startPaymentDraft(true);
  }

  private startPaymentDraft(split: boolean): void {
    if (!this.hasOpenCashRegisterToday()) {
      this.paymentError.set(this.cashRegisterRequiredMessage());
      return;
    }
    if (this.paymentDetailError()) {
      this.paymentError.set('No se puede iniciar el cobro sin consultar los pagos ya registrados.');
      return;
    }
    if (this.detailError() || this.detailItems().length === 0) {
      this.paymentError.set(this.detailError() || 'Este pedido no tiene productos para cobrar.');
      return;
    }

    this.clearPaymentMessageTimer();
    this.paymentMessage.set('');
    this.paymentError.set('');
    this.splitPaymentNotice.set('');
    this.paymentMode.set(true);
    this.splitPaymentMode.set(split);
    this.nextPaymentGroupId = 1;
    this.nextTenderId = 1;
    const quantities = Object.fromEntries(this.detailItems().map((item) => [
      item.id,
      split ? 0 : Math.max(item.quantity - this.savedItemQuantity(item.id), 0),
    ]));
    const total = this.orderItemsTotal(this.detailItems().map((item) => ({
      item,
      quantity: quantities[item.id] ?? 0,
    })));
    this.paymentGroups.set([{
      id: this.nextPaymentGroupId++,
      payer_name: '',
      quantities,
      unitIndexes: {},
      tenders: [{ id: this.nextTenderId++, payment_method: 'efectivo', amount: split ? 0 : total }],
    }]);
  }

  protected addPaymentGroup(): void {
    const quantities = Object.fromEntries(this.detailItems().map((item) => [item.id, 0]));
    this.paymentGroups.update((groups) => [...groups, {
      id: this.nextPaymentGroupId++,
      payer_name: '',
      quantities,
      unitIndexes: {},
      tenders: [{ id: this.nextTenderId++, payment_method: 'efectivo', amount: 0 }],
    }]);
  }

  protected removePaymentGroup(groupId: number): void {
    this.paymentGroups.update((groups) => groups.filter((group) => group.id !== groupId));
  }

  protected async paySplitGroup(groupId: number): Promise<void> {
    if (!this.hasOpenCashRegisterToday()) {
      this.paymentError.set(this.cashRegisterRequiredMessage());
      return;
    }
    const order = this.selectedDetail();
    const group = this.paymentGroups().find((candidate) => candidate.id === groupId);
    const validation = group ? this.splitGroupValidation(group) : 'No se encontró la división que se va a cobrar.';
    if (!order || !group || validation) {
      this.paymentError.set(validation || 'No se encontró el pedido que se va a cobrar.');
      return;
    }

    this.paymentSaving.set(true);
    this.paymentError.set('');
    this.splitPaymentNotice.set('');
    try {
      const completed = await this.salesService.recordSplitPayment(
        order.id,
        [this.splitPaymentInput(group)],
        this.requestInvoiceWithPayment(),
      );
      if (completed) {
        this.showPaymentMessage(`Pedido #${order.id} cobrado correctamente.`);
        this.closeDetails();
        await Promise.all([
          this.loadSales(),
          this.loadCashRegister(),
          this.refreshServedOrders(),
          this.loadInvoices(),
        ]);
        return;
      }

      await this.loadInvoices();
      this.paymentGroups.update((groups) => groups.filter((candidate) => candidate.id !== groupId));
      this.splitPaymentNotice.set(`Pago de ${group.payer_name.trim() || 'esta persona'} registrado. Continúa con la siguiente división.`);
      try {
        this.savedPaymentGroups.set(await this.salesService.listPaymentGroups(order.id));
      } catch (error) {
        this.closeDetails();
        this.showPaymentMessage(`Pago parcial guardado, pero no se pudo actualizar el detalle: ${paymentErrorMessage(error)}`);
        await this.refreshServedOrders();
      }
    } catch (error) {
      this.paymentError.set(paymentErrorMessage(error));
    } finally {
      this.paymentSaving.set(false);
    }
  }

  protected setSplitQuantity(groupId: number, itemId: number, value: number | string): void {
    const item = this.detailItems().find((candidate) => candidate.id === itemId);
    const group = this.paymentGroups().find((candidate) => candidate.id === groupId);
    if (!item || !group) return;

    const currentIndexes = group.unitIndexes[itemId] ?? [];
    const otherIndexes = this.paymentGroups()
      .filter((candidate) => candidate.id !== groupId)
      .flatMap((candidate) => candidate.unitIndexes[itemId] ?? []);
    const paidCount = this.savedItemQuantity(itemId);
    const availableIndexes = Array.from({ length: item.quantity }, (_, index) => index)
      .filter((index) => index >= paidCount && !otherIndexes.includes(index));
    const remainingForOthers = currentIndexes.length
      + availableIndexes.filter((index) => !currentIndexes.includes(index)).length;
    const quantity = Math.min(Math.max(Math.trunc(Number(value) || 0), 0), remainingForOthers);
    const nextIndexes = quantity < currentIndexes.length
      ? currentIndexes.slice(0, quantity)
      : [...currentIndexes, ...availableIndexes.filter((index) => !currentIndexes.includes(index))
        .slice(0, quantity - currentIndexes.length)];
    this.paymentGroups.update((groups) => groups.map((candidate) => {
      if (candidate.id !== groupId) return candidate;
      const updated = {
        ...candidate,
        quantities: { ...candidate.quantities, [itemId]: nextIndexes.length },
        unitIndexes: { ...candidate.unitIndexes, [itemId]: nextIndexes },
      };
      return this.syncSingleTender(updated);
    }));
  }

  protected changeSplitQuantity(groupId: number, itemId: number, change: -1 | 1): void {
    const group = this.paymentGroups().find((candidate) => candidate.id === groupId);
    if (!group) return;
    this.setSplitQuantity(groupId, itemId, (group.quantities[itemId] ?? 0) + change);
  }

  protected splitUnitIndexes(quantity: number): number[] {
    return Array.from({ length: Math.max(0, Math.floor(quantity)) }, (_, index) => index);
  }

  protected splitUnitSelected(group: DraftPaymentGroup, itemId: number, unitIndex: number): boolean {
    return group.unitIndexes[itemId]?.includes(unitIndex) ?? false;
  }

  protected splitUnitUnavailable(group: DraftPaymentGroup, item: OrderItemDetail, unitIndex: number): boolean {
    if (unitIndex < this.savedItemQuantity(item.id)) return true;
    return this.paymentGroups()
      .some((candidate) => candidate.id !== group.id
        && (candidate.unitIndexes[item.id]?.includes(unitIndex) ?? false));
  }

  protected hasSplitUnitsAvailable(group: DraftPaymentGroup): boolean {
    return this.detailItems().some((item) =>
      this.splitUnitIndexes(item.quantity).some((unitIndex) =>
        this.splitUnitSelected(group, item.id, unitIndex)
        || !this.splitUnitUnavailable(group, item, unitIndex),
      ),
    );
  }

  protected splitUnitStatus(group: DraftPaymentGroup, item: OrderItemDetail, unitIndex: number): string {
    if (this.splitUnitSelected(group, item.id, unitIndex)) return 'Asignada a esta persona';
    if (unitIndex < this.savedItemQuantity(item.id)) return 'Ya pagada';
    if (this.splitUnitUnavailable(group, item, unitIndex)) return 'Asignada a otra persona';
    return 'Disponible';
  }

  protected toggleSplitUnit(
    groupId: number,
    itemId: number,
    unitIndex: number,
    event: Event,
  ): void {
    const checkbox = event.target;
    const item = this.detailItems().find((candidate) => candidate.id === itemId);
    const group = this.paymentGroups().find((candidate) => candidate.id === groupId);
    if (!(checkbox instanceof HTMLInputElement) || !item || !group) return;

    const selected = group.unitIndexes[itemId] ?? [];
    if (checkbox.checked && this.splitUnitUnavailable(group, item, unitIndex)) {
      checkbox.checked = false;
      return;
    }
    const nextIndexes = checkbox.checked
      ? [...selected, unitIndex].sort((first, second) => first - second)
      : selected.filter((index) => index !== unitIndex);

    this.paymentGroups.update((groups) => groups.map((candidate) => {
      if (candidate.id !== groupId) return candidate;
      const updated = {
        ...candidate,
        quantities: { ...candidate.quantities, [itemId]: nextIndexes.length },
        unitIndexes: { ...candidate.unitIndexes, [itemId]: nextIndexes },
      };
      return this.syncSingleTender(updated);
    }));
  }

  protected toggleSplitItemPicker(groupId: number): void {
    this.openSplitItemPicker.update((openGroupId) => openGroupId === groupId ? null : groupId);
  }

  protected splitGroupSelectedItemCount(group: DraftPaymentGroup): number {
    return Object.values(group.quantities).reduce((total, quantity) => total + quantity, 0);
  }

  protected addPaymentTender(groupId: number): void {
    this.paymentGroups.update((groups) => groups.map((group) => {
      if (group.id !== groupId || group.tenders.length >= 2) return group;
      const available = (['efectivo', 'transferencia'] as const)
        .find((method) => !group.tenders.some((tender) => tender.payment_method === method));
      return available
        ? { ...group, tenders: [...group.tenders, { id: this.nextTenderId++, payment_method: available, amount: this.paymentGroupRemaining(group) }] }
        : group;
    }));
  }

  protected removePaymentTender(groupId: number, tenderId: number): void {
    this.paymentGroups.update((groups) => groups.map((group) => {
      if (group.id !== groupId || group.tenders.length <= 1) return group;
      const updated = { ...group, tenders: group.tenders.filter((tender) => tender.id !== tenderId) };
      return this.syncSingleTender(updated);
    }));
  }

  protected updateTenderMethod(groupId: number, tenderId: number, method: SalePaymentMethod): void {
    this.paymentGroups.update((groups) => groups.map((group) => {
      if (group.id !== groupId) return group;
      const duplicate = group.tenders.some((tender) => tender.id !== tenderId && tender.payment_method === method);
      if (duplicate) return group;
      return {
        ...group,
        tenders: group.tenders.map((tender) =>
          tender.id === tenderId ? { ...tender, payment_method: method } : tender,
        ),
      };
    }));
  }

  protected updateTenderAmount(groupId: number, tenderId: number, amount: number | string): void {
    const parsedAmount = Number(amount);
    this.paymentGroups.update((groups) => groups.map((group) => {
      if (group.id !== groupId) return group;
      const updatedTenders = group.tenders.map((tender) => tender.id === tenderId
        ? { ...tender, amount: Number.isFinite(parsedAmount) && parsedAmount >= 0 ? this.roundMoney(parsedAmount) : 0 }
        : tender);
      const balanceTender = updatedTenders.at(-1);
      if (balanceTender && balanceTender.id !== tenderId) {
        const otherPayments = updatedTenders
          .filter((tender) => tender.id !== balanceTender.id)
          .reduce((total, tender) => total + tender.amount, 0);
        balanceTender.amount = this.roundMoney(Math.max(this.paymentGroupTotal(group) - otherPayments, 0));
      }
      return { ...group, tenders: updatedTenders };
    }));
  }

  protected paymentGroupTotal(group: DraftPaymentGroup): number {
    return this.orderItemsTotal(this.detailItems().map((item) => ({
      item,
      quantity: group.quantities[item.id] ?? 0,
    })));
  }

  protected paymentGroupTenderTotal(group: DraftPaymentGroup): number {
    const groupTotal = this.paymentGroupTotal(group);
    const nonCashTotal = group.tenders
      .filter((tender) => tender.payment_method !== 'efectivo')
      .reduce((total, tender) => total + tender.amount, 0);
    const cashReceived = group.tenders
      .filter((tender) => tender.payment_method === 'efectivo')
      .reduce((total, tender) => total + tender.amount, 0);
    return this.roundMoney(nonCashTotal + Math.min(cashReceived, Math.max(groupTotal - nonCashTotal, 0)));
  }

  protected paymentGroupRemaining(group: DraftPaymentGroup): number {
    return this.roundMoney(Math.max(this.paymentGroupTotal(group) - this.paymentGroupTenderTotal(group), 0));
  }

  protected paymentChange(group: DraftPaymentGroup): number {
    const groupTotal = this.paymentGroupTotal(group);
    const nonCashTotal = group.tenders
      .filter((tender) => tender.payment_method !== 'efectivo')
      .reduce((total, tender) => total + tender.amount, 0);
    const cashReceived = group.tenders
      .filter((tender) => tender.payment_method === 'efectivo')
      .reduce((total, tender) => total + tender.amount, 0);
    return this.roundMoney(Math.max(cashReceived - Math.max(groupTotal - nonCashTotal, 0), 0));
  }

  protected splitItemRemaining(item: OrderItemDetail): number {
    const paid = this.savedItemQuantity(item.id);
    const draft = this.paymentGroups().reduce((total, group) => total + (group.quantities[item.id] ?? 0), 0);
    const assigned = paid + draft;
    return item.quantity - assigned;
  }

  private savedItemQuantity(itemId: number): number {
    return this.savedPaymentGroups().reduce((total, group) => total
      + group.order_payment_group_items
        .filter((paidItem) => paidItem.order_item_id === itemId)
        .reduce((itemTotal, paidItem) => itemTotal + paidItem.quantity, 0), 0);
  }

  protected splitGroupValidation(group: DraftPaymentGroup): string {
    const groupTotal = this.paymentGroupTotal(group);
    if (groupTotal <= 0) return 'Asigna productos a este grupo.';
    if (group.tenders.length === 0 || group.tenders.some((tender) => tender.amount <= 0)) {
      return 'Cada forma de pago debe tener un monto mayor a cero.';
    }
    const nonCashTotal = group.tenders
      .filter((tender) => tender.payment_method !== 'efectivo')
      .reduce((total, tender) => total + tender.amount, 0);
    if (this.toCents(nonCashTotal) > this.toCents(groupTotal)) {
      return 'Los pagos que no son en efectivo superan el total de la cuenta.';
    }
    if (this.toCents(this.paymentGroupTenderTotal(group)) !== this.toCents(groupTotal)) {
      return `Falta cubrir ${this.formatCurrency(groupTotal - this.paymentGroupTenderTotal(group))}.`;
    }
    return '';
  }

  protected splitPaymentValidation(): string {
    if (this.paymentGroups().length === 0) return 'Agrega al menos un grupo de pago.';
    const unassigned = this.detailItems().find((item) => this.splitItemRemaining(item) !== 0);
    if (unassigned) {
      const remaining = this.splitItemRemaining(unassigned);
      return remaining > 0
        ? `Asigna las ${remaining} unidad(es) restantes de ${this.productName(unassigned)}.`
        : `La cantidad de ${this.productName(unassigned)} excede lo pedido.`;
    }
    return this.paymentGroups().map((group) => this.splitGroupValidation(group)).find(Boolean) ?? '';
  }

  protected async submitSplitPayment(): Promise<void> {
    if (!this.hasOpenCashRegisterToday()) {
      this.paymentError.set(this.cashRegisterRequiredMessage());
      return;
    }
    const order = this.selectedDetail();
    const validation = this.splitPaymentValidation();
    if (!order || validation) {
      this.paymentError.set(validation || 'No se encontró el pedido que se va a cobrar.');
      return;
    }

    this.paymentSaving.set(true);
    this.paymentError.set('');
    try {
      await this.salesService.recordSplitPayment(
        order.id,
        this.paymentGroups().map((group) => this.splitPaymentInput(group)),
        this.requestInvoiceWithPayment(),
      );
      this.showPaymentMessage(`Pedido #${order.id} cobrado correctamente.`);
      this.closeDetails();
      await Promise.all([
        this.loadSales(),
        this.loadCashRegister(),
        this.refreshServedOrders(),
        this.loadInvoices(),
      ]);
    } catch (error) {
      this.paymentError.set(paymentErrorMessage(error));
    } finally {
      this.paymentSaving.set(false);
    }
  }

  protected async loadExpenses(): Promise<void> {
    this.expensesLoading.set(true);
    this.expenseError.set('');
    try {
      const { start, end } = this.expenseDateRange();
      this.expenses.set(await this.salesService.listExpenses(start, end, ['day']));
    } catch (error) {
      this.expenseError.set(error instanceof Error ? error.message : 'No se pudieron cargar los egresos.');
    } finally {
      this.expensesLoading.set(false);
    }
  }

  protected onExpenseDateChange(date: string): void {
    this.expenseDate.set(date);
    void this.loadExpenses();
  }

  protected expensePeriodLabel(): string {
    return this.expenseDate() === localDateValue(new Date())
      ? 'Hoy'
      : this.formatDate(`${this.expenseDate()}T12:00:00`);
  }

  private expenseDateRange(): { start: string; end: string } {
    const selectedDate = new Date(`${this.expenseDate()}T00:00:00`);
    if (Number.isNaN(selectedDate.getTime())) {
      throw new Error('Selecciona una fecha válida para consultar los egresos.');
    }

    const start = new Date(selectedDate);
    const end = new Date(selectedDate);
    end.setDate(end.getDate() + 1);

    return localDateRange(start, end);
  }

  protected expenseAuthorName(expense: ExpenseRecord): string {
    const relation = Array.isArray(expense.users) ? expense.users[0] : expense.users;
    return relation?.full_name ?? '—';
  }

  protected expenseCategoryName(category: string): string {
    return category === 'apertura_caja'
      ? 'Apertura de Caja'
      : category === 'pago_persona'
        ? 'Pago a persona'
        : category;
  }

  protected expenseTypeLabel(period: ExpenseRecord['expense_period']): string {
    return period === 'month' ? 'Mensual' : period === 'week' ? 'Semanal' : 'Diario';
  }

  protected toggleExpenseAmountSort(): void {
    this.expenseAmountSort.update((sort) => sort === 'ascending' ? 'descending' : 'ascending');
    this.expensesPagination.page.set(1);
  }

  protected async recordExpense(): Promise<void> {
    if (!this.hasOpenCashRegisterToday()) {
      this.expenseError.set(this.cashRegisterRequiredMessage());
      return;
    }
    if (!this.expenseDescription.trim() || this.expenseAmountValue <= 0) {
      this.expenseError.set('Ingresa un monto válido y una descripción para el egreso.');
      return;
    }
    if (!this.newExpenseTime()) {
      this.expenseError.set('Selecciona la hora del egreso.');
      return;
    }
    this.savingExpense.set(true);
    this.expenseError.set('');
    try {
      await this.salesService.recordExpense(
        this.expenseAmountValue,
        this.expenseDescription,
        this.expenseCategory,
        `${this.expenseDate()}T${this.newExpenseTime()}`,
        this.newExpensePaymentMethod(),
      );
      this.expenseAmountValue = 0;
      this.expenseDescription = '';
      this.expenseCategory = 'insumos';
      this.newExpensePaymentMethod.set('efectivo');
      await Promise.all([this.loadExpenses(), this.loadCashRegister()]);
    } catch (error) {
      this.expenseError.set(error instanceof Error ? error.message : 'No se pudo registrar el egreso.');
    } finally {
      this.savingExpense.set(false);
    }
  }

  protected async deleteExpense(expense: ExpenseRecord): Promise<void> {
    this.expenseError.set('');
    this.deletingExpense.set(expense);
  }

  protected cancelDeleteExpense(): void {
    if (this.confirmingExpenseDelete()) return;
    this.deletingExpense.set(null);
  }

  protected async confirmDeleteExpense(): Promise<void> {
    const expense = this.deletingExpense();
    if (!expense || this.confirmingExpenseDelete()) return;
    this.confirmingExpenseDelete.set(true);
    this.expenseError.set('');
    try {
      await this.salesService.deleteExpense(expense.id);
      this.deletingExpense.set(null);
      await Promise.all([this.loadExpenses(), this.loadCashRegister()]);
    } catch (error) {
      this.expenseError.set(error instanceof Error ? error.message : 'No se pudo eliminar el egreso.');
    } finally {
      this.confirmingExpenseDelete.set(false);
    }
  }

  protected openEditExpense(expense: ExpenseRecord): void {
    this.editExpenseAmount = expense.amount;
    this.editExpenseDescription = expense.description;
    this.editExpenseCategory = expense.category;
    const expenseDateTime = new Date(expense.created_at);
    this.editExpenseDate = businessDateValue(expenseDateTime);
    this.editExpenseTime = businessTimeValue(expenseDateTime);
    this.editExpensePaymentMethod = expense.payment_method === 'transferencia' ? 'transferencia' : 'efectivo';
    this.expenseError.set('');
    this.editingExpense.set(expense);
  }

  protected closeEditExpense(): void {
    if (this.savingExpenseEdit()) return;
    this.editingExpense.set(null);
  }

  protected async saveExpenseEdit(): Promise<void> {
    const expense = this.editingExpense();
    const description = this.editExpenseDescription.trim();
    if (!expense || !description || !Number.isFinite(this.editExpenseAmount) || this.editExpenseAmount <= 0) {
      this.expenseError.set('Ingresa un monto válido y una descripción para el egreso.');
      return;
    }
    if (!this.editExpenseDate || !this.editExpenseTime) {
      this.expenseError.set('Selecciona la fecha y hora del egreso.');
      return;
    }

    this.savingExpenseEdit.set(true);
    this.expenseError.set('');
    try {
      await this.salesService.updateExpense(
        expense.id,
        this.editExpenseAmount,
        description,
        this.editExpenseCategory,
        `${this.editExpenseDate}T${this.editExpenseTime}`,
        this.editExpensePaymentMethod,
      );
      this.editingExpense.set(null);
      await Promise.all([this.loadExpenses(), this.loadCashRegister()]);
    } catch (error) {
      this.expenseError.set(error instanceof Error ? error.message : 'No se pudo actualizar el egreso.');
    } finally {
      this.savingExpenseEdit.set(false);
    }
  }

  protected async loadCashRegister(): Promise<void> {
    this.closureLoading.set(true);
    this.closureError.set('');
    try {
      const [open, history] = await Promise.all([
        this.salesService.getOpenClosure(),
        this.salesService.listClosureHistory(),
      ]);
      this.openClosure.set(open);
      this.closureHistory.set(history);
      if (!open) {
        this.closurePaidOrders.set([]);
        this.closurePreOpeningPaidOrders.set([]);
        this.closureSplitTenders.set([]);
        this.closureExpenses.set([]);
        this.countedCashInput.set('');
        this.additionalCashIncomeInput.set('');
        this.additionalTransferIncomeInput.set('');
        return;
      }
      this.closurePreOpeningPaidOrders.set([]);
      const now = new Date().toISOString();
      const businessDay = businessDayRange(new Date(open.opened_at));
      const [paidOrders, preOpeningPaidOrders, expenses, splitTenders] = await Promise.all([
        this.salesService.listPaidOrders(open.opened_at, now),
        this.salesService.listPaidOrders(businessDay.start, open.opened_at),
        this.salesService.listExpenses(businessDay.start, businessDay.end, ['day']),
        this.salesService.listSplitPaymentTenders(open.opened_at, now),
      ]);
      this.closurePaidOrders.set(paidOrders);
      this.closurePreOpeningPaidOrders.set(preOpeningPaidOrders);
      this.closureExpenses.set(expenses);
      this.closureSplitTenders.set(splitTenders);
    } catch (error) {
      this.openClosure.set(null);
      this.closurePaidOrders.set([]);
      this.closurePreOpeningPaidOrders.set([]);
      this.closureSplitTenders.set([]);
      this.closureExpenses.set([]);
      this.closureError.set(cashRegisterErrorMessage(error));
    } finally {
      this.closureLoading.set(false);
    }
  }

  protected closureAuthorName(closure: CashClosure): string {
    const relation = Array.isArray(closure.users) ? closure.users[0] : closure.users;
    return relation?.full_name ?? '—';
  }

  protected closureDifference(closure: CashClosure): number {
    return this.roundMoney(closure.counted_cash - closure.expected_cash);
  }

  protected closureTotalWithTransfer(closure: CashClosure): number {
    return this.roundMoney(closure.expected_cash + closure.total_other_sales + closure.total_card_sales);
  }

  protected cashRegisterRequiredMessage(): string {
    return this.openClosure()
      ? 'La caja abierta corresponde a otra fecha. Ciérrala y abre la caja de hoy antes de registrar operaciones.'
      : 'Abre la caja de hoy antes de registrar operaciones.';
  }

  protected updateClosureHistorySearch(value: string): void {
    this.closureHistorySearch.set(value);
    this.closureHistoryPagination.page.set(1);
  }

  protected toggleClosureSort(key: ClosureSortKey): void {
    this.closureHistorySort.update((sort) => ({
      key,
      direction: sort?.key === key && sort.direction === 'ascending' ? 'descending' : 'ascending',
    }));
    this.closureHistoryPagination.page.set(1);
  }

  protected closureSortAria(key: ClosureSortKey): string {
    return this.closureHistorySort()?.key === key ? this.closureHistorySort()!.direction : 'none';
  }

  protected closureSortIndicator(key: ClosureSortKey): string {
    const sort = this.closureHistorySort();
    return sort?.key === key ? sort.direction === 'ascending' ? '↑' : '↓' : '↕';
  }

  private closureSortValue(closure: CashClosure, key: ClosureSortKey): string | number {
    switch (key) {
      case 'closed_at': return closure.closed_at ? new Date(closure.closed_at).getTime() : 0;
      case 'opening_amount': return closure.opening_amount;
      case 'expected_cash': return closure.expected_cash;
      case 'counted_cash': return closure.counted_cash;
      case 'difference': return this.closureDifference(closure);
      case 'transfer': return closure.total_other_sales;
      case 'total': return this.closureTotalWithTransfer(closure);
      case 'responsible': return this.closureAuthorName(closure);
    }
  }

  protected updateOpeningAmount(event: Event): void {
    const amount = (event.target as HTMLInputElement).valueAsNumber;
    this.openingAmountValue.set(Number.isFinite(amount) ? amount : 0);
  }

  protected updateOpeningCountedCash(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.openingCountedCashInput.set(input.value);
  }

  protected updateCountedCash(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.countedCashInput.set(input.value);
  }

  protected updateAdditionalIncome(event: Event, method: 'efectivo' | 'transferencia'): void {
    const input = event.target as HTMLInputElement;
    this.additionalIncomeActionError.set('');
    this.additionalIncomeActionSuccess.set('');
    if (method === 'efectivo') {
      this.additionalCashIncomeInput.set(input.value);
    } else {
      this.additionalTransferIncomeInput.set(input.value);
    }
  }

  protected async openRegister(): Promise<void> {
    if (this.openClosure()) {
      this.closureError.set('La caja anterior sigue abierta. Debes cerrarla antes de continuar.');
      return;
    }
    if (this.openingAlreadyDoneToday()) {
      this.closureError.set('La apertura de caja de hoy ya fue realizada.');
      return;
    }
    if (this.openingAmountValue() < 0) {
      this.closureError.set('El monto de apertura no puede ser negativo.');
      return;
    }
    if (this.openingCountedCashValue() === null || !Number.isFinite(this.openingCountedCashValue())) {
      this.closureError.set('Ingresa el efectivo contado para verificar el fondo de apertura.');
      return;
    }
    if (this.openingDifference() !== 0) {
      this.closureError.set('El efectivo contado debe coincidir con el fondo de apertura.');
      return;
    }
    this.closureBusy.set(true);
    this.closureError.set('');
    try {
      await this.salesService.openClosure(this.openingAmountValue());
      this.openingAmountValue.set(0);
      this.openingCountedCashInput.set('');
      this.countedCashInput.set('');
      await this.loadCashRegister();
    } catch (error) {
      this.closureError.set(cashOpeningErrorMessage(error));
    } finally {
      this.closureBusy.set(false);
    }
  }

  protected async closeRegister(): Promise<void> {
    if (this.countedCashValue() === null || !Number.isFinite(this.countedCashValue())) {
      this.closureError.set('Ingresa el efectivo contado para cerrar la caja.');
      return;
    }
    if (this.countedCashValue()! < 0) {
      this.closureError.set('El monto contado no puede ser negativo.');
      return;
    }
    this.closureError.set('');
    this.closureSuccess.set('');
    this.showCloseConfirm.set(true);
  }

  protected async recordAdditionalIncome(): Promise<void> {
    const cashIncome = this.additionalCashIncomeValue();
    const transferIncome = this.additionalTransferIncomeValue();
    const description = this.additionalIncomeDescription.trim();
    const period = this.additionalIncomeRecordPeriod();
    if (!this.hasOpenCashRegisterToday()) {
      this.additionalIncomeActionError.set(this.cashRegisterRequiredMessage());
      return;
    }
    if (!description) {
      this.additionalIncomeActionError.set('Ingresa una descripción para el ingreso.');
      return;
    }
    if (this.isAdditionalIncomeFutureDate()) {
      this.additionalIncomeActionError.set('No se pueden registrar ingresos con una fecha futura.');
      return;
    }
    if (period === 'day' && this.isAdditionalIncomeToday() && !this.openClosure()) {
      this.additionalIncomeActionError.set('Abre la caja para registrar un ingreso de hoy. Los ingresos de fechas anteriores no modifican el cierre actual.');
      return;
    }
    if (!Number.isFinite(cashIncome) || cashIncome < 0
      || !Number.isFinite(transferIncome) || transferIncome < 0) {
      this.additionalIncomeActionError.set('Los ingresos adicionales deben ser montos válidos y no negativos.');
      return;
    }
    if (cashIncome === 0 && transferIncome === 0) {
      this.additionalIncomeActionError.set('Ingresa un monto en efectivo o transferencia para registrar.');
      return;
    }

    this.closureBusy.set(true);
    this.additionalIncomeActionError.set('');
    this.additionalIncomeActionSuccess.set('');
    try {
      await this.salesService.recordAdditionalIncome(
        cashIncome,
        transferIncome,
        description,
        this.additionalIncomeDate(),
        period,
      );
      if (period === 'day' && this.isAdditionalIncomeToday()) {
        this.openClosure.update((closure) => closure ? {
          ...closure,
          additional_cash_income: this.roundMoney(closure.additional_cash_income + cashIncome),
          additional_transfer_income: this.roundMoney(closure.additional_transfer_income + transferIncome),
        } : closure);
      }
      this.additionalCashIncomeInput.set('');
      this.additionalTransferIncomeInput.set('');
      this.additionalIncomeDescription = '';
      if (period === 'day') await this.loadCashRegister();
      await this.loadAdditionalIncome();
      this.additionalIncomeActionSuccess.set(
        period === 'day' && this.isAdditionalIncomeToday()
          ? 'Ingreso diario registrado y sumado al cierre de caja de hoy.'
          : period === 'day'
            ? 'Ingreso histórico registrado sin modificar el cierre de caja actual.'
            : `Ingreso ${period === 'week' ? 'semanal' : 'mensual'} registrado correctamente.`,
      );
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : typeof error === 'object' && error !== null && 'message' in error
          && typeof error.message === 'string'
          ? error.message
          : '';
      this.additionalIncomeActionError.set(message || 'No se pudieron registrar los ingresos adicionales.');
    } finally {
      this.closureBusy.set(false);
    }
  }

  protected cancelCloseRegister(): void {
    if (this.closureBusy()) return;
    this.showCloseConfirm.set(false);
  }

  protected async confirmCloseRegister(): Promise<void> {
    if (this.countedCashValue() === null || !Number.isFinite(this.countedCashValue())
      || this.countedCashValue()! < 0) {
      this.showCloseConfirm.set(false);
      this.closureError.set('Ingresa un monto válido de efectivo contado antes de cerrar la caja.');
      return;
    }
    this.closureBusy.set(true);
    this.closureError.set('');
    this.closureSuccess.set('');
    try {
      await this.salesService.closeClosure(
        this.countedCashValue()!,
        this.closingNotes.trim() || null,
      );
      this.showCloseConfirm.set(false);
      this.countedCashInput.set('');
      this.closingNotes = '';
      await this.loadCashRegister();
    } catch (error) {
      this.closureError.set(error instanceof Error ? error.message : 'No se pudo cerrar la caja.');
    } finally {
      this.closureBusy.set(false);
    }
  }

  protected async showServedDetails(order: ServedOrder): Promise<void> {
    const table = firstRelation(order.restaurant_tables);
    const user = firstRelation(order.users);
    await this.loadDetails({
      id: order.id,
      orderNumber: this.servedOrderNumber(order),
      totalAmount: order.total_amount,
      date: order.created_at,
      paymentMethod: null,
      status: 'Servido',
      location: table ? `Mesa ${table.table_number}` : 'Para llevar',
      waiter: user?.full_name ?? 'Sin asignar',
      invoiceRequested: order.invoice_requested,
    });
  }

  protected async showSaleDetails(sale: SaleRecord): Promise<void> {
    const table = firstRelation(sale.restaurant_tables);
    const user = firstRelation(sale.users);
    await this.loadDetails({
      id: sale.id,
      orderNumber: this.paidOrderNumber(sale),
      totalAmount: sale.total_amount,
      date: sale.paid_at,
      paymentMethod: sale.payment_method,
      status: 'Pagado',
      location: table ? `Mesa ${table.table_number}` : 'Para llevar',
      waiter: user?.full_name ?? 'Sin asignar',
      invoiceRequested: sale.invoice_requested,
    });
  }

  protected closeDetails(): void {
    if (this.paymentCorrectionSaving() || this.invoiceSaving()) return;
    this.selectedDetail.set(null);
    this.detailItems.set([]);
    this.detailError.set('');
    this.paymentDetailError.set('');
    this.paymentMode.set(false);
    this.splitPaymentMode.set(false);
    this.splitPaymentNotice.set('');
    this.paymentGroups.set([]);
    this.savedPaymentGroups.set([]);
    this.paymentError.set('');
    this.paymentCorrectionMode.set(false);
    this.paymentCorrectionSaving.set(false);
    this.paymentCorrectionError.set('');
    this.correctionTenders.set([]);
    this.paymentCorrectionReason = '';
    this.detailInvoices.set([]);
    this.detailInvoiceError.set('');
    this.invoiceFormOpen.set(false);
    this.requestInvoiceWithPayment.set(false);
    this.invoiceError.set('');
    this.invoiceSuccess.set('');
  }

  protected startPaymentCorrection(): void {
    const order = this.selectedDetail();
    if (!order || order.status !== 'Pagado' || !this.isAdmin()) return;
    if (this.paymentDetailError()) {
      this.paymentCorrectionError.set('No se puede corregir sin cargar el desglose de pagos. Revisa la conexión e inténtalo de nuevo.');
      this.paymentCorrectionMode.set(true);
      return;
    }
    if (order.paymentMethod === 'mixto' && this.savedPaymentGroups().length === 0) {
      this.paymentCorrectionError.set('No se encontró el desglose original de este cobro mixto.');
      this.paymentCorrectionMode.set(true);
      return;
    }

    const existingTenders = this.savedPaymentGroups().flatMap((group) => group.order_payment_tenders);
    const byMethod = new Map<SalePaymentMethod, number>();
    if (existingTenders.length > 0) {
      for (const tender of existingTenders) {
        byMethod.set(tender.payment_method, this.roundMoney((byMethod.get(tender.payment_method) ?? 0) + tender.amount));
      }
    } else if (order.paymentMethod === 'efectivo' || order.paymentMethod === 'tarjeta' || order.paymentMethod === 'transferencia') {
      byMethod.set(order.paymentMethod, order.totalAmount);
    }

    this.nextCorrectionTenderId = 1;
    this.correctionTenders.set([...byMethod.entries()].map(([payment_method, amount]) => ({
      id: this.nextCorrectionTenderId++,
      payment_method,
      amount,
    })));
    this.paymentCorrectionReason = '';
    this.paymentCorrectionError.set('');
    this.paymentCorrectionMode.set(true);
  }

  protected cancelPaymentCorrection(): void {
    if (this.paymentCorrectionSaving()) return;
    this.paymentCorrectionMode.set(false);
    this.paymentCorrectionError.set('');
    this.correctionTenders.set([]);
    this.paymentCorrectionReason = '';
  }

  protected addCorrectionTender(): void {
    const tenders = this.correctionTenders();
    if (tenders.length >= 3) return;
    const method = (['efectivo', 'transferencia', 'tarjeta'] as const)
      .find((candidate) => !tenders.some((tender) => tender.payment_method === candidate));
    if (!method) return;
    const currentTotal = tenders.reduce((total, tender) => total + tender.amount, 0);
    const amount = this.roundMoney(Math.max((this.selectedDetail()?.totalAmount ?? 0) - currentTotal, 0));
    this.correctionTenders.set([...tenders, { id: this.nextCorrectionTenderId++, payment_method: method, amount }]);
  }

  protected removeCorrectionTender(tenderId: number): void {
    if (this.correctionTenders().length <= 1) return;
    this.correctionTenders.update((tenders) => tenders.filter((tender) => tender.id !== tenderId));
  }

  protected updateCorrectionTenderMethod(tenderId: number, method: SalePaymentMethod): void {
    this.correctionTenders.update((tenders) => {
      if (tenders.some((tender) => tender.id !== tenderId && tender.payment_method === method)) return tenders;
      return tenders.map((tender) => tender.id === tenderId ? { ...tender, payment_method: method } : tender);
    });
  }

  protected updateCorrectionTenderAmount(tenderId: number, value: number | string): void {
    const amount = Number(value);
    this.correctionTenders.update((tenders) => tenders.map((tender) => tender.id === tenderId
      ? { ...tender, amount: Number.isFinite(amount) && amount >= 0 ? this.roundMoney(amount) : 0 }
      : tender));
  }

  protected correctionTenderTotal(): number {
    return this.roundMoney(this.correctionTenders().reduce((total, tender) => total + tender.amount, 0));
  }

  protected paymentCorrectionValidation(): string {
    const order = this.selectedDetail();
    if (!order) return 'No se encontró el pedido que se va a corregir.';
    const tenders = this.correctionTenders();
    if (tenders.length === 0 || tenders.some((tender) => tender.amount <= 0)) {
      return 'Cada método de pago debe tener un monto mayor a cero.';
    }
    if (new Set(tenders.map((tender) => tender.payment_method)).size !== tenders.length) {
      return 'No se puede repetir el mismo método de pago.';
    }
    if (this.toCents(this.correctionTenderTotal()) !== this.toCents(order.totalAmount)) {
      return `Los métodos deben sumar exactamente ${this.formatCurrency(order.totalAmount)}.`;
    }
    if (!this.paymentCorrectionReason.trim()) return 'Ingresa el motivo de la corrección.';
    return '';
  }

  protected async savePaymentCorrection(): Promise<void> {
    const order = this.selectedDetail();
    const validation = this.paymentCorrectionValidation();
    if (!order || validation || this.paymentCorrectionSaving()) {
      this.paymentCorrectionError.set(validation || 'No se encontró el pedido que se va a corregir.');
      return;
    }

    this.paymentCorrectionSaving.set(true);
    this.paymentCorrectionError.set('');
    try {
      await this.salesService.correctPaidOrderPayment(
        order.id,
        this.correctionTenders().map(({ payment_method, amount }) => ({ payment_method, amount })),
        this.paymentCorrectionReason,
      );
      const methods = new Set(this.correctionTenders().map((tender) => tender.payment_method));
      const paymentMethod = methods.size === 1 ? this.correctionTenders()[0].payment_method : 'mixto';
      const updatedOrder = { ...order, paymentMethod };
      this.paymentCorrectionMode.set(false);
      this.paymentCorrectionReason = '';
      this.correctionTenders.set([]);
      await this.loadSales();
      await this.loadDetails(updatedOrder);
    } catch (error) {
      this.paymentCorrectionError.set(paymentCorrectionErrorMessage(error));
    } finally {
      this.paymentCorrectionSaving.set(false);
    }
  }

  protected servedOrderNumber(order: ServedOrder): number {
    return this.dailyOrderNumbers().get(order.id) ?? order.id;
  }

  protected paidOrderNumber(sale: SaleRecord): number {
    return this.paidDailyOrderNumbers().get(sale.id) ?? sale.id;
  }

  private async loadDailyOrderNumbers(): Promise<void> {
    const { start, end } = localDayRange(localDateValue(new Date()));
    try {
      const dailyOrders = await this.salesService.listDailyOrderNumbers(start, end);
      this.dailyOrderNumbers.set(new Map(dailyOrders.map((order, index) => [order.id, index + 1])));
    } catch (error) {
      this.errorMessage.set(
        `Se cargaron los pedidos por cobrar, pero no su numeración diaria. ${error instanceof Error ? error.message : ''}`.trim(),
      );
    }
  }

  private async loadPaidDailyOrderNumbers(dateValue: string): Promise<void> {
    this.paidDailyOrderNumbers.set(new Map());
    const { start, end } = localDayRange(dateValue);
    try {
      const dailyOrders = await this.salesService.listDailyOrderNumbers(start, end);
      this.paidDailyOrderNumbers.set(new Map(dailyOrders.map((order, index) => [order.id, index + 1])));
    } catch (error) {
      this.errorMessage.set(
        `Se cargaron las ventas, pero no su numeración diaria. ${error instanceof Error ? error.message : ''}`.trim(),
      );
    }
  }

  protected productName(item: OrderItemDetail): string {
    const relation = Array.isArray(item.products) ? item.products[0] : item.products;
    return relation?.name ?? `Producto #${item.product_id}`;
  }

  private async loadDetails(header: SaleDetailHeader): Promise<void> {
    this.selectedDetail.set(header);
    this.detailItems.set([]);
    this.detailError.set('');
    this.paymentDetailError.set('');
    this.paymentMode.set(false);
    this.splitPaymentMode.set(false);
    this.splitPaymentNotice.set('');
    this.paymentGroups.set([]);
    this.requestInvoiceWithPayment.set(header.invoiceRequested);
    this.paymentError.set('');
    this.savedPaymentGroups.set([]);
    this.detailInvoices.set([]);
    this.detailInvoiceError.set('');
    this.invoiceFormOpen.set(false);
    this.invoiceError.set('');
    this.invoiceSuccess.set('');
    this.detailLoading.set(true);
    try {
      const items = await this.ordersService.listItems(header.id);
      this.detailItems.set(items);
    } catch (error) {
      this.detailError.set(error instanceof Error ? error.message : 'No se pudo cargar el detalle.');
    } finally {
      this.detailLoading.set(false);
    }

    if (this.detailError()) return;

    try {
      this.savedPaymentGroups.set(await this.salesService.listPaymentGroups(header.id));
    } catch (error) {
      this.paymentDetailError.set(
        error instanceof Error
          ? `No se pudo cargar el detalle de pagos divididos. Verifica que la migración de pagos divididos esté aplicada. ${error.message}`
          : 'No se pudo cargar el detalle de pagos divididos.',
      );
    }

    if (header.status === 'Pagado' && this.canManageInvoices()) {
      await this.refreshOrderInvoices(header.id);
    }
  }

  protected paymentMethodLabel(method: SalePaymentMethod): string {
    const labels: Record<SalePaymentMethod, string> = {
      efectivo: 'Efectivo',
      tarjeta: 'Tarjeta',
      transferencia: 'Transferencia',
    };
    return labels[method];
  }

  protected salePaymentMethodLabel(method: string | null): string {
    if (method === 'mixto') return 'Dividido';
    if (method === 'efectivo' || method === 'tarjeta' || method === 'transferencia') {
      return this.paymentMethodLabel(method);
    }
    return method ?? '—';
  }

  protected paymentMethodIcon(method: string): string {
    switch (method) {
      case 'efectivo': return '💵';
      case 'transferencia': return '🏦';
      case 'tarjeta': return '💳';
      case 'mixto': return '▤';
      default: return '◈';
    }
  }

  protected paymentBreakdownPercentage(total: number): number {
    const salesTotal = this.totalSales();
    return salesTotal > 0 ? Math.min(100, (total / salesTotal) * 100) : 0;
  }

  protected savedGroupItemName(item: OrderPaymentGroup['order_payment_group_items'][number]): string {
    const groupRelation = Array.isArray(item.order_items) ? item.order_items[0] : item.order_items;
    const productRelation = groupRelation
      ? Array.isArray(groupRelation.products) ? groupRelation.products[0] : groupRelation.products
      : null;
    return productRelation?.name ?? 'Producto';
  }

  protected savedPaymentTotal(): number {
    return this.roundMoney(this.savedPaymentGroups().reduce((total, group) => total + group.group_amount, 0));
  }

  protected remainingPaymentTotal(): number {
    return this.roundMoney(Math.max((this.selectedDetail()?.totalAmount ?? 0) - this.savedPaymentTotal(), 0));
  }

  protected paymentProgressPercentage(): number {
    const total = this.selectedDetail()?.totalAmount ?? 0;
    if (total <= 0) return 0;
    return Math.min(100, Math.max(0, (this.savedPaymentTotal() / total) * 100));
  }

  private splitPaymentInput(group: DraftPaymentGroup): SplitPaymentInput {
    return {
      payer_name: group.payer_name.trim() || null,
      items: this.detailItems()
        .map((item) => ({ order_item_id: item.id, quantity: group.quantities[item.id] ?? 0 }))
        .filter((item) => item.quantity > 0),
      tenders: this.paymentTenderAmounts(group),
    };
  }

  private syncSingleTender(group: DraftPaymentGroup): DraftPaymentGroup {
    if (group.tenders.length !== 1) return group;
    return {
      ...group,
      tenders: [{ ...group.tenders[0], amount: this.paymentGroupTotal(group) }],
    };
  }

  private paymentTenderAmounts(group: DraftPaymentGroup): { payment_method: SalePaymentMethod; amount: number }[] {
    const groupTotal = this.paymentGroupTotal(group);
    const nonCashTotal = group.tenders
      .filter((tender) => tender.payment_method !== 'efectivo')
      .reduce((total, tender) => total + tender.amount, 0);
    let cashRemaining = Math.max(groupTotal - nonCashTotal, 0);
    return group.tenders
      .map((tender) => {
        const amount = tender.payment_method === 'efectivo'
          ? Math.min(tender.amount, cashRemaining)
          : tender.amount;
        if (tender.payment_method === 'efectivo') cashRemaining = this.roundMoney(cashRemaining - amount);
        return { payment_method: tender.payment_method, amount: this.roundMoney(amount) };
      })
      .filter((tender) => tender.amount > 0);
  }

  private showPaymentMessage(message: string): void {
    this.clearPaymentMessageTimer();
    this.paymentMessage.set(message);
    this.paymentMessageTimer = setTimeout(() => {
      this.paymentMessage.set('');
      this.paymentMessageTimer = null;
    }, 10_000);
  }

  private clearPaymentMessageTimer(): void {
    if (!this.paymentMessageTimer) return;
    clearTimeout(this.paymentMessageTimer);
    this.paymentMessageTimer = null;
  }

  private orderItemsTotal(lines: { item: OrderItemDetail; quantity: number }[]): number {
    return this.roundMoney(lines.reduce((total, line) => total + line.item.unit_price * line.quantity, 0));
  }

  private roundMoney(value: number): number {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  private toCents(value: number): number {
    return Math.round((value + Number.EPSILON) * 100);
  }

  protected formatCurrency(value: number): string {
    return this.money.format(roundCurrencyForDisplay(value));
  }

  protected formatDate(value: string): string {
    return this.dateTime.format(new Date(value));
  }

  protected formatExpenseDateTime(value: string): string {
    return this.businessDateTime.format(new Date(value));
  }

  protected locationLabel(order: ServedOrder): string {
    const relation = Array.isArray(order.restaurant_tables) ? order.restaurant_tables[0] : order.restaurant_tables;
    return relation ? `Mesa ${relation.table_number}` : 'Para llevar';
  }

  protected servedOrderOwnerName(order: ServedOrder): string {
    const relation = Array.isArray(order.users) ? order.users[0] : order.users;
    return relation?.full_name ?? 'Sin responsable';
  }

  protected servedOrderDate(value: string): string {
    return this.servedDateFormatter.format(new Date(value));
  }

  protected servedOrderTime(value: string): string {
    return this.servedTimeFormatter.format(new Date(value));
  }

}