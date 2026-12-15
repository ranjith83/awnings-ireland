import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnInit, OnDestroy } from '@angular/core';
import { FormBuilder, FormGroup, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { BehaviorSubject, Observable, Subject, of } from 'rxjs';
import { takeUntil, tap, catchError, finalize, switchMap } from 'rxjs/operators';
import {
  SetupSiteVisitService,
  CreateSiteVisitDto,
  SiteVisitDto,
  SiteVisitDropdownValues
} from '../../service/setup-site-visit.service';
import { WorkflowService, WorkflowDto } from '../../service/workflow.service';
import { WorkflowStateService } from '../../service/workflow-state.service';
import { CustomerService } from '../../service/customer-service';
import { OutlookCalendarService, ShowroomInvite } from '../../service/outlook-calendar.service';
import { EmailTaskService, User } from '../../service/email-task.service';

interface ProductModel {
  id: string;
  name: string;
  key: string;
}

interface FieldConfig {
  name: string;
  label: string;
  type: 'dropdown' | 'text' | 'checkbox' | 'number';
  category?: string;
  values?: string[];
  visibleFor: string[];
}

// ── Calendar types ────────────────────────────────────────────────────────────

export interface CalendarDay {
  date: Date;
  dayNumber: number;
  isCurrentMonth: boolean;
  isToday: boolean;
  isFree: boolean;
  isBusy: boolean;
  isSelected: boolean;
  isPast: boolean;
  events: CalendarEvent[];
}

export interface CalendarEvent {
  subject: string;
  start: string;
  end: string;
}

import { NotificationService } from '../../service/notification.service';
@Component({
  selector: 'app-setup-site-visit',
  standalone: true,
  imports: [CommonModule, FormsModule, ReactiveFormsModule],
  templateUrl: './setup-site-visit.component.html',
  styleUrl: './setup-site-visit.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SetupSiteVisitComponent implements OnInit, OnDestroy {
  siteVisitForm: FormGroup;
  activeTab: string = 'product-model';
  selectedProductModel: string = '';
  showFullTabs: boolean = false;
  selectedWorkflowId: number | null = null;

  // Observables for async data
  workflows$!: Observable<WorkflowDto[]>;
  siteVisits$!: Observable<SiteVisitDto[]>;
  dropdownValues$!: Observable<SiteVisitDropdownValues>;
  
  // BehaviorSubjects for state management
  private workflowsSubject$ = new BehaviorSubject<WorkflowDto[]>([]);
  private siteVisitsSubject$ = new BehaviorSubject<SiteVisitDto[]>([]);
  private dropdownValuesSubject$ = new BehaviorSubject<SiteVisitDropdownValues>({});
  
  isLoading$ = new BehaviorSubject<boolean>(false);
  isSaving$ = new BehaviorSubject<boolean>(false);
  
  
  
  currentWorkflowId: number | null = null;
  customerId: number | null = null;
  customerEmail: string | null = null;
  customerName: string | null = null;
  customerSiteAddress = '';
  customerEircode     = '';
  editMode = false;
  editingSiteVisitId: number | null = null;
  showForm = false;
  
  private destroy$ = new Subject<void>();

  // ── Calendar state ──────────────────────────────────────────────────────────
  showCalendar = false;
  calendarLoading$ = new BehaviorSubject<boolean>(false);
  calendarStreaming$ = new BehaviorSubject<boolean>(false);
  calendarStreamedCount$ = new BehaviorSubject<number>(0);
  calendarError$ = new BehaviorSubject<string>('');
  calendarViewDate: Date = new Date();
  calendarWeeks$ = new BehaviorSubject<CalendarDay[][]>([]);
  selectedDate: Date | null = null;
  selectedDateEvents$ = new BehaviorSubject<CalendarEvent[]>([]);
 
  /** Accumulated raw events; grows as each response page is processed */
  private calendarEvents$ = new BehaviorSubject<any[]>([]);

  /** Cancels any in-flight calendar request when navigating months or closing */
  private cancelCalendar$ = new Subject<void>();

  // ── Calendar event creation modal ──────────────────────────────────────────
  showAddEventModal = false;
  newEventForm: { subject: string; date: string; startTime: string; endTime: string; location: string; description: string; assignedToUserId: number | null; emailClient: boolean } =
    { subject: '', date: '', startTime: '', endTime: '', location: '', description: '', assignedToUserId: null, emailClient: false };
  isCreatingEvent$ = new BehaviorSubject<boolean>(false);
  createEventError$ = new BehaviorSubject<string>('');
  createEventSuccess$ = new BehaviorSubject<string>('');

  // ── Assignable users (for the "Assigned To" field on the booking modal) ────
  assignableUsers: User[] = [];
  private currentUserId: number | null = null;

  readonly modalTimeSlots: string[] = [
    '08:00 AM', '08:30 AM', '09:00 AM', '09:30 AM', '10:00 AM', '10:30 AM',
    '11:00 AM', '11:30 AM', '12:00 PM', '12:30 PM', '01:00 PM', '01:30 PM',
    '02:00 PM', '02:30 PM', '03:00 PM', '03:30 PM', '04:00 PM', '04:30 PM',
    '05:00 PM', '05:30 PM', '06:00 PM', '06:30 PM', '07:00 PM', '07:30 PM', '08:00 PM'
  ];

  modalStartSlots: { slot: string; isBusy: boolean }[] = [];
  modalEndSlots: { slot: string; isBusy: boolean }[] = [];

  // ── Image upload (Images tab) ──────────────────────────────────────────────
  selectedImages: File[] = [];        // new files pending upload
  existingImageUrls: string[] = [];   // URLs already saved on the server
  deletedImageUrls: string[] = [];    // URLs the user has removed (to send to backend)
  bracketPenColor = '#203247';
  bracketPenWidth = 3;
  hasBracketSketch = false;
  private bracketSketchDrawing = false;
  private bracketSketchUndo: ImageData[] = [];

  get canUndoBracketSketch(): boolean {
    return this.bracketSketchUndo.length > 0;
  }

  readonly WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  readonly MONTHS = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  productModels: ProductModel[] = [
    { id: '1', name: 'Awning', key: 'awning' },
    { id: '2', name: 'Roof System', key: 'roofSystem' },
    { id: '3', name: 'Blind', key: 'blind' },
    { id: '4', name: 'Parasol', key: 'parasol' },
    { id: '5', name: 'Glass Screen', key: 'glassScreen' },
    { id: '6', name: 'Fabric Wind Breaker', key: 'fabricWindBreaker' },
    { id: '7', name: 'Pergola', key: 'pergola' },
    { id: '8', name: 'Other', key: 'other' }
  ];

  readonly productModelNameMap: Record<string, string | undefined> = Object.fromEntries(
    this.productModels.map(m => [m.key, m.name])
  );

  fieldValuesCache: Record<string, string[]> = {};

  productModelFields: FieldConfig[] = [
    { name: 'structure', label: 'Structure', type: 'dropdown', category: 'Structure', visibleFor: ['awning', 'roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] },
    { name: 'passageHeight', label: 'Passage Height (m)', type: 'text', visibleFor: ['roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] },
    { name: 'width', label: 'Width (m)', type: 'text', visibleFor: ['awning', 'roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] },
    { name: 'projection', label: 'Projection (m)', type: 'text', visibleFor: ['awning', 'roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] },
    { name: 'heightAvailable', label: 'Height Available', type: 'text', visibleFor: ['awning', 'roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] },
    { name: 'wallType', label: 'Wall Type', type: 'dropdown', category: 'WallType', visibleFor: ['awning', 'roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] },
    { name: 'externalInsulation', label: 'External Insulation', type: 'dropdown', category: 'ExternalInsulation', visibleFor: ['awning', 'roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] },
    { name: 'wallThickness', label: 'Insulation Thickness', type: 'text', visibleFor: ['awning', 'roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] },
    { name: 'wallFinish', label: 'Wall Finish', type: 'dropdown', category: 'WallFinish', visibleFor: ['awning', 'roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] },
    { name: 'specialBrackets', label: 'Special Brackets', type: 'dropdown', values: ['Yes', 'No'], visibleFor: ['awning', 'roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] },
    { name: 'sideInfills', label: 'Side Infills', type: 'dropdown', category: 'SideInfills', visibleFor: ['roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] },
    { name: 'flashingRequired', label: 'Wall Sealing Profile', type: 'dropdown', values: ['Yes', 'No'], visibleFor: ['awning', 'roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] },
    { name: 'flashingDimensions', label: 'Flashing Dimensions', type: 'text', visibleFor: ['roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] },
    { name: 'standOfBrackets', label: 'Stand Off of Brackets', type: 'dropdown', category: 'StandOfBrackets', visibleFor: ['awning', 'roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] },
    { name: 'standOfBracketDimension', label: 'Stand Off Bracket Dimension', type: 'text', visibleFor: ['awning', 'roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] },
    { name: 'electrician', label: 'Electrician', type: 'dropdown', category: 'Electrician', visibleFor: ['awning', 'roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] },
    { name: 'electricalConnection', label: 'Electrical Connection', type: 'dropdown', category: 'ElectricalConnection', visibleFor: ['roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] },
    { name: 'address', label: 'Address', type: 'text', visibleFor: ['awning', 'roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] },
    { name: 'location', label: 'Location (Eircode)', type: 'text', visibleFor: ['awning', 'roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] },
    { name: 'otherSiteSurveyNotes', label: 'Other Site Survey Notes', type: 'text', visibleFor: ['awning', 'roofSystem', 'blind', 'glassScreen', 'pergola', 'fabricWindBreaker', 'parasol', 'other'] }
  ];

  modelDetailsFields: FieldConfig[] = [
    { name: 'fixtureType', label: 'Fixture Type', type: 'dropdown', category: 'FixtureType', visibleFor: ['awning', 'roofSystem'] },
    { name: 'operation', label: 'Operation', type: 'dropdown', category: 'Operation', visibleFor: ['awning', 'roofSystem'] },
    { name: 'crankLength', label: 'Crank Length', type: 'text', visibleFor: ['awning', 'roofSystem'] },
    { name: 'operationSide', label: 'Operation Side', type: 'dropdown', category: 'OperationSide', visibleFor: ['awning', 'roofSystem'] },
    { name: 'fabric', label: 'Fabric', type: 'text', visibleFor: ['awning', 'roofSystem'] },
    { name: 'ral', label: 'RAL', type: 'text', visibleFor: ['awning', 'roofSystem'] },
    { name: 'valanceChoice', label: 'Valance Choice', type: 'dropdown', category: 'ValanceChoice', visibleFor: ['awning', 'roofSystem'] },
    { name: 'valance', label: 'Valance', type: 'text', visibleFor: ['awning', 'roofSystem'] },
    { name: 'windSensor', label: 'Wind Sensor', type: 'dropdown', category: 'WindSensor', visibleFor: ['awning', 'roofSystem'] }
  ];

  shadePlusLightsFields: FieldConfig[] = [
    { name: 'shadePlusRequired', label: 'ShadePlus Required', type: 'dropdown', category: 'ShadePlusRequired', visibleFor: ['awning', 'roofSystem'] },
    { name: 'shadeType', label: 'Shade Type', type: 'dropdown', category: 'ShadeType', visibleFor: ['awning', 'roofSystem'] },
    { name: 'shadeplusFabric', label: 'Shadeplus Fabric', type: 'text', visibleFor: ['awning', 'roofSystem'] },
    { name: 'shadePlusAnyOtherDetail', label: 'ShadePlus - Any other details', type: 'text', visibleFor: ['awning', 'roofSystem'] },
    { name: 'lights', label: 'Lights', type: 'dropdown', category: 'Lights', visibleFor: ['awning', 'roofSystem'] },
    { name: 'lightsType', label: 'Lights Type', type: 'dropdown', category: 'LightsType', visibleFor: ['awning', 'roofSystem'] },
    { name: 'lightsAnyOtherDetails', label: 'Lights - Any Other Details', type: 'text', visibleFor: ['awning', 'roofSystem'] }
  ];

  heaterFields: FieldConfig[] = [
    { name: 'heater', label: 'Heater', type: 'dropdown', category: 'Heater', visibleFor: ['awning', 'roofSystem'] },
    { name: 'heaterManufacturer', label: 'Heater Manufacturer', type: 'dropdown', category: 'HeaterManufacturer', visibleFor: ['awning', 'roofSystem'] },
    { name: 'numberRequired', label: 'Number Required', type: 'text', visibleFor: ['awning', 'roofSystem'] },
    { name: 'heaterOutput', label: 'Heater Output', type: 'dropdown', category: 'HeaterOutput', visibleFor: ['awning', 'roofSystem'] },
    { name: 'heaterColour', label: 'Heater Colour', type: 'text', visibleFor: ['awning', 'roofSystem'] },
    { name: 'remoteControl', label: 'Remote Control', type: 'dropdown', category: 'RemoteControl', visibleFor: ['awning', 'roofSystem'] },
    { name: 'controllerBox', label: 'Controller Box', type: 'dropdown', category: 'ControllerBox', visibleFor: ['awning', 'roofSystem'] },
    { name: 'heaterAnyOtherDetails', label: 'Heater - Any Other Details', type: 'text', visibleFor: ['awning', 'roofSystem'] }
  ];

  constructor(
    private fb: FormBuilder,
    private siteVisitService: SetupSiteVisitService,
    private workflowService: WorkflowService,
    private customerService: CustomerService,
    private route: ActivatedRoute,
    private router: Router,
    private workflowStateService: WorkflowStateService,
    private outlookCalendarService: OutlookCalendarService,
    private notificationService: NotificationService,
    private emailTaskService: EmailTaskService,
    private cdr: ChangeDetectorRef) {
    this.siteVisitForm = this.fb.group({
      workflow: ['', Validators.required],
      productModel: [''],
      model: [''],
      otherPleaseSpecify: [''],
      siteLayout: [''],
      structure: [''],
      passageHeight: [''],
      width: [''],
      projection: [''],
      heightAvailable: [''],
      wallType: [''],
      externalInsulation: [''],
      wallFinish: [''],
      wallThickness: [''],
      specialBrackets: [''],
      sideInfills: [''],
      flashingRequired: [''],
      flashingDimensions: [''],
      standOfBrackets: [''],
      standOfBracketDimension: [''],
      electrician: [''],
      electricalConnection: [''],
      address: [''],
      location: [''],
      otherSiteSurveyNotes: [''],
      fixtureType: [''],
      operation: [''],
      crankLength: [''],
      operationSide: [''],
      fabric: [''],
      ral: [''],
      valanceChoice: [''],
      valance: [''],
      windSensor: [''],
      shadePlusRequired: [''],
      shadeType: [''],
      shadeplusFabric: [''],
      shadePlusAnyOtherDetail: [''],
      lights: [''],
      lightsType: [''],
      lightsAnyOtherDetails: [''],
      heater: [''],
      heaterManufacturer: [''],
      numberRequired: [''],
      heaterOutput: [''],
      heaterColour: [''],
      remoteControl: [''],
      controllerBox: [''],
      heaterAnyOtherDetails: ['']
    });

    this.workflows$ = this.workflowsSubject$.asObservable();
    this.siteVisits$ = this.siteVisitsSubject$.asObservable();
    this.dropdownValues$ = this.dropdownValuesSubject$.asObservable();
  }

  ngOnInit(): void {
    this.route.queryParams
      .pipe(takeUntil(this.destroy$))
      .subscribe(params => {
        this.customerId = params['customerId'] ? +params['customerId'] : null;
        const paramWorkflowId = params['workflowId'] ? +params['workflowId'] : null;
        const paramSiteVisitId = params['siteVisitId'] ? +params['siteVisitId'] : null;
        this.customerEmail = params['customerEmail'] || 'customer@example.com';
        this.customerName = params['customerName'] || 'Customer';

        if (!this.customerId) {
          this.notificationService.error('No customer selected. Please select a customer first.');
          return;
        }

        // Resolve customerId/workflowId from workflow state service — but only when
        // it actually matches the workflow we're deep-linking to (or no workflowId was
        // given at all, e.g. the guided in-wizard flow). Otherwise a stale globally
        // "selected workflow" from browsing the Workflow list elsewhere in the app
        // would silently clobber the customerId passed explicitly via the URL
        // (e.g. from the Site Survey page's Scheduled/All tabs).
        const selectedWorkflow = this.workflowStateService.getSelectedWorkflow();
        const selectedWorkflowMatches = !paramWorkflowId || selectedWorkflow?.id === paramWorkflowId;
        if (selectedWorkflowMatches) {
          this.customerId = selectedWorkflow?.customerId || this.customerId;
        }
        this.selectedWorkflowId = (selectedWorkflowMatches && selectedWorkflow?.id) || paramWorkflowId || 0;

        this.loadWorkflows();
        if (this.customerId) this.loadCustomerAddress(this.customerId);

        // If a workflowId came via query params, pre-select the workflow dropdown
        // and optionally open the matching site visit for editing
        if (paramWorkflowId) {
          const wfSub = this.workflowsSubject$.subscribe(wfs => {
            if (wfs.length > 0) {
              this.siteVisitForm.get('workflow')?.setValue(paramWorkflowId, { emitEvent: true });
              this.currentWorkflowId = paramWorkflowId;

              // If a specific siteVisitId was passed, find and populate it for editing
              if (paramSiteVisitId) {
                this.loadSiteVisitById(paramWorkflowId, paramSiteVisitId);
              }
              this.cdr.markForCheck();
              wfSub.unsubscribe();
            }
          });
        }
        this.cdr.markForCheck();
      });
    this.loadDropdownValues();
    this.setupFormSubscriptions();
    this.loadAssignableUsers();
  }

  private loadAssignableUsers(): void {
    this.emailTaskService.getCurrentUser()
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: user => { this.currentUserId = user.userId; this.cdr.markForCheck(); },
        error: () => { /* not fatal — Assigned To will just default to unset */ }
      });

    this.emailTaskService.getUsers()
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: users => { this.assignableUsers = users; this.cdr.markForCheck(); },
        error: () => { /* not fatal — Assigned To dropdown will just be empty */ }
      });
  }

  /**
   * Loads site visits for the given workflow, finds the one matching siteVisitId,
   * and calls editSiteVisit() to pre-populate the form — mirrors the flow used
   * when the user clicks ✏️ Edit directly on the setup-site-visit page.
   */
  private loadSiteVisitById(workflowId: number, siteVisitId: number): void {
    this.isLoading$.next(true);
    this.siteVisitService.getSiteVisitsByWorkflowId(workflowId)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => this.isLoading$.next(false))
      )
      .subscribe({
        next: (siteVisits) => {
          this.siteVisitsSubject$.next(siteVisits);
          const target = siteVisits.find(sv => sv.siteVisitId === siteVisitId);
          if (target) {
            this.editSiteVisit(target);
          } else {
            this.showError(`Site visit #${siteVisitId} not found for this workflow.`);
          }
        },
        error: (error) => this.showError('Failed to load site visit: ' + error.message)
      });
  }

  ngOnDestroy(): void {
    this.cancelPendingMonthSwitch();
    this.cancelCalendar$.next();
    this.cancelCalendar$.complete();
    this.destroy$.next();
    this.destroy$.complete();
  }

  private setupFormSubscriptions(): void {
    // Workflow change subscription (preserve original logic)
    this.siteVisitForm.get('workflow')?.valueChanges
      .pipe(takeUntil(this.destroy$))
      .subscribe(workflowId => {
        if (workflowId) {
          this.currentWorkflowId = +workflowId;
          this.loadSiteVisits(this.currentWorkflowId);
          this.resetFormWithoutEvent();
        } else {
          this.currentWorkflowId = null;
          this.siteVisitsSubject$.next([]);
        }
        this.cdr.markForCheck();
      });

    // Product model change subscription
    this.siteVisitForm.get('productModel')?.valueChanges
      .pipe(takeUntil(this.destroy$))
      .subscribe(modelId => {
        const model = this.productModels.find(m => m.id === modelId);
        if (model) {
          this.selectedProductModel = model.key;
          this.showFullTabs = model.key === 'awning' || model.key === 'roofSystem';
          this.activeTab = 'product-model';
        } else {
          this.selectedProductModel = '';
          this.showFullTabs = false;
        }
        this.cdr.markForCheck();
      });
  }


  private loadCustomerAddress(customerId: number): void {
    this.customerService.getCustomerById(customerId)
      .pipe(takeUntil(this.destroy$), catchError(() => of(null)))
      .subscribe(customer => {
        if (!customer) return;
        this.customerSiteAddress = [customer.address1, customer.address2, customer.address3]
          .filter(a => !!a).join(', ');
        this.customerEircode = customer.eircode || '';
        this.cdr.markForCheck();
      });
  }

  private loadWorkflows(): void {
  if (!this.customerId) {
    console.warn('No customerId provided');
    return;
  }
  
  this.isLoading$.next(true);
  this.workflowService.getWorkflowsForCustomer(this.customerId) // ✅ Correct method
    .pipe(
      takeUntil(this.destroy$),
      finalize(() => this.isLoading$.next(false))
    )
    .subscribe({
      next: (workflows) => {
        this.workflowsSubject$.next(workflows);
      },
      error: (error) => {
        this.showError('Failed to load workflows: ' + error.message);
      }
    });
}


  private loadSiteVisits(workflowId: number): void {
    this.isLoading$.next(true);
    this.siteVisitService.getSiteVisitsByWorkflowId(workflowId)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => this.isLoading$.next(false))
      )
      .subscribe({
        next: (siteVisits) => this.siteVisitsSubject$.next(siteVisits),
        error: (error) => this.showError('Failed to load site visits: ' + error.message)
      });
  }

  private loadDropdownValues(): void {
    this.siteVisitService.getAllDropdownValues()
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (values) => {
          this.dropdownValuesSubject$.next(values);
          this.fieldValuesCache = this.buildFieldValuesCache(values);
          this.cdr.markForCheck();
        },
        error: (error) => console.error('Failed to load dropdown values:', error)
      });
  }

  private buildFieldValuesCache(values: SiteVisitDropdownValues): Record<string, string[]> {
    const allFields = [
      ...this.productModelFields,
      ...this.modelDetailsFields,
      ...this.shadePlusLightsFields,
      ...this.heaterFields,
    ];
    const cache: Record<string, string[]> = {};
    for (const field of allFields) {
      if (field.values) {
        cache[field.name] = field.values;
      } else if (field.category) {
        cache[field.name] = values[field.category] ?? [];
      } else {
        cache[field.name] = [];
      }
    }
    cache['model'] = values['Model'] ?? [];
    return cache;
  }

  // ── Calendar methods ────────────────────────────────────────────────────────

  toggleCalendar(): void {
    this.showCalendar = !this.showCalendar;
    if (this.showCalendar && this.calendarWeeks$.getValue().length === 0) {
      this.loadCalendarMonth(this.calendarViewDate);
    } else {
      this.cdr.markForCheck();
    }
  }

  closeCalendar(): void {
    this.cancelCalendar$.next();
    this.calendarLoading$.next(false);
    this.calendarStreaming$.next(false);
    this.showCalendar = false;
  }

  get calendarMonthLabel(): string {
    return `${this.MONTHS[this.calendarViewDate.getMonth()]} ${this.calendarViewDate.getFullYear()}`;
  }

  prevMonth(): void {
    this.cancelPendingMonthSwitch();
    const d = new Date(this.calendarViewDate);
    d.setMonth(d.getMonth() - 1);
    this.calendarViewDate = d;
    this.selectedDate = null;
    this.selectedDateEvents$.next([]);
    this.loadCalendarMonth(d);
  }

  nextMonth(): void {
    this.cancelPendingMonthSwitch();
    const d = new Date(this.calendarViewDate);
    d.setMonth(d.getMonth() + 1);
    this.calendarViewDate = d;
    this.selectedDate = null;
    this.selectedDateEvents$.next([]);
    this.loadCalendarMonth(d);
  }

  loadCalendarMonth(viewDate: Date): void {
    // Cancel any previous in-flight request
    this.cancelCalendar$.next();

    // Reset state
    this.calendarLoading$.next(true);
    this.calendarStreaming$.next(false);
    this.calendarStreamedCount$.next(0);
    this.calendarError$.next('');
    this.calendarEvents$.next([]);

    // Render empty skeleton grid immediately
    this.buildCalendarGrid(viewDate, []);

    // Fetch the whole visible grid, not just the month: the leading/trailing
    // days of the neighbouring months are shown (and bookable) too, e.g.
    // 1 January appears in the December view.
    const year = viewDate.getFullYear();
    const month = viewDate.getMonth();
    const gridStart = new Date(year, month, 1 - new Date(year, month, 1).getDay());
    const lastDay   = new Date(year, month + 1, 0);
    const gridEnd   = new Date(year, month, lastDay.getDate() + (6 - lastDay.getDay()));
    const startStr = this.toDateKey(gridStart);
    const endStr   = this.toDateKey(gridEnd);

    this.outlookCalendarService.getCalendarEvents(startStr, endStr)
      .pipe(
        takeUntil(this.cancelCalendar$),
        takeUntil(this.destroy$),
        finalize(() => {
          this.calendarLoading$.next(false);
          this.calendarStreaming$.next(false);
        })
      )
      .subscribe({
        next: (response) => {
          // Support both { value: [...] } and a direct array
          const raw = response as any;
          const events: any[] = raw?.value ?? (Array.isArray(raw) ? raw : []);

          // Switch to streaming mode and push events one by one
          this.calendarLoading$.next(false);
          this.calendarStreaming$.next(true);

          events.forEach((ev, i) => {
            const accumulated = [...this.calendarEvents$.getValue(), ev];
            this.calendarEvents$.next(accumulated);
            this.calendarStreamedCount$.next(i + 1);
            // Re-render grid after every appended event
            this.buildCalendarGrid(viewDate, accumulated);
          });

          this.calendarStreaming$.next(false);
          // Final sync for the selected-day detail panel
          this.refreshSelectedDay();
        },
        error: (err) => {
          this.calendarError$.next('Unable to load calendar. Please try again.');
          this.calendarLoading$.next(false);
          this.calendarStreaming$.next(false);
          console.error('Calendar load error:', err);
        }
      });
  }

  private refreshSelectedDay(): void {
    if (!this.selectedDate) return;
    const key = this.toDateKey(this.selectedDate);
    const allDays = this.calendarWeeks$.getValue().flat();
    const found = allDays.find(d => this.toDateKey(d.date) === key);
    if (found) this.selectedDateEvents$.next(found.events);
  }

  /**
   * Bookings made on this screen that Outlook may not return yet. They are
   * merged into the grid until a fetch includes them.
   */
  private recentBookings: any[] = [];

  private addBookedEventToCalendar(subject: string, start: Date, end: Date): void {
    // start/end come from parseTimeSlot, whose UTC value is the local clock
    // time: drop the "Z" to get the same local format Outlook returns.
    const toLocal = (d: Date) => d.toISOString().replace('Z', '');
    this.recentBookings.push({ subject, start: { dateTime: toLocal(start) }, end: { dateTime: toLocal(end) } });
    this.buildCalendarGrid(this.calendarViewDate, this.calendarEvents$.getValue());
    this.refreshSelectedDay();
  }

  private mergeRecentBookings(rawEvents: any[]): any[] {
    const startMs = (ev: any) => new Date(ev.start?.dateTime ?? ev.start).getTime();
    this.recentBookings = this.recentBookings.filter(b =>
      !rawEvents.some(ev => ev.subject === b.subject && startMs(ev) === startMs(b)));
    return this.recentBookings.length ? [...rawEvents, ...this.recentBookings] : rawEvents;
  }

  private buildCalendarGrid(viewDate: Date, rawEvents: any[]): void {
    rawEvents = this.mergeRecentBookings(rawEvents);
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const year = viewDate.getFullYear();
    const month = viewDate.getMonth();
    const firstDay = new Date(year, month, 1);
    const lastDay  = new Date(year, month + 1, 0);

    // Map date-key → CalendarEvent[]
    const eventsByDate = new Map<string, CalendarEvent[]>();
    for (const ev of rawEvents) {
      const evStart = new Date(ev.start?.dateTime ?? ev.start);
      const key = this.toDateKey(evStart);
      if (!eventsByDate.has(key)) eventsByDate.set(key, []);
      eventsByDate.get(key)!.push({
        subject: ev.subject ?? '(No title)',
        start: ev.start?.dateTime ?? ev.start ?? '',
        end:   ev.end?.dateTime   ?? ev.end   ?? ''
      });
    }

    const grid: CalendarDay[] = [];
    const startPad = firstDay.getDay();
    for (let i = startPad - 1; i >= 0; i--) {
      grid.push(this.makeDay(new Date(year, month, -i), false, today, eventsByDate));
    }
    for (let d = 1; d <= lastDay.getDate(); d++) {
      grid.push(this.makeDay(new Date(year, month, d), true, today, eventsByDate));
    }
    const endPad = 6 - lastDay.getDay();
    for (let i = 1; i <= endPad; i++) {
      grid.push(this.makeDay(new Date(year, month + 1, i), false, today, eventsByDate));
    }

    const weeks: CalendarDay[][] = [];
    for (let i = 0; i < grid.length; i += 7) {
      weeks.push(grid.slice(i, i + 7));
    }
    this.calendarWeeks$.next(weeks);
  }

  private makeDay(
    date: Date,
    isCurrentMonth: boolean,
    today: Date,
    eventsByDate: Map<string, CalendarEvent[]>
  ): CalendarDay {
    const key    = this.toDateKey(date);
    const events = eventsByDate.get(key) ?? [];
    const isPast = date < today;
    const isToday = date.getTime() === today.getTime();
    const isBusy  = events.length > 0;

    return {
      date,
      dayNumber: date.getDate(),
      isCurrentMonth,
      isToday,
      isFree: !isBusy && !isPast,
      isBusy,
      isSelected: this.selectedDate ? this.toDateKey(this.selectedDate) === key : false,
      isPast,
      events
    };
  }

  private toDateKey(date: Date): string {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  selectDay(day: CalendarDay): void {
    this.selectedDate = day.date;
    this.selectedDateEvents$.next(day.events);
    this.buildCalendarGrid(this.calendarViewDate, this.calendarEvents$.getValue());

    // A day from the previous/next month: show that month, as Outlook does. Wait
    // briefly first: this click may be the start of a double-click, and switching
    // now would redraw the grid so the second click lands on a different date.
    this.cancelPendingMonthSwitch();
    if (!day.isCurrentMonth) {
      this.monthSwitchTimer = setTimeout(() => this.showMonthOf(day.date), this.monthSwitchDelayMs);
    }
  }

  private monthSwitchTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly monthSwitchDelayMs = 350;
  /** When the last delayed month switch happened (ms), see openAddEventModal. */
  private lastMonthSwitchAt = 0;

  private cancelPendingMonthSwitch(): void {
    if (this.monthSwitchTimer) { clearTimeout(this.monthSwitchTimer); this.monthSwitchTimer = null; }
  }

  /** Shows the month containing `date`, keeping `date` selected. */
  private showMonthOf(date: Date): void {
    this.monthSwitchTimer = null;
    this.lastMonthSwitchAt = Date.now();
    this.calendarViewDate = new Date(date.getFullYear(), date.getMonth(), 1);
    this.selectedDate = date;
    this.loadCalendarMonth(this.calendarViewDate);
  }

  get selectedDateLabel(): string {
    if (!this.selectedDate) return '';
    return this.selectedDate.toLocaleDateString('en-IE', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
    });
  }

  formatEventTime(isoString: string): string {
    if (!isoString) return '';
    return new Date(isoString).toLocaleTimeString('en-IE', {
      hour: '2-digit', minute: '2-digit', hour12: false
    });
  }

  get freeDaysCount$(): Observable<number> {
    return new Observable(observer => {
      this.calendarWeeks$.subscribe(weeks =>
        observer.next(weeks.flat().filter(d => d.isCurrentMonth && d.isFree).length)
      );
    });
  }

  get busyDaysCount$(): Observable<number> {
    return new Observable(observer => {
      this.calendarWeeks$.subscribe(weeks =>
        observer.next(weeks.flat().filter(d => d.isCurrentMonth && d.isBusy).length)
      );
    });
  }

  // ── Existing form methods (unchanged) ─────────────────────────────────────

  setActiveTab(tab: string): void {
    this.activeTab = tab;
  }

  isFieldVisible(field: FieldConfig): boolean {
    return field.visibleFor.includes(this.selectedProductModel);
  }

  getFieldValues(field: FieldConfig): string[] {
    if (field.values) return field.values;
    if (field.category) {
      const dropdownValues = this.dropdownValuesSubject$.getValue();
      return dropdownValues[field.category] || [];
    }
    return [];
  }

  getProductModelName(productModelType: string): string {
    const model = this.productModels.find(m => m.key === productModelType);
    return model ? model.name : productModelType;
  }

  editSiteVisit(siteVisit: SiteVisitDto): void {
    this.resetBracketSketchState();
    this.editMode = true;
    this.editingSiteVisitId = siteVisit.siteVisitId!;
    this.showForm = true;
    this.existingImageUrls = [...(siteVisit.imageUrls || [])];
    this.selectedImages = [];
    this.deletedImageUrls = [];

    const model = this.productModels.find(m => m.name === siteVisit.productModelType);
    if (model) {
      this.siteVisitForm.patchValue({ productModel: model.id }, { emitEvent: false });
      this.selectedProductModel = model.key;
      this.showFullTabs = model.key === 'awning' || model.key === 'roofSystem';
    }

    this.siteVisitForm.patchValue({
      model: siteVisit.model,
      customerId: this.customerId!,
      otherPleaseSpecify: siteVisit.otherPleaseSpecify,
      siteLayout: siteVisit.siteLayout,
      structure: siteVisit.structure,
      passageHeight: siteVisit.passageHeight,
      width: siteVisit.width,
      projection: siteVisit.projection,
      heightAvailable: siteVisit.heightAvailable,
      wallType: siteVisit.wallType,
      externalInsulation: siteVisit.externalInsulation,
      wallFinish: siteVisit.wallFinish,
      wallThickness: siteVisit.wallThickness,
      specialBrackets: siteVisit.specialBrackets,
      sideInfills: siteVisit.sideInfills,
      flashingRequired: siteVisit.flashingRequired,
      flashingDimensions: siteVisit.flashingDimensions,
      standOfBrackets: siteVisit.standOfBrackets,
      standOfBracketDimension: siteVisit.standOfBracketDimension,
      electrician: siteVisit.electrician,
      electricalConnection: siteVisit.electricalConnection,
      address: siteVisit.address || this.customerSiteAddress,
      location: siteVisit.location || this.customerEircode,
      otherSiteSurveyNotes: siteVisit.otherSiteSurveyNotes,
      fixtureType: siteVisit.fixtureType,
      operation: siteVisit.operation,
      crankLength: siteVisit.crankLength,
      operationSide: siteVisit.operationSide,
      fabric: siteVisit.fabric,
      ral: siteVisit.ral,
      valanceChoice: siteVisit.valanceChoice,
      valance: siteVisit.valance,
      windSensor: siteVisit.windSensor,
      shadePlusRequired: siteVisit.shadePlusRequired,
      shadeType: siteVisit.shadeType,
      shadeplusFabric: siteVisit.shadeplusFabric,
      shadePlusAnyOtherDetail: siteVisit.shadePlusAnyOtherDetail,
      lights: siteVisit.lights,
      lightsType: siteVisit.lightsType,
      lightsAnyOtherDetails: siteVisit.lightsAnyOtherDetails,
      heater: siteVisit.heater,
      heaterManufacturer: siteVisit.heaterManufacturer,
      numberRequired: siteVisit.numberRequired,
      heaterOutput: siteVisit.heaterOutput,
      heaterColour: siteVisit.heaterColour,
      remoteControl: siteVisit.remoteControl,
      controllerBox: siteVisit.controllerBox,
      heaterAnyOtherDetails: siteVisit.heaterAnyOtherDetails
    }, { emitEvent: false });
  }

  deleteSiteVisit(siteVisitId: number): void {
    if (confirm('Are you sure you want to delete this site visit?')) {
      this.siteVisitService.deleteSiteVisit(siteVisitId)
        .pipe(takeUntil(this.destroy$))
        .subscribe({
          next: () => {
            this.showSuccess('Site visit deleted successfully');
            this.workflowStateService.notifyWorkflowChanged();
            if (this.currentWorkflowId) this.loadSiteVisits(this.currentWorkflowId);
          },
          error: (error) => this.showError('Failed to delete site visit: ' + error.message)
        });
    }
  }

  completeSiteVisit(siteVisitId: number): void {
    if (!confirm('Mark this site survey as complete? It will move to the Completed tab.')) return;
    this.siteVisitService.completeSiteVisit(siteVisitId)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: () => {
          this.showSuccess('Site visit marked as complete');
          this.siteVisitService.refreshPendingCount();
          this.resetForm();
          if (this.currentWorkflowId) this.loadSiteVisits(this.currentWorkflowId);
        },
        error: (error) => this.showError('Failed to complete site visit: ' + error.message)
      });
  }

  onSubmit(): void {
    if (!this.currentWorkflowId) { this.showError('Please select a workflow'); return; }
    if (!this.siteVisitForm.get('productModel')?.value) { this.showError('Please select a product model'); return; }

    this.isSaving$.next(true);
    const formValue = this.siteVisitForm.value;
    const model = this.productModels.find(m => m.id === formValue.productModel);
    const productModelType = model ? model.name : '';

    if (this.editMode && this.editingSiteVisitId) {
      const updateDto: SiteVisitDto = {
        siteVisitId: this.editingSiteVisitId,
        workflowId: this.currentWorkflowId,
        productModelType,
        ...formValue,
        imageUrls: this.existingImageUrls
      };
      const editId = this.editingSiteVisitId;
      this.siteVisitService.updateSiteVisit(editId, updateDto)
        .pipe(
          switchMap(() => this.deletedImageUrls.length > 0 ? this.deleteRemovedImages(editId) : of(null)),
          switchMap(() => this.selectedImages.length > 0 ? this.uploadImages(editId) : of(null)),
          takeUntil(this.destroy$),
          finalize(() => this.isSaving$.next(false))
        )
        .subscribe({
          next: () => { this.showSuccess('Site visit updated successfully'); this.resetForm(); if (this.currentWorkflowId) this.loadSiteVisits(this.currentWorkflowId); },
          error: (error) => this.showError('Failed to update site visit: ' + error.message)
        });
    } else {
      const createDto: CreateSiteVisitDto = {
        workflowId: this.currentWorkflowId,
        customerId: this.customerId!,
        customerEmail: this.customerEmail || '',
        customerName: this.customerName || '',
        productModelType,
        model: formValue.model,
        otherPleaseSpecify: formValue.otherPleaseSpecify,
        siteLayout: formValue.siteLayout,
        structure: formValue.structure,
        passageHeight: formValue.passageHeight,
        width: formValue.width,
        projection: formValue.projection,
        heightAvailable: formValue.heightAvailable,
        wallType: formValue.wallType,
        externalInsulation: formValue.externalInsulation,
        wallFinish: formValue.wallFinish,
        wallThickness: formValue.wallThickness,
        specialBrackets: formValue.specialBrackets,
        sideInfills: formValue.sideInfills,
        flashingRequired: formValue.flashingRequired,
        flashingDimensions: formValue.flashingDimensions,
        standOfBrackets: formValue.standOfBrackets,
        standOfBracketDimension: formValue.standOfBracketDimension,
        electrician: formValue.electrician,
        electricalConnection: formValue.electricalConnection,
        address: formValue.address,
        location: formValue.location,
        otherSiteSurveyNotes: formValue.otherSiteSurveyNotes,
        fixtureType: formValue.fixtureType,
        operation: formValue.operation,
        crankLength: formValue.crankLength,
        operationSide: formValue.operationSide,
        fabric: formValue.fabric,
        ral: formValue.ral,
        valanceChoice: formValue.valanceChoice,
        valance: formValue.valance,
        windSensor: formValue.windSensor,
        shadePlusRequired: formValue.shadePlusRequired,
        shadeType: formValue.shadeType,
        shadeplusFabric: formValue.shadeplusFabric,
        shadePlusAnyOtherDetail: formValue.shadePlusAnyOtherDetail,
        lights: formValue.lights,
        lightsType: formValue.lightsType,
        lightsAnyOtherDetails: formValue.lightsAnyOtherDetails,
        heater: formValue.heater,
        heaterManufacturer: formValue.heaterManufacturer,
        numberRequired: formValue.numberRequired,
        heaterOutput: formValue.heaterOutput,
        heaterColour: formValue.heaterColour,
        remoteControl: formValue.remoteControl,
        controllerBox: formValue.controllerBox,
        heaterAnyOtherDetails: formValue.heaterAnyOtherDetails
      };
      this.siteVisitService.createSiteVisit(createDto)
        .pipe(
          switchMap((created: SiteVisitDto) =>
            this.selectedImages.length > 0 && created.siteVisitId
              ? this.uploadImages(created.siteVisitId)
              : of(null)
          ),
          takeUntil(this.destroy$),
          finalize(() => this.isSaving$.next(false))
        )
        .subscribe({
          next: () => { this.showSuccess('Site visit saved successfully'); this.workflowStateService.notifyStepCompleted('setup-site-visit'); this.resetForm(); if (this.currentWorkflowId) this.loadSiteVisits(this.currentWorkflowId); this.siteVisitService.refreshPendingCount(); },
          error: (error) => this.showError('Failed to create site visit: ' + error.message)
        });
    }
  }

  resetForm(): void {
    this.resetBracketSketchState();
    this.editMode = false;
    this.editingSiteVisitId = null;
    this.showForm = false;
    const currentWorkflow = this.siteVisitForm.get('workflow')?.value;
    this.siteVisitForm.patchValue({ workflow: currentWorkflow, productModel: '', model: '', otherPleaseSpecify: '', siteLayout: '', structure: '', passageHeight: '', width: '', projection: '', heightAvailable: '', wallType: '', externalInsulation: '', wallFinish: '', wallThickness: '', specialBrackets: '', sideInfills: '', flashingRequired: '', flashingDimensions: '', standOfBrackets: '', standOfBracketDimension: '', electrician: '', electricalConnection: '', location: '', otherSiteSurveyNotes: '', fixtureType: '', operation: '', crankLength: '', operationSide: '', fabric: '', ral: '', valanceChoice: '', valance: '', windSensor: '', shadePlusRequired: '', shadeType: '', shadeplusFabric: '', shadePlusAnyOtherDetail: '', lights: '', lightsType: '', lightsAnyOtherDetails: '', heater: '', heaterManufacturer: '', numberRequired: '', heaterOutput: '', heaterColour: '', remoteControl: '', controllerBox: '', heaterAnyOtherDetails: '' }, { emitEvent: false });
    Object.keys(this.siteVisitForm.controls).forEach(key => { const control = this.siteVisitForm.get(key); control?.markAsUntouched(); control?.markAsPristine(); });
    this.selectedProductModel = '';
    this.showFullTabs = false;
    this.activeTab = 'product-model';
    this.selectedImages = [];
    this.existingImageUrls = [];
    this.deletedImageUrls = [];
  }

  addNewSiteVisit(): void {
    if (!this.currentWorkflowId) { this.showError('Please select a workflow first'); return; }
    this.resetBracketSketchState();
    const currentWorkflow = this.siteVisitForm.get('workflow')?.value;
    const currentProductModel = this.siteVisitForm.get('productModel')?.value;
    this.editMode = false;
    this.editingSiteVisitId = null;
    this.showForm = true;
    this.siteVisitForm.patchValue({ workflow: currentWorkflow, productModel: currentProductModel, model: '', otherPleaseSpecify: '', siteLayout: '', structure: '', passageHeight: '', width: '', projection: '', heightAvailable: '', wallType: '', externalInsulation: '', wallFinish: '', wallThickness: '', specialBrackets: '', sideInfills: '', flashingRequired: '', flashingDimensions: '', standOfBrackets: '', standOfBracketDimension: '', electrician: '', electricalConnection: '', address: this.customerSiteAddress, location: this.customerEircode, otherSiteSurveyNotes: '', fixtureType: '', operation: '', crankLength: '', operationSide: '', fabric: '', ral: '', valanceChoice: '', valance: '', windSensor: '', shadePlusRequired: '', shadeType: '', shadeplusFabric: '', shadePlusAnyOtherDetail: '', lights: '', lightsType: '', lightsAnyOtherDetails: '', heater: '', heaterManufacturer: '', numberRequired: '', heaterOutput: '', heaterColour: '', remoteControl: '', controllerBox: '', heaterAnyOtherDetails: '' }, { emitEvent: false });
    Object.keys(this.siteVisitForm.controls).forEach(key => { if (key !== 'workflow' && key !== 'productModel') { const control = this.siteVisitForm.get(key); control?.markAsUntouched(); control?.markAsPristine(); } });
  }

  cancelForm(): void {
    this.resetForm();
  }

  private resetFormWithoutEvent(): void {
    this.editMode = false;
    this.editingSiteVisitId = null;
    this.showForm = false;
    this.siteVisitForm.patchValue({ productModel: '', model: '', otherPleaseSpecify: '', siteLayout: '', structure: '', passageHeight: '', width: '', projection: '', heightAvailable: '', wallType: '', externalInsulation: '', wallFinish: '', wallThickness: '', specialBrackets: '', sideInfills: '', flashingRequired: '', flashingDimensions: '', standOfBrackets: '', standOfBracketDimension: '', electrician: '', electricalConnection: '', address: '', location: '', otherSiteSurveyNotes: '', fixtureType: '', operation: '', crankLength: '', operationSide: '', fabric: '', ral: '', valanceChoice: '', valance: '', windSensor: '', shadePlusRequired: '', shadeType: '', shadeplusFabric: '', shadePlusAnyOtherDetail: '', lights: '', lightsType: '', lightsAnyOtherDetails: '', heater: '', heaterManufacturer: '', numberRequired: '', heaterOutput: '', heaterColour: '', remoteControl: '', controllerBox: '', heaterAnyOtherDetails: '' }, { emitEvent: false });
    this.selectedProductModel = '';
    this.showFullTabs = false;
    this.activeTab = 'product-model';
  }

  // ── Calendar event creation ────────────────────────────────────────────────

  openAddEventModal(day: CalendarDay): void {
    // A slow double-click can straddle a month switch: its second click then lands
    // on a different date in the new grid. Ignore it rather than book that date.
    if (Date.now() - this.lastMonthSwitchAt < 600) return;
    if (day.isPast && !day.isToday) return;
    this.selectDay(day);
    // Booking a previous/next-month day: the grid already holds its events, so open
    // the popup now and show that month straight away instead of after the delay.
    if (!day.isCurrentMonth) {
      this.cancelPendingMonthSwitch();
      this.showMonthOf(day.date);
    }
    const dateKey = this.toDateKey(day.date);
    const addressParts = [this.customerSiteAddress, this.customerEircode].filter(Boolean);
    this.newEventForm = {
      subject: '',
      date: dateKey,
      startTime: '',
      endTime: '',
      location: addressParts.join(', '),
      description: addressParts.join(', '),
      assignedToUserId: this.currentUserId,
      // Off by default: staff tick it when the customer should get the email.
      emailClient: false
    };
    this.createEventError$.next('');
    this.createEventSuccess$.next('');
    this.buildModalTimeSlots(dateKey);
    this.showAddEventModal = true;
  }

  closeAddEventModal(): void {
    this.showAddEventModal = false;
  }

  submitNewEvent(): void {
    if (!this.newEventForm.subject.trim()) {
      this.createEventError$.next('Please enter a description.');
      return;
    }
    if (!this.newEventForm.startTime || !this.newEventForm.endTime) {
      this.createEventError$.next('Please select start and end times.');
      return;
    }
    // The customer's address may have loaded after the popup opened.
    if (!this.newEventForm.location.trim()) {
      this.newEventForm.location = [this.customerSiteAddress, this.customerEircode].filter(Boolean).join(', ');
    }
    if (!this.newEventForm.location.trim()) {
      this.createEventError$.next("Please enter the site address. It's sent to the customer as the survey location.");
      return;
    }

    const { date, startTime, endTime, subject, location, description, assignedToUserId, emailClient } = this.newEventForm;
    const baseDate = this.parseDateKey(date);
    const startDateTime = this.parseTimeSlot(baseDate, startTime);
    const endDateTime   = this.parseTimeSlot(baseDate, endTime);
    const workflow = this.workflowsSubject$.value.find(item => item.workflowId === this.currentWorkflowId);
    if (!workflow?.productId) {
      this.createEventError$.next('Could not determine the product for this workflow. Please reselect the workflow.');
      return;
    }

    const invite: ShowroomInvite = {
      workflowId:    this.currentWorkflowId || 0,
      productId:     workflow.productId,
      customerId:    this.customerId || 0,
      customerEmail: this.customerEmail || '',
      customerName:  this.customerName || '',
      eventName:     subject,
      description:   description || subject,
      location:      this.newEventForm.location.trim(),
      eventDate:     startDateTime,
      endDate:       endDateTime,
      timeSlot:      startTime,
      emailClient:   emailClient && !!this.customerEmail,
      assignedToUserId: assignedToUserId,
      inviteType:    'SiteVisit'
    };

    this.isCreatingEvent$.next(true);
    this.createEventError$.next('');

    this.outlookCalendarService.createShowroomInvite(invite)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => this.isCreatingEvent$.next(false))
      )
      .subscribe({
        next: () => {
          this.createEventSuccess$.next('Event created successfully!');

          // create-showroom-invite already wrote the ShowroomInvite row that
          // powers the Site Survey "Scheduled" tab — just refresh the badge.
          this.siteVisitService.refreshPendingCount();

          // Show the new booking straight away: Outlook can take a few seconds
          // to return a new event, so the re-fetch below may not include it yet.
          this.addBookedEventToCalendar(subject, startDateTime, endDateTime);

          // Delay so Graph API has time to index the new event before re-fetching
          setTimeout(() => this.loadCalendarMonth(this.calendarViewDate), 800);
          setTimeout(() => {
            this.showAddEventModal = false;
            this.createEventSuccess$.next('');
          }, 2000);
        },
        error: () => {
          this.createEventError$.next('Failed to create event. Please try again.');
        }
      });
  }

  buildModalTimeSlots(dateStr: string): void {
    const baseDate = this.parseDateKey(dateStr);
    const events = this.selectedDateEvents$.getValue();

    this.modalStartSlots = this.modalTimeSlots.map(slot => {
      const slotTime = this.parseTimeSlot(baseDate, slot);
      const isBusy = events.some(ev => {
        const start = new Date(ev.start);
        const end   = new Date(ev.end);
        return slotTime >= start && slotTime < end;
      });
      return { slot, isBusy };
    });
    this.modalEndSlots = [];
  }

  onModalStartTimeChange(): void {
    const startSlot = this.newEventForm.startTime;
    this.newEventForm.endTime = '';
    if (!startSlot) { this.modalEndSlots = []; return; }

    const baseDate = this.parseDateKey(this.newEventForm.date);
    const events   = this.selectedDateEvents$.getValue();
    const startTime = this.parseTimeSlot(baseDate, startSlot);

    let nextEventStart: Date | null = null;
    events.forEach(ev => {
      const evStart = new Date(ev.start);
      if (evStart > startTime && (!nextEventStart || evStart < nextEventStart)) {
        nextEventStart = evStart;
      }
    });

    const startIndex = this.modalTimeSlots.indexOf(startSlot);
    this.modalEndSlots = this.modalTimeSlots.slice(startIndex + 1).map(slot => {
      const slotTime = this.parseTimeSlot(baseDate, slot);
      const isBusy = nextEventStart !== null && slotTime > nextEventStart;
      return { slot, isBusy };
    });
  }

  private parseDateKey(dateStr: string): Date {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  private parseTimeSlot(eventDate: Date, timeSlot: string): Date {
    const [timePart, meridiem] = timeSlot.split(' ');
    const [hourStr, minStr] = timePart.split(':');
    let hour = parseInt(hourStr, 10);
    const min = parseInt(minStr, 10);
    if (meridiem.toUpperCase() === 'PM' && hour !== 12) hour += 12;
    if (meridiem.toUpperCase() === 'AM' && hour === 12) hour = 0;
    const local = new Date(eventDate.getFullYear(), eventDate.getMonth(), eventDate.getDate(), hour, min, 0);
    // Compensate for timezone offset: shifts the UTC value so the ISO string
    // reflects the local clock time (e.g. 09:00 BST → "...T09:00:00.000Z")
    return new Date(local.getTime() - local.getTimezoneOffset() * 60 * 1000);
  }

  // ── Image upload ───────────────────────────────────────────────────────────

  onImageSelect(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (input.files) {
      for (const file of Array.from(input.files)) {
        if (file.type.startsWith('image/')) this.selectedImages.push(file);
      }
      input.value = '';
    }
  }

  startBracketDrawing(event: PointerEvent, canvas: HTMLCanvasElement): void {
    event.preventDefault();
    const context = canvas.getContext('2d');
    if (!context) return;

    if (!this.hasBracketSketch) {
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      this.hasBracketSketch = true;
    }
    this.bracketSketchUndo.push(context.getImageData(0, 0, canvas.width, canvas.height));
    this.bracketSketchDrawing = true;
    canvas.setPointerCapture(event.pointerId);
    const point = this.getBracketCanvasPoint(event, canvas);
    context.beginPath();
    context.moveTo(point.x, point.y);
  }

  drawBracketStroke(event: PointerEvent, canvas: HTMLCanvasElement): void {
    if (!this.bracketSketchDrawing) return;
    const context = canvas.getContext('2d');
    if (!context) return;

    const point = this.getBracketCanvasPoint(event, canvas);
    context.strokeStyle = this.bracketPenColor;
    context.lineWidth = this.bracketPenWidth * (canvas.width / canvas.getBoundingClientRect().width);
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.lineTo(point.x, point.y);
    context.stroke();
  }

  stopBracketDrawing(): void {
    this.bracketSketchDrawing = false;
  }

  undoBracketStroke(canvas: HTMLCanvasElement): void {
    const context = canvas.getContext('2d');
    const previous = this.bracketSketchUndo.pop();
    if (!context || !previous) return;
    context.putImageData(previous, 0, 0);
    this.hasBracketSketch = this.bracketSketchUndo.length > 0;
  }

  clearBracketSketch(canvas: HTMLCanvasElement): void {
    const context = canvas.getContext('2d');
    if (!context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    this.bracketSketchUndo = [];
    this.hasBracketSketch = false;
  }

  private resetBracketSketchState(): void {
    this.hasBracketSketch = false;
    this.bracketSketchDrawing = false;
    this.bracketSketchUndo = [];
  }

  saveBracketSketch(canvas: HTMLCanvasElement): void {
    if (!this.hasBracketSketch) return;
    canvas.toBlob(blob => {
      if (!blob) {
        this.showError('Could not save the bracket drawing. Please try again.');
        return;
      }
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      this.selectedImages.push(new File([blob], `custom-bracket-design-${timestamp}.png`, { type: 'image/png' }));
      this.selectedImages = [...this.selectedImages];
      this.clearBracketSketch(canvas);
      this.showSuccess('Bracket drawing added to site visit images. Save the site visit to upload it.');
      this.cdr.markForCheck();
    }, 'image/png');
  }

  private getBracketCanvasPoint(event: PointerEvent, canvas: HTMLCanvasElement): { x: number; y: number } {
    const bounds = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - bounds.left) * (canvas.width / bounds.width),
      y: (event.clientY - bounds.top) * (canvas.height / bounds.height)
    };
  }

  removeImage(index: number): void {
    this.selectedImages.splice(index, 1);
  }

  removeExistingImage(url: string): void {
    this.existingImageUrls = this.existingImageUrls.filter(u => u !== url);
    this.deletedImageUrls = [...this.deletedImageUrls, url];
  }

  getImageFilename(url: string): string {
    return url.split('/').pop() || url;
  }

  private uploadImages(siteVisitId: number): Observable<any> {
    const formData = new FormData();
    this.selectedImages.forEach(file => formData.append('files', file));
    return this.siteVisitService.uploadSiteVisitImages(siteVisitId, formData)
      .pipe(catchError(() => of(null)));
  }

  private deleteRemovedImages(siteVisitId: number): Observable<any> {
    return this.siteVisitService.deleteSiteVisitImages(siteVisitId, this.deletedImageUrls)
      .pipe(catchError(() => of(null)));
  }

  private showSuccess(message: string): void {
    this.notificationService.success(message);
    
  }

  private showError(message: string): void {
    this.notificationService.error(message);
    
  }
}