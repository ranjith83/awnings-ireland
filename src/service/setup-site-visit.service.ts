import { Injectable } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { BehaviorSubject, Observable, throwError } from 'rxjs';
import { catchError, tap } from 'rxjs/operators';
import { environment } from '../app/environments/environment';

// DTOs
export interface SiteVisitDto {
  siteVisitId?: number;
  workflowId: number;
  productModelType: string;
  model?: string;
  otherPleaseSpecify?: string;
  
  // Product Model Section
  siteLayout?: string;
  structure?: string;
  passageHeight?: string;
  width?: string;
  projection?: string;
  heightAvailable?: string;
  wallType?: string;
  externalInsulation?: string;
  wallFinish?: string;
  wallThickness?: string;
  specialBrackets?: string;
  sideInfills?: string;
  flashingRequired?: string;
  flashingDimensions?: string;
  standOfBrackets?: string;
  standOfBracketDimension?: string;
  electrician?: string;
  electricalConnection?: string;
  address?: string;
  location?: string;
  otherSiteSurveyNotes?: string;

  // Model Details Section
  fixtureType?: string;
  operation?: string;
  crankLength?: string;
  operationSide?: string;
  fabric?: string;
  ral?: string;
  valanceChoice?: string;
  valance?: string;
  windSensor?: string;

  // ShadePlus Section
  shadePlusRequired?: string;
  shadeType?: string;
  shadeplusFabric?: string;
  shadePlusAnyOtherDetail?: string;
  
  // Lights Section
  lights?: string;
  lightsType?: string;
  lightsAnyOtherDetails?: string;
  
  // Heater Section
  heater?: string;
  heaterManufacturer?: string;
  numberRequired?: string;
  heaterOutput?: string;
  heaterColour?: string;
  remoteControl?: string;
  controllerBox?: string;
  heaterAnyOtherDetails?: string;
  
  // Metadata
  dateCreated?: string;
  createdBy?: string;
  dateUpdated?: string;
  updatedBy?: string;

  // Images
  imageUrls?: string[];
}

export interface CreateSiteVisitDto {
  workflowId: number;
  customerId: number;
  customerName?: string;
  customerEmail?: string;
  productModelType: string;
  model?: string;
  otherPleaseSpecify?: string;
  siteLayout?: string;
  structure?: string;
  passageHeight?: string;
  width?: string;
  projection?: string;
  heightAvailable?: string;
  wallType?: string;
  externalInsulation?: string;
  wallFinish?: string;
  wallThickness?: string;
  specialBrackets?: string;
  sideInfills?: string;
  flashingRequired?: string;
  flashingDimensions?: string;
  standOfBrackets?: string;
  standOfBracketDimension?: string;
  electrician?: string;
  electricalConnection?: string;
  address?: string;
  location?: string;
  otherSiteSurveyNotes?: string;
  fixtureType?: string;
  operation?: string;
  crankLength?: string;
  operationSide?: string;
  fabric?: string;
  ral?: string;
  valanceChoice?: string;
  valance?: string;
  windSensor?: string;
  shadePlusRequired?: string;
  shadeType?: string;
  shadeplusFabric?: string;
  shadePlusAnyOtherDetail?: string;
  lights?: string;
  lightsType?: string;
  lightsAnyOtherDetails?: string;
  heater?: string;
  heaterManufacturer?: string;
  numberRequired?: string;
  heaterOutput?: string;
  heaterColour?: string;
  remoteControl?: string;
  controllerBox?: string;
  heaterAnyOtherDetails?: string;
}

export interface SiteVisitDropdownValues {
  [category: string]: string[];
}

/** A booked-but-not-yet-carried-out showroom/site-visit calendar event. */
export interface ScheduledShowroomInviteDto {
  showroomInviteId: number;
  workflowId: number;
  customerId: number;
  customerName: string;
  customerEmail: string;
  customerAddress?: string | null;
  customerPhone?: string | null;
  assignedToName?: string | null;
  eventDate: string;
  endDate: string;
  notes?: string | null;
  status: string;
  createdBy: string;
}

export interface ScheduledSiteVisitsResponse {
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  items: ScheduledShowroomInviteDto[];
}

export interface SiteVisitPendingCount {
  count: number;
}

@Injectable({
  providedIn: 'root'
})
export class SetupSiteVisitService {
  private apiUrl = `${environment.apiUrl}/api/SiteVisit`;

  /** Live count of open (not completed) site-visit tasks — feeds the Site Survey menu badge. */
  private pendingCountSubject = new BehaviorSubject<number>(0);
  pendingCount$ = this.pendingCountSubject.asObservable();

  constructor(private http: HttpClient) {}

  /**
   * Upcoming showroom/site-visit bookings — powers the Site Survey "Scheduled" tab.
   * GET /api/SiteVisit/scheduled
   */
  getScheduledSiteVisits(page: number, pageSize: number): Observable<ScheduledSiteVisitsResponse> {
    return this.http.get<ScheduledSiteVisitsResponse>(`${this.apiUrl}/scheduled`, {
      params: { page, pageSize }
    }).pipe(catchError(this.handleError));
  }

