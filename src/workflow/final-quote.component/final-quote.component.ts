import { Component, HostListener, OnInit, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { takeUntil, tap, catchError, of, finalize } from 'rxjs';
import { ActivatedRoute, Router } from '@angular/router';

import {
  CreateQuoteService,
  CreateFinalQuoteDto,
  QuoteDto,
  UpdateQuoteDto,
  UpdateQuoteItemDto,
} from '../../service/create-quote.service';
import { WorkflowService } from '../../service/workflow.service';
import { WorkflowStateService } from '../../service/workflow-state.service';
import { PdfGenerationService, QuotePdfData } from '../../service/pdf-generation.service';
import { EmailTaskService, SendDirectEmailPayload, EmailAttachmentPayload } from '../../service/email-task.service';
import { NotificationService } from '../../service/notification.service';
import { QuoteFormBase, QuoteItemDisplay } from '../quote-form-base';
import { OptionLookupDto } from '../../service/option-lookup.service';
import { parseAwningDimensions } from '../quote.constants';
import { withoutDeliveryFeeLines } from '../quote-totals';
import { tagAddonLines } from '../saved-addons';
import { allInLinesOfQuote } from '../customer-quote-lines';

@Component({
  selector: 'app-final-quote',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './final-quote.component.html',
  styleUrls: [
    '../create-quote.component/create-quote.component.css',
    './final-quote.component.css'
  ],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class FinalQuoteComponent extends QuoteFormBase implements OnInit {

  // Re-declared so the Angular Language Service resolves them from the template.
  override windSensorOptions: OptionLookupDto[] = [];
  override selectedWindSensor = '';

  // ── Quote selection / edit state ───────────────────────────────────────────
  selectedDraftQuote: QuoteDto | null = null;
  editingFinalQuote: QuoteDto | null  = null;

  get linkedFinalQuotes(): QuoteDto[] {
    if (!this.selectedDraftQuote) return [];
    return this.finalQuotesSubject$.value.filter(
      fq => fq.draftQuoteId === this.selectedDraftQuote!.quoteId
    );
  }

  /** True when a final quote has already been generated from this draft. */
  hasFinalQuote(draft: QuoteDto): boolean {
    return !!draft.isFinal || this.finalQuotesSubject$.value.some(fq => fq.draftQuoteId === draft.quoteId);
  }

  get showForm(): boolean {
    return (this.selectedDraftQuote !== null && this.linkedFinalQuotes.length === 0)
      || this.editingFinalQuote !== null;
  }

  constructor(
    private createQuoteService: CreateQuoteService,
    workflowService: WorkflowService,
    private workflowStateService: WorkflowStateService,
    private pdfService: PdfGenerationService,
    private emailTaskService: EmailTaskService,
    private route: ActivatedRoute,
    router: Router,
    notificationService: NotificationService,
    cdr: ChangeDetectorRef
  ) {
    super(workflowService, notificationService, cdr, router);
  }

  ngOnInit() {
    this.initializeComponent();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent) {
    const target = event.target as HTMLElement;
    if (!target.closest('.custom-dropdown'))       this.bracketDropdownOpen     = false;
    if (!target.closest('.frame-colour-dropdown')) this.frameColourDropdownOpen = false;
  }

  // ── Component init ─────────────────────────────────────────────────────────

  private initializeComponent() {
    this.route.queryParams
      .pipe(takeUntil(this.destroy$))
      .subscribe(params => {
        this.customerId         = params['customerId']         ? +params['customerId']         : null;
        this.customerName       = params['customerName']       || '';
        this.customerEmail      = params['customerEmail']      || '';
        this.customerAddress    = params['customerAddress']    || '';
        this.customerCity       = params['customerCity']       || '';
        this.customerPostalCode = params['customerPostalCode'] || '';

        const paramWorkflowId = params['workflowId'] ? +params['workflowId'] : null;
        // Opened from the workflow page's Quotes panel: pick out that quote once loaded.
        this.focusQuoteId = params['quoteId'] ? +params['quoteId'] : null;
        let workflowId = 0;

        if (!this.customerId) {
          this.notificationService.error('No customer selected. Please select a customer first.');
          return;
        }

        const selectedWorkflow = this.workflowStateService.getSelectedWorkflow();
        this.customerId   = selectedWorkflow?.customerId   || this.customerId;
        this.customerName = selectedWorkflow?.customerName || this.customerName;
        this.loadCustomerAddress(this.customerId);
        workflowId        = selectedWorkflow?.id           || paramWorkflowId || 0;

        this.loadWorkflowsForCustomer(workflowId);
        this.loadSuppliers();

        if (this.customerId && !this.customerEmail) this.resolveCustomerEmail(this.customerId);
      });
  }

  private resolveCustomerEmail(customerId: number) {
    this.emailTaskService.getTasksByCustomer(customerId)
      .pipe(takeUntil(this.destroy$), catchError(() => of([])))
      .subscribe(tasks => {
        if (tasks.length && tasks[0].fromEmail) {
          this.customerEmail = tasks[0].fromEmail;
        }
      });
  }

  // ── Abstract method implementations ───────────────────────────────────────

  protected loadExistingQuotes(workflowId: number) {
    this.isLoadingQuotes$.next(true);
    this.createQuoteService.getQuotesByWorkflowId(workflowId)
      .pipe(
        takeUntil(this.destroy$),
        tap(quotes => {
          this.draftQuotesSubject$.next(quotes.filter(q => !q.draftQuoteId));
          this.finalQuotesSubject$.next(quotes.filter(q => !!q.draftQuoteId));
          this.selectFocusedQuote(quotes);
        }),
        catchError(() => { this.notificationService.error('Failed to load existing quotes'); return of([]); }),
        finalize(() => this.isLoadingQuotes$.next(false))
      ).subscribe();
  }

  resetFormPartial() {
    this.quoteDate    = new Date().toISOString().split('T')[0];
    this.followUpDate = this.getDefaultFollowUpDate();
    this.notes        = '';
    this.terms        = 'Quote Valid for 60 days from date of issue.\nPrices based on site survey.';
    this.installationFee = 0;
    this.includeDeliveryFee = true;
    this.vatRateOverride = null;
    this.selectedBrackets = [];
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
    // The ShadePlus options stay: they belong to the product, which is still selected.
    this.selectedShadePlusId = null;
    this.selectedShadePlusDescription = '';
    this.includeValanceStyle = false;
    this.selectedValanceType = '';
    this.includeWallSealing  = false;
    this.extrasDescription   = '';
    this.extrasPrice         = 0;
    this.fabricCode          = '';
    this.selectedWindSensor  = '';
    this.enteredWidthCm      = null;
    this.selectedWidthCm     = null;
    this.selectedAwning      = null;
    this.discountType        = '';
    this.discountValue       = 0;
    this.editingFinalQuote   = null;
    this.quoteFormSupplyFitIncluded = false;
    this.clearQuoteFormRestore();
    this.quoteItemsSubject$.next([]);
    this.notificationService.success('');
  }

  // Width resolution: inherited from QuoteFormBase (rounds UP to the next
  // standard width), identical to Create Quote / Instant Quote / Invoice.

  // ── Draft quote selection ──────────────────────────────────────────────────

  /** Quote to pick out after loading (?quoteId=, from the workflow page's Quotes panel). */
  private focusQuoteId: number | null = null;

  /** Selects the draft for the focused quote: for a final, its draft, which shows the final grid. */
  private selectFocusedQuote(quotes: QuoteDto[]) {
    if (!this.focusQuoteId) return;
    const focused = quotes.find(q => q.quoteId === this.focusQuoteId);
    if (!focused) return;
    this.focusQuoteId = null;
    const draftId = focused.draftQuoteId || focused.quoteId;
    const draft = quotes.find(q => q.quoteId === draftId && !q.draftQuoteId);
    if (draft) this.selectDraftQuote(draft);
  }

  selectDraftQuote(quote: QuoteDto) {
    this.syncWorkflowSelectionForQuote(quote);
    this.selectedDraftQuote = quote;
    this.editingFinalQuote  = null;

    const hasLinked = !!quote.isFinal ||
      this.finalQuotesSubject$.value.some(fq => fq.draftQuoteId === quote.quoteId);

    if (!hasLinked) {
      this.populateFormFromQuote(quote);
    } else {
      this.clearQuoteLines();
    }
  }

  clearDraftSelection() {
    this.selectedDraftQuote = null;
    this.editingFinalQuote  = null;
    this.clearQuoteLines();
  }

  /** Empties the lines, discount and every control, so the total goes back to 0. */
  private clearQuoteLines() {
    this.vatRateOverride   = null;
    this.fabricCode         = '';
    this.selectedWindSensor = '';
    this.discountType      = '';
    this.discountValue     = 0;
    this.enteredWidthCm    = null;
    this.selectedWidthCm   = null;
    this.selectedAwning    = null;
    this.extrasDescription = '';
    this.extrasPrice       = 0;
    this.installationFee   = 0;
    this.quoteFormSupplyFitIncluded = false;
    this.resetAddonCheckboxes();
    this.quoteItemsSubject$.next([]);   // last, so the totals are worked out without the old discount
  }

  // ── Final quote actions ────────────────────────────────────────────────────

  editFinalQuote(fq: QuoteDto) {
    this.syncWorkflowSelectionForQuote(fq);
    this.editingFinalQuote = fq;
    this.populateFormFromQuote(fq);
  }

  deleteFinalQuote(fq: QuoteDto) {
    this.createQuoteService.deleteQuote(fq.quoteId)
      .pipe(takeUntil(this.destroy$), catchError(() => of(null)))
      .subscribe(() => {
        const remaining = this.finalQuotesSubject$.value.filter(q => q.quoteId !== fq.quoteId);
        this.finalQuotesSubject$.next(remaining);

        if (this.editingFinalQuote?.quoteId === fq.quoteId) {
          this.editingFinalQuote = null;
          this.clearQuoteLines();
        }
        this.notificationService.success(`Final Quote ${fq.quoteNumber} deleted.`);
        this.workflowStateService.notifyWorkflowChanged();
      });
  }

  regenerateFinalQuote(fq: QuoteDto) {
    this.downloadQuotePdf(fq);
  }

  // ── Form population ────────────────────────────────────────────────────────

  /**
   * Same restore flow as Create Quote (editQuote → populateFormFromQuote):
   * items are kept exactly as saved, the default Delivery Fee line is ensured,
   * and addon controls / installation fee are restored from the saved lines
   * (QuoteFormBase.restoreQuoteAddonSelections / restoreQuoteInstallationFee)
   * instead of being regenerated, so totals never change on reopen.
   */
  private populateFormFromQuote(quote: QuoteDto) {
    const parseDate = (d: string | Date): string =>
      typeof d === 'string' ? d.split('T')[0] : d.toISOString().split('T')[0];
    this.resetAddonCheckboxes();   // also clears any previous restore state
    this.quoteDate          = parseDate(quote.quoteDate);
    this.followUpDate       = parseDate(quote.followUpDate);
    this.discountType       = quote.discountType     || '';
    this.discountValue      = quote.discountValue    || 0;
    this.selectedWindSensor = quote.windSensorOption || '';
    this.fabricCode         = quote.fabricCode       || '';

    const baseQuoteItem = (quote.quoteItems || []).find(item => /\bwide x\b/i.test(item.description));
    this.quoteFormSupplyFitIncluded = !!baseQuoteItem?.description.toLowerCase().includes('supply & fit');
    this.restoreVatRate(quote.quoteItems || []);
    const items: QuoteItemDisplay[] = (quote.quoteItems || []).map(qi => ({
      productItemId:      qi.productItemId,
      description:        qi.description,
      quantity:           qi.quantity,
      unitPrice:          qi.unitPrice,
      taxRate:            this.vatRate,
      discountPercentage: qi.discountPercentage,
      amount:             this.calculateAmount(qi.quantity, qi.unitPrice, qi.taxRate, qi.discountPercentage)
    }));
    this.restoreDeliveryFeeChoice(quote);
    this.quoteItemsSubject$.next(tagAddonLines(items));
    this.ensureDefaultDeliveryFee();
    const restoredItems = this.quoteItemsSubject$.value;
    this.quoteFormRestoreItems = restoredItems;

    const baseItem = restoredItems.find(item => /\bwide x\b/i.test(item.description));
    this.quoteFormRestoreBaseItem = baseItem ?? null;
    const dimensions = baseItem ? parseAwningDimensions(baseItem.description) : null;
    this.enteredWidthCm  = dimensions?.widthCm ?? null;
    this.selectedWidthCm = this.resolveCeilingWidth(this.enteredWidthCm);
    this.selectedAwning  = dimensions?.projectionCm ?? null;
    this.installationFee = 0;

    this.restoreQuoteAddonSelections();
    this.restoreQuoteInstallationFee();
    this.onDiscountChange();
  }

  // ── Submit (create or update) final quote ──────────────────────────────────

  submitFinalQuote() {
    this.ensureDefaultDeliveryFee();
    const items = this.quoteItemsSubject$.value;
    if (!this.workflowId || !this.customerId || items.length === 0) {
      this.notificationService.error('Please select a draft quote and ensure at least one line item exists.');
      return;
    }
    if (this.editingFinalQuote) {
      this.updateExistingFinalQuote(items);
    } else {
      this.createNewFinalQuote(items);
    }
  }

  private createNewFinalQuote(items: QuoteItemDisplay[]) {
    if (!this.selectedDraftQuote?.quoteId) {
      this.notificationService.error('No draft quote selected.');
      return;
    }

    const dto: CreateFinalQuoteDto = {
      draftQuoteId:     this.selectedDraftQuote.quoteId,
      quoteDate:        this.quoteDate,
      followUpDate:     this.followUpDate,
      notes:            this.notes,
      terms:            this.terms,
      discountType:     this.discountType  || undefined,
      discountValue:    this.discountValue || 0,
      windSensorOption: this.selectedWindSensor || undefined,
      fabricCode:       this.fabricCode         || undefined,
      includeDeliveryFee: this.includeDeliveryFee,
      quoteItems: items.map(item => ({
        description:        item.description,
        quantity:           item.quantity,
        unitPrice:          item.unitPrice,
        taxRate:            this.vatRate,
        discountPercentage: item.discountPercentage || 0,
        productItemId:      item.productItemId
      }))
    };

    this.isLoading$.next(true);
    this.notificationService.error('');
    this.notificationService.success('');

    this.createQuoteService.createFinalQuote(dto)
      .pipe(
        takeUntil(this.destroy$),
        tap(async (newQuote) => {
          const finalQuote: QuoteDto = {
            ...newQuote,
            isFinal:      true,
            draftQuoteId: newQuote.draftQuoteId ?? this.selectedDraftQuote!.quoteId
          };
          this.finalQuotesSubject$.next([...this.finalQuotesSubject$.value, finalQuote]);

          if (this.selectedDraftQuote) {
            const updatedDraft = { ...this.selectedDraftQuote, isFinal: true };
            this.selectedDraftQuote = updatedDraft;
            this.draftQuotesSubject$.next(
              this.draftQuotesSubject$.value.map(d =>
                d.quoteId === updatedDraft.quoteId ? updatedDraft : d
              )
            );
          }

          this.notificationService.success(`Final Quote ${newQuote.quoteNumber} created successfully!`);
          this.workflowStateService.notifyStepCompleted('final-quote');

          const pdfBase64 = await this.generatePdf(newQuote);
          if (this.emailToCustomer) {
            this.sendQuoteEmail(newQuote, pdfBase64);
          }

          this.clearQuoteLines();
          this.cdr.markForCheck();
        }),
        catchError(error => {
          this.notificationService.error(error.message || 'Error generating final quote. Please try again.');
          return of(null);
        }),
        finalize(() => this.isLoading$.next(false))
      ).subscribe();
  }

  private updateExistingFinalQuote(items: QuoteItemDisplay[]) {
    const fq = this.editingFinalQuote!;
    const updateDto: UpdateQuoteDto = {
      quoteDate:     this.quoteDate,
      followUpDate:  this.followUpDate,
      notes:         this.notes,
      terms:         this.terms,
      // Sent even when empty: the API keeps the old discount when these are missing.
      discountType:  this.discountType,
      discountValue: this.discountType ? this.discountValue || 0 : 0,
      windSensorOption: this.selectedWindSensor || undefined,
      fabricCode:    this.fabricCode    || undefined,
      includeDeliveryFee: this.includeDeliveryFee,
      quoteItems: items.map(item => ({
        description:        item.description,
        quantity:           item.quantity,
        unitPrice:          item.unitPrice,
        taxRate:            this.vatRate,
        discountPercentage: item.discountPercentage || 0,
        productItemId:      item.productItemId
      })) as UpdateQuoteItemDto[]
    };

    this.isLoading$.next(true);
    this.notificationService.error('');
    this.notificationService.success('');

    this.createQuoteService.updateQuote(fq.quoteId, updateDto)
      .pipe(
        takeUntil(this.destroy$),
        tap(async (updatedQuote) => {
          const enriched: QuoteDto = {
            ...updatedQuote,
            isFinal:      true,
            draftQuoteId: updatedQuote.draftQuoteId ?? fq.draftQuoteId
          };
          const updated = this.finalQuotesSubject$.value.map(q =>
            q.quoteId === enriched.quoteId ? enriched : q
          );
          this.finalQuotesSubject$.next(updated);
          this.editingFinalQuote = null;

          this.notificationService.success(`Final Quote FINAL-${updatedQuote.quoteNumber} updated successfully!`);

          const pdfBase64 = await this.generatePdf(updatedQuote);
          if (this.emailToCustomer) {
            this.sendQuoteEmail(updatedQuote, pdfBase64);
          }

          this.clearQuoteLines();
          this.cdr.markForCheck();
        }),
        catchError(error => {
          this.notificationService.error(error.message || 'Error updating final quote. Please try again.');
          return of(null);
        }),
        finalize(() => this.isLoading$.next(false))
      ).subscribe();
  }

  // ── Email ──────────────────────────────────────────────────────────────────

  private sendQuoteEmail(quote: QuoteDto, pdfBase64: string | null) {
    const toEmail = this.customerEmail;
    if (!toEmail) { this.notificationService.error('Cannot send email: no customer email address found.'); return; }
    const body = this.buildQuoteEmailBody(quote);
    const attachments: EmailAttachmentPayload[] = [];
    if (pdfBase64) {
      attachments.push({
        fileName: `Quote_${quote.quoteNumber.replace(/^(?:DRAFT-|FINAL-)?QUOTE-/i, '')}_${this.customerName.replace(/\s+/g, '_')}.pdf`,
        base64Content: pdfBase64,
        contentType: 'application/pdf'
      });
    }
    const brochureProductId = this.getBrochureProductIdForQuote(quote);
    const payload: SendDirectEmailPayload = {
      toEmail, toName: this.customerName,
      subject: `Your Quote ${quote.quoteNumber.replace(/^(?:DRAFT-|FINAL-)?QUOTE-/i, '')} from Awnings Ireland`,
      body,
      attachments:    attachments.length > 0 ? attachments : undefined,
      attachBrochure: this.includeBrochure,
      productIds:     this.includeBrochure && brochureProductId ? [brochureProductId] : undefined
    };
    this.isSendingEmail$.next(true);
    this.emailTaskService.sendDirectEmail(payload)
      .pipe(takeUntil(this.destroy$), finalize(() => this.isSendingEmail$.next(false)))
      .subscribe({
        next: () => this.notificationService.success(`Final Quote ${quote.quoteNumber} emailed to ${toEmail}` + (attachments.length > 0 ? ' with PDF attached' : '')),
        error: () => this.notificationService.error('Quote saved but email could not be sent.')
      });
  }

  private buildQuoteEmailBody(quote: QuoteDto): string {
    // Same all-in layout as the PDF: standard parts share the awning's single price.
    const lines = allInLinesOfQuote(quote).map(i => `  - ${i.description.replace(/\n/g, ', ')} (Qty: ${i.quantity}) — €${i.amount.toFixed(2)}`).join('\n');
    const { subtotal: subTotal, deliveryFee, totalTax: tax, total } = this.calcSavedTotals(quote);
    return [
      `Dear ${this.customerName},`,
      '',
      `Please find your final quote reference FINAL-${quote.quoteNumber}.`,
      '',
      'Items:', lines, '',
      `Sub-Total : €${subTotal.toFixed(2)}`,
      ...(deliveryFee > 0 ? [`Delivery  : €${deliveryFee.toFixed(2)}`] : []),
      `VAT       : €${tax.toFixed(2)}`,
      `Total     : €${total.toFixed(2)}`,
      '', this.terms, '',
      'Kind regards,', 'Awnings Ireland'
    ].join('\n');
  }

  // ── PDF ────────────────────────────────────────────────────────────────────

  private async generatePdf(quote: QuoteDto): Promise<string | null> {
    const items = this.quoteItemsSubject$.value;
    const totals = this.calcFormTotals(items);

    const pdfData: QuotePdfData = {
      quoteNumber:        quote.quoteNumber.replace(/^(?:DRAFT-|FINAL-)?QUOTE-/i, ''),
      fileNamePrefix:     'Quote',
      quoteDate:          typeof quote.quoteDate === 'string' ? quote.quoteDate : (quote.quoteDate as Date).toISOString(),
      expiryDate:         this.followUpDate,
      customerName:       this.customerName,
      customerAddress:    this.customerAddress    || '',
      customerCity:       this.customerCity       || '',
      customerPostalCode: this.customerPostalCode || '',
      reference:          this.selectedProductName || 'Final Awning Quote',
      items: items.map(i => ({
        description: i.description,
        quantity:    i.quantity,
        unitPrice:   i.unitPrice,
        tax:         i.taxRate ?? this.vatRate,
        amount:      i.amount,
        productItemId: i.productItemId,
        addonId:     i.id
      })),
      subtotal:    totals.subtotal,
      deliveryFee: totals.deliveryFee,
      discount:    totals.totalDiscount > 0 ? totals.totalDiscount : undefined,
      totalTax:    totals.totalTax,
      taxRate:     this.vatRate,
      total:       totals.total,
      terms:     this.terms,
      allInPricing: true
    };

    if (typeof this.pdfService.generateQuotePdfAsBase64 === 'function') {
      return await this.pdfService.generateQuotePdfAsBase64(pdfData);
    }
    await this.pdfService.generateQuotePdf(pdfData);
    return null;
  }

  private async downloadQuotePdf(fq: QuoteDto) {
    const items         = withoutDeliveryFeeLines(fq.quoteItems || []);
    const totals        = this.calcSavedTotals(fq);
    const followUp      = typeof fq.followUpDate === 'string'
      ? fq.followUpDate.split('T')[0]
      : (fq.followUpDate as Date).toISOString().split('T')[0];

    const pdfData: QuotePdfData = {
      quoteNumber:        fq.quoteNumber,
      quoteDate:          typeof fq.quoteDate === 'string' ? fq.quoteDate : (fq.quoteDate as Date).toISOString(),
      expiryDate:         followUp,
      customerName:       this.customerName,
      customerAddress:    this.customerAddress    || '',
      customerCity:       this.customerCity       || '',
      customerPostalCode: this.customerPostalCode || '',
      reference:          this.selectedProductName || 'Final Awning Quote',
      items: items.map(i => ({
        description: i.description,
        quantity:    i.quantity,
        unitPrice:   i.unitPrice,
        tax:         i.taxRate ?? this.vatRate,
        amount:      i.quantity * i.unitPrice * (1 - (i.discountPercentage || 0) / 100),
        productItemId: i.productItemId
      })),
      subtotal:    totals.subtotal,
      deliveryFee: totals.deliveryFee,
      discount:    totals.totalDiscount > 0 ? totals.totalDiscount : undefined,
      totalTax:    totals.totalTax,
      taxRate:     this.vatRate,
      total:       totals.total,
      terms:     this.terms,
      allInPricing: true
    };

    await this.pdfService.generateQuotePdf(pdfData);
  }

  // ── Addon checkbox reset ───────────────────────────────────────────────────

  private resetAddonCheckboxes() {
    this.clearQuoteFormRestore();
    this.selectedBrackets         = [];
    this.selectedMotor            = '';
    this.selectedHeater           = '';
    this.selectedLightingCassette = '';
    this.selectedControl          = '';
    this.includeElectrician         = false;
    this.selectedRalType            = '';
    this.ralCustomCode              = '';
    this.selectedFrameColourId      = null;
    this.includeCorrosionProtection = false;
    this.corrosionProtectionPrice   = 0;
    this.over50Km                   = false;
    this.includeShadeplus           = false;
    this.includeValanceStyle      = false;
    this.selectedValanceType      = 'Straight';
    this.includeWallSealing       = false;
  }
}
