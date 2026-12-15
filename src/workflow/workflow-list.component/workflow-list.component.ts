import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { BehaviorSubject, Observable, Subject, combineLatest, forkJoin, of } from 'rxjs';
import { takeUntil, catchError, finalize, map, switchMap } from 'rxjs/operators';
import {
  WorkflowService,
  WorkflowDto,
  SupplierDto,
  ProductTypeDto,
  ProductDto,
  WorkflowDeleteResult,
  WorkflowDependency
} from '../../service/workflow.service';
import {
  WorkflowStateService,
  SelectedWorkflow
} from '../../service/workflow-state.service';

/**
 * Two visible states for each workflow stage pill:
 *  'pending'    – stage enabled but no activity yet  (blue ring)
 *  'completed'  – stage has real activity records    (green check)
 * null means the stage is not enabled and the pill is hidden entirely.
 */
export type StageStatus = 'pending' | 'completed';

import { NotificationService } from '../../service/notification.service';
import { NavService } from '../../service/nav.service';
import { CreateQuoteService, QuoteDto } from '../../service/create-quote.service';
import { quoteModelSummary, utcDate } from '../quote-summary';
import { calculateSavedTotals } from '../quote-totals';
import { QUOTE_VAT_RATE } from '../quote.constants';

/** One row of the Quotes panel: a saved quote from any of the customer's workflows. */
export interface CustomerQuoteRow {
  quote: QuoteDto;
  workflow: WorkflowDto;
  isFinal: boolean;
  model: string;
  size: string;
  created: Date | null;
  total: number;
}
@Component({
  selector: 'app-workflow-list',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './workflow-list.component.html',
  styleUrl: './workflow-list.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class WorkflowListComponent implements OnInit, OnDestroy {

  // Observables
  workflows$!: Observable<WorkflowDto[]>;
  suppliers$!: Observable<SupplierDto[]>;
  productTypes$!: Observable<ProductTypeDto[]>;
  products$!: Observable<ProductDto[]>;
  paginatedWorkflows$!: Observable<WorkflowDto[]>;

  // State subjects
  isLoading$      = new BehaviorSubject<boolean>(false);
  
  

  // Cascade select subjects
  private selectedSupplierSubject$    = new BehaviorSubject<number | null>(null);
  private selectedProductTypeSubject$ = new BehaviorSubject<number | null>(null);
  private selectedProductSubject$     = new BehaviorSubject<number | null>(null);

  // Pagination
  currentPage$ = new BehaviorSubject<number>(1);
  pageSize     = 10;
  totalPages$  = new BehaviorSubject<number>(1);

  // Form bindings — Add form
  selectedSupplier: number | null    = null;
  selectedProductType: number | null = null;
  selectedProduct: number | null     = null;

  // Cached current lists for synchronous lookup
  private currentSuppliers: SupplierDto[]     = [];
  private currentProductTypes: ProductTypeDto[] = [];
  private currentProducts: ProductDto[]         = [];

  // Edit modal state
  showEditModal         = false;
  editingWorkflow: WorkflowDto | null = null;
  isSavingEdit$ = new BehaviorSubject<boolean>(false);

  // Delete confirmation state
  showDeleteConfirm    = false;
  deletingWorkflow: WorkflowDto | null = null;
  isDeleting$          = new BehaviorSubject<boolean>(false);
  /** Populated when the server blocks deletion — shown in the confirmation modal. */
  blockingDependencies: WorkflowDependency[] = [];

  customerId: number | null = null;
  customerName  = '';
  customerEmail = '';
  customerPhone = '';
  taskId: number | null       = null;
  fromFollowUp: number | null = null;
  fromTask: number | null     = null;

  private destroy$        = new Subject<void>();

  trackByWorkflowId    = (_i: number, w: WorkflowDto)    => w.workflowId;
  trackBySupplierId    = (_i: number, s: SupplierDto)    => s.supplierId;
  trackByProductTypeId = (_i: number, t: ProductTypeDto) => t.productTypeId;
  trackByProductId     = (_i: number, p: ProductDto)     => p.productId;
  trackByIndex         = (i: number)                     => i;
  private workflowsSubject$ = new BehaviorSubject<WorkflowDto[]>([]);

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private workflowStateService: WorkflowStateService,
    private workflowService: WorkflowService,
    private notificationService: NotificationService,
    private cdr: ChangeDetectorRef,
    private nav: NavService,
    private createQuoteService: CreateQuoteService) {}

  ngOnInit() {
    this.route.queryParams.pipe(takeUntil(this.destroy$)).subscribe(params => {
      this.customerId    = params['customerId']   ? +params['customerId']   : null;
      this.customerName  = params['customerName']  || '';
      this.customerEmail = params['customerEmail'] || '';
      this.customerPhone = params['customerPhone'] || '';
      this.taskId        = params['taskId']        ? +params['taskId']        : null;
      this.fromFollowUp  = params['fromFollowUp']  ? +params['fromFollowUp']  : null;
      this.fromTask      = params['fromTask']      ? +params['fromTask']      : null;
      if (this.customerId) this.loadWorkflows(this.customerId);
      this.cdr.markForCheck();
    });

    // Reload table whenever any workflow step is saved or a record is deleted
    this.workflowStateService.stepCompleted$.pipe(takeUntil(this.destroy$)).subscribe(() => {
      if (this.customerId) this.loadWorkflows(this.customerId);
    });
    this.workflowStateService.workflowChanged$.pipe(takeUntil(this.destroy$)).subscribe(() => {
      if (this.customerId) this.loadWorkflows(this.customerId);
    });

    this.loadSuppliers();

    this.productTypes$ = this.selectedSupplierSubject$.pipe(
      switchMap(supplierId => {
        if (!supplierId) return new BehaviorSubject<ProductTypeDto[]>([]);
        return this.workflowService.getAllProductTypesForSupplier(supplierId).pipe(
          catchError(() => { this.notificationService.error('Failed to load product types'); return new BehaviorSubject<ProductTypeDto[]>([]); })
        );
      })
    );

    this.products$ = combineLatest([this.selectedSupplierSubject$, this.selectedProductTypeSubject$]).pipe(
      switchMap(([supplierId, productTypeId]) => {
        if (!supplierId || !productTypeId) return new BehaviorSubject<ProductDto[]>([]);
        return this.workflowService.getAllProductsBySupplier(supplierId, productTypeId).pipe(
          catchError(() => { this.notificationService.error('Failed to load products'); return new BehaviorSubject<ProductDto[]>([]); })
        );
      })
    );

    this.suppliers$.pipe(takeUntil(this.destroy$)).subscribe(s => { this.currentSuppliers = s; this.cdr.markForCheck(); });
    this.productTypes$.pipe(takeUntil(this.destroy$)).subscribe(pt => { this.currentProductTypes = pt; this.cdr.markForCheck(); });
    this.products$.pipe(takeUntil(this.destroy$)).subscribe(p => { this.currentProducts = p; this.cdr.markForCheck(); });

    this.workflows$ = this.workflowsSubject$.asObservable();

    this.paginatedWorkflows$ = combineLatest([this.workflows$, this.currentPage$]).pipe(
      map(([workflows, currentPage]) => {
        const start = (currentPage - 1) * this.pageSize;
        return workflows.slice(start, start + this.pageSize);
      })
    );
  }

  ngOnDestroy() { this.destroy$.next(); this.destroy$.complete(); }

  // ── Loaders ───────────────────────────────────────────────────────────────

  loadSuppliers() {
    this.suppliers$ = this.workflowService.getAllSuppliers().pipe(
      catchError(() => { this.notificationService.error('Failed to load suppliers.'); return new BehaviorSubject<SupplierDto[]>([]); })
    );
  }

  loadWorkflows(customerId: number) {
    this.isLoading$.next(true);
    this.notificationService.error('');
    this.workflowService.getWorkflowsForCustomer(customerId).pipe(
      takeUntil(this.destroy$),
      map(workflows => workflows.map(w => ({ ...w, dateAdded: new Date(w.dateAdded) }))),
      finalize(() => this.isLoading$.next(false))
    ).subscribe({
      next: (workflows) => { this.workflowsSubject$.next(workflows); this.calculateTotalPages(workflows.length); this.loadCustomerQuotes(workflows); },
      error: () => this.notificationService.error('Failed to load workflows. Please try again.')
    });
  }

  // ── Quotes panel ──────────────────────────────────────────────────────────
  // Every quote sent to this customer, across all their workflows, newest
  // first: answers "which quote did we send?" without opening each workflow.

  customerQuotes: CustomerQuoteRow[] = [];
  isLoadingQuotes = false;
  quoteSearch = '';
  showAllQuotes = false;
  readonly quotesPreviewCount = 5;
  private quotesLoad$ = new Subject<void>();

  private loadCustomerQuotes(workflows: WorkflowDto[]) {
    this.quotesLoad$.next();   // drop a load still in flight for an older list
    if (!workflows.length) { this.customerQuotes = []; this.cdr.markForCheck(); return; }

    this.isLoadingQuotes = true;
    forkJoin(workflows.map(w =>
      this.createQuoteService.getQuotesByWorkflowId(w.workflowId).pipe(
        map(quotes => quotes.map(q => this.toQuoteRow(q, w))),
        catchError(() => of([] as CustomerQuoteRow[]))
      )
    )).pipe(
      takeUntil(this.quotesLoad$),
      takeUntil(this.destroy$),
      finalize(() => { this.isLoadingQuotes = false; this.cdr.markForCheck(); })
    ).subscribe(rows => {
      this.customerQuotes = rows.flat().sort((a, b) =>
        (b.created?.getTime() ?? 0) - (a.created?.getTime() ?? 0));
    });
  }

  private toQuoteRow(q: QuoteDto, w: WorkflowDto): CustomerQuoteRow {
    const { model, size } = quoteModelSummary(q, w.productName);
    return {
      quote: q,
      workflow: w,
      isFinal: !!q.draftQuoteId || !!q.isFinal,
      model,
      size,
      created: utcDate(q.createdAt) ?? utcDate(q.quoteDate as string),
      total: calculateSavedTotals(q.quoteItems || [], {
        discountType: q.discountType, discountValue: q.discountValue, fallbackTaxRate: QUOTE_VAT_RATE
      }).total
    };
  }

  /** Rows matching the search box, then trimmed to the preview unless "Show all". */
  get filteredQuotes(): CustomerQuoteRow[] {
    const term = this.quoteSearch.trim().toLowerCase();
    return term
      ? this.customerQuotes.filter(r =>
          [r.quote.quoteNumber, r.model, r.size, r.workflow.workflowName]
            .some(v => (v || '').toLowerCase().includes(term)))
      : this.customerQuotes;
  }

  get visibleQuotes(): CustomerQuoteRow[] {
    const rows = this.filteredQuotes;
    return this.showAllQuotes || this.quoteSearch.trim() ? rows : rows.slice(0, this.quotesPreviewCount);
  }

  /** Finals open on Final Quote, drafts on Create Quote, with the quote picked out. */
  openQuote(row: CustomerQuoteRow) {
    this.selectWorkflow(row.workflow, row.isFinal ? 'final-quote' : 'create-quote', { quoteId: row.quote.quoteId });
  }

  trackByQuoteRow = (_i: number, r: CustomerQuoteRow) => r.quote.quoteId;

  // ── Cascade select handlers ───────────────────────────────────────────────

  onSupplierChange(supplierId: number) {
    this.selectedSupplier     = supplierId;
    this.selectedProductType  = null;
    this.selectedProduct      = null;
    this.selectedSupplierSubject$.next(supplierId);
    this.selectedProductTypeSubject$.next(null);
    this.selectedProductSubject$.next(null);
  }

  onProductTypeChange(productTypeId: number) {
    this.selectedProductType = productTypeId;
    this.selectedProduct     = null;
    this.selectedProductTypeSubject$.next(productTypeId);
    this.selectedProductSubject$.next(null);
  }

  onProductChange(productId: number) {
    this.selectedProduct = productId;
    this.selectedProductSubject$.next(productId);
  }

  // ── Stage status helpers ──────────────────────────────────────────────────

  stageStatus(enabled: boolean, completed: boolean): StageStatus | null {
    if (completed) return 'completed';
    return 'pending';
  }

  /** CSS class applied to the stage pill button. */
  stageCssClass(status: StageStatus): string {
    return `stage-btn stage-btn--${status}`;
  }

  /** Tooltip text for each state. */
  stageTooltip(label: string, status: StageStatus): string {
    if (status === 'completed') return `${label}: Completed ✓ (click to open)`;
    return `${label}: In progress (click to open)`;
  }

  // ── Add workflow ──────────────────────────────────────────────────────────

  addNewWorkflow() {
    if (!this.selectedSupplier || !this.selectedProductType || !this.selectedProduct || !this.customerId) {
      this.notificationService.error('Please select supplier, product type, and product');
      this.clearMessagesAfterDelay(); return;
    }

    const productType = this.currentProductTypes.find(pt => pt.productTypeId === this.selectedProductType);
    const product     = this.currentProducts.find(p => p.productId === this.selectedProduct);

    // A customer can order the same product more than once (e.g. two awnings
    // of the same model for different walls), so a duplicate is allowed after
    // confirmation and is numbered to tell the workflows apart.
    const existing = this.workflowsSubject$.value;
    const sameProductCount = existing.filter(w =>
      w.supplierId    === this.selectedSupplier &&
      w.productTypeId === this.selectedProductType &&
      w.productId     === this.selectedProduct
    ).length;
    const baseName = `${productType?.description || ''} - ${product?.productName || ''}`.trim();

    if (sameProductCount > 0) {
      this.duplicateWorkflowPrompt = { baseName, newName: `${baseName} (${sameProductCount + 1})` };
      this.cdr.markForCheck();
      return;
    }
    this.createWorkflow(baseName);
  }

  /** Set while the "same product again?" confirmation modal is open. */
  duplicateWorkflowPrompt: { baseName: string; newName: string } | null = null;

  confirmDuplicateWorkflow() {
    const prompt = this.duplicateWorkflowPrompt;
    this.duplicateWorkflowPrompt = null;
    if (prompt) this.createWorkflow(prompt.newName);
  }

  cancelDuplicateWorkflow() {
    this.duplicateWorkflowPrompt = null;
    this.cdr.markForCheck();
  }

  private createWorkflow(autoName: string) {
    if (!this.selectedSupplier || !this.selectedProductType || !this.selectedProduct || !this.customerId) return;

    const supplier    = this.currentSuppliers.find(s => s.supplierId === this.selectedSupplier);
    const productType = this.currentProductTypes.find(pt => pt.productTypeId === this.selectedProductType);
    const product     = this.currentProducts.find(p => p.productId === this.selectedProduct);

    const dto: WorkflowDto = {
      workflowId: 0,
      workflowName: autoName,
      productName: product?.productName || '',
      description: `${supplier?.supplierName || ''} - ${productType?.description || ''} - ${product?.productName || ''}`,
      initialEnquiry: false, createQuotation: false,
      inviteShowRoomVisit: false, setupSiteVisit: false, invoiceSent: false,
      initialEnquiryCompleted: false, createQuotationCompleted: false,
      inviteShowRoomCompleted: false, setupSiteVisitCompleted: false, invoiceSentCompleted: false,
      dateAdded: new Date().toISOString(),
      addedBy: 'Current User',
      customerId: this.customerId,
      supplierId: this.selectedSupplier,
      productId: this.selectedProduct,
      productTypeId: this.selectedProductType,
      companyId: 0,
      taskId: this.taskId || undefined,
      hasDependencies: false
    };

    this.isLoading$.next(true);
    this.workflowService.createWorkflow(dto).pipe(
      takeUntil(this.destroy$),
      finalize(() => this.isLoading$.next(false))
    ).subscribe({
      next: () => {
        this.notificationService.success('Workflow created successfully!');
        this.loadWorkflows(this.customerId!);
        this.selectedSupplier = null; this.selectedProductType = null; this.selectedProduct = null;
        this.selectedSupplierSubject$.next(null); this.selectedProductTypeSubject$.next(null); this.selectedProductSubject$.next(null);
        this.clearMessagesAfterDelay();
        this.cdr.markForCheck();
      },
      error: () => this.notificationService.error('Failed to create workflow. Please try again.')
    });
  }

  // ── Edit ──────────────────────────────────────────────────────────────────

  openEditModal(workflow: WorkflowDto, event: Event) {
    event.stopPropagation();
    this.editingWorkflow = { ...workflow };
    this.showEditModal   = true;
    this.notificationService.error(''); this.notificationService.success('');
  }

  closeEditModal() {
    this.showEditModal = false; this.editingWorkflow = null;
  }

  saveEdit() {
    if (!this.editingWorkflow) return;
    const updated: WorkflowDto = { ...this.editingWorkflow };

    this.isSavingEdit$.next(true);
    this.workflowService.updateWorkflow(updated).pipe(
      takeUntil(this.destroy$),
      finalize(() => this.isSavingEdit$.next(false))
    ).subscribe({
      next: () => {
        const current = this.workflowsSubject$.value;
        const idx = current.findIndex(w => w.workflowId === updated.workflowId);
        if (idx !== -1) { current[idx] = updated; this.workflowsSubject$.next([...current]); }
        this.notificationService.success('Workflow updated successfully!');
        this.closeEditModal(); this.clearMessagesAfterDelay();
        this.cdr.markForCheck();
      },
      error: () => this.notificationService.error('Failed to update workflow. Please try again.')
    });
  }

  // ── Delete ────────────────────────────────────────────────────────────────

  openDeleteConfirm(workflow: WorkflowDto, event: Event) {
    event.stopPropagation();
    // If the workflow already has known dependencies (from the list data),
    // open in "blocked" mode immediately without hitting the API
    this.deletingWorkflow    = workflow;
    this.blockingDependencies = [];   // clear any previous state
    this.showDeleteConfirm   = true;
  }

  /** True when the workflow in the confirmation modal has known dependencies. */
  get deleteIsBlocked(): boolean {
    return !!this.deletingWorkflow?.hasDependencies;
  }

  cancelDelete() {
    this.showDeleteConfirm    = false;
    this.deletingWorkflow     = null;
    this.blockingDependencies = [];
  }

  confirmDelete() {
    if (!this.deletingWorkflow) return;

    // Guard: never submit the request if dependencies are known
    if (this.deletingWorkflow.hasDependencies) return;

    const id   = this.deletingWorkflow.workflowId;
    const name = this.deletingWorkflow.workflowName || this.deletingWorkflow.description;

    this.isDeleting$.next(true);
    this.workflowService.deleteWorkflow(id).pipe(
      takeUntil(this.destroy$),
      finalize(() => this.isDeleting$.next(false))
    ).subscribe({
      next: (result: WorkflowDeleteResult) => {
        if (result.deleted) {
          // Success — remove from local list
          const current = this.workflowsSubject$.value.filter(w => w.workflowId !== id);
          this.workflowsSubject$.next(current);
          this.calculateTotalPages(current.length);
          this.showDeleteConfirm = false;
          this.deletingWorkflow  = null;
          this.blockingDependencies = [];
          this.notificationService.success(`Workflow "${name}" deleted successfully!`);
          this.clearMessagesAfterDelay();
          this.cdr.markForCheck();
        } else {
          this.blockingDependencies = result.blockingDependencies;
          const cw = this.workflowsSubject$.value;
          const idx = cw.findIndex(w => w.workflowId === id);
          if (idx !== -1) {
            cw[idx] = { ...cw[idx], hasDependencies: true };
            this.workflowsSubject$.next([...cw]);
          }
          this.cdr.markForCheck();
        }
      },
      error: () => {
        this.notificationService.error('Failed to delete workflow. Please try again.');
        this.showDeleteConfirm = false;
        this.deletingWorkflow  = null;
        this.clearMessagesAfterDelay();
        this.cdr.markForCheck();
      }
    });
  }

  /** Returns an icon character for each dependency name. */
  depIcon(name: string): string {
    if (name.toLowerCase().includes('enquiry'))  return '✉';
    if (name.toLowerCase().includes('quote'))    return '📄';
    if (name.toLowerCase().includes('showroom')) return '🏠';
    if (name.toLowerCase().includes('site'))     return '📍';
    if (name.toLowerCase().includes('invoice'))  return '💶';
    return '•';
  }

  // ── Navigate on row click ─────────────────────────────────────────────────

  /** Stage columns in customer-journey order, with their workflow routes. */
  private static readonly STAGE_ROUTES: { path: string; done: (w: WorkflowDto) => boolean }[] = [
    { path: 'initial-enquiry',  done: w => !!w.initialEnquiryCompleted },
    { path: 'create-quote',     done: w => !!w.createQuotationCompleted },
    { path: 'invite-showroom',  done: w => !!w.inviteShowRoomCompleted },
    { path: 'setup-site-visit', done: w => !!w.setupSiteVisitCompleted },
    { path: 'final-quote',      done: w => !!w.finalQuoteCompleted },
    { path: 'invoice',          done: w => !!w.invoiceSentCompleted },
  ];

  /**
   * Where the customer is in their journey: the stage after the furthest one
   * completed. Invite Showroom is skipped because most customers only get a
   * site survey; it is still reachable by clicking its dot or tab.
   */
  private currentStagePath(workflow: WorkflowDto): string {
    const stages = WorkflowListComponent.STAGE_ROUTES;
    let furthest = -1;
    stages.forEach((s, i) => { if (s.done(workflow)) furthest = i; });
    if (furthest === stages.length - 1) return stages[furthest].path;
    let next = furthest + 1;
    if (stages[next].path === 'invite-showroom') next++;
    return stages[next].path;
  }

  /** A stage dot was clicked: open that stage rather than the row's default. */
  openStage(workflow: WorkflowDto, stagePath: string, event: MouseEvent) {
    event.stopPropagation();
    this.selectWorkflow(workflow, stagePath);
  }

  selectWorkflow(workflow: WorkflowDto, stagePath?: string, extraParams: Record<string, any> = {}) {
    const selected: SelectedWorkflow = {
      id: workflow.workflowId, productId: workflow.productId,
      product: workflow.productName, description: workflow.description,
      stages: {
        initialEnquiry:  workflow.initialEnquiry,
        createQuote:     workflow.createQuotation,
        inviteShowroom:  workflow.inviteShowRoomVisit,
        setupSiteVisit:  workflow.setupSiteVisit,
        finalQuote:      workflow.finalQuote || false,
        invoice:         workflow.invoiceSent
      },
      customerId: this.customerId || undefined,
      customerName: this.customerName
    };
    this.workflowStateService.setSelectedWorkflow(selected);
    const qp: Record<string, any> = {
      customerId: this.customerId, customerName: this.customerName, workflowId: workflow.workflowId
    };
    if (this.customerEmail) qp['customerEmail'] = this.customerEmail;
    if (this.customerPhone) qp['customerPhone'] = this.customerPhone;
    if (this.taskId)        qp['taskId']        = this.taskId;
    if (this.fromFollowUp)  qp['fromFollowUp']  = this.fromFollowUp;
    if (this.fromTask)      qp['fromTask']      = this.fromTask;
    Object.assign(qp, extraParams);
    this.nav.go([`/workflow/${stagePath ?? this.currentStagePath(workflow)}`], { queryParams: qp });
  }

  // ── Pagination ────────────────────────────────────────────────────────────

  calculateTotalPages(totalItems: number) {
    this.totalPages$.next(Math.ceil(totalItems / this.pageSize) || 1);
  }

  goToPage(page: number) {
    if (page >= 1 && page <= this.totalPages$.value) this.currentPage$.next(page);
  }

  previousPage() { if (this.currentPage$.value > 1) this.currentPage$.next(this.currentPage$.value - 1); }
  nextPage()     { if (this.currentPage$.value < this.totalPages$.value) this.currentPage$.next(this.currentPage$.value + 1); }
  goToLastPage() { this.goToPage(this.totalPages$.value); }

  private clearMessagesAfterDelay(): void {
    setTimeout(() => { this.notificationService.success(''); this.notificationService.error(''); }, 3000);
  }
}