import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  HostListener,
  Inject,
  OnDestroy,
  OnInit,
  PLATFORM_ID
} from '@angular/core';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import { NavigationEnd, Router } from '@angular/router';
import { Subject } from 'rxjs';
import { filter, takeUntil } from 'rxjs/operators';
import { AuthService } from '../../../service/auth.service';
import { NavService } from '../../../service/nav.service';
import {
  ScheduledShowroomInviteDto,
  SetupSiteVisitService
} from '../../../service/setup-site-visit.service';

/** localStorage key prefix: value is the local date (YYYY-MM-DD) the popup was last shown. */
const SHOWN_KEY_PREFIX = 'todaySiteVisitsPopupShown_';

/**
 * After a check finds no visits (or fails), wait this long before asking the server again,
 * so page changes don't each hit the API on a day the user has nothing scheduled.
 */
const RECHECK_AFTER_EMPTY_MS = 15 * 60 * 1000;

/**
 * Once-a-day reminder of the logged-in user's site visits scheduled for today, all shown
 * together in a single popup.
 *
 * It appears on the user's first activity of the day — app load, a page change, or the
 * tab coming back into focus — so a tab left open overnight still shows it next morning.
 * Background requests (SignalR, badge counts) never trigger it, so it can't be "used up"
 * while nobody is at the screen. Once shown it won't reappear until tomorrow, even after
 * logging out and back in.
 */
@Component({
  selector: 'app-today-site-visits-popup',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './today-site-visits-popup.component.html',
  styleUrl: './today-site-visits-popup.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class TodaySiteVisitsPopupComponent implements OnInit, OnDestroy {
  visits: ScheduledShowroomInviteDto[] = [];
  isOpen = false;

  private isBrowser: boolean;
  private destroy$ = new Subject<void>();
  private checking = false;
  /** Per-user time of the last check that found nothing (or failed), for throttling. */
  private lastEmptyCheck = new Map<number, number>();

  constructor(
    private siteVisitService: SetupSiteVisitService,
    private authService: AuthService,
    private nav: NavService,
    private router: Router,
    private cdr: ChangeDetectorRef,
    @Inject(PLATFORM_ID) platformId: Object
  ) {
    this.isBrowser = isPlatformBrowser(platformId);
  }

  ngOnInit(): void {
    if (!this.isBrowser) return;

    // 1. App load (fresh login, new tab, refresh).
    this.checkToday();

    // 2. Every in-app page change.
    this.router.events
      .pipe(filter(e => e instanceof NavigationEnd), takeUntil(this.destroy$))
      .subscribe(() => this.checkToday());
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  // 3. The user comes back to the tab.
  @HostListener('document:visibilitychange')
  onVisibilityChange(): void {
    if (this.isBrowser && document.visibilityState === 'visible') this.checkToday();
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.isOpen) this.close();
  }

  /** Shows the popup if this user hasn't seen it today and has visits scheduled today. */
  private checkToday(): void {
    if (this.isOpen || this.checking) return;

    const user = this.authService.getCurrentUser();
    if (!user || !this.authService.isAuthenticated) return;

    const shownKey = `${SHOWN_KEY_PREFIX}${user.userId}`;
    const today = this.localDateKey(new Date());
    if (this.readStorage(shownKey) === today) return;

    const lastEmpty = this.lastEmptyCheck.get(user.userId);
    if (lastEmpty !== undefined
        && this.localDateKey(new Date(lastEmpty)) === today
        && Date.now() - lastEmpty < RECHECK_AFTER_EMPTY_MS) return;

    this.checking = true;
    this.siteVisitService.getMySiteVisitsToday().subscribe({
      next: visits => {
        this.checking = false;
        // Nothing to show: leave the flag unset, so a visit booked for this user later
        // today still triggers the popup (after the throttle window).
        if (!visits?.length) {
          this.lastEmptyCheck.set(user.userId, Date.now());
          return;
        }
        // Another user may have logged in on this tab while the request was in flight.
        if (this.authService.getCurrentUser()?.userId !== user.userId) return;

        this.visits = visits;
        this.isOpen = true;
        this.writeStorage(shownKey, today);
        this.cdr.markForCheck();
      },
      error: err => {
        this.checking = false;
        this.lastEmptyCheck.set(user.userId, Date.now());
        console.error('Could not load today\'s site visits', err);
      }
    });
  }

  close(): void {
    this.isOpen = false;
    this.cdr.markForCheck();
  }

  openVisit(visit: ScheduledShowroomInviteDto): void {
    this.close();
    this.nav.go(['/workflow/setup-site-visit'], {
      queryParams: {
        customerId: visit.customerId ?? null,
        customerName: visit.customerName ?? '',
        workflowId: visit.workflowId ?? null
      }
    });
  }

  viewAll(): void {
    this.close();
    this.nav.go(['/site-survey']);
  }

  private localDateKey(d: Date): string {
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${mm}-${dd}`;
  }

  private readStorage(key: string): string | null {
    try { return localStorage.getItem(key); } catch { return null; }
  }

  private writeStorage(key: string, value: string): void {
    try { localStorage.setItem(key, value); } catch { /* storage unavailable: popup may repeat */ }
  }
}
