import { Component, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TablePaginationComponent, TablePaginationState } from '../../shared/table-pagination';
import { ReservationInput, ReservationsService, ReservationStatus, RestaurantReservation } from './reservations.service';
import { RestaurantTable } from '../tables/tables.service';
import { MenuProduct, MenuService } from '../menu/menu.service';

interface ReservationOrderLine {
  productId: number;
  quantity: number;
}

@Component({
  imports: [FormsModule, TablePaginationComponent],
  selector: 'app-reservations-page',
  styleUrl: './reservations.page.scss',
  templateUrl: './reservations.page.html',
})
export class ReservationsPage implements OnInit {
  private readonly reservationsService = inject(ReservationsService);
  private readonly menuService = inject(MenuService);
  private readonly dateFormatter = new Intl.DateTimeFormat('es-EC', { dateStyle: 'medium' });
  private readonly currencyFormatter = new Intl.NumberFormat('es-EC', {
    style: 'currency',
    currency: 'USD',
  });
  protected readonly reservations = signal<RestaurantReservation[]>([]);
  protected readonly tables = signal<RestaurantTable[]>([]);
  protected readonly menuProducts = signal<MenuProduct[]>([]);
  protected readonly pagination = new TablePaginationState();
  protected readonly loading = signal(true);
  protected readonly saving = signal(false);
  protected readonly showForm = signal(false);
  protected readonly errorMessage = signal('');
  protected readonly reservationToDelete = signal<RestaurantReservation | null>(null);
  protected readonly deleting = signal(false);
  protected readonly changingStatusId = signal<number | null>(null);
  protected readonly detailReservation = signal<RestaurantReservation | null>(null);
  protected readonly viewMode = signal<'table' | 'calendar'>('calendar');
  protected readonly calendarMonth = signal(this.startOfMonth(new Date()));
  protected readonly calendarScale = signal<'day' | 'week' | 'month'>('month');
  protected readonly calendarDate = signal(new Date());

  protected reservationId: number | null = null;
  protected tableId: number | null = null;
  protected customerName = '';
  protected phone = '';
  protected reservationDate = '';
  protected reservationTime = '';
  protected peopleCount = 2;
  protected deposit: number | null = null;
  protected depositPaymentMethod: 'efectivo' | 'transferencia' | null = null;
  protected notes = '';
  protected orderLines: ReservationOrderLine[] = [];
  protected productFilter = '';
  protected productPickerOpen = false;

  ngOnInit(): void {
    void this.loadReservations();
  }

  protected async loadReservations(): Promise<void> {
    this.loading.set(true);
    this.errorMessage.set('');
    try {
      const [reservations, tables, menuProducts] = await Promise.all([
        this.reservationsService.listAll(),
        this.reservationsService.listTables(),
        this.menuService.listProducts(),
      ]);
      this.reservations.set(reservations);
      this.tables.set(tables);
      this.menuProducts.set(menuProducts.filter((product) => product.is_available));
    } catch (error) {
      this.errorMessage.set(this.readableError(error));
    } finally {
      this.loading.set(false);
    }
  }

  protected openForm(reservation?: RestaurantReservation): void {
    this.reservationId = reservation?.id ?? null;
    this.tableId = reservation?.table_id ?? (reservation ? -1 : null);
    this.customerName = reservation?.customer_name ?? '';
    this.phone = reservation?.phone ?? '';
    this.reservationDate = reservation?.reservation_date ?? this.today();
    this.reservationTime = reservation?.reservation_time.slice(0, 5) ?? '12:00';
    this.peopleCount = reservation?.people_count ?? 2;
    this.deposit = reservation && Number(reservation.deposit) > 0 ? Number(reservation.deposit) : null;
    this.depositPaymentMethod = reservation?.deposit_payment_method ?? null;
    const reservationNotes = reservation?.notes ?? '';
    const orderIndex = reservationNotes.lastIndexOf('Pedido:\n');
    const oldDishIndex = reservationNotes.lastIndexOf('Plato seleccionado: ');
    if (orderIndex >= 0 && (orderIndex === 0 || reservationNotes[orderIndex - 1] === '\n')) {
      this.notes = reservationNotes.slice(0, orderIndex).trimEnd();
      this.orderLines = this.parseOrderLines(reservationNotes.slice(orderIndex + 'Pedido:\n'.length));
    } else if (oldDishIndex >= 0
      && (oldDishIndex === 0 || reservationNotes[oldDishIndex - 1] === '\n')) {
      const dishDetail = reservationNotes.slice(oldDishIndex + 'Plato seleccionado: '.length).trim();
      const dishMatch = /^(.+) — Cantidad:\s*(\d+)$/.exec(dishDetail);
      const dishName = dishMatch?.[1] ?? dishDetail;
      const productId = this.menuProducts().find((product) => product.name === dishName)?.id;
      this.notes = reservationNotes.slice(0, oldDishIndex === 0 ? 0 : oldDishIndex - 1).trimEnd();
      this.orderLines = productId
        ? [{ productId, quantity: dishMatch ? Math.max(1, Number(dishMatch[2])) : 1 }]
        : [];
    } else {
      this.notes = reservationNotes;
      this.orderLines = [];
    }
    this.productFilter = '';
    this.productPickerOpen = false;
    this.errorMessage.set('');
    this.showForm.set(true);
    queueMicrotask(() => this.resizeNotesFromContent());
  }

