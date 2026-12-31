import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { firstValueFrom, of } from 'rxjs';

import { QuickCalculatorComponent } from '../app/quick-calculator.component/quick-calculator.component';
import { CreateQuoteComponent } from './create-quote.component/create-quote.component';
import { FinalQuoteComponent } from './final-quote.component/final-quote.component';
import { InvoiceComponent } from './invoice.component/invoice.component';

const line = (description: string, unitPrice: number, productItemId?: number) =>
  ({ description, quantity: 1, unitPrice, taxRate: 13.5, discountPercentage: 0, productItemId });

const quote = () => ({
  quoteId: 1, workflowId: 5, customerId: 9, quoteNumber: 'QUOTE-2026-0001', draftQuoteId: 7,
  quoteDate: '2026-12-31', followUpDate: '2027-03-01', discountType: 'Percentage', discountValue: 10,
  quoteItems: [
    line('Markilux 990 closed cassette awning 4m wide x 3m projection Supply & Fit', 3000),
    line('Face bracket', 40, 1),
    line('Spreader plate', 60, 1),
    line('Old motor', 200, 2),
    line('Electric connection by our Qualified Electrician', 280),
    line('Custom cover', 500)
  ]
});
const BRACKETS = [
  { bracketId: 1, bracketName: 'Surcharge for Face bracket', price: 45, isDefault: true },
  { bracketId: 2, bracketName: 'Spreader plate', price: 65 }
];
const MOTORS = [
  { motorId: 1, description: 'Old motor', price: 210, isDefault: true },
  { motorId: 2, description: 'New motor', price: 300 }
];

const SCREENS: { name: string; type: any; items: string; open: (c: any) => void }[] = [
  { name: 'Create Quote', type: CreateQuoteComponent, items: 'quoteItemsSubject$', open: c => c.editQuote(quote()) },
  { name: 'Final Quote',  type: FinalQuoteComponent,  items: 'quoteItemsSubject$', open: c => c.editFinalQuote(quote()) },
  { name: 'Invoice',      type: InvoiceComponent,     items: 'invoiceItemsSubject$', open: c => {
    spyOn(c.quoteService, 'getQuoteById').and.returnValue(of(quote()));
    c.selectedQuoteId = 1;
    c.onQuoteChange();
  } },
];

function create(type: any): any {
  TestBed.configureTestingModule({
    imports: [type],
    providers: [provideZonelessChangeDetection(), provideHttpClient(), provideHttpClientTesting(), provideRouter([])]
  });
  const c: any = TestBed.createComponent(type).componentInstance;
  c.initializeObservables?.();
  spyOn(window, 'scrollTo');
  return c;
}
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

for (const screen of SCREENS) {
  describe(`Saved add-ons - ${screen.name}`, () => {
    let c: any;
    const lines = () => c[screen.items].value.map((i: any) => [i.description, i.unitPrice]);
    const saved = () => quote().quoteItems.map(i => [i.description, i.unitPrice]);
    const without = (...names: string[]) => saved().filter(([d]) => !names.includes(d as string));

    beforeEach(() => {
      c = create(screen.type);
      screen.open(c);
      // The option lists arrive after the quote, as they can on a slow connection.
      spyOn(c.workflowService, 'getBracketsForProduct').and.returnValue(of(BRACKETS));
      spyOn(c.workflowService, 'getMotorsForProduct').and.returnValue(of(MOTORS));
      c.loadBracketsAndMotors(1, 1);
    });

    it('opens with the saved lines and matching controls', () => {
      expect(lines()).toEqual(saved());
      expect(c.selectedBrackets).toEqual(['Surcharge for Face bracket', 'Spreader plate']);
      expect(c.selectedMotor).toBe('1');
      expect(c.includeElectrician).toBeTrue();
      expect([c.extrasDescription, c.extrasPrice]).toEqual(['Custom cover', 500]);
    });

    it('removes the line of an unticked add-on, also when options reload', () => {
      c.includeElectrician = false;
      c.onElectricianChange();
      c.loadBracketsAndMotors(1, 1);
      expect(c.includeElectrician).toBeFalse();
      expect(lines()).toEqual(without('Electric connection by our Qualified Electrician'));
    });

    it('replaces the motor instead of adding a second one', () => {
      c.selectedMotor = '2';
      c.onMotorChange();
      expect(lines()).toEqual(saved().map(l => l[0] === 'Old motor' ? ['New motor', 300] : l));
    });

    it('unticks one bracket and keeps the other at its saved price', () => {
      c.toggleBracket('Spreader plate');
      expect(lines()).toEqual(without('Spreader plate'));
      c.toggleBracket('Spreader plate');
      expect(lines().filter((l: any) => l[0] === 'Spreader plate')).toEqual([['Spreader plate', 65]]);
      expect(lines().length).toBe(saved().length);
    });
  });
}

