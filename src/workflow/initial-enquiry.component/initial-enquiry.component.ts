import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { DomSanitizer, SafeHtml, SafeResourceUrl } from '@angular/platform-browser';
import { environment } from '../../app/environments/environment';
import { HttpClient } from '@angular/common/http';
import { BehaviorSubject, Subject, of } from 'rxjs';
import { takeUntil, finalize, catchError } from 'rxjs/operators';

import { WorkflowService, InitialEnquiryDto } from '../../service/workflow.service';
import { EmailTaskService, EmailTask, SendTaskEmailPayload, SendDirectEmailPayload, TaskSourceType } from '../../service/email-task.service';
import { SignatureService, UserSignatureDto } from '../../service/signature.service';
import { AuthService } from '../../service/auth.service';
import { PdfGenerationService, QuotePdfData } from '../../service/pdf-generation.service';
import { InboxNotificationService } from '../../service/inbox-notification.service';
import { CreateQuoteService, QuoteDto } from '../../service/create-quote.service';
import { Customer, CustomerService } from '../../service/customer-service';
import { QUOTE_VAT_RATE } from '../quote.constants';
import { calculateSavedTotals, withoutDeliveryFeeLines } from '../quote-totals';
import { EMAIL_TEMPLATES, EmailTemplateContext, EmailTemplateKey, defaultTemplateForWorkflow, findEmailTemplate } from '../email-templates';

export interface CustomerEmailRow {
  taskId: number; subject: string; fromEmail: string; fromName: string;
  dateAdded: Date; status: string; taskType: string; priority: string;
  emailBody: string; bodyBlobUrl?: string | null; category: string;
}

export interface PendingAttachment {
  fileName: string; contentType: string; base64Content: string; sizeBytes: number;
}

/** All editable fields inside the signature format builder modal. */
export interface SigFormState {
  label:          string;
  fullName:       string;
  jobTitle:       string;
  company:        string;
  phone:          string;
  mobile:         string;
  email:          string;
  website:        string;
  greetingText:   string;
  customGreeting: string;
  separatorStyle: string;
  layoutOrder:    string;
  fontFamily:     string;   // ← NEW
  isDefault:      boolean;
}

// ── Font options ──────────────────────────────────────────────────────────────
export interface FontOption {
  value:     string;   // token stored in DB
  label:     string;   // display name
  css:       string;   // actual CSS font-family value
  preview:   string;   // sample text shown in the font card
}

const FONT_OPTIONS: FontOption[] = [
  { value: 'georgia',   label: 'Georgia',         css: 'Georgia, "Times New Roman", serif',                           preview: 'Aa — Classic & Elegant'   },
  { value: 'times',     label: 'Times New Roman',  css: '"Times New Roman", Times, serif',                             preview: 'Aa — Traditional Serif'    },
  { value: 'palatino',  label: 'Palatino',         css: '"Palatino Linotype", Palatino, "Book Antiqua", serif',        preview: 'Aa — Refined & Literary'   },
  { value: 'garamond',  label: 'Garamond',         css: 'Garamond, "EB Garamond", Georgia, serif',                     preview: 'Aa — Timeless & Scholarly' },
  { value: 'arial',     label: 'Arial',            css: 'Arial, Helvetica, sans-serif',                                preview: 'Aa — Clean & Modern'       },
  { value: 'verdana',   label: 'Verdana',          css: 'Verdana, Geneva, sans-serif',                                 preview: 'Aa — Friendly & Readable'  },
  { value: 'trebuchet', label: 'Trebuchet MS',     css: '"Trebuchet MS", Trebuchet, Arial, sans-serif',                preview: 'Aa — Informal & Fresh'     },
  { value: 'calibri',   label: 'Calibri',          css: 'Calibri, Candara, Segoe, sans-serif',                         preview: 'Aa — Contemporary Office'  },
  { value: 'courier',   label: 'Courier New',      css: '"Courier New", Courier, monospace',                           preview: 'Aa — Typewriter Mono'      },
];

const BLANK_SIG_FORM = (): SigFormState => ({
  label: '', fullName: '', jobTitle: '', company: '',
  phone: '', mobile: '', email: '', website: '',
  greetingText: 'Kindest regards,', customGreeting: '',
  separatorStyle: 'blank_line', layoutOrder: 'name_first',
  fontFamily: 'georgia',
  isDefault: false
});

const GREETING_PRESETS = [
  'Kindest regards,', 'Kind regards,', 'Best regards,',
  'Best wishes,', 'Many thanks,', 'Thanks,',
  'Warm regards,', 'Yours sincerely,', 'Cheers,', 'custom'
];

const SEPARATOR_OPTIONS = [
  { value: 'blank_line',  label: 'Blank line'       },
  { value: 'single_dash', label: '—  (single dash)' },
  { value: 'double_dash', label: '— —  (double dash)' },
  { value: 'none',        label: 'None'              },
];

const LAYOUT_OPTIONS = [
  { value: 'name_first',    label: 'Name → Job Title → Company' },
  { value: 'company_first', label: 'Company → Name → Job Title' },
];

