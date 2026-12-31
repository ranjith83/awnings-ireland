import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { firstValueFrom, of } from 'rxjs';

import { CreateQuoteComponent } from './create-quote.component/create-quote.component';

const line = (description: string, unitPrice: number) =>
  ({ description, quantity: 1, unitPrice, taxRate: 13.5, discountPercentage: 0 });

const savedQuote = () => ({
  quoteId: 1, workflowId: 5, customerId: 9, quoteNumber: 'DRAFT-QUOTE-2026-0001',
  quoteDate: '2026-12-31', followUpDate: '2027-03-01', discountType: 'Fixed', discountValue: 100,
  quoteItems: [
    line('Markilux 990 closed cassette awning 4m wide x 3m projection Supply & Fit', 3000),
    line('Hard-wired motor', 200),
    line('Custom cover', 500)
  ]
});

describe('Create Quote - edit, remove a line and save', () => {
  let c: any;
  const total = () => firstValueFrom<number>(c.totalAmount$);
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [CreateQuoteComponent],
      providers: [provideZonelessChangeDetection(), provideHttpClient(), provideHttpClientTesting(), provideRouter([])]
    });
    c = TestBed.createComponent(CreateQuoteComponent).componentInstance;
    c.workflowId = 5;
    c.customerId = 9;
    c.draftQuotesSubject$.next([savedQuote()]);
    spyOn(window, 'scrollTo');
    spyOn(c.pdfService, 'generateQuotePdfAsBase64').and.resolveTo('');
    spyOn(c.createQuoteService, 'updateQuote')
      .and.callFake((_: number, dto: any) => of({ ...savedQuote(), ...dto }));
    jasmine.clock().install();
  });
  afterEach(() => jasmine.clock().uninstall());

  it('saves the total shown on the form, then clears the form to 0', async () => {
    c.editQuote(c.draftQuotesSubject$.value[0]);
    c.removeQuoteItem(2);
    const shown = await total();
    expect(shown).toBeCloseTo(3100 * 1.135, 2);

    c.generateQuote();
    expect(c.calcTotal(c.draftQuotesSubject$.value[0])).toBeCloseTo(shown, 2);

    await flush();
    jasmine.clock().tick(2000);
    expect(c.quoteItemsSubject$.value).toEqual([]);
    expect(await total()).toBe(0);
  });

  it('can add ShadePlus to the next quote right after a save', async () => {
    c.selectedModelId = 1;
    c.shadePlusHasMultiple = true;
    c.shadePlusOptions = [
      { shadePlusId: 1, description: 'ShadePlus manual', price: 400 },
      { shadePlusId: 2, description: 'ShadePlus motor', price: 700 }
    ];
    c.shadePlusAllRows = c.shadePlusOptions.map((o: any) => ({ ...o, widthCm: 400 }));
    c.editingQuote = savedQuote();
    c.quoteItemsSubject$.next(savedQuote().quoteItems);
    c.generateQuote();
    await flush();
    jasmine.clock().tick(2000);
    expect(c.includeShadeplus).toBeFalse();

    c.includeShadeplus = true;
    c.onShadeplusChange();
    expect(c.quoteItemsSubject$.value.map((i: any) => [i.description, i.unitPrice])).toEqual([['ShadePlus manual', 400]]);
    c.selectedShadePlusId = 2;
    c.onShadeplusOptionChange();
    expect(c.quoteItemsSubject$.value.map((i: any) => [i.description, i.unitPrice])).toEqual([['ShadePlus motor', 700]]);
  });

  it('keeps a quote that was opened for editing right after the save', async () => {
    c.editQuote(c.draftQuotesSubject$.value[0]);
    c.removeQuoteItem(2);
    c.generateQuote();
    await flush();
    c.editQuote(c.draftQuotesSubject$.value[0]);
    jasmine.clock().tick(2000);
    expect(c.quoteItemsSubject$.value.length).toBe(2);
  });
});
