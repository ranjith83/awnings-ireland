import { Component, HostListener, OnDestroy, OnInit, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { BehaviorSubject, Observable, Subject, combineLatest, takeUntil, tap, catchError, of, finalize } from 'rxjs';
import { ActivatedRoute, Router } from '@angular/router';
import { map } from 'rxjs/operators';
import { OptionLookupService, OptionLookupDto } from '../../service/option-lookup.service';

import { 
  InvoiceService,
  CreateInvoiceDto,
  InvoiceDto
} from '../../service/invoice.service';

import { 
  CreateQuoteService, 
  QuoteDto
} from '../../service/create-quote.service';

import {
  WorkflowService,
  WorkflowDto,
  MotorDto,
  HeaterDto,
  BracketDto,
  LightingCassetteDto,
  ControlDto,
  FrameColourOption
} from '../../service/workflow.service';

import { WorkflowStateService } from '../../service/workflow-state.service';
import { PdfGenerationService, InvoicePdfData } from '../../service/pdf-generation.service';
import { Customer, CustomerService } from '../../service/customer-service';

interface InvoiceItemDisplay {
  id?: number;
  /** ProductItemType carried over from the quote line, for the all-in PDF layout. */
  productItemId?: number;
  description: string;
  quantity: number;
  unitPrice: number;
  taxRate: number;
  discountPercentage: number;
  unit: string;
  totalPrice: number;
}

import { NotificationService } from '../../service/notification.service';
import { NavService } from '../../service/nav.service';
import {
  CORROSION_PROTECTION_MULTIPLIER, QUOTE_DELIVERY_FEE, QUOTE_ELECTRICIAN_PRICE, QUOTE_OVER_50KM_PRICE,
  QUOTE_BRACKET_ID_OFFSET, QUOTE_SUPPLY_ONLY_VAT_RATE, QUOTE_VAT_RATE, formatCmAsMetres, parseAwningDimensions,
  VAT_RATE_OPTIONS, autoVatRate, savedVatRateOverride
} from '../quote.constants';
import { QuoteTotals, calculateQuoteTotals, calculateSavedTotals, isDeliveryFeeLine } from '../quote-totals';
import { addonSelectionsFromLines, bracketsWithoutKeptLine, isKeptBracketLine, tagAddonLines } from '../saved-addons';
import { chargedPrice, frameColourLine, nextBracketSelection, nextMotorSelection } from '../addon-defaults';
@Component({
  selector: 'app-invoice',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './invoice.component.html',
  styleUrl: './invoice.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class InvoiceComponent implements OnInit, OnDestroy {
  // Observables for data
  workflows$!: Observable<WorkflowDto[]>;
  quotes$!: Observable<QuoteDto[]>;
  brackets$!: Observable<BracketDto[]>;
  uniqueBrackets$!: Observable<BracketDto[]>;
  motors$!: Observable<MotorDto[]>;
  heaters$!: Observable<HeaterDto[]>;
  lightingCassettes$!: Observable<LightingCassetteDto[]>;
  controls$!: Observable<ControlDto[]>;
  availableWidths$!: Observable<number[]>;
  availableProjections$!: Observable<number[]>;
  invoiceItems$!: Observable<InvoiceItemDisplay[]>;
  
  // Computed observables for summary
  subtotal$!: Observable<number>;
  deliveryFee$!: Observable<number>;
  /**
   * The separate delivery fee is switched off: the €950 delivery & installation fee is
   * entered as the Installation Fee and is already inside the awning's line 1 price, so
   * adding it again under the totals charged it twice. Always false, which also makes the
   * API drop any "Delivery Fee" line from an older quote / invoice when it is saved again.
   */
  private readonly includeDeliveryFeeSubject$ = new BehaviorSubject<boolean>(false);
  get includeDeliveryFee(): boolean { return false; }
  set includeDeliveryFee(_value: boolean) { /* no separate delivery fee */ }
  invoiceDiscount$!: Observable<number>;
  totalTax$!: Observable<number>;
  totalAmount$!: Observable<number>;
  isFormValid$!: Observable<boolean>;
  
  // State management with BehaviorSubjects
  isLoading$ = new BehaviorSubject<boolean>(false);
  
  
  
  private workflowsSubject$ = new BehaviorSubject<WorkflowDto[]>([]);
  private quotesSubject$ = new BehaviorSubject<QuoteDto[]>([]);
  private bracketsSubject$ = new BehaviorSubject<BracketDto[]>([]);
  private motorsSubject$ = new BehaviorSubject<MotorDto[]>([]);
  private heatersSubject$ = new BehaviorSubject<HeaterDto[]>([]);
  private lightingCassettesSubject$ = new BehaviorSubject<LightingCassetteDto[]>([]);
  private controlsSubject$          = new BehaviorSubject<ControlDto[]>([]);
  private widthsSubject$ = new BehaviorSubject<number[]>([]);
  private projectionsSubject$ = new BehaviorSubject<number[]>([]);
  private invoiceItemsSubject$ = new BehaviorSubject<InvoiceItemDisplay[]>([]);
  
  // Customer and workflow info
  workflowId: number | null = null;
  customerId: number | null = null;
  customerName: string = '';
  customerAddress: string = '';
  customerCity: string = '';
  customerPostalCode: string = '';
  customerEmail: string = '';
  customerPhone: string = '';
  
  // Selection bindings for template
  selectedWorkflowId: number | null = null;
  selectedQuoteId: number | null = null;
  selectedQuote: QuoteDto | null = null;
  selectedModelId: number | null = null;
  /** The raw value the user typed in the width text box (cm). Used for display in line item. */
  enteredWidthCm: number | null = null;
  /** The resolved standard-width ceiling used for pricing lookups. */
  selectedWidthCm: number | null = null;
  selectedAwning: number | null = null;
  selectedProductName: string = '';
  
  // Invoice data
  invoiceDate: string = new Date().toISOString().split('T')[0];
  dueDate: string = this.getDefaultDueDate();
  invoiceStatus: string = 'Draft';
  notes: string = '';
  terms: string = 'Payment due within 30 days.\nLate payments subject to interest charges.';
  
  // Brackets dropdown open state
  bracketDropdownOpen = false;

  toggleBracketDropdown() { this.bracketDropdownOpen = !this.bracketDropdownOpen; }

  closeBracketDropdown() { this.bracketDropdownOpen = false; }

  isBracketSelected(bracketName: string): boolean {
    return this.selectedBrackets.includes(bracketName);
  }

  toggleBracket(bracketName: string) {
    const idx = this.selectedBrackets.indexOf(bracketName);
    if (idx === -1) this.selectedBrackets = [...this.selectedBrackets, bracketName];
    else            this.selectedBrackets = this.selectedBrackets.filter(b => b !== bracketName);
    this.onBracketChange();
  }

  getBracketLabel(): string {
    if (!this.selectedBrackets.length) return 'Select brackets';
    if (this.selectedBrackets.length === 1) return this.stripSurchargePrefix(this.selectedBrackets[0]);
    return `${this.selectedBrackets.length} brackets selected`;
  }

  stripSurchargePrefix(name: string): string {
    return name.replace(/^surcharge for\s*/i, '');
  }

  // Addon selections
  selectedBrackets: string[] = [];
  extrasDescription: string = '';
  extrasPrice: number = 0;
  fabricCode: string = '';
  windSensorOptions: OptionLookupDto[] = [];
  selectedWindSensor: string = '';
  selectedMotor: string = '';
  selectedHeater: string = '';
  selectedLightingCassette: string = '';
  selectedControl: string = '';
  includeElectrician: boolean = false;
  electricianPrice: number = QUOTE_ELECTRICIAN_PRICE;
  installationFee: number = 0;
  /** Awning line from the source quote is "Supply & Fit" (fee is inside its price). */
  private supplyFitIncluded = false;
  readonly vatRateOptions = VAT_RATE_OPTIONS;
  /** Rate picked in the VAT dropdown; null = automatic (13.5% Supply & Fit, 23% Supply Only). */
  vatRateOverride: number | null = null;
  get autoVatRate(): number {
    return autoVatRate(this.supplyFitIncluded || this.installationFee > 0);
  }
  get vatRate(): number {
    return this.vatRateOverride ?? this.autoVatRate;
  }

  /** VAT dropdown: picking the automatic rate goes back to following Supply & Fit / Supply Only. */
  onVatRateChange(rate: number): void {
    this.vatRateOverride = rate === this.autoVatRate ? null : rate;
    const vat = this.vatRate;
    this.invoiceItemsSubject$.next(this.invoiceItemsSubject$.value.map(i => ({ ...i, taxRate: vat })));
  }

  /** Discount on the whole invoice, taken over from the quote: '' | 'Percentage' | 'Fixed'. */
  discountType = '';
  discountValue = 0;

  onDiscountChange() {
    this.invoiceItemsSubject$.next([...this.invoiceItemsSubject$.value]);
  }

  emailToCustomer: boolean = false;

  // RAL — dropdown: '' | 'standard' | 'nonstandard'
  selectedRalType: '' | 'standard' | 'nonstandard' = '';
  ralCustomCode    = '';
  frameColourOptions: FrameColourOption[] = [];
  selectedFrameColourId: number | null    = null;
  frameColourDropdownOpen                 = false;

  // Corrosion Protection
  includeCorrosionProtection = false;
  corrosionProtectionPrice   = 0;

  // Over 50 km
  over50Km = false;

  // Shadeplus — loaded once per product; options cover all widths
  includeShadeplus: boolean = false;
  shadePlusOptions: { shadePlusId: number; description: string; price: number }[] = [];
  shadePlusHasMultiple  = false;
  selectedShadePlusId: number | null = null;
  selectedShadePlusDescription = '';

  // Valance Style — price fetched from API based on productId + ceiling width
  includeValanceStyle: boolean = false;
  selectedValanceType = '';

  // Wall Sealing Profile — price fetched from API based on productId + ceiling width
  includeWallSealing: boolean = false;

  // ── Addon availability flags (set after workflow/product selected) ──────────
  hasRalSurcharge  = false;
  hasFrameColour   = false;
  hasShadePlus     = false;
  hasValanceStyle  = false;
  hasWallSealing   = false;
  
  calculatedPrice: number = 0;
  
  private destroy$ = new Subject<void>();

  trackByWorkflowId  = (_i: number, w: WorkflowDto)        => w.workflowId;
  /** A quote's total worked out from its lines, so it always matches the quote screens. */
  quoteTotal(q: QuoteDto): number {
    return calculateSavedTotals(q.quoteItems || [], {
      discountType: q.discountType, discountValue: q.discountValue, fallbackTaxRate: this.vatRate
    }).total;
  }

  trackByQuoteId     = (_i: number, q: QuoteDto)            => q.quoteId;
  trackByMotorId     = (_i: number, m: MotorDto)            => m.motorId;
  trackByHeaterId    = (_i: number, h: HeaterDto)           => h.heaterId;
  trackByLightingId  = (_i: number, c: LightingCassetteDto) => c.lightingId;
  trackByControlId   = (_i: number, c: ControlDto)          => c.controlId;
  trackByBracketName = (_i: number, b: BracketDto)          => b.bracketName;
  trackByShadePlusId = (_i: number, o: any)                 => o.shadePlusId;
  trackByIndex       = (i: number)                          => i;

  constructor(
    private invoiceService: InvoiceService,
    private quoteService: CreateQuoteService,
    private workflowService: WorkflowService,
    private workflowStateService: WorkflowStateService,
    private pdfService: PdfGenerationService,
    private optionLookupService: OptionLookupService,
    private route: ActivatedRoute,
    private router: Router,
    private notificationService: NotificationService,
    private customerService: CustomerService,
    private nav: NavService,
    private cdr: ChangeDetectorRef) {}

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent) {
    const target = event.target as HTMLElement;
    if (!target.closest('.custom-dropdown'))       this.bracketDropdownOpen     = false;
    if (!target.closest('.frame-colour-dropdown')) this.frameColourDropdownOpen = false;
  }

  ngOnInit() {
    this.initializeObservables();
    this.initializeComponent();
    this.optionLookupService.getByCategory('WindSensor')
      .pipe(takeUntil(this.destroy$), catchError(() => of([])))
      .subscribe(opts => { this.windSensorOptions = opts; this.cdr.markForCheck(); });
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private initializeObservables() {
    // Setup observables from subjects
    this.workflows$ = this.workflowsSubject$.asObservable();
    this.quotes$ = this.quotesSubject$.asObservable();
    this.brackets$ = this.bracketsSubject$.asObservable();
    this.uniqueBrackets$ = this.brackets$.pipe(
      map(brackets => {
        const seen = new Set<string>();
        return brackets.filter(b => {
          if (seen.has(b.bracketName)) return false;
          seen.add(b.bracketName);
          return true;
        });
      })
    );
    this.motors$ = this.motorsSubject$.asObservable();
    this.heaters$ = this.heatersSubject$.asObservable();
    this.lightingCassettes$ = this.lightingCassettesSubject$.asObservable();
    this.controls$          = this.controlsSubject$.asObservable();
    this.availableWidths$ = this.widthsSubject$.asObservable();
    this.availableProjections$ = this.projectionsSubject$.asObservable();
    this.invoiceItems$ = this.invoiceItemsSubject$.asObservable();
    
    // Setup computed observables
    // Delivery fee sits under the totals, not in the line items (the API adds it on save).
    const totals$ = combineLatest([this.invoiceItems$, this.includeDeliveryFeeSubject$]).pipe(
      map(([items]) => this.calcInvoiceTotals(items))
    );
    this.subtotal$    = totals$.pipe(map(t => t.subtotal));
    this.deliveryFee$ = totals$.pipe(map(t => t.deliveryFee));
    this.invoiceDiscount$ = totals$.pipe(map(t => t.quoteDiscount));
    this.totalTax$    = totals$.pipe(map(t => t.totalTax));
    this.totalAmount$ = totals$.pipe(map(t => t.total));
    
    this.isFormValid$ = this.invoiceItems$.pipe(
      map(items => {
        if (!this.workflowId || !this.customerId) return false;
        if (items.length === 0) return false;
        if (!this.invoiceDate || !this.dueDate) return false;
        return items.every(item => 
          item.description.trim() !== '' && 
          item.quantity > 0 && 
          item.unitPrice >= 0
        );
      })
    );
  }

  private initializeComponent() {
    this.route.queryParams
      .pipe(takeUntil(this.destroy$))
      .subscribe(params => {
        this.customerId = params['customerId'] ? +params['customerId'] : null;
        this.customerName = params['customerName'] || '';
        this.customerAddress = params['customerAddress'] || '';
        this.customerCity = params['customerCity'] || '';
        this.customerPostalCode = params['customerPostalCode'] || '';
        this.customerEmail = params['customerEmail'] || '';
        this.customerPhone = params['customerPhone'] || '';

        const paramWorkflowId = params['workflowId'] ? +params['workflowId'] : null;
        const paramQuoteId = params['quoteId'] ? +params['quoteId'] : null;
        let workflowId = 0;

        if (!this.customerId) {
          this.notificationService.error('No customer selected. Please select a customer first.');
          return;
        }

        if (this.customerId) {
          const selectedWorkflow = this.workflowStateService.getSelectedWorkflow();
          this.customerId = selectedWorkflow?.customerId || this.customerId;
          this.customerName = selectedWorkflow?.customerName || this.customerName;
          workflowId = selectedWorkflow?.id || 0;
          this.loadCustomerAddress(this.customerId);
        }

        this.loadWorkflowsForCustomer(workflowId, paramQuoteId);
        this.cdr.markForCheck();
      });
  }

  private loadWorkflowsForCustomer(preselectedWorkflowId: number | null = null, preselectedQuoteId: number | null = null) {
    if (!this.customerId) return;

    this.isLoading$.next(true);
    this.workflowService.getWorkflowsForCustomer(this.customerId)
      .pipe(
        takeUntil(this.destroy$),
        tap(workflows => {
          this.workflowsSubject$.next(workflows);
          
          if (preselectedWorkflowId && workflows.some(w => w.workflowId === preselectedWorkflowId)) {
            this.selectedWorkflowId = preselectedWorkflowId;
            this.workflowId = preselectedWorkflowId;
            this.onWorkflowChange(preselectedQuoteId);
          } else if (workflows.length === 1) {
            this.selectedWorkflowId = workflows[0].workflowId;
            this.workflowId = workflows[0].workflowId;
            this.onWorkflowChange(preselectedQuoteId);
          }
        }),
        catchError(error => {
          console.error('Error loading workflows:', error);
          this.notificationService.error('Failed to load workflows');
          return of([]);
        }),
        finalize(() => this.isLoading$.next(false))
      )
      .subscribe();
  }

  onWorkflowChange(preselectedQuoteId: number | null = null) {
    if (!this.selectedWorkflowId) return;

    this.workflowId = this.selectedWorkflowId;
    this.selectedQuote = null;


    
    const workflows = this.workflowsSubject$.value;
    const selectedWorkflow = workflows.find(w => w.workflowId === this.selectedWorkflowId);
    
    if (selectedWorkflow) {
      this.selectedModelId = selectedWorkflow.productId;
      this.selectedProductName = selectedWorkflow.productName;
      
      this.loadProductWidthsAndProjections();
      this.loadProductAddons();
    }
    
    this.quotesSubject$.next([]);
    this.selectedQuoteId = null;
    this.resetSelections();
    this.invoiceItemsSubject$.next([]);

    this.isLoading$.next(true);
    this.quoteService.getQuotesByWorkflowId(this.selectedWorkflowId)
      .pipe(
        takeUntil(this.destroy$),
        tap(quotes => {
          this.quotesSubject$.next(quotes);
          
          if (preselectedQuoteId && quotes.some(q => q.quoteId === preselectedQuoteId)) {
            this.selectedQuoteId = preselectedQuoteId;
            this.onQuoteChange();
          } else if (quotes.length === 1) {
            this.selectedQuoteId = quotes[0].quoteId;
            this.onQuoteChange();
          }
        }),
        catchError(error => {
          console.error('Error loading quotes:', error);
          this.notificationService.error('Failed to load quotes for this workflow');
          return of([]);
        }),
        finalize(() => this.isLoading$.next(false))
      )
      .subscribe();
  }

  private loadProductWidthsAndProjections() {
    if (!this.selectedModelId) return;

    this.workflowService.getStandardWidthsForProduct(this.selectedModelId)
      .pipe(
        takeUntil(this.destroy$),
        map(widths => widths.sort((a, b) => a - b)),
        tap(widths => {
          this.widthsSubject$.next(widths);
          // Quote may have loaded before the widths — finish restoring its pricing now.
          if (this.selectedQuote && this.enteredWidthCm && !this.selectedWidthCm) {
            this.selectedWidthCm = this.resolveCeilingWidth(this.enteredWidthCm);
            this.restorePricingFromQuote();
          }
        }),
        catchError(error => {
          console.error('Error loading widths:', error);
          return of([]);
        })
      )
      .subscribe();

    this.workflowService.getProjectionWidthsForProduct(this.selectedModelId)
      .pipe(
        takeUntil(this.destroy$),
        map(projections => projections.sort((a, b) => a - b)),
        tap(projections => this.projectionsSubject$.next(projections)),
        catchError(error => {
          console.error('Error loading projections:', error);
          return of([]);
        })
      )
      .subscribe();
  }

  private loadProductAddons() {
    if (!this.selectedModelId) return;

    // Reset availability flags for the newly selected product
    this.hasRalSurcharge     = false;
    this.hasFrameColour      = false;
    this.frameColourOptions  = [];
    this.hasShadePlus        = false;
    this.hasValanceStyle     = false;
    this.hasWallSealing      = false;
    this.shadePlusOptions    = [];
    this.shadePlusHasMultiple = false;
    this.selectedShadePlusId = null;
    this.selectedShadePlusDescription = '';
    this.includeShadeplus = false;
    this.removeAddonLineItem('shadeplus');

    this.workflowService.hasNonStandardRALColours(this.selectedModelId).pipe(takeUntil(this.destroy$)).subscribe(v => { this.hasRalSurcharge = v; this.cdr.markForCheck(); });

    this.workflowService.hasFrameColour(this.selectedModelId).pipe(takeUntil(this.destroy$)).subscribe(v => {
      this.hasFrameColour = v;
      this.cdr.markForCheck();
      if (v) {
        this.workflowService.getFrameColourOptions(this.selectedModelId!)
          .pipe(takeUntil(this.destroy$), catchError(() => of([])))
          .subscribe(opts => { this.frameColourOptions = opts; this.syncAddonSelections(); this.cdr.markForCheck(); });
      }
    });

    // Load all ShadePlus options for this product (all widths) in one call
    this.workflowService.getShadePlusOptions(this.selectedModelId, 0)
      .pipe(takeUntil(this.destroy$), catchError(() => of({ hasMultiple: false, options: [] })))
      .subscribe(result => {
        const opts = result.options ?? [];
        this.hasShadePlus         = opts.length > 0;
        this.shadePlusHasMultiple = result.hasMultiple;
        this.shadePlusOptions     = opts.map((o: any) => ({
          shadePlusId: o.shadePlusId,
          description: o.description ?? '',
          price: o.price
        }));
        if (this.shadePlusOptions.length > 0) {
          this.selectedShadePlusId          = this.shadePlusOptions[0].shadePlusId;
          this.selectedShadePlusDescription = this.shadePlusOptions[0].description;
        }
        this.syncAddonSelections();
        this.cdr.markForCheck();
      });

    this.workflowService.hasValanceStyles(this.selectedModelId).pipe(takeUntil(this.destroy$)).subscribe(v => { this.hasValanceStyle = v; this.cdr.markForCheck(); });
    this.workflowService.hasWallSealingProfiles(this.selectedModelId).pipe(takeUntil(this.destroy$)).subscribe(v => { this.hasWallSealing = v; this.cdr.markForCheck(); });

    // Brackets + motors both depend on armTypeId — load with default armTypeId 1 initially
    this.reloadArmTypeDependents();

    this.workflowService.getHeatersForProduct(this.selectedModelId)
      .pipe(
        takeUntil(this.destroy$),
        tap(heaters => { this.heatersSubject$.next(heaters); this.syncAddonSelections(); }),
        catchError(() => of([]))
      )
      .subscribe();

    this.workflowService.getLightingCassettesForProduct(this.selectedModelId)
      .pipe(takeUntil(this.destroy$), tap(v => { this.lightingCassettesSubject$.next(v); this.syncAddonSelections(); }), catchError(() => of([])))
      .subscribe();

    this.workflowService.getControlsForProduct(this.selectedModelId)
      .pipe(takeUntil(this.destroy$), tap(v => { this.controlsSubject$.next(v); this.syncAddonSelections(); }), catchError(() => of([])))
      .subscribe();
  }

  onQuoteChange() {
    if (!this.selectedQuoteId) return;

    this.isLoading$.next(true);
    this.quoteService.getQuoteById(this.selectedQuoteId)
      .pipe(
        takeUntil(this.destroy$),
        tap(quote => {
          this.selectedQuote = quote;
          this.loadInvoiceItemsFromQuote(quote);
          this.presetSelectionsFromQuote(quote);
        }),
        catchError(error => {
          console.error('Error loading quote details:', error);
          this.notificationService.error('Failed to load quote details');
          return of(null);
        }),
        finalize(() => this.isLoading$.next(false))
      )
      .subscribe();
  }

  private loadInvoiceItemsFromQuote(quote: QuoteDto) {
    const baseItem = (quote.quoteItems || []).find(item => /\bwide x\b/i.test(item.description));
    this.supplyFitIncluded = /\bsupply\s*&\s*fit\b/i.test(baseItem?.description ?? '');
    const items = quote.quoteItems.map(item => ({
      description: item.description,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      taxRate: item.taxRate,
      discountPercentage: item.discountPercentage || 0,
      unit: 'pcs',
      totalPrice: this.calculateItemTotal(item.quantity, item.unitPrice, item.taxRate, item.discountPercentage || 0),
      productItemId: item.productItemId
    }));

    // Same VAT rate as the quote (the dropdown shows it when it isn't the automatic one).
    this.vatRateOverride = savedVatRateOverride(quote.quoteItems || []);
    this.discountType  = quote.discountType  || '';
    this.discountValue = this.discountType ? quote.discountValue || 0 : 0;
    // Same choice as the quote: ticked when it has a "Delivery Fee" line.
    this.includeDeliveryFee = (quote.quoteItems || []).some(i => isDeliveryFeeLine(i.description));
    this.invoiceItemsSubject$.next(tagAddonLines(items));
    this.ensureDefaultDeliveryFee();
  }

  /** Invoice totals: the delivery fee applies when ticked and the invoice has lines. */
  private calcInvoiceTotals(items: InvoiceItemDisplay[]): QuoteTotals {
    return calculateQuoteTotals(items, {
      deliveryFee:     items.length && this.includeDeliveryFee ? QUOTE_DELIVERY_FEE : 0,
      deliveryTaxRate: this.vatRate,
      discountType:    this.discountType,
      discountValue:   this.discountValue
    });
  }

  /**
   * Same rule as Create / Final Quote: no "Delivery Fee" line in the item list (it is
   * shown under the totals, and the API saves it as a line when the box is ticked),
   * and no separate "Installation Fee" line when the awning line is Supply & Fit.
   */
  private ensureDefaultDeliveryFee() {
    const current = this.invoiceItemsSubject$.value;
    if (!current.length) return;
    const items: InvoiceItemDisplay[] = [];
    let hasInstallationFee = false;
    for (const item of current) {
      const description = item.description.trim();
      if (isDeliveryFeeLine(description)) continue;
      if (/^installation fee$/i.test(description)) {
        if (this.supplyFitIncluded || hasInstallationFee) continue;
        hasInstallationFee = true;
      }
      items.push(item);
    }
    this.invoiceItemsSubject$.next(items);
  }

  /**
   * Restores base price + installation fee from the quote's awning line, like Create
   * Quote does: fee = Supply & Fit line price − base price for the size. Keeping
   * calculatedPrice set means a later fee/size change rebuilds the line correctly.
   */
  private restorePricingFromQuote() {
    const baseItem = this.invoiceItemsSubject$.value.find(i => /\bwide x\b/i.test(i.description));
    if (!baseItem || !this.selectedModelId || !this.selectedWidthCm || !this.selectedAwning) return;
    const quoteId = this.selectedQuoteId;
    this.workflowService.getProjectionPriceForProduct(this.selectedModelId, this.selectedWidthCm, this.selectedAwning)
      .pipe(takeUntil(this.destroy$), catchError(() => of(null)))
      .subscribe(basePrice => {
        if (basePrice == null || this.selectedQuoteId !== quoteId) return;
        this.calculatedPrice = basePrice;
        this.installationFee = this.supplyFitIncluded
          ? Math.max(0, Math.round((baseItem.unitPrice - basePrice) * 100) / 100)
          : 0;
        this.cdr.markForCheck();
      });
  }

  private presetSelectionsFromQuote(quote: QuoteDto) {
    if (quote.quoteItems && quote.quoteItems.length > 0) {
      const baseItem = quote.quoteItems.find(item => /\bwide x\b/i.test(item.description));
      const dimensions = baseItem ? parseAwningDimensions(baseItem.description) : null;
      if (dimensions) {
        this.enteredWidthCm  = dimensions.widthCm;
        this.selectedWidthCm = this.resolveCeilingWidth(this.enteredWidthCm);
        this.selectedAwning  = dimensions.projectionCm;
        this.restorePricingFromQuote();
      }

      this.syncAddonSelections();
      const electrician = quote.quoteItems.find(i => /qualified electrician/i.test(i.description));
      this.electricianPrice = electrician?.unitPrice ?? QUOTE_ELECTRICIAN_PRICE;
      this.selectedWindSensor = quote.windSensorOption || '';
    }
  }

  /** Sets the add-on controls from the lines when the invoice comes from a quote. */
  private syncAddonSelections() {
    if (!this.selectedQuote) return;
    Object.assign(this, addonSelectionsFromLines(this.invoiceItemsSubject$.value, {
      brackets:     this.bracketsSubject$.value,
      motors:       this.motorsSubject$.value,
      heaters:      this.heatersSubject$.value,
      controls:     this.controlsSubject$.value,
      lighting:     this.lightingCassettesSubject$.value,
      shadePlus:    this.shadePlusOptions,
      frameColours: this.frameColourOptions
    }));
    this.cdr.markForCheck();
  }

  private resetSelections() {
    this.discountType = '';
    this.discountValue = 0;
    this.vatRateOverride = null;
    this.supplyFitIncluded = false;
    this.calculatedPrice = 0;
    this.enteredWidthCm = null;
    this.selectedWidthCm = null;
    this.selectedAwning = null;
    this.selectedBrackets = [];
    this.extrasDescription = '';
    this.extrasPrice = 0;
    this.fabricCode = '';
    this.selectedWindSensor = '';
    this.selectedMotor = '';
    this.selectedHeater = '';
    this.selectedLightingCassette = '';
    this.selectedControl = '';
    this.includeElectrician         = false;
    this.selectedRalType            = '';
    this.ralCustomCode              = '';
    this.selectedFrameColourId      = null;
    this.includeCorrosionProtection = false;
    this.corrosionProtectionPrice   = 0;
    this.over50Km                   = false;
    this.includeShadeplus           = false;
    this.electricianPrice           = QUOTE_ELECTRICIAN_PRICE;
    this.selectedShadePlusId = null;
    this.selectedShadePlusDescription = '';
    this.includeValanceStyle = false;
    this.selectedValanceType = '';
    this.includeWallSealing = false;
    this.installationFee = 0;
  }

  onWidthInput() {
    this.selectedWidthCm = this.resolveCeilingWidth(this.enteredWidthCm);
    this.reloadArmTypeDependents();
    this.checkAndGenerateFirstLineItem();
    if (this.selectedFrameColourId !== null || this.selectedRalType === 'nonstandard') this.onFrameColourChange();
    if (this.includeShadeplus)    this.onShadeplusChange();
    if (this.includeValanceStyle) this.onValanceStyleChange();
    if (this.includeWallSealing)  this.onWallSealingChange();
  }

  /** Smallest standard width >= entered (rounds UP) — same as Create / Final Quote. */
  private resolveCeilingWidth(entered: number | null): number | null {
    if (!entered || entered <= 0) return null;
    const widths = this.widthsSubject$.value;
    if (!widths.length) return null;
    const sorted = [...widths].sort((a, b) => a - b);
    return sorted.find(w => w >= entered) ?? null;
  }

  onAwningChange() {
    this.reloadArmTypeDependents();
    this.checkAndGenerateFirstLineItem();
  }

  /** Bracket / motor the screen pre-selected itself, so a new width can swap it for that width's default. */
  private autoBrackets: string[] = [];
  private autoMotor = '';

  private reloadArmTypeDependents() {
    if (!this.selectedModelId) return;
    const productId = this.selectedModelId;

    if (this.selectedWidthCm && this.selectedAwning) {
      // Both dimensions known — filter by resolved arm type
      this.workflowService.getArmTypeForProjection(productId, this.selectedWidthCm, this.selectedAwning)
        .pipe(
          takeUntil(this.destroy$),
          tap(armTypeId => this.loadBracketsAndMotors(productId, armTypeId)),
          catchError(() => of(null))
        ).subscribe();
    } else {
      // No dimensions yet — default to armTypeId 1
      this.loadBracketsAndMotors(productId, 1);
    }
  }

  /** Brackets and motors for the arm type, pre-selecting its Default (ticked in Configuration). */
  private loadBracketsAndMotors(productId: number, armTypeId: number | null) {
    this.workflowService.getBracketsForProduct(productId, armTypeId ?? 1)
      .pipe(
        takeUntil(this.destroy$),
        tap(brackets => {
          this.bracketsSubject$.next(brackets);
          // Lines from a quote keep what was quoted instead of getting the defaults.
          if (this.selectedQuote) { this.syncAddonSelections(); return; }
          const next = nextBracketSelection(brackets, armTypeId, this.selectedBrackets, this.autoBrackets);
          this.selectedBrackets = next.selected;
          this.autoBrackets = next.auto;
          this.onBracketChange();
          this.cdr.markForCheck();
        }),
        catchError(() => of([]))
      ).subscribe();

    this.workflowService.getMotorsForProduct(productId, armTypeId ?? 1)
      .pipe(
        takeUntil(this.destroy$),
        tap(motors => {
          this.motorsSubject$.next(motors);
          // Lines from a quote keep what was quoted instead of getting the defaults.
          if (this.selectedQuote) { this.syncAddonSelections(); return; }
          const next = nextMotorSelection(motors, armTypeId, this.selectedMotor, this.autoMotor);
          this.selectedMotor = next.selected;
          this.autoMotor = next.auto;
          this.onMotorChange();
          this.cdr.markForCheck();
        }),
        catchError(() => of([]))
      ).subscribe();
  }

  private checkAndGenerateFirstLineItem() {
    this.refreshCorrosionProtectionPrice();
    if (!this.enteredWidthCm || !this.selectedWidthCm || !this.selectedAwning || !this.selectedModelId) {
      return;
    }
    const productId = this.selectedModelId;
    const widthcm   = this.selectedWidthCm;
    const projcm    = this.selectedAwning;

    this.workflowService.getProjectionPriceForProduct(productId, widthcm, projcm)
      .pipe(
        takeUntil(this.destroy$),
        tap(price => { this.calculatedPrice = price; this.generateFirstLineItem(); }),
        catchError(() => { this.notificationService.error('Failed to get price for selected dimensions'); return of(0); })
      )
      .subscribe();
  }

  private generateFirstLineItem() {
    if (!this.enteredWidthCm || !this.selectedAwning || !this.selectedProductName) {
      return;
    }
    // Same line as Create / Final Quote: base price + installation fee, with the
    // Supply & Fit / Supply Only suffix that drives the VAT rate.
    const widthM = formatCmAsMetres(this.enteredWidthCm);
    const projectionM = formatCmAsMetres(this.selectedAwning);
    const suffix = this.installationFee > 0 ? 'Supply & Fit' : 'Supply Only';
    this.supplyFitIncluded = suffix === 'Supply & Fit';
    const description = `${this.selectedProductName} closed cassette awning ${widthM} wide x ${projectionM} projection ${suffix}`;
    const unitPrice = this.calculatedPrice + (this.installationFee || 0);
    const totalPrice = this.calculateItemTotal(1, unitPrice, this.vatRate, 0);

    const firstLineItem: InvoiceItemDisplay = {
      description: description,
      quantity: 1,
      unitPrice: unitPrice,
      taxRate: this.vatRate,
      discountPercentage: 0,
      unit: 'pcs',
      totalPrice: totalPrice
    };

    const currentItems = this.invoiceItemsSubject$.value;
    
    if (currentItems.length > 0 && currentItems[0].description.includes('wide x')) {
      currentItems[0] = firstLineItem;
      this.invoiceItemsSubject$.next([...currentItems]);
    } else {
      this.invoiceItemsSubject$.next([firstLineItem, ...currentItems]);
    }
  }

  onBracketChange() {
    this.invoiceItemsSubject$.next(this.invoiceItemsSubject$.value.filter(i =>
      i.id !== this.getAddonItemId('bracket') &&
      (!i.id || i.id < QUOTE_BRACKET_ID_OFFSET || isKeptBracketLine(i, this.selectedBrackets))));
    if (!this.selectedBrackets || this.selectedBrackets.length === 0) return;

    // Look up by name in the current (arm-type-filtered) bracket list for correct prices
    const allBrackets = this.bracketsSubject$.value;
    const needLine = bracketsWithoutKeptLine(this.invoiceItemsSubject$.value, this.selectedBrackets);
    const seen = new Set<string>();
    const selected = allBrackets.filter(b => {
      if (!needLine.includes(b.bracketName)) return false;
      if (seen.has(b.bracketName)) return false;
      seen.add(b.bracketName);
      return true;
    });

    if (selected.length === 0) return;

    if (selected.length === 1) {
      const b = selected[0];
      const price = chargedPrice(b);   // €0 when ticked "Included in price"
      this.addOrUpdateAddonLineItem('bracket', {
        description: this.stripSurchargePrefix(b.bracketName), quantity: 1, unitPrice: price,
        taxRate: this.vatRate, discountPercentage: 0, unit: 'pcs',
        totalPrice: this.calculateItemTotal(1, price, this.vatRate, 0),
        id: this.getAddonItemId('bracket')
      });
    } else {
      const combinedDesc = selected.map(b => this.stripSurchargePrefix(b.bracketName)).join(' + ');
      const combinedPrice = selected.reduce((sum, b) => sum + chargedPrice(b), 0);
      this.addOrUpdateAddonLineItem('bracket', {
        description: combinedDesc, quantity: 1, unitPrice: combinedPrice,
        taxRate: this.vatRate, discountPercentage: 0, unit: 'pcs',
        totalPrice: this.calculateItemTotal(1, combinedPrice, this.vatRate, 0),
        id: this.getAddonItemId('bracket')
      });
    }
  }

  get filteredFrameColourOptions(): FrameColourOption[] {
    if (!this.selectedRalType) return [];
    return this.frameColourOptions.filter(o =>
      this.selectedRalType === 'nonstandard' ? o.isNonStandardRAL : !o.isNonStandardRAL
    );
  }

  onRalTypeChange() {
    this.selectedFrameColourId   = null;
    this.frameColourDropdownOpen = false;
    this.ralCustomCode           = '';
    this.removeAddonLineItem('ral');
    this.removeAddonLineItem('framecolour');
    // Non-standard RAL is charged even when the colour is not one of the listed ones.
    if (this.selectedRalType === 'nonstandard') this.onFrameColourChange();
  }

  onRalCustomCodeChange() {
    if (this.selectedFrameColourId !== null || this.selectedRalType === 'nonstandard') this.onFrameColourChange();
  }

  toggleFrameColourDropdown() { this.frameColourDropdownOpen = !this.frameColourDropdownOpen; }

  selectFrameColour(opt: FrameColourOption) {
    this.selectedFrameColourId   = opt.frameColourOptionId;
    this.frameColourDropdownOpen = false;
    this.onFrameColourChange();
  }

  getFrameColourLabel(): string {
    if (!this.selectedFrameColourId) return 'Select colour';
    return this.frameColourOptions.find(o => o.frameColourOptionId === this.selectedFrameColourId)?.description ?? 'Select colour';
  }

  getFrameColourCss(description: string): string {
    const n = description.toLowerCase();
    if (n.includes('anthracite'))                             return '#383E42';
    if (n.includes('black'))                                  return '#1C1C1C';
    if (n.includes('dark grey') || n.includes('dark gray'))   return '#5A5A5A';
    if (n.includes('grey') || n.includes('gray'))             return '#9E9E9E';
    if (n.includes('silver'))                                 return '#C0C0C0';
    if (n.includes('white'))                                  return '#F2F2F2';
    if (n.includes('cream') || n.includes('ivory'))           return '#F5F0D0';
    if (n.includes('bronze'))                                 return '#8C6B3E';
    if (n.includes('green'))                                  return '#3A5F3A';
    if (n.includes('blue'))                                   return '#2B4F7A';
    return '#888888';
  }

  onFrameColourChange() {
    const ralType = this.selectedRalType;
    const colourId = this.selectedFrameColourId;
    const opt = this.frameColourOptions.find(o => o.frameColourOptionId === colourId);
    if (!opt && ralType !== 'nonstandard') { this.removeAddonLineItem('framecolour'); return; }

    const addLine = (price: number) => {
      const lineItem: InvoiceItemDisplay = {
        description: frameColourLine(opt?.description, this.ralCustomCode),
        quantity: 1, unitPrice: price,
        taxRate: this.vatRate, discountPercentage: 0,
        unit: 'pcs', totalPrice: this.calculateItemTotal(1, price, this.vatRate, 0),
        id: this.getAddonItemId('framecolour')
      };
      this.addOrUpdateAddonLineItem('framecolour', lineItem);
    };

    if (ralType === 'standard') { addLine(0); return; }
    if (!this.selectedModelId || !this.selectedWidthCm) return;
    const productId = this.selectedModelId;
    const widthCm = this.selectedWidthCm;
    this.workflowService.getNonStandardRALColourPrice(productId, widthCm)
      .pipe(takeUntil(this.destroy$))
      .subscribe(price => {
        // Ignore a price that arrives after the colour, product or width was changed again.
        if (this.selectedRalType !== ralType || this.selectedFrameColourId !== colourId ||
            this.selectedModelId !== productId || this.selectedWidthCm !== widthCm) return;
        addLine(price);
      });
  }

  onCorrosionProtectionChange() {
    if (!this.includeCorrosionProtection) {
      this.removeAddonLineItem('corrosionprotection');
      return;
    }
    this.refreshCorrosionProtectionPrice();
  }

  private refreshCorrosionProtectionPrice() {
    if (!this.includeCorrosionProtection) return;
    if (!this.selectedModelId || !this.selectedWidthCm) {
      this.corrosionProtectionPrice = 0;
      this.removeAddonLineItem('corrosionprotection');
      return;
    }
    const productId = this.selectedModelId;
    const widthCm = this.selectedWidthCm;
    this.corrosionProtectionPrice = 0;
    this.removeAddonLineItem('corrosionprotection');
    this.workflowService.getNonStandardRALColourPrice(productId, widthCm)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: nonStandardRalPrice => {
          if (!this.includeCorrosionProtection || this.selectedModelId !== productId ||
              this.selectedWidthCm !== widthCm) return;
          if (!Number.isFinite(nonStandardRalPrice) || nonStandardRalPrice < 0) {
            this.notificationService.error('Could not calculate corrosion protection price from non-standard RAL pricing.');
            return;
          }
          this.corrosionProtectionPrice =
            Math.round(nonStandardRalPrice * CORROSION_PROTECTION_MULTIPLIER * 100) / 100;
          this.updateCorrosionProtectionLineItem();
        },
        error: () => this.notificationService.error('Failed to calculate corrosion protection price.')
      });
  }

  private updateCorrosionProtectionLineItem() {
    if (!this.includeCorrosionProtection || this.corrosionProtectionPrice <= 0) {
      this.removeAddonLineItem('corrosionprotection');
      return;
    }
    const price = this.corrosionProtectionPrice;
    const lineItem: InvoiceItemDisplay = {
      description: 'Corrosion Protection', quantity: 1, unitPrice: price,
      taxRate: this.vatRate, discountPercentage: 0,
      unit: 'pcs', totalPrice: this.calculateItemTotal(1, price, this.vatRate, 0),
      id: this.getAddonItemId('corrosionprotection')
    };
    this.addOrUpdateAddonLineItem('corrosionprotection', lineItem);
  }

  onOver50KmChange() {
    if (!this.over50Km) { this.removeAddonLineItem('over50km'); return; }
    const price = QUOTE_OVER_50KM_PRICE;
    const lineItem: InvoiceItemDisplay = {
      description: 'Travel Surcharge - Over 50km', quantity: 1, unitPrice: price,
      taxRate: this.vatRate, discountPercentage: 0,
      unit: 'pcs', totalPrice: this.calculateItemTotal(1, price, this.vatRate, 0),
      id: this.getAddonItemId('over50km')
    };
    this.addOrUpdateAddonLineItem('over50km', lineItem);
  }

  onShadeplusChange() {
    if (!this.includeShadeplus) { this.removeAddonLineItem('shadeplus'); return; }
    if (!this.selectedModelId)  return;
    if (this.shadePlusOptions.length === 0) return;

    const chosen = this.shadePlusOptions.find(
      o => o.shadePlusId === this.selectedShadePlusId
    ) ?? this.shadePlusOptions[0];

    if (!chosen) return;

    this.selectedShadePlusId          = chosen.shadePlusId;
    this.selectedShadePlusDescription = chosen.description;

    // Single option → always "ShadePlus"; multiple → use chosen description
    const lineDesc = this.shadePlusHasMultiple ? this.stripSurchargePrefix(chosen.description) : 'Shadeplus';

    const addItem = (price: number) => {
      const lineItem: InvoiceItemDisplay = {
        description: lineDesc,
        quantity: 1, unitPrice: price, taxRate: this.vatRate, discountPercentage: 0,
        unit: 'pcs', totalPrice: this.calculateItemTotal(1, price, this.vatRate, 0),
        id: this.getAddonItemId('shadeplus')
      };
      this.addOrUpdateAddonLineItem('shadeplus', lineItem);
    };

    if (this.selectedWidthCm) {
      this.workflowService.getShadePlusOptions(this.selectedModelId, this.selectedWidthCm)
        .pipe(takeUntil(this.destroy$), catchError(() => of({ hasMultiple: false, options: [] })))
        .subscribe(result => {
          const widthOpt = (result.options ?? []).find(
            (o: any) => (o.description ?? '') === chosen.description
          );
          addItem(widthOpt?.price ?? chosen.price);
        });
    } else {
      addItem(chosen.price);
    }
  }

  onShadeplusOptionChange() {
    const chosen = this.shadePlusOptions.find(o => o.shadePlusId === this.selectedShadePlusId);
    if (chosen) this.selectedShadePlusDescription = chosen.description;
    if (this.includeShadeplus) this.onShadeplusChange();
  }

  getShadeplusPrice(): number { return 0; }

  onValanceStyleChange() {
    if (!this.includeValanceStyle) { this.removeAddonLineItem('valance'); this.selectedValanceType = ''; return; }
    if (!this.selectedValanceType || !this.selectedModelId || !this.selectedWidthCm) return;
    this.workflowService.getValanceStylePrice(this.selectedModelId, this.selectedWidthCm)
      .pipe(takeUntil(this.destroy$))
      .subscribe(price => {
        const lineItem: InvoiceItemDisplay = {
          description: 'Valance Style ' + this.selectedValanceType,
          quantity: 1, unitPrice: price, taxRate: this.vatRate, discountPercentage: 0,
          unit: 'pcs', totalPrice: this.calculateItemTotal(1, price, this.vatRate, 0),
          id: this.getAddonItemId('valance')
        };
        this.addOrUpdateAddonLineItem('valance', lineItem);
      });
  }

  onValanceTypeChange() {
    if (this.includeValanceStyle && this.selectedValanceType) this.onValanceStyleChange();
  }

  onWallSealingChange() {
    if (!this.includeWallSealing) { this.removeAddonLineItem('wallsealing'); return; }
    if (!this.selectedModelId || !this.selectedWidthCm) return;
    this.workflowService.getWallSealingProfilePrice(this.selectedModelId, this.selectedWidthCm)
      .pipe(takeUntil(this.destroy$))
      .subscribe(price => {
        const lineItem: InvoiceItemDisplay = {
          description: 'Wall Sealing Profile',
          quantity: 1, unitPrice: price, taxRate: this.vatRate, discountPercentage: 0,
          unit: 'pcs', totalPrice: this.calculateItemTotal(1, price, this.vatRate, 0),
          id: this.getAddonItemId('wallsealing')
        };
        this.addOrUpdateAddonLineItem('wallsealing', lineItem);
      });
  }

  onExtrasChange() {
    if (!this.extrasDescription || this.extrasPrice <= 0) {
      this.removeAddonLineItem('arm');
      return;
    }

    const totalPrice = this.calculateItemTotal(1, this.extrasPrice, this.vatRate, 0);

    const lineItem: InvoiceItemDisplay = {
      description: this.extrasDescription,
      quantity: 1,
      unitPrice: this.extrasPrice,
      taxRate: this.vatRate,
      discountPercentage: 0,
      unit: 'pcs',
      totalPrice: totalPrice,
      id: this.getAddonItemId('arm')
    };

    this.addOrUpdateAddonLineItem('arm', lineItem);
  }

  onFabricCodeChange() {
    if (!this.fabricCode.trim()) {
      this.removeAddonLineItem('fabriccode');
      return;
    }
    const lineItem: InvoiceItemDisplay = {
      description: `Fabric Code: ${this.fabricCode.trim()}`,
      quantity: 1,
      unitPrice: 0,
      taxRate: this.vatRate,
      discountPercentage: 0,
      unit: 'pcs',
      totalPrice: 0,
      id: this.getAddonItemId('fabriccode')
    };
    this.addOrUpdateAddonLineItem('fabriccode', lineItem);
  }

  onMotorChange() {
    if (!this.selectedMotor) {
      this.removeAddonLineItem('motor');
      return;
    }

    const motors = this.motorsSubject$.value;
    const motor = motors.find(m => m.motorId.toString() === this.selectedMotor);
    if (motor) {
      const motorPrice = chargedPrice(motor);   // €0 when ticked "Included in price"
      const totalPrice = this.calculateItemTotal(1, motorPrice, this.vatRate, 0);
      
      const lineItem: InvoiceItemDisplay = {
        description: motor.description,
        quantity: 1,
        unitPrice: motorPrice,
        taxRate: this.vatRate,
        discountPercentage: 0,
        unit: 'pcs',
        totalPrice: totalPrice,
        id: this.getAddonItemId('motor')
      };

      this.addOrUpdateAddonLineItem('motor', lineItem);
    }
  }

  onHeaterChange() {
    if (!this.selectedHeater) {
      this.removeAddonLineItem('heater');
      return;
    }

    const heaters = this.heatersSubject$.value;
    const heater = heaters.find(h => h.heaterId.toString() === this.selectedHeater);
    if (heater) {
      const totalPrice = this.calculateItemTotal(1, heater.price, this.vatRate, 0);
      
      const lineItem: InvoiceItemDisplay = {
        description: heater.description,
        quantity: 1,
        unitPrice: heater.price,
        taxRate: this.vatRate,
        discountPercentage: 0,
        unit: 'pcs',
        totalPrice: totalPrice,
        id: this.getAddonItemId('heater')
      };

      this.addOrUpdateAddonLineItem('heater', lineItem);
    }
  }

  onControlChange() {
    if (!this.selectedControl) { this.removeAddonLineItem('control'); return; }
    const control = this.controlsSubject$.value.find(c => c.controlId.toString() === this.selectedControl);
    if (control) {
      const lineItem: InvoiceItemDisplay = {
        description: control.description,
        quantity: 1, unitPrice: control.price, taxRate: this.vatRate, discountPercentage: 0,
        unit: 'pcs', totalPrice: this.calculateItemTotal(1, control.price, this.vatRate, 0),
        id: this.getAddonItemId('control')
      };
      this.addOrUpdateAddonLineItem('control', lineItem);
    }
  }

  onLightingCassetteChange() {
    if (!this.selectedLightingCassette) { this.removeAddonLineItem('lighting'); return; }
    const cassette = this.lightingCassettesSubject$.value.find(c => c.lightingId.toString() === this.selectedLightingCassette);
    if (cassette) {
      const lineItem: InvoiceItemDisplay = {
        description: this.stripSurchargePrefix(cassette.description),
        quantity: 1, unitPrice: cassette.price, taxRate: this.vatRate, discountPercentage: 0,
        unit: 'pcs', totalPrice: this.calculateItemTotal(1, cassette.price, this.vatRate, 0),
        id: this.getAddonItemId('lighting')
      };
      this.addOrUpdateAddonLineItem('lighting', lineItem);
    }
  }

  onElectricianChange() {
    if (!this.includeElectrician) {
      this.removeAddonLineItem('electrician');
      return;
    }

    const totalPrice = this.calculateItemTotal(1, this.electricianPrice, this.vatRate, 0);
    
    const lineItem: InvoiceItemDisplay = {
      description: 'Electric connection by our Qualified Electrician',
      quantity: 1,
      unitPrice: this.electricianPrice,
      taxRate: this.vatRate,
      discountPercentage: 0,
      unit: 'service',
      totalPrice: totalPrice,
      id: this.getAddonItemId('electrician')
    };

    this.addOrUpdateAddonLineItem('electrician', lineItem);
  }

  /** As in Create Quote: the fee is folded into the awning line (Supply & Fit),
   *  and switching Supply & Fit ↔ Supply Only changes VAT on every line. */
  onInstallationFeeChange() {
    this.removeAddonLineItem('installation');
    if (this.calculatedPrice > 0) {
      this.generateFirstLineItem();
    } else {
      this.supplyFitIncluded = this.installationFee > 0;
    }
    const rate = this.vatRate;
    this.invoiceItemsSubject$.next(this.invoiceItemsSubject$.value.map(i => ({ ...i, taxRate: rate })));
  }

  private calculateItemTotal(quantity: number, unitPrice: number, taxRate: number, discountPercentage: number): number {
    const subtotal = quantity * unitPrice;
    const discount = subtotal * (discountPercentage / 100);
    const taxableAmount = subtotal - discount;
    return taxableAmount;
  }

  onWindSensorChange() {
    if (!this.selectedWindSensor || this.selectedWindSensor === 'No') {
      this.removeAddonLineItem('windsensor');
      return;
    }
    const option = this.windSensorOptions.find(o => o.value === this.selectedWindSensor);
    if (!option) return;
    const price = option.price ?? 0;
    const lineItem: InvoiceItemDisplay = {
      description: `Wind Sensor - ${option.label}`,
      quantity: 1,
      unitPrice: price,
      taxRate: this.vatRate,
      discountPercentage: 0,
      unit: 'pcs',
      totalPrice: this.calculateItemTotal(1, price, this.vatRate, 0),
      id: this.getAddonItemId('windsensor')
    };
    this.addOrUpdateAddonLineItem('windsensor', lineItem);
  }

  private addOrUpdateAddonLineItem(type: string, lineItem: InvoiceItemDisplay) {
    const currentItems = this.invoiceItemsSubject$.value;
    const existingIndex = currentItems.findIndex(item => item.id === lineItem.id);
    
    if (existingIndex !== -1) {
      currentItems[existingIndex] = lineItem;
      this.invoiceItemsSubject$.next([...currentItems]);
    } else {
      const insertIndex = this.getAddonInsertIndex(type);
      currentItems.splice(insertIndex, 0, lineItem);
      this.invoiceItemsSubject$.next([...currentItems]);
    }
  }

  private removeAddonLineItem(type: string) {
    const itemId = this.getAddonItemId(type);
    const currentItems = this.invoiceItemsSubject$.value;
    const index = currentItems.findIndex(item => item.id === itemId);
    if (index !== -1) {
      currentItems.splice(index, 1);
      this.invoiceItemsSubject$.next([...currentItems]);
    }
  }

  private getAddonItemId(type: string): number {
    const typeIds: { [key: string]: number } = {
      'bracket': 100001, 'arm': 100002, 'motor': 100003, 'heater': 100004,
      'electrician': 100005, 'installation': 100006, 'ral': 100007,
      'shadeplus': 100008, 'valance': 100009, 'wallsealing': 100010,
      'lighting': 100011, 'control': 100012, 'framecolour': 100013, 'windsensor': 100014,
      'corrosionprotection': 100015, 'over50km': 100016, 'fabriccode': 100017
    };
    return typeIds[type] || 0;
  }

  private getAddonInsertIndex(type: string): number {
    const typeOrder = ['bracket', 'arm', 'motor', 'heater', 'electrician', 'installation', 'ral', 'shadeplus', 'valance', 'wallsealing', 'lighting', 'control', 'framecolour', 'windsensor', 'corrosionprotection', 'over50km', 'fabriccode'];
    const currentTypeIndex = typeOrder.indexOf(type);
    const currentItems = this.invoiceItemsSubject$.value;
    
    // Bracket lines that came from the quote sit straight after the awning line.
    let insertIndex = 1 + (currentTypeIndex === 0 ? 0 :
      currentItems.filter(item => item.id !== undefined && item.id >= QUOTE_BRACKET_ID_OFFSET).length);
    
    for (let i = 0; i < currentTypeIndex; i++) {
      const existingType = typeOrder[i];
      const exists = currentItems.some(item => item.id === this.getAddonItemId(existingType));
      if (exists) {
        insertIndex++;
      }
    }
    
    return insertIndex;
  }

  private getDefaultDueDate(): string {
    const date = new Date();
    date.setDate(date.getDate() + 30);
    return date.toISOString().split('T')[0];
  }

  addInvoiceItem() {
    const currentItems = this.invoiceItemsSubject$.value;
    currentItems.push({
      description: '',
      quantity: 1,
      unitPrice: 0,
      taxRate: this.vatRate,
      discountPercentage: 0,
      unit: 'pcs',
      totalPrice: 0
    });
    this.invoiceItemsSubject$.next([...currentItems]);
  }

  removeInvoiceItem(index: number) {
    const currentItems = this.invoiceItemsSubject$.value;
    currentItems.splice(index, 1);
    this.invoiceItemsSubject$.next([...currentItems]);
  }

  onQuantityChange(item: InvoiceItemDisplay) {
    const taxRate = item?.taxRate || 0;
    item.totalPrice = this.calculateItemTotal(item.quantity, item.unitPrice, taxRate, item.discountPercentage || 0);
    this.invoiceItemsSubject$.next([...this.invoiceItemsSubject$.value]);
  }

  onItemChange(item: InvoiceItemDisplay) {
    const taxRate = item?.taxRate || 0;
    item.totalPrice = this.calculateItemTotal(item.quantity, item.unitPrice, taxRate, item.discountPercentage || 0);
    this.invoiceItemsSubject$.next([...this.invoiceItemsSubject$.value]);
  }

  generateInvoice() {
    this.ensureDefaultDeliveryFee();
    const items = this.invoiceItemsSubject$.value;
    
    if (!this.workflowId || !this.customerId || items.length === 0 || !this.invoiceDate || !this.dueDate) {
      this.notificationService.error('Please fill in all required fields and ensure at least one invoice item exists');
      return;
    }

    const createDto: CreateInvoiceDto = {
      workflowId:       this.workflowId!,
      customerId:       this.customerId!,
      invoiceDate:      new Date(this.invoiceDate),
      dueDate:          new Date(this.dueDate),
      notes:            this.notes,
      terms:            this.terms,
      windSensorOption: this.selectedWindSensor || undefined,
      fabricCode:       this.fabricCode         || undefined,
      discountType:     this.discountType || undefined,
      discountValue:    this.discountType ? this.discountValue || 0 : undefined,
      includeDeliveryFee: this.includeDeliveryFee,
      invoiceItems: items.map(item => ({
        description: item.description,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        taxRate: item.taxRate ?? this.vatRate,
        discountPercentage: item.discountPercentage || 0,
        unit: item.unit || 'pcs'
      }))
    };

    this.isLoading$.next(true);
    this.notificationService.error('');
    this.notificationService.success('');

    this.invoiceService.createInvoice(createDto)
      .pipe(
        takeUntil(this.destroy$),
        tap(createdInvoice => {
          console.log('Invoice created successfully:', createdInvoice);
          this.notificationService.success(`Invoice ${createdInvoice.invoiceNumber} created successfully!`);
          this.workflowStateService.notifyStepCompleted('invoice');
          
          this.generatePdf(createdInvoice);
          
          if (this.emailToCustomer) {
            this.sendInvoiceEmail(createdInvoice.id);
          }
          
          const { selectedQuoteId, selectedWorkflowId } = this;
          setTimeout(() => {
            // Another quote or workflow was picked meanwhile: leave it alone.
            if (this.selectedQuoteId !== selectedQuoteId || this.selectedWorkflowId !== selectedWorkflowId) return;
            this.resetFormPartial();
            this.cdr.markForCheck();
          }, 2000);
        }),
        catchError(error => {
          console.error('Error creating invoice:', error);
          this.notificationService.error(error.message || 'Error generating invoice. Please try again.');
          return of(null);
        }),
        finalize(() => this.isLoading$.next(false))
      )
      .subscribe();
  }

  private generatePdf(invoice: InvoiceDto) {
    const items = this.invoiceItemsSubject$.value;
    // Same figures as the API: it saves the fee as a "Delivery Fee" line with these items.
    const { subtotal, deliveryFee, totalDiscount, totalTax, total } = this.calcInvoiceTotals(items);

    const pdfData: InvoicePdfData = {
      invoiceNumber: invoice.invoiceNumber,
      invoiceDate: (invoice.invoiceDate instanceof Date) ? 
                   invoice.invoiceDate.toLocaleDateString('en-GB') : 
                   new Date(invoice.invoiceDate).toLocaleDateString('en-GB'),
      dueDate: (invoice.dueDate instanceof Date) ? 
               invoice.dueDate.toLocaleDateString('en-GB') : 
               new Date(invoice.dueDate).toLocaleDateString('en-GB'),
      customerName: this.customerName,
      customerAddress: this.customerAddress || invoice.customerAddress || '',
      customerCity: this.customerCity || '',
      customerPostalCode: this.customerPostalCode || '',
      items: items.map(item => ({
        description: item.description,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        tax: item.taxRate ?? this.vatRate,
        amount: item.totalPrice,
        productItemId: item.productItemId,
        addonId: item.id
      })),
      subtotal: subtotal,
      deliveryFee: deliveryFee,
      discount: totalDiscount > 0 ? totalDiscount : undefined,
      totalTax: totalTax,
      taxRate: this.vatRate,
      total: total,
      terms: this.terms,
      notes: this.notes,
      status: invoice.status,
      amountPaid: invoice.amountPaid || 0,
      amountDue: invoice.amountDue || total,
      allInPricing: true
    };

    this.pdfService.generateInvoicePdf(pdfData);
  }

  private loadCustomerAddress(customerId: number) {
    this.customerService.getCustomerById(customerId)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (customer: Customer) => {
          this.customerName = customer.name ||
            `${customer.firstName ?? ''} ${customer.lastName ?? ''}`.trim() || this.customerName;
          this.customerAddress = [customer.address1, customer.address2, customer.address3]
            .filter(Boolean).join(', ') || this.customerAddress;
          this.customerCity = customer.county || this.customerCity;
          this.customerPostalCode = customer.eircode || this.customerPostalCode;
          this.cdr.markForCheck();
        },
        error: () => this.notificationService.error('Failed to load customer address for the invoice PDF.')
      });
  }

  private sendInvoiceEmail(invoiceId: number) {
    this.invoiceService.sendInvoiceEmail(invoiceId)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: () => {
          console.log('Invoice email sent successfully');
        },
        error: (error) => {
          console.error('Error sending invoice email:', error);
        }
      });
  }

  resetFormPartial() {
    this.invoiceDate = new Date().toISOString().split('T')[0];
    this.dueDate = this.getDefaultDueDate();
    this.notes = '';
    this.terms = 'Payment due within 30 days.\nLate payments subject to interest charges.';
    this.invoiceStatus = 'Draft';
    this.emailToCustomer = false;
    
    // Start empty (total 0), so the same quote is not invoiced twice by accident.
    this.selectedQuote = null;
    this.selectedQuoteId = null;
    this.resetSelections();
    this.invoiceItemsSubject$.next([]);

    this.notificationService.success('');
  }

  close() {
    this.nav.go(['/workflow'], {
      queryParams: {
        customerId: this.customerId,
        customerName: this.customerName
      }
    });
  }
}