  /**
   * Today's site survey bookings assigned to the logged-in user (the whole day, including
   * visits whose start time has passed) — powers the once-a-day login popup.
   * GET /api/SiteVisit/today/mine
   */
  getMySiteVisitsToday(): Observable<ScheduledShowroomInviteDto[]> {
    return this.http.get<ScheduledShowroomInviteDto[]>(`${this.apiUrl}/today/mine`)
      .pipe(catchError(this.handleError));
  }

  /**
   * GET /api/SiteVisit/pending-count — count of open Site Visit tasks (the "Site Surveys" tab).
   * Also pushes the value into pendingCount$ so the sidebar badge updates.
   */
  refreshPendingCount(): void {
    this.getPendingCount().subscribe();
  }

  getPendingCount(): Observable<SiteVisitPendingCount> {
    return this.http.get<SiteVisitPendingCount>(`${this.apiUrl}/pending-count`)
      .pipe(
        tap(result => this.pendingCountSubject.next(result.count)),
        catchError(this.handleError)
      );
  }

  /**
   * Get all site visits for a workflow
   * GET /api/SiteVisit/workflow/{workflowId}
   */
  getSiteVisitsByWorkflowId(workflowId: number): Observable<SiteVisitDto[]> {
    return this.http.get<SiteVisitDto[]>(`${this.apiUrl}/workflow/${workflowId}`)
      .pipe(catchError(this.handleError));
  }

  /**
   * Get site visit by ID
   * GET /api/SiteVisit/{id}
   */
  getSiteVisitById(id: number): Observable<SiteVisitDto> {
    return this.http.get<SiteVisitDto>(`${this.apiUrl}/${id}`)
      .pipe(catchError(this.handleError));
  }

  /**
   * Create a new site visit
   * POST /api/SiteVisit
   */
  createSiteVisit(siteVisit: CreateSiteVisitDto): Observable<SiteVisitDto> {
    return this.http.post<SiteVisitDto>(this.apiUrl, siteVisit)
      .pipe(catchError(this.handleError));
  }

  /**
   * Update an existing site visit
   * PUT /api/SiteVisit/{id}
   */
  updateSiteVisit(id: number, siteVisit: SiteVisitDto): Observable<SiteVisitDto> {
    return this.http.put<SiteVisitDto>(`${this.apiUrl}/${id}`, siteVisit)
      .pipe(catchError(this.handleError));
  }

  /**
   * Mark a site visit as carried out — moves it from "Site Surveys" to "Completed"
   * POST /api/SiteVisit/{id}/complete
   */
  completeSiteVisit(id: number): Observable<{ message: string }> {
    return this.http.post<{ message: string }>(`${this.apiUrl}/${id}/complete`, {})
      .pipe(catchError(this.handleError));
  }

  /**
   * Delete a site visit
   * DELETE /api/SiteVisit/{id}
   */
  deleteSiteVisit(id: number): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/${id}`)
      .pipe(catchError(this.handleError));
  }

   /**
   * Get all dropdown values for site visits
   * GET /api/SiteVisitValues/all
   */
  getAllDropdownValues(): Observable<SiteVisitDropdownValues> {
    return this.http.get<SiteVisitDropdownValues>(`${this.apiUrl}/all`)
      .pipe(catchError(this.handleError));
  }

  /**
   * Get dropdown values for a specific category
   * GET /api/SiteVisitValues/category/{category}
   */
  getValuesByCategory(category: string): Observable<string[]> {
    return this.http.get<string[]>(`${this.apiUrl}/category/${category}`)
      .pipe(catchError(this.handleError));
  }


  /**
   * Upload images for a site visit.
   * POST /api/SiteVisit/{siteVisitId}/images  (multipart/form-data)
   * Backend expected: receives files[] and returns list of saved image URLs.
   */
  uploadSiteVisitImages(siteVisitId: number, formData: FormData): Observable<{ imageUrls: string[] }> {
    return this.http.post<{ imageUrls: string[] }>(`${this.apiUrl}/${siteVisitId}/images`, formData)
      .pipe(catchError(this.handleError));
  }

  /**
   * Delete specific images from a site visit.
   * DELETE /api/SiteVisit/{siteVisitId}/images  (body: { imageUrls: string[] })
   */
  deleteSiteVisitImages(siteVisitId: number, imageUrls: string[]): Observable<void> {
    return this.http.request<void>('DELETE', `${this.apiUrl}/${siteVisitId}/images`, {
      body: { imageUrls }
    }).pipe(catchError(this.handleError));
  }

  /**
   * Handle HTTP errors
   */
  private handleError(error: HttpErrorResponse): Observable<never> {
    let errorMessage = 'An error occurred';

    if (error.error instanceof ErrorEvent) {
      errorMessage = `Client Error: ${error.error.message}`;
    } else {
      switch (error.status) {
        case 0:
          errorMessage = 'Unable to connect to server. Please check if the API is running.';
          break;
        case 400:
          errorMessage = error.error?.message || 'Bad Request: Please check your input data';
          break;
        case 404:
          errorMessage = error.error?.message || 'Not Found: The requested resource was not found';
          break;
        case 500:
          errorMessage = error.error?.message || 'Internal Server Error: Please try again later';
          break;
        default:
          errorMessage = error.error?.message || `Error Code: ${error.status}`;
      }
    }

    console.error('HTTP Error:', errorMessage, error);
    return throwError(() => new Error(errorMessage));
  }
}