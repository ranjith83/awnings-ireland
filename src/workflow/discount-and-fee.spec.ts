import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';

import { CreateQuoteComponent } from './create-quote.component/create-quote.component';
import { FinalQuoteComponent } from './final-quote.component/final-quote.component';
import { InvoiceComponent } from './invoice.component/invoice.component';

const quote = (supply: string, price: number) => ({
  quoteId: 1, workflowId: 5, customerId: 9, quoteNumber: 'QUOTE-1', draftQuoteId: 7,
  quoteDate: '2026-12-31', followUpDate: '2027-03-01', discountType: 'Fixed', discountValue: 100,
  quoteItems: [{
    description: `Markilux 990 closed cassette awning 4m wide x 3m projection ${supply}`,
    quantity: 1, unitPrice: price, taxRate: supply === 'Supply Only' ? 23 : 13.5, discountPercentage: 0
  }]
});

function create(type: any): any {
  TestBed.configureTestingModule({
    imports: [type],
    providers: [provideZonelessChangeDetection(), provideHttpClient(), provideHttpClientTesting(), provideRouter([])]
  });
  const c: any = TestBed.createComponent(type).componentInstance;
  c.initializeObservables?.();
  spyOn(window, 'scrollTo');
  c.selectedModelId = 1;
  c.selectedProductName = 'Markilux 990';
  c.workflowId = 5;
  c.customerId = 9;
  c.widthsSubject$.next([400]);
  return c;
}
/** The total as the screen shows it: one long-lived subscription, like the async pipe. */
function shownTotal(c: any): () => number {
  let value = NaN;
  c.totalAmount$.subscribe((v: number) => value = v);
  return () => value;
}

for (const { name, type, open } of [
  { name: 'Create Quote', type: CreateQuoteComponent, open: 'editQuote' },
  { name: 'Final Quote',  type: FinalQuoteComponent,  open: 'editFinalQuote' }
]) {
  describe(`Installation fee on a saved quote - ${name}`, () => {
    const start = (supply: string, price: number, basePrice: number) => {
      const c = create(type);
      spyOn(c.workflowService, 'getProjectionPriceForProduct').and.returnValue(of(basePrice));
      c[open](quote(supply, price));
      c.selectedWidthCm = 400;            // set once the widths have loaded
      c.restoreQuoteInstallationFee();
      return c;
    };
    const setFee = (c: any, fee: number) => { c.installationFee = fee; c.onInstallationFeeChange(); };
    const awning = (c: any) => c.quoteItemsSubject$.value[0];

    it('keeps the base price when the fee changes', () => {
      const c = start('Supply & Fit', 3950, 3000);
      expect(c.installationFee).toBe(950);
      setFee(c, 1200);
      expect(awning(c).unitPrice).toBe(4200);
      c.restoreQuoteInstallationFee();    // a late reload must not undo the new fee
      expect(c.installationFee).toBe(1200);
    });

    it('adds a fee to the quoted Supply Only price', () => {
      const c = start('Supply Only', 2900, 3000);
      setFee(c, 950);
      expect(awning(c).unitPrice).toBe(3850);
      expect(awning(c).description).toContain('Supply & Fit');
    });

    it('leaves the line alone when the base price cannot be loaded', () => {
      const c = start('Supply & Fit', 3950, 0);
      setFee(c, 1200);
      expect(awning(c).unitPrice).toBe(3950);
    });
  });
}

describe('Invoice discount', () => {
  const open = () => {
    const c = create(InvoiceComponent);
    spyOn(c.workflowService, 'getProjectionPriceForProduct').and.returnValue(of(2050));
    spyOn(c.quoteService, 'getQuoteById').and.returnValue(of(quote('Supply & Fit', 3000)));
    c.selectedQuoteId = 1;
    c.onQuoteChange();
    return c;
  };

  it('comes to the same total as the quote and is sent to the API', () => {
    const c = open();
    const total = shownTotal(c);
    expect(total()).toBeCloseTo(2900 * 1.135, 2);
    expect(total()).toBeCloseTo(c.quoteTotal(quote('Supply & Fit', 3000)), 2);

    const pdf = spyOn(c.pdfService, 'generateInvoicePdf');
    const save = spyOn(c.invoiceService, 'createInvoice').and.returnValue(of({ id: 1, invoiceNumber: 'INV-1', invoiceDate: '2026-12-31', dueDate: '2027-01-30' }));
    c.generateInvoice();
    const dto = save.calls.mostRecent().args[0] as any;
    expect([dto.discountType, dto.discountValue]).toEqual(['Fixed', 100]);
    expect((pdf.calls.mostRecent().args[0] as any).discount).toBe(100);
    c.resetFormPartial();
    expect(total()).toBe(0);
  });

  it('can be removed', () => {
    const c = open();
    const total = shownTotal(c);
    c.discountType = '';
    c.onDiscountChange();
    expect(total()).toBeCloseTo(3000 * 1.135, 2);
  });
});

it('Final Quote with a fixed discount shows 0, not a negative total, once cleared', () => {
  const c = create(FinalQuoteComponent);
  c.editFinalQuote(quote('Supply & Fit', 3000));
  const total = shownTotal(c);
  c.clearDraftSelection();
  expect(total()).toBe(0);
});