for (const screen of SCREENS.slice(0, 2)) {
  it(`${screen.name} sends a removed discount to the API`, () => {
    const c = create(screen.type);
    c.workflowId = 5; c.customerId = 9;
    spyOn(c.pdfService, 'generateQuotePdfAsBase64').and.resolveTo('');
    const update = spyOn(c.createQuoteService, 'updateQuote').and.returnValue(of(quote()));
    screen.open(c);
    c.discountType = '';
    (c.generateQuote ?? c.submitFinalQuote).call(c);
    const dto = update.calls.mostRecent().args[1] as any;
    expect([dto.discountType, dto.discountValue]).toEqual(['', 0]);
  });
}

it('Final Quote clears to 0 after a save', async () => {
  const c = create(FinalQuoteComponent);
  c.workflowId = 5; c.customerId = 9;
  spyOn(c.pdfService, 'generateQuotePdfAsBase64').and.resolveTo('');
  spyOn(c.createQuoteService, 'updateQuote').and.returnValue(of(quote()));
  c.editFinalQuote(quote());
  c.submitFinalQuote();
  await flush();
  expect(await firstValueFrom(c.totalAmount$)).toBe(0);
  expect(c.enteredWidthCm).toBeNull();
});

it('Invoice clears to 0 after a save', async () => {
  jasmine.clock().install();
  try {
    const c = create(InvoiceComponent);
    SCREENS[2].open(c);
    c.workflowId = 5; c.customerId = 9;
    spyOn(c.pdfService, 'generateInvoicePdf');
    spyOn(c.invoiceService, 'createInvoice').and.returnValue(of({ id: 1, invoiceNumber: 'INV-1', invoiceDate: '2026-12-31', dueDate: '2027-01-30' }));
    c.generateInvoice();
    jasmine.clock().tick(2000);
    expect(await firstValueFrom(c.totalAmount$)).toBe(0);
    expect(c.selectedQuoteId).toBeNull();
  } finally { jasmine.clock().uninstall(); }
});

it('Quick Calculator clears to 0 after a save and restores the add-ons on load', async () => {
  const c = create(QuickCalculatorComponent);
  spyOn(c, 'persistSavedQuotes');
  c.motorsSubject$.next(MOTORS);
  c.selectedMotor = '2';
  c.onMotorChange();
  c.includeElectrician = true;
  c.onElectricianChange();
  c.discountType = 'Fixed'; c.discountValue = 50;
  c.onDiscountChange();
  const total = await firstValueFrom(c.totalAmount$);

  c.saveCurrentQuote();
  expect(await firstValueFrom(c.totalAmount$)).toBe(0);
  expect(c.savedQuotes[0].totalAmount).toBe(total);

  c.loadSavedQuote(c.savedQuotes[0]);
  expect(await firstValueFrom(c.totalAmount$)).toBe(total);
  expect([c.selectedMotor, c.includeElectrician]).toEqual(['2', true]);
  c.includeElectrician = false;
  c.onElectricianChange();
  expect(c.calculatorItemsSubject$.value.map((i: any) => i.description)).toEqual(['New motor']);
});
