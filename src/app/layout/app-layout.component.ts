import { Component, OnInit, OnDestroy, ChangeDetectionStrategy, ChangeDetectorRef, HostListener } from '@angular/core';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { CommonModule } from '@angular/common';
import { RouterModule, Router } from '@angular/router';
import {
  faChartLine,
  faUsers,
  faProjectDiagram,
  faFileAlt,
  faCog,
  faFileSignature,
  faUserPlus,
  faBell,
  faSlidersH,
  faClipboardList,
  faEnvelopeOpenText
} from '@fortawesome/free-solid-svg-icons';

import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';
import { AuthService, User } from '../../service/auth.service';
import { ClientConfigService } from '../../service/client-config.service';
import { InboxNotificationService, InboxNotification } from '../../service/inbox-notification.service';
import { SetupSiteVisitService } from '../../service/setup-site-visit.service';
import { FollowUpService } from '../../service/follow-up.service';
import { TodaySiteVisitsPopupComponent } from '../components/today-site-visits-popup/today-site-visits-popup.component';

interface MenuItem {
  icon: any;
  label: string;
  route: string;
  badge?: number;
  adminOnly?: boolean;
}

@Component({
  selector: 'app-layout',
  standalone: true,
  imports: [CommonModule, RouterModule, FontAwesomeModule, TodaySiteVisitsPopupComponent],
  templateUrl: './app-layout.component.html',
  styleUrl: './app-layout.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AppLayoutComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();

  isSidebarCollapsed = false;
  activeRoute = '';
  currentUser: User | null = null;

  // ── Notification bell ─────────────────────────────────────────────
  unreadCount = 0;
  showNotifDropdown = false;
  notifItems: InboxNotification[] = [];

  // ── Notification toast alert ───────────────────────────────────────
  toastNotif: InboxNotification | null = null;
  private toastTimer: any = null;

  @HostListener('document:click', ['$event'])
  onDocClick(e: MouseEvent) {
    const el = e.target as HTMLElement;
    if (!el.closest('.notif-bell-wrapper')) {
      this.showNotifDropdown = false;
    }
  }

  menuItems: MenuItem[] = [
    { icon: faChartLine,        label: 'Dashboard',     route: '/dashboard' },
    { icon: faUsers,            label: 'Customers',     route: '/customers' },
    { icon: faProjectDiagram,   label: 'Workflow',      route: '/workflow' },
    { icon: faEnvelopeOpenText, label: 'New Leads',     route: '/new-leads' },
    { icon: faBell,             label: 'Follow Ups',    route: '/followups' },
    { icon: faClipboardList,    label: 'Site Surveys',  route: '/site-survey' },
    { icon: faCog,              label: 'Tasks',         route: '/task' },
    { icon: faFileAlt,          label: 'Reports',       route: '/reports' },
    { icon: faUserPlus,         label: 'User Register', route: '/user-management', adminOnly: true },
    { icon: faSlidersH,         label: 'Configuration', route: '/configuration' },
    { icon: faFileSignature,    label: 'Audit',         route: '/audit', adminOnly: true },
  ];


  constructor(
    private router: Router,
    private authService: AuthService,
    private cdr: ChangeDetectorRef,
    public clientConfig: ClientConfigService,
    private inboxNotif: InboxNotificationService,
    private siteVisitService: SetupSiteVisitService,
    private followUpService: FollowUpService
  ) {
    this.activeRoute = this.router.url;
  }

  ngOnInit(): void {
    this.loadCurrentUser();
    const token = this.authService.getToken() ?? '';
    this.inboxNotif.startConnection(token);
    // New Leads has its own menu badge below, so the bell excludes those types.
    this.inboxNotif.otherItems$.pipe(takeUntil(this.destroy$)).subscribe(items => {
      this.notifItems = items;
      this.unreadCount = items.length;
      this.cdr.markForCheck();
    });
    this.inboxNotif.newLeadsCount$.pipe(takeUntil(this.destroy$)).subscribe(count => {
      const item = this.menuItems.find(m => m.route === '/new-leads');
      if (item) item.badge = count;
      this.cdr.markForCheck();
    });
    this.inboxNotif.newNotification$.pipe(takeUntil(this.destroy$)).subscribe(notif => {
      this._showToast(notif);
    });

    this.siteVisitService.pendingCount$.pipe(takeUntil(this.destroy$)).subscribe(count => {
      const item = this.menuItems.find(m => m.route === '/site-survey');
      if (item) item.badge = count;
      this.cdr.markForCheck();
    });
    this.siteVisitService.refreshPendingCount();

    this.followUpService.pendingCount$.pipe(takeUntil(this.destroy$)).subscribe(count => {
      const item = this.menuItems.find(m => m.route === '/followups');
      if (item) item.badge = count;
      this.cdr.markForCheck();
    });
    this.followUpService.refreshPendingCount();
  }

  ngOnDestroy(): void {
    this.inboxNotif.stopConnection();
    this.destroy$.next();
    this.destroy$.complete();
  }

  toggleNotifDropdown(): void {
    this.showNotifDropdown = !this.showNotifDropdown;
    if (this.showNotifDropdown) this.inboxNotif.loadItems();
  }

  markNotifRead(notif: InboxNotification): void {
    this.showNotifDropdown = false;

    if (notif.type === 'enquiry_reply_ready' && notif.workflowId) {
      this.router.navigate(
        [`/${this.clientConfig.routePrefix}/workflow/initial-enquiry`],
        { queryParams: { workflowId: notif.workflowId, customerId: notif.entityId ?? '' } }
      );
    } else if (notif.workflowId) {
      this.router.navigate(
        [`/${this.clientConfig.routePrefix}/workflow`],
        { queryParams: { customerId: notif.entityId } }
      );
    }
  }

  private _showToast(notif: InboxNotification): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastNotif = notif;
    this.cdr.markForCheck();
    this.toastTimer = setTimeout(() => { this.dismissToast(); }, 6000);
  }

  dismissToast(): void {
    this.toastNotif = null;
    if (this.toastTimer) { clearTimeout(this.toastTimer); this.toastTimer = null; }
    this.cdr.markForCheck();
  }

  openToastNotif(): void {
    if (!this.toastNotif) return;
    this.markNotifRead(this.toastNotif);
    this.dismissToast();
  }

  loadCurrentUser(): void {
    this.currentUser = this.authService.getCurrentUser();

    this.authService.currentUser.pipe(takeUntil(this.destroy$)).subscribe(user => {
      this.currentUser = user;
      this.cdr.markForCheck();
    });
  }

  get isAdmin(): boolean {
    return this.authService.isAdmin;
  }

  get visibleMenuItems(): MenuItem[] {
    return this.menuItems.filter(item => !item.adminOnly || this.isAdmin);
  }

  get userDisplayName(): string {
    if (!this.currentUser) return 'User';
    if (this.currentUser.firstName && this.currentUser.lastName) {
      return `${this.currentUser.firstName} ${this.currentUser.lastName}`;
    } else if (this.currentUser.firstName) {
      return this.currentUser.firstName;
    }
    return this.currentUser.username;
  }

  get userInitials(): string {
    if (!this.currentUser) return 'U';
    if (this.currentUser.firstName && this.currentUser.lastName) {
      return `${this.currentUser.firstName.charAt(0)}${this.currentUser.lastName.charAt(0)}`.toUpperCase();
    } else if (this.currentUser.firstName) {
      return this.currentUser.firstName.charAt(0).toUpperCase();
    }
    return this.currentUser.username.charAt(0).toUpperCase();
  }

  get userRole(): string {
    return this.currentUser?.role || 'User';
  }


  toggleSidebar() {
    this.isSidebarCollapsed = !this.isSidebarCollapsed;
  }

  private get prefix(): string { return this.clientConfig.routePrefix; }

  navigateTo(route: string) {
    this.activeRoute = route;
    this.router.navigate([`/${this.prefix}`, ...route.replace(/^\//, '').split('/')]);
  }

  isActive(route: string): boolean {
    return this.router.url.includes(route);
  }

  logout() {
    this.authService.logout();
    this.router.navigate([`/${this.prefix}/login`]);
  }

  get pageTitle(): string {
    return this.menuItems.find(item => this.isActive(item.route))?.label ?? 'Dashboard';
  }
}