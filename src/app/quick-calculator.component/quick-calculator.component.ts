import { Component, HostListener, OnDestroy, OnInit, Output, EventEmitter, Input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { BehaviorSubject, Observable, Subject, forkJoin, takeUntil, tap, catchError, of, switchMap, throwError, finalize } from 'rxjs';
import { map } from 'rxjs/operators';

import {
  WorkflowService,
  FrameColourOption,
  SupplierDto,
  ProductDto,
  ProductTypeDto,
  MotorDto,
  HeaterDto,
  BracketDto,
  LightingCassetteDto,
  ControlDto,
  WorkflowDto
} from '../../service/workflow.service';
import { PdfGenerationService, QuotePdfData } from '../../service/pdf-generation.service';
import { chargedPrice, frameColourLine, nextBracketSelection, nextMotorSelection } from '../../workflow/addon-defaults';
import { addonSelectionsFromLines } from '../../workflow/saved-addons';
import { OptionLookupService, OptionLookupDto } from '../../service/option-lookup.service';
import { NotificationService } from '../../service/notification.service';
import { CreateQuoteDto, CreateQuoteService, ProductItemType } from '../../service/create-quote.service';
import {
  CORROSION_PROTECTION_MULTIPLIER,
  QUOTE_ELECTRICIAN_PRICE, QUOTE_OVER_50KM_PRICE, QUOTE_SUPPLY_ONLY_VAT_RATE, QUOTE_VAT_RATE, formatCmAsMetres,
  VAT_RATE_OPTIONS, autoVatRate, savedVatRateOverride
} from '../../workflow/quote.constants';
import { calculateQuoteTotals, withoutDeliveryFeeLines } from '../../workflow/quote-totals';
import { Customer, CustomerMainViewDto, CustomerService } from '../../service/customer-service';

interface CalculatorItem {
  id?:                number;   // addon slot marker (same as create-quote)
  productItemId?:     number;   // ProductItemType — lets Create Quote restore addon selections
  description:        string;
  quantity:           number;
  unitPrice:          number;
  taxRate:            number;
  discountPercentage: number;
  amount:             number;
}

interface SavedQuote {
  id:            string;
  name:          string;
  savedAt:       string;
  productName:   string;
  items:         CalculatorItem[];
  subtotal:      number;
  totalAmount:   number;
  discountType:  string;
  discountValue: number;
  vatRate:       number;
  /** Delivery fee checkbox; missing on estimates saved before it existed (treated as ticked). */
  includeDeliveryFee?: boolean;
  customerName?: string;
  customerAddress?: string;
  customerCity?: string;
  customerPostalCode?: string;
}

@Component({
  selector: 'app-quick-calculator',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './quick-calculator.component.html',
  styleUrl: './quick-calculator.component.css'
})
export class QuickCalculatorComponent implements OnInit, OnDestroy {
  @Output() closeCalculator = new EventEmitter<void>();
  /** Emits the workflowId a quote was just saved against. */
  @Output() quoteLinked = new EventEmitter<number>();
  @Input() customerName = '';
  @Input() customerId: number | null = null;
  @Input() workflowId: number | null = null;
  @Input() customerEmail = '';
  customerAddress = '';
  customerCity = '';
  customerPostalCode = '';
  customers: CustomerMainViewDto[] = [];
  customerWorkflows: WorkflowDto[] = [];
  selectedCustomerId: number | null = null;
  selectedWorkflowId: number | null = null;
  isAddingCustomer = false;
  isSavingLinkedQuote = false;
  newCustomer = { name: '', email: '', address1: '', address2: '', county: '', eircode: '' };
  readonly createWorkflowOption = 0;

  // ── Observables ───────────────────────────────────────────────────────────
  suppliers$!:            Observable<SupplierDto[]>;
  productTypes$!:         Observable<ProductTypeDto[]>;
  products$!:             Observable<ProductDto[]>;
  brackets$!:             Observable<BracketDto[]>;
  uniqueBrackets$!:       Observable<BracketDto[]>;
  motors$!:               Observable<MotorDto[]>;
  heaters$!:              Observable<HeaterDto[]>;
  lightingCassettes$!:    Observable<LightingCassetteDto[]>;
  controls$!:             Observable<ControlDto[]>;
  availableProjections$!: Observable<number[]>;
  calculatorItems$!:      Observable<CalculatorItem[]>;

  subtotal$!:      Observable<number>;
  deliveryFee$!:   Observable<number>;
  /**
   * The separate delivery fee is switched off (same as Create / Final Quote): the €950
   * delivery & installation fee is entered as the Installation Fee and is already inside
   * line 1, so adding it again under the totals charged it twice. Always false.
   */
  get includeDeliveryFee(): boolean { return false; }
  set includeDeliveryFee(_value: boolean) { /* no separate delivery fee */ }
  itemDiscount$!:  Observable<number>;
  quoteDiscount$!: Observable<number>;
  totalTax$!:      Observable<number>;
  totalAmount$!:   Observable<number>;
  hasItems$!:      Observable<boolean>;

  // ── State subjects ────────────────────────────────────────────────────────
  private suppliersSubject$         = new BehaviorSubject<SupplierDto[]>([]);
  private productTypesSubject$      = new BehaviorSubject<ProductTypeDto[]>([]);
  private productsSubject$          = new BehaviorSubject<ProductDto[]>([]);
  private bracketsSubject$          = new BehaviorSubject<BracketDto[]>([]);
  private motorsSubject$            = new BehaviorSubject<MotorDto[]>([]);
  private heatersSubject$           = new BehaviorSubject<HeaterDto[]>([]);
  private lightingCassettesSubject$ = new BehaviorSubject<LightingCassetteDto[]>([]);
  private controlsSubject$          = new BehaviorSubject<ControlDto[]>([]);
  private projectionsSubject$       = new BehaviorSubject<number[]>([]);
  private calculatorItemsSubject$   = new BehaviorSubject<CalculatorItem[]>([]);

  // ── Product selection ─────────────────────────────────────────────────────
  selectedSupplierId:    number | null = null;
  selectedProductTypeId: number | null = null;
  selectedProductId:     number | null = null;
  selectedProductName:   string = '';

  // ── Dimensions ────────────────────────────────────────────────────────────
  enteredWidthCm:  number | null = null;   // what the user types
  selectedWidthCm: number | null = null;   // floor-tier resolved for pricing
  selectedAwning:  number | null = null;
  calculatedPrice: number = 0;
  dimensionError  = '';
  widthError      = '';
  private _standardWidths: number[] = [];

  // ── Brackets (multi-select) ───────────────────────────────────────────────
  selectedBrackets:    string[] = [];
  bracketDropdownOpen: boolean  = false;

  // ── Addons ────────────────────────────────────────────────────────────────
  selectedMotor:            string  = '';
  selectedHeater:           string  = '';
  selectedLightingCassette: string  = '';
  selectedControl:          string  = '';
  includeElectrician:       boolean = false;
  electricianPrice:         number  = QUOTE_ELECTRICIAN_PRICE;
  installationFee:          number  = 0;

  readonly vatRateOptions = VAT_RATE_OPTIONS;
  /** Rate picked in the VAT dropdown; null = automatic (13.5% Supply & Fit, 23% Supply Only). */
  vatRateOverride: number | null = null;
  /** Same rule as Create Quote: 13.5% when supplied & fitted, 23% for supply only. */
  get autoVatRate(): number {
    const items = this.calculatorItemsSubject$.value;
    return autoVatRate(this.installationFee > 0 || /supply & fit/i.test(items[0]?.description ?? ''));
  }
  get vatRate(): number {
    return this.vatRateOverride ?? this.autoVatRate;
  }

  /** VAT dropdown: picking the automatic rate goes back to following Supply & Fit / Supply Only. */
  onVatRateChange(rate: number): void {
    this.vatRateOverride = rate === this.autoVatRate ? null : rate;
    const vat = this.vatRate;
    this.calculatorItemsSubject$.next(this.calculatorItemsSubject$.value.map(i => ({ ...i, taxRate: vat })));
  }

  // Extras (free-text)
  extrasDescription: string = '';
  extrasPrice:       number = 0;
  fabricCode:        string = '';

  // Wind Sensor
  windSensorOptions:  OptionLookupDto[] = [];
  selectedWindSensor: string = '';

  // RAL / Frame Colour
  includeRalSurcharge     = false;
  hasRalSurcharge         = false;
  hasFrameColour          = false;
  frameColourOptions:     FrameColourOption[] = [];
  selectedRalType:        '' | 'standard' | 'nonstandard' = '';
  ralCustomCode           = '';
  selectedFrameColourId:  number | null = null;
  frameColourDropdownOpen = false;

  // Corrosion Protection
  includeCorrosionProtection = false;
  corrosionProtectionPrice   = 0;

  // Over 50 km
  over50Km = false;

  // ShadePlus
  includeShadeplus     = false;
  hasShadePlus         = false;
  shadePlusHasMultiple = false;
  shadePlusAllRows: { shadePlusId: number; description: string; widthCm: number; price: number }[] = [];
  shadePlusOptions: { shadePlusId: number; description: string; price: number }[] = [];
  selectedShadePlusId: number | null = null;
  selectedShadePlusDescription = '';

  // Valance Style
  includeValanceStyle  = false;
  hasValanceStyle      = false;
  selectedValanceType  = '';

  // Wall Sealing
  includeWallSealing = false;
  hasWallSealing     = false;

  // ── Quote-level discount ──────────────────────────────────────────────────
  discountType:  string = '';
  discountValue: number = 0;

  // ── Saved quotes (localStorage) ──────────────────────────────────────────
  savedQuotes: SavedQuote[] = [];
  private readonly STORAGE_KEY = 'quick_calculator_saved_quotes';

  private destroy$ = new Subject<void>();

  constructor(
    private workflowService:     WorkflowService,
    private pdfService:          PdfGenerationService,
    private optionLookupService: OptionLookupService,
    private notificationService: NotificationService,
    private createQuoteService: CreateQuoteService,
    private customerService: CustomerService
  ) {}

  ngOnInit() {
    this.initializeObservables();
    this.loadSuppliers();
    this.loadWindSensorOptions();
    this.loadSavedQuotes();
    this.loadCustomers();
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent) {
    const target = event.target as HTMLElement;
    if (!target.closest('.custom-dropdown')) {
      this.bracketDropdownOpen     = false;
      this.frameColourDropdownOpen = false;
    }
  }

  // ── Observable setup ──────────────────────────────────────────────────────

  private initializeObservables() {
    this.suppliers$            = this.suppliersSubject$.asObservable();
    this.productTypes$         = this.productTypesSubject$.asObservable();
    this.products$             = this.productsSubject$.asObservable();
    this.brackets$             = this.bracketsSubject$.asObservable();
    this.uniqueBrackets$       = this.brackets$.pipe(
      map(brackets => {
        const seen = new Set<string>();
        return brackets.filter(b => {
          if (seen.has(b.bracketName)) return false;
          seen.add(b.bracketName);
          return true;
        });
      })
    );
    this.motors$               = this.motorsSubject$.asObservable();
    this.heaters$              = this.heatersSubject$.asObservable();
    this.lightingCassettes$    = this.lightingCassettesSubject$.asObservable();
    this.controls$             = this.controlsSubject$.asObservable();
    this.availableProjections$ = this.projectionsSubject$.asObservable();
    this.calculatorItems$      = this.calculatorItemsSubject$.asObservable();
    this.hasItems$             = this.calculatorItems$.pipe(map(items => items.length > 0));

    // No separate delivery fee: it is part of the Installation Fee inside line 1.
    const totals$ = this.calculatorItems$.pipe(
      map(items => this.calcTotals(items, this.discountType, this.discountValue, this.vatRate)));
    this.subtotal$      = totals$.pipe(map(t => t.subtotal));
    this.deliveryFee$   = totals$.pipe(map(t => t.deliveryFee));
    this.itemDiscount$  = totals$.pipe(map(t => t.itemDisc));
    this.quoteDiscount$ = totals$.pipe(map(t => t.quoteDisc));
    this.totalTax$      = totals$.pipe(map(t => t.totalTax));
    this.totalAmount$   = totals$.pipe(map(t => t.total));
  }

  // ── Loaders ───────────────────────────────────────────────────────────────

  private loadSuppliers() {
    this.workflowService.getAllSuppliers()
      .pipe(takeUntil(this.destroy$), tap(s => this.suppliersSubject$.next(s)), catchError(() => of([])))
      .subscribe();
  }

  private loadWindSensorOptions() {
    this.optionLookupService.getByCategory('WindSensor')
      .pipe(takeUntil(this.destroy$), catchError(() => of([])))
      .subscribe(opts => { this.windSensorOptions = opts; });
  }

  private loadCustomers() {
    this.customerService.getAllCustomers()
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: customers => {
          this.customers = customers;
          if (this.customerId) {
            this.selectedCustomerId = this.customerId;
            this.onCustomerChange();
          }
        },
        error: () => this.notificationService.error('Failed to load customers.')
      });
  }

  onCustomerChange() {
    this.customerWorkflows = [];
    this.selectedWorkflowId = null;
    if (!this.selectedCustomerId) return;
    const customerId = this.selectedCustomerId;

    this.customerService.getCustomerById(customerId)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: customer => {
          if (this.selectedCustomerId === customerId) this.populateCustomerDetails(customer);
        },
        error: () => this.notificationService.error('Failed to load customer details.')
      });

    this.workflowService.getWorkflowsForCustomer(customerId)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: workflows => {
          if (this.selectedCustomerId !== customerId) return;
          this.customerWorkflows = workflows;
          if (this.workflowId && workflows.some(workflow => workflow.workflowId === this.workflowId)) {
            this.selectedWorkflowId = this.workflowId;
          } else if (workflows.length === 1) {
            this.selectedWorkflowId = workflows[0].workflowId;
          }
          this.onWorkflowSelect();
        },
        error: () => this.notificationService.error('Failed to load customer workflows.')
      });
  }

  /**
   * Prefills supplier / product type / product from the selected workflow so the
   * calculator prices the same product the workflow (and Create Quote) uses.
   * Skipped once items have been added, so a workflow switch never wipes work.
   */
  onWorkflowSelect() {
    if (this.calculatorItemsSubject$.value.length) return;
    const workflow = this.customerWorkflows.find(w => w.workflowId === this.selectedWorkflowId);
    if (workflow) this.applyWorkflowProduct(workflow);
  }

  private applyWorkflowProduct(workflow: WorkflowDto) {
    const { supplierId, productTypeId, productId } = workflow;
    if (!supplierId || !productTypeId || !productId) return;
    if (this.selectedSupplierId === supplierId &&
        this.selectedProductTypeId === productTypeId &&
        this.selectedProductId === productId) return;

    this.selectedSupplierId    = supplierId;
    this.selectedProductTypeId = null;
    this.selectedProductId     = null;
    this.selectedProductName   = '';
    this.productTypesSubject$.next([]);
    this.productsSubject$.next([]);
    this.resetCalculator();

    forkJoin([
      this.workflowService.getAllProductTypesForSupplier(supplierId).pipe(catchError(() => of([]))),
      this.workflowService.getAllProductsBySupplier(supplierId, productTypeId).pipe(catchError(() => of([])))
    ])
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: ([types, products]) => {
          // User picked something else while loading — don't overwrite it.
          if (this.selectedSupplierId !== supplierId || this.selectedProductTypeId !== null) return;
          this.productTypesSubject$.next(types);
          this.productsSubject$.next(products);
          if (!types.some(t => t.productTypeId === productTypeId)) return;
          this.selectedProductTypeId = productTypeId;
          if (!products.some(p => p.productId === productId)) return;
          this.selectedProductId = productId;
          this.onProductChange();
        },
        error: () => this.notificationService.error('Failed to load the workflow product.')
      });
  }

  private populateCustomerDetails(customer: Customer) {
    this.customerName = customer.name ||
      `${customer.firstName ?? ''} ${customer.lastName ?? ''}`.trim() || this.customerName;
    this.customerEmail = customer.email || this.customerEmail;
    this.customerAddress = [customer.address1, customer.address2, customer.address3]
      .filter(Boolean).join(', ');
    this.customerCity = customer.county ?? '';
    this.customerPostalCode = customer.eircode ?? '';
  }

  private getOrCreateWorkflow(customerId: number): Observable<WorkflowDto> {
    if (!this.selectedSupplierId || !this.selectedProductTypeId || !this.selectedProductId) {
      return throwError(() => new Error('Select a supplier, product type, and product to create a workflow.'));
    }

    const supplier = this.suppliersSubject$.value.find(item => item.supplierId === this.selectedSupplierId);
    const productType = this.productTypesSubject$.value.find(item => item.productTypeId === this.selectedProductTypeId);
    const product = this.productsSubject$.value.find(item => item.productId === this.selectedProductId);
    if (!supplier || !productType || !product) {
      return throwError(() => new Error('The selected product details are incomplete. Please reselect the product.'));
    }

    const workflowName = `${productType.description} - ${product.productName}`;
    const workflow: WorkflowDto = {
      workflowId: 0,
      workflowName,
      productName: product.productName,
      description: `${supplier.supplierName} - ${workflowName}`,
      initialEnquiry: false,
      createQuotation: true,
      inviteShowRoomVisit: false,
      setupSiteVisit: false,
      invoiceSent: false,
      initialEnquiryCompleted: false,
      createQuotationCompleted: false,
      inviteShowRoomCompleted: false,
      setupSiteVisitCompleted: false,
      invoiceSentCompleted: false,
      hasDependencies: false,
      dateAdded: new Date().toISOString(),
      addedBy: 'Quick Quote',
      customerId,
      supplierId: supplier.supplierId,
      productId: product.productId,
      productTypeId: productType.productTypeId,
      companyId: 0
    };

    return this.workflowService.createWorkflow(workflow).pipe(
      switchMap(() => this.workflowService.getWorkflowsForCustomer(customerId)),
      map(workflows => {
        const createdWorkflow = [...workflows]
          .filter(item =>
            item.productId === product.productId &&
            item.supplierId === supplier.supplierId &&
            item.productTypeId === productType.productTypeId
          )
          .sort((a, b) => Date.parse(String(b.dateAdded)) - Date.parse(String(a.dateAdded)))[0];
        if (!createdWorkflow) throw new Error('Workflow was created but could not be reloaded.');
        return createdWorkflow;
      })
    );
  }

  linkQuoteToCustomer() {
    if (this.isSavingLinkedQuote) return;
    if (!this.calculatorItemsSubject$.value.length) {
      this.notificationService.error('Add at least one quote item before linking this quote.');
      return;
    }
    if (!this.isAddingCustomer && !this.selectedCustomerId) {
      this.notificationService.error('Select an existing customer or choose Add New Customer.');
      return;
    }
    if (this.isAddingCustomer && !this.newCustomer.name.trim()) {
      this.notificationService.error('Enter the customer name before continuing.');
      return;
    }
    if ((this.isAddingCustomer || this.selectedWorkflowId === this.createWorkflowOption) &&
        (!this.selectedSupplierId || !this.selectedProductTypeId || !this.selectedProductId)) {
      this.notificationService.error('Select a supplier, product type, and product to create a workflow.');
      return;
    }
    if (!this.isAddingCustomer && this.selectedWorkflowId === null) {
      this.notificationService.error('Select a workflow or choose to create one from the selected product.');
      return;
    }

    this.ensureDefaultDeliveryFee();
    this.isSavingLinkedQuote = true;
    let operationStage = 'customer';
    const shouldCreateWorkflow = this.isAddingCustomer || this.selectedWorkflowId === this.createWorkflowOption;
    const customer$: Observable<Customer | null> = this.isAddingCustomer
      ? this.customerService.addCompanyWithContact({
          name: this.newCustomer.name.trim(),
          email: this.newCustomer.email.trim(),
          address1: this.newCustomer.address1.trim(),
          address2: this.newCustomer.address2.trim(),
          county: this.newCustomer.county.trim(),
          eircode: this.newCustomer.eircode.trim(),
          contacts: []
        }).pipe(tap(customer => {
          this.selectedCustomerId = customer.customerId;
          this.selectedWorkflowId = this.createWorkflowOption;
          this.isAddingCustomer = false;
          this.customerWorkflows = [];
          this.populateCustomerDetails(customer);
          this.customerEmail = customer.email || this.newCustomer.email.trim();
        }))
      : of<Customer | null>(null);

    customer$.pipe(
      switchMap(createdCustomer => {
        const customerId = createdCustomer?.customerId ?? this.selectedCustomerId;
        if (!customerId) return throwError(() => new Error('No customer is selected.'));

        operationStage = 'workflow';
        if (shouldCreateWorkflow) {
          return this.getOrCreateWorkflow(customerId).pipe(map(workflow => ({ customerId, workflow })));
        }

        return this.workflowService.getWorkflowsForCustomer(customerId).pipe(
          switchMap(workflows => {
            const workflow = workflows.find(item => item.workflowId === this.selectedWorkflowId);
            return workflow
              ? of({ customerId, workflow })
              : throwError(() => new Error('The selected workflow is no longer available. Reload the customer workflows.'));
          })
        );
      }),
      switchMap(({ customerId, workflow }) => {
        operationStage = 'quote';
        this.selectedWorkflowId = workflow.workflowId;
        this.customerWorkflows = [
          ...this.customerWorkflows.filter(item => item.workflowId !== workflow.workflowId),
          workflow
        ];
        return this.createQuoteService.createQuote(this.buildCreateQuoteDto(customerId, workflow.workflowId));
      }),
      takeUntil(this.destroy$),
      finalize(() => {
        this.isSavingLinkedQuote = false;
      })
    ).subscribe({
      next: quote => {
        this.notificationService.success(`Quote ${quote.quoteNumber} saved and linked to ${this.customerName || 'the customer'}.`);
        if (this.selectedWorkflowId && this.selectedWorkflowId !== this.createWorkflowOption) {
          this.quoteLinked.emit(this.selectedWorkflowId);
        }
        this.resetCalculator();
      },
      error: error => {
        const message = operationStage === 'customer'
          ? (error?.message?.includes('already exists') ? error.message : 'Failed to create customer.')
          : operationStage === 'workflow'
            ? (error?.message || 'Failed to create or load workflow.')
            : 'Customer and workflow are linked, but saving the quote failed. Select them and try again.';
        this.notificationService.error(message);
      }
    });
  }

  private buildCreateQuoteDto(customerId: number, workflowId: number): CreateQuoteDto {
    return {
      customerId,
      workflowId,
      quoteDate: new Date().toISOString().split('T')[0],
      followUpDate: this.getFollowUpDate(),
      notes: 'Created from Quick Price Calculator',
      terms: 'Quote Valid for 60 days from date of issue.\nPrices based on site survey.',
      discountType: this.discountType || undefined,
      discountValue: this.discountType ? this.discountValue : undefined,
      windSensorOption: this.selectedWindSensor || undefined,
      fabricCode: this.fabricCode || undefined,
      includeDeliveryFee: this.includeDeliveryFee,
      quoteItems: this.calculatorItemsSubject$.value.map(item => ({
        description: item.description,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        taxRate: item.taxRate,
        discountPercentage: item.discountPercentage,
        productItemId: item.productItemId
      }))
    };
  }

  customerLabel(customer: CustomerMainViewDto): string {
    return customer.contactName || customer.companyName || `Customer ${customer.customerId}`;
  }

  startAddingCustomer() {
    this.isAddingCustomer = true;
    this.selectedCustomerId = null;
    this.selectedWorkflowId = this.createWorkflowOption;
    this.customerWorkflows = [];
    this.customerName = '';
    this.customerEmail = '';
    this.customerAddress = '';
    this.customerCity = '';
    this.customerPostalCode = '';
    this.newCustomer = { name: '', email: '', address1: '', address2: '', county: '', eircode: '' };
  }

  useExistingCustomer() {
    this.isAddingCustomer = false;
    this.selectedWorkflowId = null;
    this.newCustomer = { name: '', email: '', address1: '', address2: '', county: '', eircode: '' };
  }

  startCreatingWorkflow() {
    if (this.isAddingCustomer || !this.selectedCustomerId) return;
    this.selectedWorkflowId = this.createWorkflowOption;
  }

  // ── Product selection handlers ────────────────────────────────────────────

  onSupplierChange() {
    if (!this.selectedSupplierId) return;
    this.selectedProductTypeId = null;
    this.selectedProductId = null;
    this.productTypesSubject$.next([]);
    this.productsSubject$.next([]);
    this.workflowService.getAllProductTypesForSupplier(this.selectedSupplierId)
      .pipe(takeUntil(this.destroy$), tap(t => this.productTypesSubject$.next(t)), catchError(() => of([])))
      .subscribe();
    this.resetCalculator();
  }

  onProductTypeChange() {
    if (!this.selectedSupplierId || !this.selectedProductTypeId) return;
    this.selectedProductId = null;
    this.productsSubject$.next([]);
    this.workflowService.getAllProductsBySupplier(this.selectedSupplierId, this.selectedProductTypeId)
      .pipe(takeUntil(this.destroy$), tap(p => this.productsSubject$.next(p)), catchError(() => of([])))
      .subscribe();
    this.resetCalculator();
  }

  onProductChange() {
    if (!this.selectedProductId) return;
    const product = this.productsSubject$.value.find(p => p.productId === this.selectedProductId);
    if (product) this.selectedProductName = product.productName;
    this.loadProductWidthsAndProjections();
    this.loadProductAddons();
    this.resetCalculator();
  }

  private loadProductWidthsAndProjections() {
    if (!this.selectedProductId) return;
    const id = this.selectedProductId;
    this.workflowService.getStandardWidthsForProduct(id)
      .pipe(takeUntil(this.destroy$), map(w => w.sort((a, b) => a - b)), catchError(() => of([])))
      .subscribe(w => {
        this._standardWidths = w;
        // Re-resolve in case user already typed a width before this API returned
        if (this.enteredWidthCm) {
          this.selectedWidthCm = this.resolveCeilingWidth(this.enteredWidthCm);
          this.checkAndGenerateFirstLineItem();
        }
      });
    this.workflowService.getProjectionWidthsForProduct(id)
      .pipe(takeUntil(this.destroy$), map(p => p.sort((a, b) => a - b)), tap(v => this.projectionsSubject$.next(v)), catchError(() => of([])))
      .subscribe();
  }

  /** Rounds UP to the next standard width — same as Create Quote. */
  private resolveCeilingWidth(entered: number | null): number | null {
    if (!entered || entered <= 0) return null;
    const widths = this._standardWidths;
    if (!widths.length) return null;
    const sorted = [...widths].sort((a, b) => a - b);
    return sorted.find(w => w >= entered) ?? null;
  }

  private loadProductAddons() {
    if (!this.selectedProductId) return;
    const id = this.selectedProductId;

    // Reset availability flags so stale data from prior product doesn't linger
    this.hasRalSurcharge      = false;
    this.hasFrameColour       = false;
    this.frameColourOptions   = [];
    this.selectedFrameColourId = null;
    this.selectedRalType = '';
    this.ralCustomCode = '';
    this.frameColourDropdownOpen = false;
    this.removeAddonItem('framecolour');
    this.hasShadePlus    = false;
    this.hasValanceStyle = false;
    this.hasWallSealing  = false;
    this.shadePlusOptions = [];
    this.shadePlusAllRows = [];
    this.shadePlusHasMultiple = false;
    this.selectedShadePlusId = null;
    this.selectedShadePlusDescription = '';
    this.includeShadeplus = false;
    this.removeAddonItem('shadeplus');

    this.workflowService.hasNonStandardRALColours(id)
      .pipe(takeUntil(this.destroy$)).subscribe(v => this.hasRalSurcharge = v);

    this.workflowService.hasFrameColour(id)
      .pipe(takeUntil(this.destroy$)).subscribe(v => {
        this.hasFrameColour = v;
        if (v) {
          this.workflowService.getFrameColourOptions(id)
            .pipe(takeUntil(this.destroy$), catchError(() => of([])))
            .subscribe(opts => { this.frameColourOptions = opts; });
        }
      });

    this.workflowService.getShadePlusOptions(id, 0)
      .pipe(takeUntil(this.destroy$), catchError(() => of({ hasMultiple: false, options: [] })))
      .subscribe(result => {
        const opts = result.options ?? [];
        this.hasShadePlus         = opts.length > 0;
        this.shadePlusHasMultiple = result.hasMultiple;
        this.shadePlusAllRows = opts.map(o => ({
          shadePlusId: o.shadePlusId,
          description: o.description ?? '',
          widthCm:     (o as any).widthCm ?? 0,
          price:       o.price
        }));
        const seen = new Set<string>();
        this.shadePlusOptions = opts
          .filter(o => {
            const key = o.description ?? '';
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          })
          .map(o => ({ shadePlusId: o.shadePlusId, description: o.description ?? '', price: o.price }));
        if (this.shadePlusOptions.length > 0) {
          this.selectedShadePlusId = this.shadePlusOptions[0].shadePlusId;
          this.selectedShadePlusDescription = this.shadePlusOptions[0].description;
        }
      });

    this.workflowService.hasValanceStyles(id)
      .pipe(takeUntil(this.destroy$)).subscribe(v => this.hasValanceStyle = v);
    this.workflowService.hasWallSealingProfiles(id)
      .pipe(takeUntil(this.destroy$)).subscribe(v => this.hasWallSealing = v);

    this.reloadArmTypeDependents();
    this.workflowService.getHeatersForProduct(id)
      .pipe(takeUntil(this.destroy$), tap(v => this.heatersSubject$.next(v)), catchError(() => of([]))).subscribe();
    this.workflowService.getLightingCassettesForProduct(id)
      .pipe(takeUntil(this.destroy$), tap(v => this.lightingCassettesSubject$.next(v)), catchError(() => of([]))).subscribe();
    this.workflowService.getControlsForProduct(id)
      .pipe(takeUntil(this.destroy$), tap(v => this.controlsSubject$.next(v)), catchError(() => of([]))).subscribe();
  }

  /** Bracket / motor the screen pre-selected itself, so a new width can swap it for that width's default. */
  private autoBrackets: string[] = [];
  private autoMotor = '';

  private reloadArmTypeDependents() {
    if (!this.selectedProductId) return;
    const productId = this.selectedProductId;

    if (this.selectedWidthCm && this.selectedAwning) {
      this.workflowService.getArmTypeForProjection(productId, this.selectedWidthCm, this.selectedAwning)
        .pipe(takeUntil(this.destroy$), catchError(() => of(null)))
        .subscribe(armTypeId => {
          if (armTypeId == null) return;
          this.loadBracketsAndMotors(productId, armTypeId);
        });
    } else {
      this.loadBracketsAndMotors(productId, 1);
    }
  }

  /** Brackets and motors for the arm type, pre-selecting its Default (ticked in Configuration). */
  private loadBracketsAndMotors(productId: number, armTypeId: number) {
    this.workflowService.getBracketsForProduct(productId, armTypeId)
      .pipe(takeUntil(this.destroy$), catchError(() => of([])))
      .subscribe(brackets => {
        this.bracketsSubject$.next(brackets);
        const next = nextBracketSelection(brackets, armTypeId, this.selectedBrackets, this.autoBrackets);
        this.selectedBrackets = next.selected;
        this.autoBrackets = next.auto;
        this.onBracketChange();
      });
    this.workflowService.getMotorsForProduct(productId, armTypeId)
      .pipe(takeUntil(this.destroy$), catchError(() => of([])))
      .subscribe(motors => {
        this.motorsSubject$.next(motors);
        const next = nextMotorSelection(motors, armTypeId, this.selectedMotor, this.autoMotor);
        this.selectedMotor = next.selected;
        this.autoMotor = next.auto;
        this.onMotorChange();
      });
  }

  // ── Dimension handlers ────────────────────────────────────────────────────

  onWidthInput() {
    if (!this.enteredWidthCm || this.enteredWidthCm <= 0) {
      this.selectedWidthCm = null;
      this.refreshCorrosionProtectionPrice();
      this.widthError = '';
      return;
    }

    const widths = this._standardWidths;
    if (widths.length) {
      const sorted = [...widths].sort((a, b) => a - b);
      const minW = sorted[0];
      const maxW = sorted[sorted.length - 1];

      if (this.enteredWidthCm > maxW) {
        this.widthError = `Width ${this.enteredWidthCm}cm exceeds the maximum of ${maxW}cm (${(maxW / 100).toFixed(0)}m).`;
        this.selectedWidthCm = null;
        this.refreshCorrosionProtectionPrice();
        this.dimensionError = '';
        this.removeFirstDimensionLineItem();
        return;
      }

      if (this.enteredWidthCm < minW) {
        this.widthError = `Width ${this.enteredWidthCm}cm is below the minimum of ${minW}cm (${(minW / 100).toFixed(0)}m).`;
        this.selectedWidthCm = null;
        this.refreshCorrosionProtectionPrice();
        this.dimensionError = '';
        this.removeFirstDimensionLineItem();
        return;
      }
    }

    this.widthError = '';
    this.selectedWidthCm = this.resolveCeilingWidth(this.enteredWidthCm);
    this.reloadArmTypeDependents();
    this.checkAndGenerateFirstLineItem();
    if (this.includeRalSurcharge) this.onRalSurchargeChange();
    if (this.includeShadeplus)    this.onShadeplusChange();
    if (this.includeValanceStyle) this.onValanceStyleChange();
    if (this.includeWallSealing)  this.onWallSealingChange();
    if (this.selectedFrameColourId !== null || this.selectedRalType === 'nonstandard') this.onFrameColourChange();
  }

  onAwningChange() {
    this.reloadArmTypeDependents();
    this.checkAndGenerateFirstLineItem();
  }

  private checkAndGenerateFirstLineItem() {
    this.refreshCorrosionProtectionPrice();
    if (!this.enteredWidthCm || !this.selectedWidthCm || !this.selectedAwning || !this.selectedProductId) return;
    const projcm = this.selectedAwning;
    this.workflowService.getProjectionPriceForProduct(this.selectedProductId, this.selectedWidthCm, projcm)
      .pipe(takeUntil(this.destroy$), catchError(() => of(0)))
      .subscribe(price => {
        if (!price || price <= 0) {
          const wm = (this.enteredWidthCm! / 100).toFixed(2).replace(/\.?0+$/, '');
          const pm = (projcm / 100).toFixed(0);
          this.dimensionError =
            `No pricing found for ${wm}m wide × ${pm}m projection. ` +
            `This combination is not available — please choose a different width or projection.`;
          this.calculatedPrice = 0;
          this.removeFirstDimensionLineItem();
        } else {
          this.dimensionError = '';
          this.calculatedPrice = price;
          this.generateFirstLineItem();
        }
      });
  }

  private removeFirstDimensionLineItem() {
    const current = this.calculatorItemsSubject$.value;
    if (current.length > 0 && current[0].description.includes('wide x')) {
      this.calculatorItemsSubject$.next(current.slice(1));
    }
  }

  private generateFirstLineItem() {
    if (!this.enteredWidthCm || !this.selectedAwning || !this.selectedProductName) return;
    const widthM      = (this.enteredWidthCm / 100).toFixed(2).replace(/\.?0+$/, '') + 'm';
    // Keep decimals (150cm → "1.5m") — Create Quote parses the size back from this text.
    const projectionM = formatCmAsMetres(this.selectedAwning);
    const suffix      = this.installationFee > 0 ? 'Supply & Fit' : 'Supply Only';
    const description = `${this.selectedProductName} closed cassette awning ${widthM} wide x ${projectionM} projection ${suffix}`;
    const unitPrice   = this.calculatedPrice + (this.installationFee || 0);
    const item        = this.makeItem(description, 1, unitPrice);
    const current     = this.calculatorItemsSubject$.value;
    if (current.length > 0 && current[0].description.includes('wide x')) {
      current[0] = item; this.calculatorItemsSubject$.next([...current]);
    } else {
      this.calculatorItemsSubject$.next([item, ...current]);
    }
    this.ensureDefaultDeliveryFee();
  }

  /**
   * The delivery fee is not a line item: it is shown under the totals (as on Create
   * Quote) and the API adds it when a linked quote is saved. Drops legacy
   * "Delivery Fee" lines, e.g. from estimates saved before the change.
   */
  private ensureDefaultDeliveryFee() {
    const items = this.calculatorItemsSubject$.value;
    const cleaned = withoutDeliveryFeeLines(items);
    if (cleaned.length !== items.length) this.calculatorItemsSubject$.next(cleaned);
  }

  // ── Bracket multi-select ──────────────────────────────────────────────────

  toggleBracketDropdown() { this.bracketDropdownOpen = !this.bracketDropdownOpen; }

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

  // ── Addon handlers ────────────────────────────────────────────────────────

  onBracketChange() {
    this.removeAllBracketItems();
    if (!this.selectedBrackets.length) return;
    const allBrackets = this.bracketsSubject$.value;
    const seen = new Set<string>();
    const selected = allBrackets.filter(b => {
      if (!this.selectedBrackets.includes(b.bracketName)) return false;
      if (seen.has(b.bracketName)) return false;
      seen.add(b.bracketName);
      return true;
    });
    if (selected.length === 0) return;
    const items = this.calculatorItemsSubject$.value;
    let insertIdx = 1;
    selected.forEach(b => {
      const price = b.isPriceIgnored ? 0 : b.price;
      const item = this.makeItem(this.stripSurchargePrefix(b.bracketName), 1, price, 200000 + b.bracketId);
      item.productItemId = ProductItemType.Brackets;
      items.splice(insertIdx, 0, item);
      insertIdx++;
    });
    this.calculatorItemsSubject$.next([...items]);
  }

  private removeAllBracketItems() {
    const items = this.calculatorItemsSubject$.value;
    const filtered = items.filter(i => !i.id || i.id < 200000);
    if (filtered.length !== items.length) this.calculatorItemsSubject$.next(filtered);
  }

  onMotorChange() {
    if (!this.selectedMotor) { this.removeAddonItem('motor'); return; }
    const m = this.motorsSubject$.value.find(x => x.motorId.toString() === this.selectedMotor);
    if (m) this.addOrUpdateAddonItem('motor', this.makeItem(m.description, 1, chargedPrice(m), this.getAddonItemId('motor')));
  }

  onHeaterChange() {
    if (!this.selectedHeater) { this.removeAddonItem('heater'); return; }
    const h = this.heatersSubject$.value.find(x => x.heaterId.toString() === this.selectedHeater);
    if (h) this.addOrUpdateAddonItem('heater', this.makeItem(h.description, 1, h.price, this.getAddonItemId('heater')));
  }

  onLightingCassetteChange() {
    if (!this.selectedLightingCassette) { this.removeAddonItem('lighting'); return; }
    const c = this.lightingCassettesSubject$.value.find(x => x.lightingId.toString() === this.selectedLightingCassette);
    if (c) this.addOrUpdateAddonItem('lighting', this.makeItem(this.stripSurchargePrefix(c.description), 1, c.price, this.getAddonItemId('lighting')));
  }

  onControlChange() {
    if (!this.selectedControl) { this.removeAddonItem('control'); return; }
    const c = this.controlsSubject$.value.find(x => x.controlId.toString() === this.selectedControl);
    if (c) this.addOrUpdateAddonItem('control', this.makeItem(c.description, 1, c.price, this.getAddonItemId('control')));
  }

  onElectricianChange() {
    if (!this.includeElectrician) { this.removeAddonItem('electrician'); return; }
    this.addOrUpdateAddonItem('electrician',
      this.makeItem('Electric connection by our Qualified Electrician', 1, this.electricianPrice, this.getAddonItemId('electrician')));
  }

  onInstallationFeeChange() {
    this.removeAddonItem('installation');
    this.generateFirstLineItem();
    // Supply-only ↔ supply & fit changes the VAT rate for every line (as in Create Quote)
    const rate = this.vatRate;
    this.calculatorItemsSubject$.next(this.calculatorItemsSubject$.value.map(i => ({ ...i, taxRate: rate })));
  }

  onExtrasChange() {
    if (!this.extrasDescription || this.extrasPrice <= 0) { this.removeAddonItem('arm'); return; }
    this.addOrUpdateAddonItem('arm', this.makeItem(this.extrasDescription, 1, this.extrasPrice, this.getAddonItemId('arm')));
  }

  onRalSurchargeChange() {
    if (!this.includeRalSurcharge) { this.removeAddonItem('ral'); return; }
    if (!this.selectedProductId || !this.selectedWidthCm) return;
    this.workflowService.getNonStandardRALColourPrice(this.selectedProductId, this.selectedWidthCm)
      .pipe(takeUntil(this.destroy$))
      .subscribe(price => this.addOrUpdateAddonItem('ral',
        this.makeItem('Surcharge for non-standard RAL colors', 1, price, this.getAddonItemId('ral'))));
  }

  get filteredFrameColourOptions(): FrameColourOption[] {
    if (!this.selectedRalType) return this.frameColourOptions;
    return this.frameColourOptions.filter(o => {
      const v = o.isNonStandardRAL as unknown;
      const isNonStd = v === true || v === 1 || v === '1';
      return this.selectedRalType === 'nonstandard' ? isNonStd : !isNonStd;
    });
  }

  onRalTypeChange() {
    this.selectedFrameColourId   = null;
    this.frameColourDropdownOpen = false;
    this.ralCustomCode           = '';
    this.removeAddonItem('ral');
    this.removeAddonItem('framecolour');
    // Non-standard RAL is charged even when the colour is not one of the listed ones.
    if (this.selectedRalType === 'nonstandard') this.onFrameColourChange();
  }

  onRalCustomCodeChange() {
    const opt = this.frameColourOptions.find(o => o.frameColourOptionId === this.selectedFrameColourId);
    if (!opt && this.selectedRalType !== 'nonstandard') return;
    const items = this.calculatorItemsSubject$.value;
    const idx = items.findIndex(i => i.id === this.getAddonItemId('framecolour'));
    if (idx !== -1) {
      items[idx] = { ...items[idx], description: frameColourLine(opt?.description, this.ralCustomCode) };
      this.calculatorItemsSubject$.next([...items]);
    }
  }

  onFrameColourChange() {
    const ralType = this.selectedRalType;
    const colourId = this.selectedFrameColourId;
    const opt = this.frameColourOptions.find(o => o.frameColourOptionId === colourId);
    if (!opt && ralType !== 'nonstandard') { this.removeAddonItem('framecolour'); return; }

    const addLine = (price: number) => {
      this.addOrUpdateAddonItem('framecolour', this.makeItem(
        frameColourLine(opt?.description, this.ralCustomCode), 1, price, this.getAddonItemId('framecolour')));
    };

    if (ralType === 'standard') { addLine(0); return; }
    if (!this.selectedProductId || !this.selectedWidthCm) return;
    const productId = this.selectedProductId;
    const widthCm = this.selectedWidthCm;
    this.workflowService.getNonStandardRALColourPrice(productId, widthCm)
      .pipe(takeUntil(this.destroy$))
      .subscribe(price => {
        // Ignore a price that arrives after the colour, product or width was changed again.
        if (this.selectedRalType !== ralType || this.selectedFrameColourId !== colourId ||
            this.selectedProductId !== productId || this.selectedWidthCm !== widthCm) return;
        addLine(price);
      });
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
    if (n.includes('anthracite'))                              return '#383E42';
    if (n.includes('black'))                                   return '#1C1C1C';
    if (n.includes('dark grey') || n.includes('dark gray'))    return '#5A5A5A';
    if (n.includes('grey') || n.includes('gray'))              return '#9E9E9E';
    if (n.includes('silver'))                                  return '#C0C0C0';
    if (n.includes('light grey') || n.includes('light gray'))  return '#D3D3D3';
    if (n.includes('white'))                                   return '#F2F2F2';
    if (n.includes('cream') || n.includes('ivory'))            return '#F5F0D0';
    if (n.includes('beige'))                                   return '#C8B89A';
    if (n.includes('sand'))                                    return '#D4BC8A';
    if (n.includes('bronze'))                                  return '#8C6B3E';
    if (n.includes('brown'))                                   return '#6B3A2A';
    if (n.includes('terracotta'))                              return '#C75B39';
    if (n.includes('green'))                                   return '#3A5F3A';
    if (n.includes('blue'))                                    return '#2B4F7A';
    if (n.includes('red'))                                     return '#B22222';
    return '#888888';
  }

  onShadeplusChange() {
    if (!this.includeShadeplus) { this.removeAddonItem('shadeplus'); return; }
    if (!this.selectedProductId || this.shadePlusOptions.length === 0) return;
    const chosen = this.shadePlusOptions.find(o => o.shadePlusId === this.selectedShadePlusId) ?? this.shadePlusOptions[0];
    if (!chosen) return;
    this.selectedShadePlusId = chosen.shadePlusId;
    this.selectedShadePlusDescription = chosen.description;
    const lineDesc = this.shadePlusHasMultiple ? chosen.description : 'ShadePlus';
    const addItem = (price: number) => {
      this.addOrUpdateAddonItem('shadeplus', this.makeItem(lineDesc, 1, price, this.getAddonItemId('shadeplus')));
    };
    if (this.selectedWidthCm) {
      const widthRow = this.shadePlusAllRows.find(r => r.description === chosen.description && r.widthCm === this.selectedWidthCm);
      addItem(widthRow?.price ?? chosen.price);
    } else {
      addItem(chosen.price);
    }
  }

  onShadeplusOptionChange() {
    const chosen = this.shadePlusOptions.find(o => o.shadePlusId === this.selectedShadePlusId);
    if (chosen) this.selectedShadePlusDescription = chosen.description;
    if (this.includeShadeplus) this.onShadeplusChange();
  }

  onValanceStyleChange() {
    if (!this.includeValanceStyle) { this.removeAddonItem('valance'); this.selectedValanceType = ''; return; }
    if (!this.selectedValanceType || !this.selectedProductId || !this.selectedWidthCm) return;
    this.workflowService.getValanceStylePrice(this.selectedProductId, this.selectedWidthCm)
      .pipe(takeUntil(this.destroy$))
      .subscribe(price => this.addOrUpdateAddonItem('valance',
        this.makeItem(`Valance Style ${this.selectedValanceType}`, 1, price, this.getAddonItemId('valance'))));
  }

  onValanceTypeChange() {
    if (this.includeValanceStyle && this.selectedValanceType) this.onValanceStyleChange();
  }

  onWallSealingChange() {
    if (!this.includeWallSealing) { this.removeAddonItem('wallsealing'); return; }
    if (!this.selectedProductId || !this.selectedWidthCm) return;
    this.workflowService.getWallSealingProfilePrice(this.selectedProductId, this.selectedWidthCm)
      .pipe(takeUntil(this.destroy$))
      .subscribe(price => this.addOrUpdateAddonItem('wallsealing',
        this.makeItem('Wall Sealing Profile', 1, price, this.getAddonItemId('wallsealing'))));
  }

  onWindSensorChange() {
    if (!this.selectedWindSensor || this.selectedWindSensor === 'No') {
      this.removeAddonItem('windsensor'); return;
    }
    const option = this.windSensorOptions.find(o => o.value === this.selectedWindSensor);
    if (!option) return;
    this.addOrUpdateAddonItem('windsensor',
      this.makeItem(`Wind Sensor - ${option.label}`, 1, option.price ?? 0, this.getAddonItemId('windsensor')));
  }

  onCorrosionProtectionChange() {
    if (!this.includeCorrosionProtection) {
      this.removeAddonItem('corrosionprotection'); return;
    }
    this.refreshCorrosionProtectionPrice();
  }

  private refreshCorrosionProtectionPrice() {
    if (!this.includeCorrosionProtection) return;
    if (!this.selectedProductId || !this.selectedWidthCm) {
      this.corrosionProtectionPrice = 0;
      this.removeAddonItem('corrosionprotection');
      return;
    }
    const productId = this.selectedProductId;
    const widthCm = this.selectedWidthCm;
    this.corrosionProtectionPrice = 0;
    this.removeAddonItem('corrosionprotection');
    this.workflowService.getNonStandardRALColourPrice(productId, widthCm)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: nonStandardRalPrice => {
          if (!this.includeCorrosionProtection || this.selectedProductId !== productId ||
              this.selectedWidthCm !== widthCm) return;
          if (!Number.isFinite(nonStandardRalPrice) || nonStandardRalPrice < 0) {
            this.notificationService.error('Could not calculate corrosion protection price from non-standard RAL pricing.');
            return;
          }
          this.corrosionProtectionPrice =
            Math.round(nonStandardRalPrice * CORROSION_PROTECTION_MULTIPLIER * 100) / 100;
          this.updateCorrosionProtectionItem();
        },
        error: () => this.notificationService.error('Failed to calculate corrosion protection price.')
      });
  }

  private updateCorrosionProtectionItem() {
    if (!this.includeCorrosionProtection || this.corrosionProtectionPrice <= 0) {
      this.removeAddonItem('corrosionprotection');
      return;
    }
    this.addOrUpdateAddonItem('corrosionprotection',
      this.makeItem('Corrosion Protection', 1, this.corrosionProtectionPrice, this.getAddonItemId('corrosionprotection')));
  }

  onOver50KmChange() {
    if (!this.over50Km) { this.removeAddonItem('over50km'); return; }
    this.addOrUpdateAddonItem('over50km',
      this.makeItem('Travel Surcharge - Over 50km', 1, QUOTE_OVER_50KM_PRICE, this.getAddonItemId('over50km')));
  }

  onFabricCodeChange() {
    if (!this.fabricCode.trim()) { this.removeAddonItem('fabriccode'); return; }
    this.addOrUpdateAddonItem('fabriccode',
      this.makeItem(`Fabric Code: ${this.fabricCode.trim()}`, 1, 0, this.getAddonItemId('fabriccode')));
  }

  onDiscountChange() {
    this.calculatorItemsSubject$.next([...this.calculatorItemsSubject$.value]);
  }

  // ── Grid item handlers ────────────────────────────────────────────────────

  onQuantityChange(item: CalculatorItem) {
    item.amount = this.calcItemAmount(item);
    this.calculatorItemsSubject$.next([...this.calculatorItemsSubject$.value]);
  }

  onItemChange(item: CalculatorItem) {
    item.amount = this.calcItemAmount(item);
    this.calculatorItemsSubject$.next([...this.calculatorItemsSubject$.value]);
  }

  onItemDiscountChange(item: CalculatorItem) {
    item.amount = this.calcItemAmount(item);
    this.calculatorItemsSubject$.next([...this.calculatorItemsSubject$.value]);
  }

  addCustomItem() {
    const items = this.calculatorItemsSubject$.value;
    items.push(this.makeItem('', 1, 0));
    this.calculatorItemsSubject$.next([...items]);
  }

  removeItem(index: number) {
    const items = this.calculatorItemsSubject$.value;
    items.splice(index, 1);
    this.calculatorItemsSubject$.next([...items]);
  }

  // ── PDF generation ────────────────────────────────────────────────────────

  generateEstimatePdf() {
    const items = this.calculatorItemsSubject$.value;
    if (items.length === 0) return;
    if (this.selectedCustomerId && !this.isAddingCustomer) {
      this.customerService.getCustomerById(this.selectedCustomerId)
        .pipe(takeUntil(this.destroy$))
        .subscribe({
          next: customer => {
            this.populateCustomerDetails(customer);
            this.generateEstimatePdfForCurrentCustomer();
          },
          error: () => this.notificationService.error('Failed to load customer address for the estimate PDF.')
        });
      return;
    }
    this.generateEstimatePdfForCurrentCustomer();
  }

  private generateEstimatePdfForCurrentCustomer() {
    const items = this.calculatorItemsSubject$.value;
    if (items.length === 0) return;
    const customerDetails = this.getPdfCustomerDetails();
    const { subtotal, deliveryFee, itemDisc, quoteDisc, totalTax, total } =
      this.calcTotals(items, this.discountType, this.discountValue, this.vatRate);

    const pdfData: QuotePdfData = {
      quoteNumber:        'ESTIMATE-' + (10000 + Math.floor(Math.random() * 90000)),
      quoteDate:          new Date().toLocaleDateString('en-GB'),
      expiryDate:         this.getFollowUpDate(),
      ...customerDetails,
      reference:          this.selectedProductName || 'Quick Estimate',
      items: items.map(i => ({
        description: i.description,
        quantity:    i.quantity,
        unitPrice:   i.unitPrice,
        tax:         i.taxRate,
        amount:      i.amount,
        productItemId: i.productItemId,
        addonId:     i.id
      })),
      subtotal,
      deliveryFee,
      discount:  itemDisc + quoteDisc > 0 ? itemDisc + quoteDisc : undefined,
      totalTax,
      taxRate:   this.vatRate,
      total,
      terms: 'This is an estimate only. Final quote subject to site survey.',
      allInPricing: true
    };
    this.pdfService.generateQuotePdf(pdfData);
  }

  // ── Reset / Clear ─────────────────────────────────────────────────────────

  resetCalculator() {
    this.enteredWidthCm           = null;
    this.selectedWidthCm          = null;
    this.selectedAwning           = null;
    this.selectedBrackets         = [];
    this.selectedMotor            = '';
    this.selectedHeater           = '';
    this.selectedLightingCassette = '';
    this.selectedControl          = '';
    this.includeElectrician       = false;
    this.installationFee          = 0;
    this.calculatedPrice          = 0;
    this.extrasDescription         = '';
    this.extrasPrice               = 0;
    this.fabricCode                = '';
    this.selectedWindSensor        = '';
    this.includeCorrosionProtection = false;
    this.corrosionProtectionPrice  = 0;
    this.over50Km                  = false;
    this.includeRalSurcharge       = false;
    this.selectedRalType           = '';
    this.ralCustomCode             = '';
    this.selectedFrameColourId     = null;
    this.frameColourDropdownOpen   = false;
    this.includeShadeplus          = false;
    this.includeValanceStyle       = false;
    this.selectedValanceType       = '';
    this.includeWallSealing        = false;
    this.discountType              = '';
    this.discountValue             = 0;
    this.vatRateOverride           = null;
    this.calculatorItemsSubject$.next([]);
  }

  clearAll() {
    this.selectedSupplierId    = null;
    this.selectedProductTypeId = null;
    this.selectedProductId     = null;
    this.selectedProductName   = '';
    this._standardWidths       = [];
    this.hasRalSurcharge  = false;
    this.hasShadePlus     = false;
    this.hasValanceStyle  = false;
    this.hasWallSealing   = false;
    this.shadePlusOptions = [];
    this.shadePlusAllRows = [];
    this.productTypesSubject$.next([]);
    this.productsSubject$.next([]);
    this.projectionsSubject$.next([]);
    this.bracketsSubject$.next([]);
    this.motorsSubject$.next([]);
    this.heatersSubject$.next([]);
    this.lightingCassettesSubject$.next([]);
    this.controlsSubject$.next([]);
    this.resetCalculator();
  }

  close() { this.clearAll(); this.closeCalculator.emit(); }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private makeItem(description: string, quantity: number, unitPrice: number, id?: number): CalculatorItem {
    return { id, description, quantity, unitPrice, taxRate: this.vatRate, discountPercentage: 0,
             amount: unitPrice * quantity };
  }

  /** Maps an addon slot to the ProductItemType Create Quote uses to restore selections. */
  private getAddonProductItemId(type: string): number | undefined {
    const slotMap: { [k: string]: ProductItemType } = {
      motor: ProductItemType.Motors, valance: ProductItemType.Valance, ral: ProductItemType.NonStandardRals,
      shadeplus: ProductItemType.ShadePlus, lighting: ProductItemType.LightingCassettes,
      wallsealing: ProductItemType.WallSealingProfile, control: ProductItemType.Controls,
      heater: ProductItemType.Heaters, framecolour: ProductItemType.FrameColour
    };
    return slotMap[type];
  }

  private calcItemAmount(item: CalculatorItem): number {
    const gross = item.quantity * item.unitPrice;
    const disc  = gross * (item.discountPercentage / 100);
    return gross - disc;
  }

  private getAddonItemId(type: string): number {
    const ids: { [k: string]: number } = {
      bracket: 100001, arm: 100002, motor: 100003, heater: 100004,
      electrician: 100005, installation: 100006, ral: 100007,
      shadeplus: 100008, valance: 100009, wallsealing: 100010,
      lighting: 100011, control: 100012, framecolour: 100013,
      windsensor: 100014, corrosionprotection: 100015, over50km: 100016, fabriccode: 100017
    };
    return ids[type] || 0;
  }

  private addOrUpdateAddonItem(type: string, item: CalculatorItem) {
    item.productItemId = this.getAddonProductItemId(type);
    const items = this.calculatorItemsSubject$.value;
    const idx   = items.findIndex(i => i.id === item.id);
    if (idx !== -1) { items[idx] = item; }
    else { const at = this.getAddonInsertIndex(type); items.splice(at, 0, item); }
    this.calculatorItemsSubject$.next([...items]);
  }

  private removeAddonItem(type: string) {
    const id    = this.getAddonItemId(type);
    const items = this.calculatorItemsSubject$.value;
    const idx   = items.findIndex(i => i.id === id);
    if (idx !== -1) { items.splice(idx, 1); this.calculatorItemsSubject$.next([...items]); }
  }

  private getAddonInsertIndex(type: string): number {
    const order = [
      'bracket', 'arm', 'motor', 'heater', 'electrician', 'installation',
      'ral', 'shadeplus', 'valance', 'wallsealing', 'lighting', 'control',
      'framecolour', 'windsensor', 'corrosionprotection', 'over50km', 'fabriccode'
    ];
    const items = this.calculatorItemsSubject$.value;
    let idx = 1;
    for (let i = 0; i < order.indexOf(type); i++) {
      if (order[i] === 'bracket') {
        idx += items.filter(item => item.id !== undefined && item.id >= 200000).length;
      } else if (items.some(item => item.id === this.getAddonItemId(order[i]))) {
        idx++;
      }
    }
    return idx;
  }

  private getFollowUpDate(from?: Date): string {
    const d = from ? new Date(from) : new Date();
    d.setDate(d.getDate() + 60);
    return d.toISOString().split('T')[0];
  }

  // ── Saved Quotes ──────────────────────────────────────────────────────────

  loadSavedQuotes() {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEY);
      this.savedQuotes = raw ? JSON.parse(raw) : [];
    } catch {
      this.savedQuotes = [];
    }
  }

  private persistSavedQuotes() {
    localStorage.setItem(this.STORAGE_KEY, JSON.stringify(this.savedQuotes));
  }

  /** Same totals as Create Quote: no separate delivery fee (it is inside line 1's price). */
  private calcTotals(items: CalculatorItem[], discountType: string, discountValue: number, vatRate: number) {
    const lines = withoutDeliveryFeeLines(items);
    const t = calculateQuoteTotals(lines, {
      deliveryFee:     0,
      deliveryTaxRate: vatRate,
      discountType,
      discountValue
    });
    return { subtotal: t.subtotal, deliveryFee: t.deliveryFee, itemDisc: t.itemDiscount,
             quoteDisc: t.quoteDiscount, totalTax: t.totalTax, total: t.total };
  }

  private getPdfCustomerDetails() {
    const selectedCustomer = this.customers.find(customer => customer.customerId === this.selectedCustomerId);
    if (this.isAddingCustomer) {
      return {
        customerName: this.newCustomer.name.trim(),
        customerAddress: [this.newCustomer.address1, this.newCustomer.address2]
          .map(value => value.trim()).filter(Boolean).join(', '),
        customerCity: this.newCustomer.county.trim(),
        customerPostalCode: this.newCustomer.eircode.trim()
      };
    }

    if (!selectedCustomer) {
      return {
        customerName: '',
        customerAddress: '',
        customerCity: '',
        customerPostalCode: ''
      };
    }

    return {
      customerName: this.customerName || selectedCustomer.contactName || selectedCustomer.companyName || '',
      customerAddress: this.customerAddress || selectedCustomer.siteAddress || '',
      customerCity: this.customerCity,
      customerPostalCode: this.customerPostalCode
    };
  }

  saveCurrentQuote() {
    const items = this.calculatorItemsSubject$.value;
    if (items.length === 0) return;
    const now = new Date();
    const { subtotal, total } =
      this.calcTotals(items, this.discountType, this.discountValue, this.vatRate);
    const customerDetails = this.getPdfCustomerDetails();
    const saved: SavedQuote = {
      id:            now.getTime().toString(),
      name:          `${this.selectedProductName || 'Estimate'} — ${now.toLocaleDateString('en-IE', { day: '2-digit', month: 'short', year: 'numeric' })}`,
      savedAt:       now.toISOString(),
      productName:   this.selectedProductName,
      items:         items.map(i => ({ ...i })),
      subtotal,
      totalAmount:   total,
      discountType:  this.discountType,
      discountValue: this.discountValue,
      vatRate:       this.vatRate,
      includeDeliveryFee: this.includeDeliveryFee,
      ...customerDetails
    };
    this.savedQuotes = [saved, ...this.savedQuotes];
    this.persistSavedQuotes();
    this.resetCalculator();
  }

  deleteSavedQuote(id: string) {
    this.savedQuotes = this.savedQuotes.filter(q => q.id !== id);
    this.persistSavedQuotes();
  }

  loadSavedQuote(sq: SavedQuote) {
    this.resetCalculator();   // drop what was ticked for the previous estimate
    const items = withoutDeliveryFeeLines(sq.items).map(i => ({ ...i }));
    this.calculatorItemsSubject$.next(items);
    Object.assign(this, addonSelectionsFromLines(items, {
      brackets:     this.bracketsSubject$.value,
      motors:       this.motorsSubject$.value,
      heaters:      this.heatersSubject$.value,
      controls:     this.controlsSubject$.value,
      lighting:     this.lightingCassettesSubject$.value,
      shadePlus:    this.shadePlusOptions,
      frameColours: this.frameColourOptions
    }));
    this.selectedWindSensor = this.windSensorOptions.find(o =>
      items.some(i => i.description === `Wind Sensor - ${o.label}`))?.value ?? '';
    this.discountType  = sq.discountType;
    this.discountValue = sq.discountValue;
    this.vatRateOverride = savedVatRateOverride(sq.items);
    this.customerName = sq.customerName ?? '';
    this.customerAddress = sq.customerAddress ?? '';
    this.customerCity = sq.customerCity ?? '';
    this.customerPostalCode = sq.customerPostalCode ?? '';
    this.onDiscountChange();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  downloadSavedQuotePdf(sq: SavedQuote) {
    const { subtotal, deliveryFee, itemDisc, quoteDisc, totalTax, total } =
      this.calcTotals(sq.items, sq.discountType, sq.discountValue, sq.vatRate);
    this.pdfService.generateQuotePdf({
      quoteNumber:        'ESTIMATE-' + sq.id.slice(-5),
      quoteDate:          new Date(sq.savedAt).toLocaleDateString('en-GB'),
      expiryDate:         this.getFollowUpDate(new Date(sq.savedAt)),
      customerName:       sq.customerName || '',
      customerAddress:    sq.customerAddress || '',
      customerCity:       sq.customerCity || '',
      customerPostalCode: sq.customerPostalCode || '',
      reference:          sq.productName || 'Quick Estimate',
      items: withoutDeliveryFeeLines(sq.items).map(i => ({
        description: i.description,
        quantity:    i.quantity,
        unitPrice:   i.unitPrice,
        tax:         i.taxRate,
        amount:      i.amount,
        productItemId: i.productItemId,
        addonId:     i.id
      })),
      subtotal,
      deliveryFee,
      discount:  itemDisc + quoteDisc > 0 ? itemDisc + quoteDisc : undefined,
      totalTax,
      taxRate:   sq.vatRate,
      total,
      terms: 'This is an estimate only. Final quote subject to site survey.',
      allInPricing: true
    });
  }
}