  protected selectedProductName(): string {
    return this.orderLines.length === 0
      ? 'Sin platos seleccionados'
      : `${this.orderLines.length} plato${this.orderLines.length === 1 ? '' : 's'} seleccionado${this.orderLines.length === 1 ? '' : 's'}`;
  }

  protected selectProduct(product: MenuProduct): void {
    if (!this.orderLines.some((line) => line.productId === product.id)) {
      this.orderLines = [...this.orderLines, { productId: product.id, quantity: 1 }];
    }
    this.productFilter = '';
    this.productPickerOpen = false;
  }

  protected clearSelectedProduct(): void {
    this.orderLines = [];
    this.productPickerOpen = false;
  }

  protected removeOrderLine(productId: number): void {
    this.orderLines = this.orderLines.filter((line) => line.productId !== productId);
  }

  protected updateOrderLineQuantity(productId: number, quantity: number): void {
    this.orderLines = this.orderLines.map((line) =>
      line.productId === productId ? { ...line, quantity: Math.max(1, Number(quantity) || 1) } : line,
    );
  }

  protected productName(productId: number): string {
    return this.menuProducts().find((product) => product.id === productId)?.name ?? '';
  }

  protected productPrice(productId: number): number {
    return Number(this.menuProducts().find((product) => product.id === productId)?.price ?? 0);
  }

  protected formatProductPrice(productId: number): string {
    return this.currencyFormatter.format(this.productPrice(productId));
  }

  protected orderLineSubtotal(line: ReservationOrderLine): number {
    return this.productPrice(line.productId) * Number(line.quantity);
  }

  protected orderTotal(): number {
    return this.orderLines.reduce((total, line) => total + this.orderLineSubtotal(line), 0);
  }

  protected orderDeposit(): number {
    return Math.max(0, Number(this.deposit ?? 0));
  }

  protected orderBalance(): number {
    return Math.max(0, this.orderTotal() - this.orderDeposit());
  }

  protected formatCurrency(value: number): string {
    return this.currencyFormatter.format(value);
  }

  protected filteredMenuProducts(): MenuProduct[] {
    const filter = this.productFilter.trim().toLocaleLowerCase();
    if (!filter) return this.menuProducts();
    return this.menuProducts().filter((product) =>
      product.name.toLocaleLowerCase().includes(filter),
    );
  }

  protected updateProductFilter(value: string): void {
    this.productFilter = value;
  }

  private parseOrderLines(detail: string): ReservationOrderLine[] {
    const lines: ReservationOrderLine[] = [];
    for (const row of detail.split('\n')) {
      const match = /^-\s*(.+?)\s*—\s*Cantidad:\s*(\d+)/.exec(row.trim());
      if (!match) continue;
      const productId = this.menuProducts().find((product) => product.name === match[1])?.id;
      if (productId) lines.push({ productId, quantity: Math.max(1, Number(match[2])) });
    }
    return lines;
  }

