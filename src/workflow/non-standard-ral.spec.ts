import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';

import { QuickCalculatorComponent } from '../app/quick-calculator.component/quick-calculator.component';
import { CreateQuoteComponent } from './create-quote.component/create-quote.component';
import { InvoiceComponent } from './invoice.component/invoice.component';

/** The 6000 Coupler lists only standard colours, so a non-standard RAL is charged without picking one. */
const SCREENS: { name: string; type: any; product: string; items: string }[] = [
  { name: 'Quote',            type: CreateQuoteComponent,     product: 'selectedModelId',   items: 'quoteItemsSubject$' },
  { name: 'Invoice',          type: InvoiceComponent,         product: 'selectedModelId',   items: 'invoiceItemsSubject$' },
  { name: 'Quick calculator', type: QuickCalculatorComponent, product: 'selectedProductId', items: 'calculatorItemsSubject$' },
];

for (const screen of SCREENS) {
  describe(`Non-standard RAL - ${screen.name}`, () => {
    let c: any;
    const frameLines = () => c[screen.items].value.filter((i: any) => i.description.startsWith('Frame Colour'));

    beforeEach(() => {
      TestBed.configureTestingModule({
        imports: [screen.type],
        providers: [provideZonelessChangeDetection(), provideHttpClient(), provideHttpClientTesting(), provideRouter([])]
      });
      c = TestBed.createComponent(screen.type).componentInstance;
      spyOn(c.workflowService, 'getNonStandardRALColourPrice')
        .and.callFake((_: number, width: number) => of(width === 600 ? 651 : 692));
      c[screen.product] = 6;
      c.selectedWidthCm = 600;
      c.frameColourOptions = [{ frameColourOptionId: 1, description: 'Traffic White RAL 9016', isNonStandardRAL: false }];
    });

    it('charges the surcharge and shows the typed RAL code', () => {
      c.selectedRalType = 'nonstandard';
      c.onRalTypeChange();
      expect(frameLines().map((i: any) => [i.description, i.unitPrice])).toEqual([['Frame Colour - Non-Standard RAL', 651]]);

      c.ralCustomCode = 'RAL 3005';
      c.onRalCustomCodeChange();
      expect(frameLines().map((i: any) => [i.description, i.unitPrice])).toEqual([['Frame Colour - Non-Standard RAL (RAL 3005)', 651]]);
    });

    it('removes the surcharge when switched to a standard colour', () => {
      c.selectedRalType = 'nonstandard';
      c.onRalTypeChange();
      c.selectedRalType = 'standard';
      c.onRalTypeChange();
      expect(frameLines()).toEqual([]);

      spyOn(c.workflowService, 'getFrameColourPrice').and.returnValue(of(0));
      c.selectFrameColour(c.frameColourOptions[0]);
      expect(frameLines().map((i: any) => [i.description, i.unitPrice])).toEqual([['Frame Colour - Traffic White RAL 9016', 0]]);
    });
  });
}
