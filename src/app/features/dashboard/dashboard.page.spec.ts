import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SupabaseService } from '../../core/supabase/supabase.service';
import { DashboardPage } from './dashboard.page';

describe('DashboardPage monthly chart', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardPage],
      providers: [
        provideRouter([]),
        { provide: SupabaseService, useValue: { isConfigured: false } },
      ],
    }).compileComponents();
  });

  it('toggles monthly series independently and rescales the visible values', () => {
    const fixture = TestBed.createComponent(DashboardPage);
    fixture.componentInstance['monthlyComparison'].set([
      { key: '2026-10', label: 'oct 26', sales: 100, expenses: 40, net: 60 },
      { key: '2026-11', label: 'nov 26', sales: 200, expenses: 80, net: 120 },
    ]);
    fixture.detectChanges();

    const panel: HTMLElement = fixture.nativeElement.querySelector('.monthly-comparison-panel');
    const income = panel.querySelector<HTMLButtonElement>('[aria-label="Mostrar u ocultar ingresos"]')!;
    const expenses = panel.querySelector<HTMLButtonElement>('[aria-label="Mostrar u ocultar egresos"]')!;
    const net = panel.querySelector<HTMLButtonElement>('[aria-label="Mostrar u ocultar balance neto"]')!;

    expect(panel.querySelectorAll('.sales-point').length).toBe(2);
    expect(fixture.componentInstance['monthlyChartMaximum']()).toBe(200);
    income.click();
    fixture.detectChanges();
    expect(income.getAttribute('aria-pressed')).toBe('false');
    expect(panel.querySelector('.sales-line')).toBeNull();
    expect(panel.querySelectorAll('.sales-point').length).toBe(0);
    expect(panel.querySelectorAll('.expenses-point').length).toBe(2);
    expect(fixture.componentInstance['monthlyChartMaximum']()).toBe(120);
    expect(fixture.componentInstance['showIncomeSeries']()).toBe(true);

    net.click();
    fixture.detectChanges();
    expect(panel.querySelector('.net-line')).toBeNull();
    expect(panel.querySelectorAll('.net-point').length).toBe(0);
    expect(fixture.componentInstance['monthlyChartMaximum']()).toBe(80);

    expenses.click();
    fixture.detectChanges();
    expect(panel.querySelector('svg')).toBeNull();
    expect(panel.querySelector('.chart-filter-empty')?.textContent).toContain('Marca Ingresos');

    income.click();
    fixture.detectChanges();
    expect(income.getAttribute('aria-pressed')).toBe('true');
    expect(panel.querySelectorAll('.sales-point').length).toBe(2);
    expect(panel.querySelector('.expenses-line')).toBeNull();
    expect(fixture.componentInstance['monthlyChartMaximum']()).toBe(200);
  });
});