  protected async saveReservation(): Promise<void> {
    const peopleCount = Number(this.peopleCount);
    const deposit = Number(this.deposit ?? 0);
    if (!this.customerName.trim()) {
      this.errorMessage.set('Ingresa el nombre del cliente.');
      return;
    }
    if (this.tableId === null) {
      this.errorMessage.set('Selecciona una mesa o A domicilio.');
      return;
    }
    if (!this.reservationDate || !this.reservationTime) {
      this.errorMessage.set('Completa el día y la hora de la reserva.');
      return;
    }
    if (!Number.isInteger(peopleCount) || peopleCount < 1) {
      this.errorMessage.set('Ingresa un número válido de personas.');
      return;
    }
    if (this.orderLines.some((line) => !Number.isInteger(Number(line.quantity)) || Number(line.quantity) < 1)) {
      this.errorMessage.set('Las cantidades de los platos deben ser números enteros mayores a cero.');
      return;
    }
    if (!Number.isFinite(deposit) || deposit < 0) {
      this.errorMessage.set('Ingresa un abono válido.');
      return;
    }
    if (deposit > 0 && !this.depositPaymentMethod) {
      this.errorMessage.set('Selecciona si el abono se recibió en efectivo o por transferencia.');
      return;
    }
    if (deposit === 0) {
      this.depositPaymentMethod = null;
    }

    this.saving.set(true);
    this.errorMessage.set('');
    try {
      const baseNotes = this.notes.trim();
      const orderDetail = this.orderLines
        .map((line) => `- ${this.productName(line.productId)} — Cantidad: ${Number(line.quantity)} — Precio unitario: ${this.formatCurrency(this.productPrice(line.productId))} — Subtotal: ${this.formatCurrency(this.orderLineSubtotal(line))}`)
        .join('\n');
      const notes = orderDetail
        ? `${baseNotes}${baseNotes ? '\n' : ''}Pedido:\n${orderDetail}\nTotal pedido: ${this.formatCurrency(this.orderTotal())}\nAbono: ${this.formatCurrency(this.orderDeposit())}\nResto: ${this.formatCurrency(this.orderBalance())}`
        : baseNotes;
      const input: ReservationInput = {
        id: this.reservationId,
        table_id: this.tableId === -1 ? null : this.tableId,
        customer_name: this.customerName,
        phone: this.phone,
        reservation_date: this.reservationDate,
        reservation_time: this.reservationTime,
        people_count: peopleCount,
        deposit,
        deposit_payment_method: deposit > 0 ? this.depositPaymentMethod : null,
        notes,
      };
      await this.reservationsService.saveReservation(input);
      this.showForm.set(false);
      await this.loadReservations();
    } catch (error) {
      this.errorMessage.set(this.readableError(error));
    } finally {
      this.saving.set(false);
    }
  }

  protected async changeStatus(reservation: RestaurantReservation, status: ReservationStatus): Promise<void> {
    if (reservation.status === status || this.changingStatusId() !== null) return;

    this.changingStatusId.set(reservation.id);
    this.errorMessage.set('');
    try {
      await this.reservationsService.updateStatus(reservation.id, status);
      await this.loadReservations();
    } catch (error) {
      this.errorMessage.set(this.readableError(error, 'No se pudo actualizar el estado de la reserva.'));
    } finally {
      this.changingStatusId.set(null);
    }
  }

  protected deleteReservation(reservation: RestaurantReservation): void {
    this.errorMessage.set('');
    this.reservationToDelete.set(reservation);
  }

  protected cancelDeleteReservation(): void {
    if (this.deleting()) return;
    this.reservationToDelete.set(null);
  }

  protected async confirmDeleteReservation(): Promise<void> {
    const reservation = this.reservationToDelete();
    if (!reservation || this.deleting()) return;
    this.deleting.set(true);
    this.errorMessage.set('');
    try {
      await this.reservationsService.deleteReservation(reservation.id);
      this.reservationToDelete.set(null);
      await this.loadReservations();
    } catch (error) {
      this.errorMessage.set(this.readableError(error));
    } finally {
      this.deleting.set(false);
    }
  }

  protected closeForm(): void {
    if (!this.saving()) this.showForm.set(false);
  }

  protected openReservationDetail(reservation: RestaurantReservation): void {
    this.detailReservation.set(reservation);
  }

  protected closeReservationDetail(): void {
    this.detailReservation.set(null);
  }

  protected formatDate(value: string): string {
    return this.dateFormatter.format(new Date(`${value}T12:00:00`));
  }

  protected formatTime(value: string): string {
    return value.slice(0, 5);
  }

  protected formatDeposit(value: number): string {
    return Number(value) > 0 ? this.currencyFormatter.format(Number(value)) : '—';
  }

  protected paymentMethodLabel(method: RestaurantReservation['deposit_payment_method']): string {
    return method === 'efectivo' ? 'Efectivo' : method === 'transferencia' ? 'Transferencia' : 'No registrado';
  }

  protected tableNumber(tableId: number | null): number | string {
    if (tableId === -1 || tableId === null) return 'A domicilio';
    return this.tables().find((table) => table.id === tableId)?.table_number ?? '—';
  }