import { NotificationService } from '../../service/notification.service';
import { WorkflowStateService } from '../../service/workflow-state.service';
import { QuickCalculatorComponent } from '../../app/quick-calculator.component/quick-calculator.component';
import { QuillModule } from 'ngx-quill';
@Component({
  selector: 'app-initial-enquiry',
  standalone: true,
  imports: [CommonModule, FormsModule, QuickCalculatorComponent, QuillModule],
  templateUrl: './initial-enquiry.component.html',
  styleUrl: './initial-enquiry.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class InitialEnquiryComponent implements OnInit, OnDestroy {

  // ── Route context ──────────────────────────────────────────────────────────
  workflowId: number | null = null;
  customerId: number | null = null;
  customerName = ''; customerEmail = ''; productName = '';
  fromFollowUp: number | null = null;
  fromTask: number | null = null;
  /** Inner tab of the top panel: the team's enquiry history, or the customer's emails. */
  activeHistoryTab: 'history' | 'emails' = 'history';

  // ── Observable state ───────────────────────────────────────────────────────
  isLoadingEnquiries$ = new BehaviorSubject<boolean>(false);
  isLoadingEmails$    = new BehaviorSubject<boolean>(false);
  isSaving$           = new BehaviorSubject<boolean>(false);
  isSendingEmail$     = new BehaviorSubject<boolean>(false);
  isLoadingSigs$      = new BehaviorSubject<boolean>(false);
  isSavingSig$        = new BehaviorSubject<boolean>(false);
  sendingDraftId:      number | null = null;
  generatingAutoReply: number | null = null;
  autoReplyLoaded       = false;
  newCommentsHtml:      SafeHtml | null = null;
  showCommentsPreview   = false;
  
  

  // ── Data ───────────────────────────────────────────────────────────────────
  enquiries: InitialEnquiryDto[] = [];
  customerEmails: CustomerEmailRow[] = [];
  userSignatures: UserSignatureDto[] = [];

  // ── Exposed constants for template ────────────────────────────────────────
  readonly greetingPresets  = GREETING_PRESETS;
  readonly separatorOptions = SEPARATOR_OPTIONS;

  readonly quillModules = {
    toolbar: [
      [{ font: [] }, { size: ['small', false, 'large', 'huge'] }],
      ['bold', 'italic', 'underline'],
      [{ color: [] }, { background: [] }],
      [{ list: 'ordered' }, { list: 'bullet' }],
      ['clean']
    ]
  };
  readonly layoutOptions    = LAYOUT_OPTIONS;
  readonly fontOptions      = FONT_OPTIONS;   // ← NEW

  // ── Quill editor instance (add-form) — needed for programmatic content updates ──
  private _quillEditor: any = null;

  onQuillEditorCreated(editor: any): void {
    this._quillEditor = editor;
    // If content was already loaded before the editor initialised, apply it now.
    // We use root.innerHTML directly so the browser parses <p> as block elements
    // instead of going through Quill's clipboard Delta conversion which can flatten structure.
    if (this.newComments) {
      editor.root.innerHTML = this.newComments;
    }
  }

  /** Sets newComments AND forces Quill to re-render with correct paragraph structure. */
  private setNewCommentsHtml(html: string): void {
    this.newComments = html;
    if (this._quillEditor) {
      this._quillEditor.root.innerHTML = html;
    }
    this.cdr.markForCheck();
  }

  // ── Add form ───────────────────────────────────────────────────────────────
  newEmail          = '';
  newComments       = '';
  newSignature      = '';
  newSigFontFamily  = 'georgia';   // ← tracks active font for add-form textarea
  sendEmailOnAdd    = false;

  // ── Email templates (one per workflow stage) ──────────────────────────────
  readonly emailTemplates = EMAIL_TEMPLATES;
  /** Template used for the Add Enquiry form; defaults to the workflow's current stage. */
  selectedTemplateKey: EmailTemplateKey = 'initial_enquiry';
  /** Subject for the email sent from the Add Enquiry form (editable). */
  newSubject        = '';
  /** Set once the user picks a template, so the stage default no longer overrides it. */
  private templateChosenByUser = false;
  /** Template last applied in the Send Email modal ('' = none). */
  sendTemplateKey: EmailTemplateKey | '' = '';

  // ── Over-50-Km site visit quote ───────────────────────────────────────────
  includeSiteVisitInEmail        = false;
  isGeneratingSiteVisitPdf$      = new BehaviorSubject<boolean>(false);
  private siteVisitPdfBase64: string | null = null;

  // ── Workflow quote + product brochure attachments ─────────────────────────
  /** Most recent quote for this workflow (final preferred over draft). */
  /** The quote attached by "Attach quote": the newest by default, or the one picked. */
  latestQuote: QuoteDto | null = null;
  /** The workflow's quotes, newest first, for the attach picker. */
  workflowQuotes: QuoteDto[] = [];
  workflowProductId: number | null = null;
  attachQuoteInEmail    = true;
  attachBrochureInEmail = true;
  private customerAddress = ''; private customerCity = ''; private customerPostalCode = '';

  // ── Delete enquiry modal ───────────────────────────────────────────────────
  showDeleteModal     = false;
  deletingEnquiry: InitialEnquiryDto | null = null;
  isDeleting$         = new BehaviorSubject<boolean>(false);

  // ── Edit enquiry modal ─────────────────────────────────────────────────────
  showEditModal     = false;
  editingEnquiry: InitialEnquiryDto | null = null;
  editEmail         = '';
  editComments      = '';
  editSignature     = '';
  editSigFontFamily = 'georgia';   // ← tracks active font for edit-modal textarea
  sendEmailOnUpdate = false;

  // ── Signature builder modal ────────────────────────────────────────────────
  showSigBuilder    = false;
  editingSigId: number | null = null;
  sigForm: SigFormState = BLANK_SIG_FORM();
  sigPreview = '';

  // ── Email preview modal ────────────────────────────────────────────────────
  showEmailModal       = false;
  emailModalTask:      CustomerEmailRow | null = null;
  emailModalBodyHtml:  SafeHtml | null = null;
  emailModalSafeUrl:   SafeResourceUrl | null = null;
  private _emailModalBlobUrl: string | null = null;
  isLoadingEmailBody   = false;

  // ── Enquiry HTML viewer ────────────────────────────────────────────────────
  showEnquiryHtmlModal = false;
  enquiryHtmlContent:  SafeHtml | null = null;
  enquiryHtmlTitle:    string = '';

  // ── Send-email modal ───────────────────────────────────────────────────────
  showSendModal   = false;
  sendModalTaskId: number | null = null;
  sendSubject = ''; sendBody = ''; sendToEmail = '';
  sendPendingAttachments: PendingAttachment[] = [];

  // ── Quick Calculator ───────────────────────────────────────────────────────
  showQuickCalculator = false;



  // ── Attachments ────────────────────────────────────────────────────────────
  pendingAttachments: PendingAttachment[] = [];
  editPendingAttachments: PendingAttachment[] = [];

  private destroy$ = new Subject<void>();

  constructor(
    private route: ActivatedRoute,
    private workflowService: WorkflowService,
    private emailTaskService: EmailTaskService,
    private signatureService: SignatureService,
    private sanitizer: DomSanitizer,
    private notificationService: NotificationService,
    private workflowStateService: WorkflowStateService,
    private http: HttpClient,
    private cdr: ChangeDetectorRef,
    private pdfGenerationService: PdfGenerationService,
    private inboxNotif: InboxNotificationService,
    private createQuoteService: CreateQuoteService,
    private customerService: CustomerService,
    private authService: AuthService) {}

  ngOnInit() {
    this.loadUserSignatures();
    this.route.queryParams.pipe(takeUntil(this.destroy$)).subscribe(params => {
      this.workflowId    = params['workflowId']    ? +params['workflowId']    : null;
      this.customerId    = params['customerId']    ? +params['customerId']    : null;
      this.customerName  = params['customerName']  ?? '';
      this.customerEmail = params['customerEmail'] ?? '';
      this.fromFollowUp  = params['fromFollowUp']  ? +params['fromFollowUp']  : null;
      this.fromTask      = params['fromTask']      ? +params['fromTask']      : null;
      this.newEmail      = this.customerEmail;

      // Reset draft state so new workflow content always loads into the editor
      this.autoReplyLoaded     = false;
      this.newComments         = '';
      this.newCommentsHtml     = null;
      this.showCommentsPreview = false;
      if (this._quillEditor) {
        this._quillEditor.root.innerHTML = '';
      }

      this.loadAll();
      this.cdr.markForCheck();
    });
  }

  ngOnDestroy() { this.destroy$.next(); this.destroy$.complete(); }

  // ── Font helpers ───────────────────────────────────────────────────────────

  /** Resolve a font token to its CSS font-family string. */
  fontCss(token: string): string {
    return FONT_OPTIONS.find(f => f.value === token)?.css
      ?? 'Georgia, "Times New Roman", serif';
  }

  /** Get the FontOption object for a token. */
  fontOption(token: string): FontOption {
    return FONT_OPTIONS.find(f => f.value === token) ?? FONT_OPTIONS[0];
  }

  // ── Signature loading ──────────────────────────────────────────────────────

  loadUserSignatures(): void {
    this.isLoadingSigs$.next(true);
    this.signatureService.getSignatures()
      .pipe(takeUntil(this.destroy$), finalize(() => this.isLoadingSigs$.next(false)))
      .subscribe({
        next: (sigs) => {
          this.userSignatures = sigs;
          // Replace an empty or built-in fallback signature with the user's own
          // (default, else first created). A signature the user picked/typed is kept.
          const preferred = this.preferredSignature;
          if (preferred && (!this.newSignature.trim() || this.newSignature === this._fallbackSignature)) {
            this.newSignature     = preferred.signatureText;
            this.newSigFontFamily = preferred.fontFamily ?? 'georgia';
          }
          this.cdr.markForCheck();
        },
        error: () => { /* non-fatal */ }
      });
  }

  // ── Signature picker helpers ───────────────────────────────────────────────

  applySignatureToAdd(sig: UserSignatureDto): void {
    this.newSignature     = sig.signatureText;
    this.newSigFontFamily = sig.fontFamily ?? 'georgia';   // ← apply font
  }

  applySignatureToEdit(sig: UserSignatureDto): void {
    this.editSignature     = sig.signatureText;
    this.editSigFontFamily = sig.fontFamily ?? 'georgia';  // ← apply font
  }

  get defaultSignature(): UserSignatureDto | undefined {
    return this.userSignatures.find(s => s.isDefault);
  }

  /** The user's default signature; if none is marked default, the first one they created. */
  get preferredSignature(): UserSignatureDto | undefined {
    const def = this.defaultSignature;
    if (def) return def;
    const time = (s: UserSignatureDto) => s.dateCreated ? new Date(s.dateCreated).getTime() : Number.MAX_SAFE_INTEGER;
    return [...this.userSignatures].sort((a, b) =>
      (time(a) - time(b)) || ((a.signatureId ?? 0) - (b.signatureId ?? 0)))[0];
  }

  /** Hardcoded signature last applied by the template; lets us swap it once real signatures load. */
  private _fallbackSignature: string | null = null;

  /** Built-in default signature, signed with the logged-in user's name. Used when they have no signature. */
  private get defaultFallbackSignature(): string {
    const u = this.authService.currentUserValue;
    const name = [u?.firstName, u?.lastName].filter(Boolean).join(' ').trim();
    return this.buildQuoteSignatureText(name || '[Salesperson Name]');
  }

  // ── Signature builder modal ────────────────────────────────────────────────

  openBuilderForNew(): void {
    this.editingSigId   = null;
    this.sigForm        = BLANK_SIG_FORM();
    this.refreshPreview();
    this.showSigBuilder = true;
  }

  openBuilderForEdit(sig: UserSignatureDto): void {
    this.editingSigId = sig.signatureId ?? null;
    this.sigForm = {
      label:          sig.label,
      fullName:       sig.fullName  ?? '',
      jobTitle:       sig.jobTitle  ?? '',
      company:        sig.company   ?? '',
      phone:          sig.phone     ?? '',
      mobile:         sig.mobile    ?? '',
      email:          sig.email     ?? '',
      website:        sig.website   ?? '',
      greetingText:   GREETING_PRESETS.includes(sig.greetingText) ? sig.greetingText : 'custom',
      customGreeting: GREETING_PRESETS.includes(sig.greetingText) ? '' : sig.greetingText,
      separatorStyle: sig.separatorStyle ?? 'blank_line',
      layoutOrder:    sig.layoutOrder    ?? 'name_first',
      fontFamily:     sig.fontFamily     ?? 'georgia',     // ← restore saved font
      isDefault:      sig.isDefault
    };
    this.refreshPreview();
    this.showSigBuilder = true;
  }

  closeSigBuilder(): void {
    this.showSigBuilder = false;
    this.editingSigId   = null;
    this.sigForm        = BLANK_SIG_FORM();
    this.sigPreview     = '';
  }

  refreshPreview(): void {
    this.sigPreview = this.buildSignatureText(this.sigForm);
  }

  buildSignatureText(f: SigFormState): string {
    const greeting = f.greetingText === 'custom'
      ? (f.customGreeting.trim() || 'Kindest regards,')
      : f.greetingText;

    let sep = '';
    if      (f.separatorStyle === 'blank_line')  sep = '\n';
    else if (f.separatorStyle === 'single_dash') sep = '\n—';
    else if (f.separatorStyle === 'double_dash') sep = '\n— —';

    const nameBlock: string[]    = [];
    const companyBlock: string[] = [];

    if (f.layoutOrder === 'name_first') {
      if (f.fullName) nameBlock.push(f.fullName.trim());
      if (f.jobTitle) nameBlock.push(f.jobTitle.trim());
      if (f.company)  companyBlock.push(f.company.trim());
    } else {
      if (f.company)  companyBlock.push(f.company.trim());
      if (f.fullName) nameBlock.push(f.fullName.trim());
      if (f.jobTitle) nameBlock.push(f.jobTitle.trim());
    }

    const contactLines: string[] = [
      ...(f.layoutOrder === 'name_first' ? [...nameBlock, ...companyBlock] : [...companyBlock, ...nameBlock]),
      ...(f.phone   ? [`Tel: ${f.phone.trim()}`]  : []),
      ...(f.mobile  ? [`Mob: ${f.mobile.trim()}`] : []),
      ...(f.email   ? [f.email.trim()]             : []),
      ...(f.website ? [f.website.trim()]           : []),
    ];

    const parts: string[] = [greeting];
    if (sep) parts.push(sep);
    if (contactLines.length) parts.push(contactLines.join('\n'));
    return parts.join('\n');
  }

  saveSigFromBuilder(): void {
    if (!this.sigForm.label.trim()) { this.showError('Label is required.'); return; }

    const resolvedGreeting = this.sigForm.greetingText === 'custom'
      ? (this.sigForm.customGreeting.trim() || 'Kindest regards,')
      : this.sigForm.greetingText;

    const dto: UserSignatureDto = {
      label:          this.sigForm.label.trim(),
      fullName:       this.sigForm.fullName  || undefined,
      jobTitle:       this.sigForm.jobTitle  || undefined,
      company:        this.sigForm.company   || undefined,
      phone:          this.sigForm.phone     || undefined,
      mobile:         this.sigForm.mobile    || undefined,
      email:          this.sigForm.email     || undefined,
      website:        this.sigForm.website   || undefined,
      greetingText:   resolvedGreeting,
      separatorStyle: this.sigForm.separatorStyle,
      layoutOrder:    this.sigForm.layoutOrder,
      fontFamily:     this.sigForm.fontFamily,              // ← save chosen font
      signatureText:  this.buildSignatureText(this.sigForm),
      isDefault:      this.sigForm.isDefault
    };

    this.isSavingSig$.next(true);
    const req$ = this.editingSigId
      ? this.signatureService.updateSignature(this.editingSigId, dto)
      : this.signatureService.createSignature(dto);

    req$.pipe(takeUntil(this.destroy$), finalize(() => this.isSavingSig$.next(false)))
      .subscribe({
        next: (saved) => {
          if (saved.isDefault)
            this.userSignatures = this.userSignatures.map(s => ({ ...s, isDefault: false }));

          if (this.editingSigId) {
            const idx = this.userSignatures.findIndex(s => s.signatureId === saved.signatureId);
            if (idx !== -1) this.userSignatures[idx] = saved;
            else this.userSignatures = [...this.userSignatures, saved];
          } else {
            this.userSignatures = [...this.userSignatures, saved];
          }
          this.userSignatures = [...this.userSignatures];
          this.cdr.markForCheck();
          this.showSuccess(this.editingSigId ? 'Signature updated.' : 'Signature saved.');
          this.closeSigBuilder();
        },
        error: () => this.showError('Failed to save signature.')
      });
  }

  setDefaultSig(sig: UserSignatureDto): void {
    if (!sig.signatureId) return;
    this.signatureService.setDefault(sig.signatureId).pipe(takeUntil(this.destroy$)).subscribe({
      next: () => {
        this.userSignatures = this.userSignatures.map(s => ({ ...s, isDefault: s.signatureId === sig.signatureId }));
        this.cdr.markForCheck();
        this.showSuccess(`"${sig.label}" set as default.`);
      },
      error: () => this.showError('Failed to set default.')
    });
  }

  deleteSig(sig: UserSignatureDto): void {
    if (!sig.signatureId) return;
    this.signatureService.deleteSignature(sig.signatureId).pipe(takeUntil(this.destroy$)).subscribe({
      next: () => { this.userSignatures = this.userSignatures.filter(s => s.signatureId !== sig.signatureId); this.cdr.markForCheck(); this.showSuccess('Signature deleted.'); },
      error: () => this.showError('Failed to delete signature.')
    });
  }

  // ── Data loading ───────────────────────────────────────────────────────────

  loadAll() {
    if (this.workflowId) this.loadEnquiries(this.workflowId);
    if (this.customerId) this.loadCustomerEmails(this.customerId);
    if (this.customerId && this.workflowId) this.loadProductName(this.customerId, this.workflowId);
    if (this.workflowId) this.loadLatestQuote(this.workflowId);
    if (this.customerId) this.loadCustomerAddress(this.customerId);
  }

  private loadLatestQuote(workflowId: number): void {
    this.createQuoteService.getQuotesByWorkflowId(workflowId)
      .pipe(takeUntil(this.destroy$), catchError(() => of([] as QuoteDto[])))
      .subscribe(quotes => {
        // Newest quote wins (draft or final), so a quote just created from
        // Instant Quote is the one offered for attachment.
        const stamp = (q: QuoteDto) => new Date(q.updatedAt ?? q.createdAt).getTime();
        this.workflowQuotes = [...quotes].sort((a, b) => stamp(b) - stamp(a));
        this.latestQuote = this.workflowQuotes[0] ?? null;
        this.cdr.markForCheck();
      });
  }

  /** Instant Quote saved a quote — refresh so "Attach quote" picks it up. */
  onInstantQuoteLinked(workflowId: number): void {
    if (workflowId !== this.workflowId) return;
    this.attachQuoteInEmail = true;
    this.loadLatestQuote(workflowId);
  }

  private loadCustomerAddress(customerId: number): void {
    this.customerService.getCustomerById(customerId)
      .pipe(takeUntil(this.destroy$), catchError(() => of(null)))
      .subscribe((customer: Customer | null) => {
        if (!customer) return;
        this.customerAddress    = [customer.address1, customer.address2, customer.address3].filter(Boolean).join(', ');
        this.customerCity       = customer.county  || '';
        this.customerPostalCode = customer.eircode || '';
      });
  }

  /** The user picked which quote to attach. */
  onAttachQuoteChange(quoteId: number): void {
    this.latestQuote = this.workflowQuotes.find(q => q.quoteId === Number(quoteId)) ?? this.latestQuote;
  }

  /** Picker label for a quote, e.g. "FINAL 1042 · 12 Dec 2026". */
  attachQuoteLabel(q: QuoteDto): string {
    const ref  = q.quoteNumber.replace(/^(?:DRAFT-|FINAL-)?QUOTE-/i, '');
    const kind = q.draftQuoteId ? 'Final' : 'Draft';
    const when = new Date(q.updatedAt ?? q.createdAt)
      .toLocaleDateString('en-IE', { day: '2-digit', month: 'short', year: 'numeric' });
    return `${kind} ${ref} · ${when}`;
  }

  /** Display reference for the latest quote, e.g. "1042" from "DRAFT-QUOTE-1042". */
  get latestQuoteRef(): string {
    return this.latestQuote?.quoteNumber.replace(/^(?:DRAFT-|FINAL-)?QUOTE-/i, '') ?? '';
  }

  private async buildLatestQuotePdfAttachment(): Promise<PendingAttachment | null> {
    const q = this.latestQuote;
    if (!q) return null;
    // The "Delivery Fee" line is shown under the totals, not in the item list.
    const items = withoutDeliveryFeeLines(q.quoteItems ?? []);
    const { subtotal, deliveryFee, totalDiscount, totalTax, total } = calculateSavedTotals(q.quoteItems ?? [], {
      discountType: q.discountType, discountValue: q.discountValue, fallbackTaxRate: QUOTE_VAT_RATE
    });
    const toDate = (d: string | Date) => typeof d === 'string' ? d.split('T')[0] : d.toISOString().split('T')[0];
    const ref = this.latestQuoteRef;
    const base64 = await this.pdfGenerationService.generateQuotePdfAsBase64({
      quoteNumber:        ref,
      fileNamePrefix:     'Quote',
      quoteDate:          toDate(q.quoteDate),
      expiryDate:         toDate(q.followUpDate),
      customerName:       this.customerName || 'Customer',
      customerAddress:    this.customerAddress,
      customerCity:       this.customerCity,
      customerPostalCode: this.customerPostalCode,
      reference:          this.productName || 'Awning Quote',
      items: items.map(i => ({
        description: i.description,
        quantity:    i.quantity,
        unitPrice:   i.unitPrice,
        tax:         i.taxRate ?? QUOTE_VAT_RATE,
        amount:      i.quantity * i.unitPrice * (1 - (i.discountPercentage || 0) / 100)
      })),
      subtotal,
      deliveryFee,
      discount:  totalDiscount > 0 ? totalDiscount : undefined,
      totalTax,
      taxRate:   items[0]?.taxRate ?? QUOTE_VAT_RATE,
      total,
      terms:     'Quote Valid for 60 days from date of issue.\nPrices based on site survey.'
    });
    return {
      fileName:      `Quote_${ref}_${(this.customerName || 'Customer').replace(/\s+/g, '_')}.pdf`,
      contentType:   'application/pdf',
      base64Content: base64,
      sizeBytes:     Math.round(base64.length * 0.75)
    };
  }

  loadProductName(customerId: number, workflowId: number): void {
    this.workflowService.getWorkflowsForCustomer(customerId)
      .pipe(takeUntil(this.destroy$), catchError(() => of([])))
      .subscribe(workflows => {
        const match = workflows.find((w: any) => w.workflowId === workflowId) ?? workflows[0];
        if (match?.productName) this.productName = match.productName;
        this.workflowProductId = match?.productId ?? null;
        if (!this.templateChosenByUser) this.selectedTemplateKey = defaultTemplateForWorkflow(match);
        this.applyTemplateToEnquiryForm();
        this.cdr.markForCheck();
      });
  }

  private get templateContext(): EmailTemplateContext {
    return {
      firstName:    (this.customerName || '').split(' ')[0].trim() || 'Customer',
      customerName: this.customerName || 'Customer',
      model:        this.productName || '[Model Name]'
    };
  }

  /** Subject of the template selected in the Add Enquiry form. */
  private get selectedTemplateSubject(): string {
    return findEmailTemplate(this.selectedTemplateKey).subject(this.templateContext);
  }

  /** The user picked a template in the Add Enquiry form: replace body and subject (signature kept). */
  onTemplateChange(key: EmailTemplateKey): void {
    this.selectedTemplateKey  = key;
    this.templateChosenByUser = true;
    this.autoReplyLoaded      = false;   // an explicit choice replaces any loaded auto-reply draft
    const t = findEmailTemplate(key);
    this.setNewCommentsHtml(this.plainTextToHtml(t.body(this.templateContext)));
    this.newSubject = t.subject(this.templateContext);
  }

  private buildQuoteSignatureText(salesperson: string): string {
    return `Kind regards,

${salesperson}
Awnings of Ireland.
As featured on Room to Improve with Dermot Bannon.

Watch the episode here https://www.rte.ie/player/series/room-to-improve

Awnings of Ireland
Tel:   +353 (0) 1 652 3014
Showroom: Unit 2, 52 Bracken Road, Sandyford, Dublin 18, D18 XF83`;
  }

  private applyTemplateToEnquiryForm(): void {
    if (!this.templateChosenByUser || !this.newSubject.trim()) this.newSubject = this.selectedTemplateSubject;
    if (this.autoReplyLoaded) return;   // keep draft content if user already loaded it
    const template = findEmailTemplate(this.selectedTemplateKey);
    // The comments field is a Quill (HTML) editor: plain-text newlines would collapse
    // into one paragraph, so convert each paragraph to its own <p>.
    this.setNewCommentsHtml(this.plainTextToHtml(template.body(this.templateContext)));

    const preferred = this.preferredSignature;
    if (preferred) {
      this.newSignature       = preferred.signatureText;
      this.newSigFontFamily   = preferred.fontFamily ?? 'georgia';
      this._fallbackSignature = null;
    } else {
      // Signatures not loaded yet (or none created) — use the built-in one;
      // loadUserSignatures() swaps it for the user's own when they arrive.
      this.newSignature       = this.defaultFallbackSignature;
      this._fallbackSignature = this.newSignature;
    }
  }

  /** Converts blank-line-separated plain text into HTML paragraphs (single newlines → <br>). */
  private plainTextToHtml(text: string): string {
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return text.split(/\n\s*\n/)
      .map(p => p.trim())
      .filter(p => p)
      .map(p => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`)
      .join('');
  }

  loadEnquiries(workflowId: number) {
    this.isLoadingEnquiries$.next(true);
    this.workflowService.getInitialEnquiryForWorkflow(workflowId)
      .pipe(takeUntil(this.destroy$), finalize(() => this.isLoadingEnquiries$.next(false)))
      .subscribe({
        next: (data) => {
          this.enquiries = data;
          this.historyPage = 1;
          if (!this.newEmail && data.length) {
            const first = data.find(e => e.email);
            if (first) { this.newEmail = first.email; this.customerEmail = first.email; }
          }
          // If a saved draft reply exists, pre-load it so the user sees it immediately
          // instead of the generic default template. The autoReplyLoaded flag prevents
          // applyTemplateToEnquiryForm() from overwriting it.
          if (!this.autoReplyLoaded && data.length && data[0].autoReplyContent) {
            this.autoReplyLoaded = true;
            this.setNewCommentsHtml(this.extractBodyHtml(data[0].autoReplyContent));
          }
          this.cdr.markForCheck();
        },
        error: () => this.showError('Failed to load initial enquiries.')
      });
  }

  loadCustomerEmails(customerId: number) {
    this.isLoadingEmails$.next(true);
    this.emailTaskService.getTasksByCustomer(customerId, TaskSourceType.Email)
      .pipe(takeUntil(this.destroy$), finalize(() => this.isLoadingEmails$.next(false)))
      .subscribe({
        next: (tasks: EmailTask[]) => {
          this.customerEmails = tasks.map(t => ({
            taskId: t.taskId, subject: t.subject ?? '', fromEmail: t.fromEmail ?? '',
            fromName: t.fromName ?? '', dateAdded: new Date(t.dateAdded),
            status: t.status, taskType: t.taskType ?? '', priority: t.priority,
            emailBody: t.emailBody ?? '', bodyBlobUrl: t.bodyBlobUrl ?? null, category: t.category ?? ''
          }));
          if (tasks.length) {
            const first = tasks.find(t => t.fromEmail);
            if (first) {
              if (!this.newEmail)      { this.newEmail = first.fromEmail ?? ''; this.customerEmail = first.fromEmail ?? ''; }
              if (!this.customerName)  { this.customerName = first.fromName ?? ''; }
            }
          }
          this.cdr.markForCheck();
        },
        error: () => this.showError('Failed to load customer emails.')
      });
  }

  // ── Add enquiry ────────────────────────────────────────────────────────────

  /** True when the address looks like a real email — the Send buttons stay disabled otherwise. */
  canEmail(address: string | null | undefined): boolean {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test((address ?? '').trim());
  }

  /** sendEmail: true = "Send Email" button (save + email), false = "Save Only". */
  async addEnquiry(sendEmail = false): Promise<void> {
    if (!this.workflowId) { this.showError('No workflow selected.'); return; }
    if (!this.newComments.trim()) { this.showError('Please enter enquiry comments.'); return; }
    if (sendEmail && !this.canEmail(this.newEmail)) { this.showError('Please enter a valid customer email address.'); return; }
    this.sendEmailOnAdd = sendEmail;

    // Capture pending task BEFORE the async save so it stays stable
    const pendingTaskId = this.latestEnquiry?.pendingTaskId ?? null;

    // Build site visit PDF attachment if requested.
    const shouldAttachSiteVisit = this.includeSiteVisitInEmail && (this.sendEmailOnAdd || !!pendingTaskId);
    if (shouldAttachSiteVisit && !this.siteVisitPdfBase64) {
      try {
        this.siteVisitPdfBase64 = await this.pdfGenerationService.generateQuotePdfAsBase64(
          this.buildSiteVisitQuoteData()
        );
      } catch {
        this.showError('Could not generate site visit quote PDF. Proceeding without it.');
      }
    }

    // Attach the workflow's latest quote + product brochure when an email will go out.
    const willSendEmail = !!pendingTaskId || (this.sendEmailOnAdd && !!this.newEmail.trim());
    let quoteAttachment: PendingAttachment | null = null;
    if (willSendEmail && this.attachQuoteInEmail && this.latestQuote) {
      try {
        quoteAttachment = await this.buildLatestQuotePdfAttachment();
      } catch {
        this.showError('Could not generate the quote PDF. Proceeding without it.');
      }
    }
    const brochureProductIds = willSendEmail && this.attachBrochureInEmail && this.workflowProductId
      ? [this.workflowProductId] : undefined;

    const imagesJson = this.pendingAttachments.length
      ? JSON.stringify(this.pendingAttachments.map(a => ({
          fileName: a.fileName, contentType: a.contentType,
          sizeBytes: a.sizeBytes, base64Content: a.base64Content }))) : undefined;

    const dto: InitialEnquiryDto = {
      workflowId: this.workflowId, email: this.newEmail.trim(),
      comments: this.newComments.trim(), images: imagesJson,
      signature: this.newSignature.trim() || null
    };

    const emailToSend     = this.newEmail.trim();
    const commentsToSend  = this.newComments.trim();
    const signatureToSend = this.newSignature.trim();
    const subjectToSend   = this.newSubject.trim() || this.selectedTemplateSubject;
    const shouldSend      = this.sendEmailOnAdd;
    const svBase64        = shouldAttachSiteVisit ? this.siteVisitPdfBase64 : null;
    const svFileName      = `SiteVisitQuote_${this.customerName.replace(/\s+/g, '_')}.pdf`;
    const attachsToSend: PendingAttachment[] = [
      ...this.pendingAttachments,
      ...(quoteAttachment ? [quoteAttachment] : []),
      ...(svBase64 ? [{ fileName: svFileName, contentType: 'application/pdf',
                        base64Content: svBase64, sizeBytes: Math.round(svBase64.length * 0.75) }]
                   : [])
    ];

    this.isSaving$.next(true);
    this.workflowService.addInitialEnquiry(dto)
      .pipe(takeUntil(this.destroy$), finalize(() => this.isSaving$.next(false)))
      .subscribe({
        next: (saved) => {
          // Replace synthetic pending entry with the real saved record
          this.enquiries = [saved, ...this.enquiries.filter(e => e.enquiryId != null)];
          this.historyPage = 1;   // show the new (newest) record
          this.newComments        = '';
          this.newSubject         = this.selectedTemplateSubject;
          this.autoReplyLoaded    = false;
          this.newCommentsHtml    = null;
          this.showCommentsPreview = false;
          const def = this.preferredSignature;
          this.newSignature       = def?.signatureText ?? this.defaultFallbackSignature;
          this.newSigFontFamily   = def?.fontFamily    ?? 'georgia';
          this._fallbackSignature = def ? null : this.newSignature;
          this.pendingAttachments = [];
          this.includeSiteVisitInEmail = false;
          this.siteVisitPdfBase64 = null;
          this.cdr.markForCheck();
          this.showSuccess(shouldSend || pendingTaskId
            ? 'Enquiry saved — sending email…'
            : 'Enquiry saved (no email sent).');
          this.workflowStateService.notifyStepCompleted('initial-enquiry');

          if (pendingTaskId) {
            // Import-leads path: send via the linked task so NeedsReply is cleared and
            // the notification badge is removed.
            const body = this.buildEmailBody(commentsToSend, signatureToSend);
            this.emailTaskService.sendTaskEmail(pendingTaskId, {
              toEmail: emailToSend,
              subject: subjectToSend,
              body,
              attachments: attachsToSend.length
                ? attachsToSend.map(a => ({ fileName: a.fileName, base64Content: a.base64Content, contentType: a.contentType }))
                : undefined,
              attachBrochure: !!brochureProductIds,
              productIds:     brochureProductIds
            }).pipe(takeUntil(this.destroy$)).subscribe({
              next: () => { this.inboxNotif.loadItems(); this.showSuccess('Reply email sent to customer!'); },
              error: () => this.showError('Enquiry saved, but the reply email could not be sent.')
            });
          } else if (shouldSend && emailToSend) {
            this.dispatchDirectEmail(emailToSend, subjectToSend,
              this.buildEmailBody(commentsToSend, signatureToSend), attachsToSend,
              () => this.showSuccess(`Email sent to ${emailToSend}`), brochureProductIds);
          }
        },
        error: () => this.showError('Failed to add enquiry.')
      });
  }

  // ── Delete enquiry modal ───────────────────────────────────────────────────

  openDeleteModal(enquiry: InitialEnquiryDto) {
    this.deletingEnquiry = enquiry;
    this.showDeleteModal = true;
  }

  closeDeleteModal() {
    this.showDeleteModal  = false;
    this.deletingEnquiry  = null;
  }

  confirmDelete() {
    if (!this.deletingEnquiry?.enquiryId) return;
    const id = this.deletingEnquiry.enquiryId;
    this.isDeleting$.next(true);
    this.workflowService.deleteInitialEnquiry(id)
      .pipe(takeUntil(this.destroy$), finalize(() => this.isDeleting$.next(false)))
      .subscribe({
        next: () => {
          this.enquiries = this.enquiries.filter(e => e.enquiryId !== id);
          this.cdr.markForCheck();
          this.showSuccess('Enquiry deleted.');
          this.closeDeleteModal();
        },
        error: () => this.showError('Failed to delete enquiry.')
      });
  }

  // ── Edit enquiry modal ─────────────────────────────────────────────────────

  openEditModal(enquiry: InitialEnquiryDto) {
    this.editingEnquiry    = { ...enquiry };
    this.editEmail         = enquiry.email;
    this.editComments      = enquiry.comments;
    this.editSignature     = enquiry.signature ?? this.preferredSignature?.signatureText ?? this.defaultFallbackSignature;
    this.editSigFontFamily = this.preferredSignature?.fontFamily ?? 'georgia';
    this.sendEmailOnUpdate = false;
    this.editPendingAttachments = [];
    this.showEditModal     = true;
    this.notificationService.error('');
  }

  closeEditModal() {
    this.showEditModal = false; this.editingEnquiry = null;
    this.editEmail = this.editComments = this.editSignature = '';
    this.editSigFontFamily = 'georgia';
    this.editPendingAttachments = [];
  }

  /** sendEmail: true = "Save & Send Email", false = "Save Only". */
  saveEdit(sendEmail = false) {
    if (!this.editingEnquiry) return;
    if (!this.editComments.trim()) { this.showError('Comments are required.'); return; }
    if (sendEmail && !this.canEmail(this.editEmail)) { this.showError('Please enter a valid customer email address.'); return; }
    this.sendEmailOnUpdate = sendEmail;

    let existingAtts: PendingAttachment[] = [];
    try { if (this.editingEnquiry.images) existingAtts = JSON.parse(this.editingEnquiry.images); } catch {}
    const allAtts    = [...existingAtts, ...this.editPendingAttachments];
    const imagesJson = allAtts.length ? JSON.stringify(allAtts) : undefined;

    const dto: InitialEnquiryDto = {
      ...this.editingEnquiry,
      email: this.editEmail.trim(), comments: this.editComments.trim(),
      images: imagesJson, signature: this.editSignature.trim() || null
    };

    this.isSaving$.next(true);
    this.workflowService.updateInitialEnquiry(dto)
      .pipe(takeUntil(this.destroy$), finalize(() => this.isSaving$.next(false)))
      .subscribe({
        next: (updated) => {
          const idx = this.enquiries.findIndex(e => e.enquiryId === updated.enquiryId);
          if (idx !== -1) this.enquiries[idx] = updated;
          this.enquiries = [...this.enquiries];
          this.cdr.markForCheck();
          if (this.sendEmailOnUpdate && this.editEmail.trim()) {
            const to = this.editEmail.trim();
            this.showSuccess('Enquiry updated — sending email…');
            this.dispatchDirectEmail(to, `Enquiry Update – ${this.customerName}`,
              this.buildEmailBody(this.editComments.trim(), this.editSignature.trim()),
              this.editPendingAttachments, () => this.showSuccess(`Email sent to ${to}`));
          }
          if (!this.sendEmailOnUpdate) this.showSuccess('Enquiry updated (no email sent).');
          this.closeEditModal();
        },
        error: () => this.showError('Failed to update enquiry.')
      });
  }

  // ── Email preview ──────────────────────────────────────────────────────────

  openEmailPreview(row: CustomerEmailRow) {
    this.emailModalTask     = row;
    this.emailModalBodyHtml = null;
    this.emailModalSafeUrl  = null;
    this._revokeEmailModalBlob();
    this.isLoadingEmailBody = true;
    this.showEmailModal     = true;
    this.cdr.markForCheck();

    this.http.get(`${environment.apiUrl}/api/EmailTask/${row.taskId}/body`, { responseType: 'text' })
      .pipe(takeUntil(this.destroy$), catchError(() => of(row.emailBody ?? '')))
      .subscribe(html => {
        if (html) {
          const blob = new Blob([html], { type: 'text/html; charset=utf-8' });
          this._emailModalBlobUrl = URL.createObjectURL(blob);
          this.emailModalSafeUrl  = this.sanitizer.bypassSecurityTrustResourceUrl(this._emailModalBlobUrl);
        }
        this.isLoadingEmailBody = false;
        this.cdr.markForCheck();
      });
  }

  private _revokeEmailModalBlob(): void {
    if (this._emailModalBlobUrl) { URL.revokeObjectURL(this._emailModalBlobUrl); this._emailModalBlobUrl = null; }
    this.emailModalSafeUrl = null;
  }

  closeEmailPreview() {
    this.showEmailModal     = false;
    this.emailModalTask     = null;
    this.emailModalBodyHtml = null;
    this._revokeEmailModalBlob();
  }

  viewEnquiryHtml(enq: InitialEnquiryDto): void {
    this.enquiryHtmlTitle   = enq.email || 'Enquiry';
    this.enquiryHtmlContent = this.sanitizer.bypassSecurityTrustHtml(enq.comments);
    this.showEnquiryHtmlModal = true;
    this.cdr.markForCheck();
  }

  closeEnquiryHtmlModal(): void {
    this.showEnquiryHtmlModal = false;
    this.enquiryHtmlContent   = null;
    this.enquiryHtmlTitle     = '';
    this.cdr.markForCheck();
  }

  stripHtml(html: string): string {
    return html.replace(/<[^>]*>/g, ' ').replace(/\s{2,}/g, ' ').trim();
  }

  safeHtml(html: string): SafeHtml {
    return this.sanitizer.bypassSecurityTrustHtml(this.extractBodyHtml(html));
  }

  /** Strips <html>/<body> wrapper so Quill and [innerHTML] receive a clean HTML fragment. */
  extractBodyHtml(html: string): string {
    const m = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    const inner = m ? m[1].trim() : html;
    return this.stripBlankParagraphs(this.stripInterTagWhitespace(this.stripRiskyInlineStyles(inner)));
  }

  /**
   * Removes whitespace-only text nodes that contain a newline (indentation artifacts
   * from server-side HTML templates like `<p>...</p>\n  <p>...</p>`). Quill's editor
   * renders with white-space:pre-wrap, so unlike normal HTML these literal newlines
   * don't collapse — they show as an extra blank line between every paragraph.
   * Only touches nodes containing an actual \n, so genuine single-space separators
   * between inline elements (e.g. "Hello</strong> <em>World") are left alone.
   */
  private stripInterTagWhitespace(html: string): string {
    const wrapper = document.createElement('div');
    wrapper.innerHTML = html;

    const walker = document.createTreeWalker(wrapper, NodeFilter.SHOW_TEXT);
    const toRemove: Text[] = [];
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const text = node as Text;
      if (text.textContent && /\n/.test(text.textContent) && /^\s+$/.test(text.textContent)) {
        toRemove.push(text);
      }
    }
    toRemove.forEach(t => t.remove());

    return wrapper.innerHTML;
  }

  /** Removes empty <p> / <div> spacers (only whitespace, &nbsp;, or a lone <br>). */
  private stripBlankParagraphs(html: string): string {
    const wrapper = document.createElement('div');
    wrapper.innerHTML = html;
    wrapper.querySelectorAll('p, div').forEach(el => {
      if (el.querySelectorAll('img, table').length) return;
      const clone = el.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('br').forEach(br => br.remove());
      const text = (clone.textContent ?? '').replace(/ /g, '').trim();
      if (text === '') el.remove();
    });
    return wrapper.innerHTML;
  }

  /**
   * Auto-reply drafts (AI-generated or templated) are injected as raw HTML with
   * [sanitize]="false" so Quill's colour/background formatting survives. Nothing else
   * constrains that HTML though, so a draft with e.g. a large inline margin/padding/
   * font-size on a header or spacer element renders at full size inside the compact
   * comment box — this strips just those spacing/sizing properties, leaving normal
   * formatting (bold/italic/colour/lists) untouched.
   */
  private stripRiskyInlineStyles(html: string): string {
    const RISKY_PROPS = [
      'margin', 'margin-top', 'margin-bottom', 'margin-left', 'margin-right',
      'padding', 'padding-top', 'padding-bottom', 'padding-left', 'padding-right',
      'font-size', 'line-height', 'height', 'min-height'
    ];

    const wrapper = document.createElement('div');
    wrapper.innerHTML = html;

    wrapper.querySelectorAll('style, script').forEach(el => el.remove());
    wrapper.querySelectorAll<HTMLElement>('[style]').forEach(el => {
      RISKY_PROPS.forEach(prop => el.style.removeProperty(prop));
      if (!el.getAttribute('style')?.trim()) el.removeAttribute('style');
    });

    return wrapper.innerHTML;
  }

  // ── Send-email modal ───────────────────────────────────────────────────────

  openSendModal(row: CustomerEmailRow) {
    this.sendModalTaskId = row.taskId; this.sendToEmail = row.fromEmail;
    this.sendSubject = `Re: ${row.subject}`;
    // Pre-fill with Claude draft when this is the pending import-leads task
    const pending = this.latestEnquiry;
    this.sendBody = (pending?.pendingTaskId === row.taskId && pending?.autoReplyContent)
      ? pending.autoReplyContent
      : '';
    this.showSendModal = true; this.notificationService.error('');
  }

  /** Fills the Send Email modal from a template (body + signature, and subject). */
  applySendTemplate(key: EmailTemplateKey | ''): void {
    this.sendTemplateKey = key;
    if (!key) return;
    const t         = findEmailTemplate(key);
    const signature = this.preferredSignature?.signatureText?.trim()
                   || this.defaultFallbackSignature;
    this.sendSubject = t.subject(this.templateContext);
    this.sendBody    = t.body(this.templateContext).trimEnd() + '\n\n' + signature;
  }

  async generateSiteVisitQuotePdf(): Promise<void> {
    this.isGeneratingSiteVisitPdf$.next(true);
    try {
      const base64 = await this.pdfGenerationService.generateQuotePdfAsBase64(
        this.buildSiteVisitQuoteData()
      );
      this.siteVisitPdfBase64 = base64;
      this.notificationService.success('Site visit quote PDF downloaded.');
    } catch {
      this.notificationService.error('Failed to generate site visit quote PDF.');
    } finally {
      this.isGeneratingSiteVisitPdf$.next(false);
    }
  }

  private buildSiteVisitQuoteData(): QuotePdfData {
    const today      = new Date();
    const expiry     = new Date(today);
    expiry.setDate(expiry.getDate() + 30);
    const pad        = (n: number) => n.toString().padStart(2, '0');
    const fmt        = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
    const VAT_RATE   = 13.5;
    const unitPrice  = 350;
    const taxAmount  = +(unitPrice * VAT_RATE / 100).toFixed(2);
    const total      = +(unitPrice + taxAmount).toFixed(2);
    const quoteNum   = `SV-${today.getFullYear()}${pad(today.getMonth()+1)}${pad(today.getDate())}`;
    return {
      quoteNumber:     quoteNum,
      fileNamePrefix:  'SiteVisitQuote',
      quoteDate:       fmt(today),
      expiryDate:      fmt(expiry),
      customerName:    this.customerName || 'Customer',
      customerAddress: '',
      customerCity:    '',
      customerPostalCode: '',
      reference:       this.workflowId ? `Workflow #${this.workflowId}` : this.customerName,
      items: [{
        description: 'Site Visit Fee (Over 50 Km)',
        quantity:    1,
        unitPrice,
        tax:         VAT_RATE,
        amount:      unitPrice
      }],
      subtotal:  unitPrice,
      totalTax:  taxAmount,
      taxRate:   VAT_RATE,
      total,
      terms: 'Quote valid for 30 days from date of issue.'
    };
  }
  closeSendModal() {
    this.showSendModal = false; this.sendModalTaskId = null;
    this.sendSubject = this.sendBody = this.sendToEmail = '';
    this.sendTemplateKey = '';
    this.sendPendingAttachments = [];
  }

  sendEmail() {
    if (!this.sendModalTaskId) return;
    if (!this.sendBody.trim()) { this.showError('Please enter an email body.'); return; }
    const payload: SendTaskEmailPayload = {
      toEmail: this.sendToEmail, subject: this.sendSubject, body: this.sendBody,
      attachments: this.sendPendingAttachments.length
        ? this.sendPendingAttachments.map(a => ({ fileName: a.fileName, base64Content: a.base64Content, contentType: a.contentType }))
        : undefined
    };
    this.isSendingEmail$.next(true);
    this.emailTaskService.sendTaskEmail(this.sendModalTaskId, payload)
      .pipe(takeUntil(this.destroy$), finalize(() => this.isSendingEmail$.next(false)))
      .subscribe({
        next: () => { this.inboxNotif.loadItems(); this.showSuccess('Email sent successfully!'); this.closeSendModal(); },
        error: () => this.showError('Failed to send email.')
      });
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  private buildEmailBody(body: string, sig: string): string {
    if (!sig?.trim()) return body;
    // Body from the Quill editor is HTML, where plain-text newlines collapse —
    // render the signature as HTML so each line keeps its own line in the email.
    // Same test the API uses (WrapPlainTextAsHtml): a body starting with '<' is sent as HTML as-is.
    if (body.trimStart().startsWith('<')) {
      const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const sigHtml = esc(sig.trim()).replace(/\r?\n/g, '<br>');
      return `${body}<p><br></p><p>${sigHtml}</p>`;
    }
    return `${body}\n\n${sig.trim()}`;
  }

  private dispatchDirectEmail(toEmail: string, subject: string, body: string,
      attachments: PendingAttachment[] = [], onSuccess?: () => void, brochureProductIds?: number[]) {
    if (!toEmail?.trim()) { onSuccess?.(); return; }
    const payload: SendDirectEmailPayload = {
      toEmail, subject, body,
      attachments: attachments.length
        ? attachments.map(a => ({ fileName: a.fileName, base64Content: a.base64Content, contentType: a.contentType }))
        : undefined,
      attachBrochure: !!brochureProductIds?.length,
      productIds:     brochureProductIds
    };
    this.isSendingEmail$.next(true);
    this.emailTaskService.sendDirectEmail(payload)
      .pipe(takeUntil(this.destroy$), finalize(() => this.isSendingEmail$.next(false)))
      .subscribe({ next: () => onSuccess?.(), error: () => this.showError('Enquiry saved, but the email could not be sent.') });
  }

  getCategoryLabel(value: string): string {
    const map: Record<string,string> = {
      initial_enquiry: 'Initial Enquiry', quote_creation: 'Quote Request',
      site_visit_meeting: 'Site Visit',   invoice_due: 'Invoice Due',
      showroom_booking: 'Showroom',       complaint: 'Complaint',
      general_inquiry: 'General',         junk: 'Junk'
    };
    return map[value] ?? value;
  }

  // ── Auto-reply → load into Add Enquiry form ───────────────────────────────

  get latestEnquiry(): InitialEnquiryDto | null {
    return this.enquiries[0] ?? null;
  }

  /** Only real saved enquiries (email was sent); excludes the synthetic pending-task entry. Newest first. */
  get sentEnquiries(): InitialEnquiryDto[] {
    const time = (e: InitialEnquiryDto) => e.dateCreated ? new Date(e.dateCreated).getTime() : 0;
    return this.enquiries
      .filter(e => e.enquiryId != null)
      .sort((a, b) => (time(b) - time(a)) || ((b.enquiryId ?? 0) - (a.enquiryId ?? 0)));
  }

  // ── Enquiry history pagination ─────────────────────────────────────────────
  readonly historyPageSize = 3;
  historyPage = 1;

  get historyTotalPages(): number {
    return Math.max(1, Math.ceil(this.sentEnquiries.length / this.historyPageSize));
  }

  /** Current page of the history (clamped, so deleting the last row of a page still shows rows). */
  get pagedEnquiries(): InitialEnquiryDto[] {
    const page  = Math.min(this.historyPage, this.historyTotalPages);
    const start = (page - 1) * this.historyPageSize;
    return this.sentEnquiries.slice(start, start + this.historyPageSize);
  }

  /** Row number across all pages (1 = newest). */
  historyRowNumber(i: number): number {
    return (Math.min(this.historyPage, this.historyTotalPages) - 1) * this.historyPageSize + i + 1;
  }

  goToHistoryPage(page: number): void {
    this.historyPage = Math.min(Math.max(1, page), this.historyTotalPages);
  }

  get historyPageNumbers(): number[] {
    return Array.from({ length: this.historyTotalPages }, (_, i) => i + 1);
  }

  loadAutoReplyIntoComments(): void {
    const enq = this.latestEnquiry;
    // Allow pending-task entries (no enquiryId yet) as well as real enquiries
    if (!enq?.enquiryId && !enq?.pendingTaskId) return;

    // Already have content cached — just load it (covers both real and pending-task entries)
    if (enq.autoReplyContent) {
      const html             = this.extractBodyHtml(enq.autoReplyContent);
      this.autoReplyLoaded   = true;
      this.newCommentsHtml   = this.sanitizer.bypassSecurityTrustHtml(html);
      this.showCommentsPreview = true;
      this.setNewCommentsHtml(html);
      setTimeout(() => document.querySelector('.add-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
      return;
    }

    // Pending-task path: content should already be set from the API — nothing more to do
    if (enq.pendingTaskId) return;

    // Call the API to generate (real enquiry without cached content)
    this.generatingAutoReply = enq.enquiryId ?? null;
    this.cdr.markForCheck();
    this.workflowService.generateAutoReply(enq.enquiryId!)
      .pipe(takeUntil(this.destroy$), finalize(() => { this.generatingAutoReply = null; this.cdr.markForCheck(); }))
      .subscribe({
        next: (result) => {
          const html             = this.extractBodyHtml(result.content);
          enq.autoReplyDraftId   = result.draftId;
          enq.autoReplyContent   = result.content;
          this.autoReplyLoaded   = true;
          this.newCommentsHtml   = this.sanitizer.bypassSecurityTrustHtml(html);
          this.showCommentsPreview = true;
          this.setNewCommentsHtml(html);
          setTimeout(() => document.querySelector('.add-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
        },
        error: () => this.showError('Failed to generate auto-reply. Please try again.')
      });
  }

  AMD(enq: InitialEnquiryDto): void {
    if (!enq.enquiryId || this.generatingAutoReply !== null) return;
    this.generatingAutoReply = enq.enquiryId ?? null;
    this.cdr.markForCheck();

    this.workflowService.generateAutoReply(enq.enquiryId).subscribe({
      next: (result) => {
        enq.autoReplyDraftId = result.draftId;
        enq.autoReplyContent = result.content;
        this.generatingAutoReply = null;
        this.cdr.markForCheck();
        this.showSuccess('Auto-reply draft generated successfully!');
      },
      error: () => {
        this.generatingAutoReply = null;
        this.cdr.markForCheck();
        this.showError('Failed to generate auto-reply. Please try again.');
      }
    });
  }

  sendAutoReplyDraft(enq: InitialEnquiryDto): void {
    if (!enq.enquiryId || this.sendingDraftId !== null) return;
    this.sendingDraftId = enq.enquiryId;
    this.cdr.markForCheck();

    this.workflowService.sendAutoReplyDraft(enq.enquiryId).subscribe({
      next: () => {
        enq.autoReplyDraftId = null;
        enq.autoReplyContent = null;
        this.sendingDraftId = null;
        this.inboxNotif.loadItems();
        this.cdr.markForCheck();
        this.showSuccess('Auto-reply sent successfully!');
      },
      error: () => {
        this.sendingDraftId = null;
        this.cdr.markForCheck();
        this.showError('Failed to send auto-reply. Please check Outlook Drafts and send manually.');
      }
    });
  }

  private showSuccess(msg: string) { this.notificationService.success(msg);  }
  private showError(msg: string)   { this.notificationService.error(msg);    }

  // ── Attachment helpers ─────────────────────────────────────────────────────

  onFilesSelected(event: Event, target: 'add' | 'edit' | 'send'): void {
    const input = event.target as HTMLInputElement;
    if (!input.files?.length) return;
    Array.from(input.files).forEach(file => {
      const reader = new FileReader();
      reader.onload = () => {
        const att: PendingAttachment = { fileName: file.name,
          contentType: file.type || 'application/octet-stream',
          base64Content: (reader.result as string).split(',')[1], sizeBytes: file.size };
        if (target === 'add')  this.pendingAttachments     = [...this.pendingAttachments, att];
        if (target === 'edit') this.editPendingAttachments = [...this.editPendingAttachments, att];
        if (target === 'send') this.sendPendingAttachments = [...this.sendPendingAttachments, att];
      };
      reader.readAsDataURL(file);
    });
    input.value = '';
  }

  removeAttachment(index: number, target: 'add' | 'edit' | 'send'): void {
    if (target === 'add')  this.pendingAttachments     = this.pendingAttachments.filter((_,i) => i !== index);
    if (target === 'edit') this.editPendingAttachments = this.editPendingAttachments.filter((_,i) => i !== index);
    if (target === 'send') this.sendPendingAttachments = this.sendPendingAttachments.filter((_,i) => i !== index);
  }

  getEnquiryAttachments(enq: InitialEnquiryDto): PendingAttachment[] {
    if (!enq.images) return [];
    try { return JSON.parse(enq.images); } catch { return []; }
  }

  downloadEnquiryAttachment(att: PendingAttachment): void {
    const link = document.createElement('a');
    link.href = `data:${att.contentType};base64,${att.base64Content}`;
    link.download = att.fileName;
    link.click();
  }

  formatBytes(b: number): string {
    if (b < 1024) return `${b} B`;
    if (b < 1048576) return `${(b/1024).toFixed(1)} KB`;
    return `${(b/1048576).toFixed(1)} MB`;
  }

  fileIcon(ct: string): string {
    if (ct?.includes('pdf'))   return '📄';
    if (ct?.includes('image')) return '🖼️';
    if (ct?.includes('word'))  return '📝';
    if (ct?.includes('excel') || ct?.includes('spreadsheet')) return '📊';
    return '📎';
  }

  getPriorityClass(p: string): string {
    switch (p?.toUpperCase()) {
      case 'HIGH': return 'badge badge--high'; case 'URGENT': return 'badge badge--urgent';
      case 'LOW':  return 'badge badge--low';  default:       return 'badge badge--medium';
    }
  }
  getStatusClass(s: string): string {
    switch (s?.toUpperCase()) {
      case 'COMPLETED': return 'badge badge--completed'; case 'CANCELLED': return 'badge badge--cancelled';
      case 'PENDING':   return 'badge badge--pending';   default:          return 'badge badge--inprogress';
    }
  }

  trackByEnquiry(_: number, e: InitialEnquiryDto) { return e.enquiryId; }
  trackByEmail  (_: number, e: CustomerEmailRow)   { return e.taskId; }
  trackBySig    (_: number, s: UserSignatureDto)   { return s.signatureId; }
}