  protected resizeNotes(event: Event): void {
    const textarea = event.target as HTMLTextAreaElement;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.max(38, textarea.scrollHeight)}px`;
  }

  protected resizeNotesFromContent(): void {
    const textarea = document.querySelector<HTMLTextAreaElement>('textarea[name="notes"]');
    if (!textarea) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.max(38, textarea.scrollHeight)}px`;
  }

  protected setViewMode(mode: 'table' | 'calendar'): void {
    this.viewMode.set(mode);
  }

  protected setCalendarScale(scale: 'day' | 'week' | 'month'): void {
    this.calendarScale.set(scale);
  }

  protected changeCalendarPeriod(offset: number): void {
    const scale = this.calendarScale();
    if (scale === 'month') {
      const month = this.calendarMonth();
      const nextMonth = new Date(month.getFullYear(), month.getMonth() + offset, 1);
      this.calendarMonth.set(nextMonth);
      this.calendarDate.set(nextMonth);
      return;
    }

    const amount = scale === 'week' ? offset * 7 : offset;
    const current = this.calendarDate();
    const next = new Date(current.getFullYear(), current.getMonth(), current.getDate() + amount);
    this.calendarDate.set(next);
    this.calendarMonth.set(this.startOfMonth(next));
  }

  protected weekDays(): Date[] {
    const date = this.calendarDate();
    const mondayOffset = (date.getDay() + 6) % 7;
    const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate() - mondayOffset);
    return Array.from({ length: 7 }, (_, index) =>
      new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + index),
    );
  }

  protected calendarPeriodLabel(): string {
    const scale = this.calendarScale();
    if (scale === 'day') {
      return new Intl.DateTimeFormat('es-EC', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
        .format(this.calendarDate())
        .replace(/^./, (letter) => letter.toUpperCase());
    }
    if (scale === 'week') {
      const days = this.weekDays();
      const first = days[0];
      const last = days[6];
      const firstText = new Intl.DateTimeFormat('es-EC', { day: 'numeric', month: 'short' }).format(first);
      const lastText = new Intl.DateTimeFormat('es-EC', { day: 'numeric', month: 'short', year: 'numeric' }).format(last);
      return `${firstText} – ${lastText}`;
    }
    return this.calendarMonthLabel();
  }

  protected reservationCountLabel(reservations: RestaurantReservation[]): string {
    return `${reservations.length} reserva${reservations.length === 1 ? '' : 's'}`;
  }

  protected weekDayLabel(date: Date): string {
    return new Intl.DateTimeFormat('es-EC', { weekday: 'short' })
      .format(date)
      .replace('.', '')
      .replace(/^./, (letter) => letter.toUpperCase());
  }

  protected calendarDays(): (Date | null)[] {
    const month = this.calendarMonth();
    const firstDay = new Date(month.getFullYear(), month.getMonth(), 1);
    const leadingDays = (firstDay.getDay() + 6) % 7;
    const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    const days: (Date | null)[] = [];

    for (let index = 0; index < leadingDays; index += 1) days.push(null);
    for (let day = 1; day <= daysInMonth; day += 1) {
      days.push(new Date(month.getFullYear(), month.getMonth(), day));
    }
    while (days.length < 42) days.push(null);
    return days;
  }

  protected reservationsForDate(date: Date): RestaurantReservation[] {
    const key = this.dateKey(date);
    return this.reservations().filter((reservation) => reservation.reservation_date === key);
  }

  protected changeCalendarMonth(offset: number): void {
    const month = this.calendarMonth();
    this.calendarMonth.set(new Date(month.getFullYear(), month.getMonth() + offset, 1));
  }

  protected calendarMonthLabel(): string {
    return new Intl.DateTimeFormat('es-EC', { month: 'long', year: 'numeric' })
      .format(this.calendarMonth())
      .replace(/^./, (letter) => letter.toUpperCase());
  }

  protected dayNumber(date: Date): number {
    return date.getDate();
  }

  protected isToday(date: Date): boolean {
    return this.dateKey(date) === this.dateKey(new Date());
  }

  private dateKey(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  private startOfMonth(date: Date): Date {
    return new Date(date.getFullYear(), date.getMonth(), 1);
  }

  protected availableTables(): RestaurantTable[] {
    return this.tables().filter((table) =>
      table.status === 'disponible' || table.id === this.tableId,
    );
  }

  private today(): string {
    const now = new Date();
    const localDate = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
    return localDate.toISOString().slice(0, 10);
  }

  private readableError(error: unknown, fallback = 'No se pudo guardar la reserva.'): string {
    const message = error instanceof Error
      ? error.message
      : typeof error === 'object' && error !== null && 'message' in error
        && typeof error.message === 'string'
        ? error.message
        : '';
    if (message.includes('There is no open cash register to record the deposit')) {
      return 'La función instalada de reservas todavía exige caja abierta. Aplica la versión actual de la migración 202612190001_reservation_delivery.sql en Supabase.';
    }
    if (message.includes('A reservation deposit cannot be changed after it is recorded')) {
      return 'El abono ya registrado no se puede modificar desde la edición.';
    }
    if (message.includes('The selected table is not available')
      || message.includes('The selected table already has a reservation')) {
      return 'La mesa seleccionada ya no está disponible. Actualiza la lista y elige otra mesa.';
    }
    return message || fallback;
  }

}
