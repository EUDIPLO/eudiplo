import { BreakpointObserver, Breakpoints } from '@angular/cdk/layout';
import {
  Component,
  ElementRef,
  type OnDestroy,
  type OnInit,
  ChangeDetectionStrategy,
  inject,
  ViewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDividerModule } from '@angular/material/divider';
import { MatIconModule } from '@angular/material/icon';
import { MatListModule } from '@angular/material/list';
import { MatMenuModule } from '@angular/material/menu';
import { MatSidenavModule } from '@angular/material/sidenav';
import { MatSnackBarModule } from '@angular/material/snack-bar';
import { MatToolbarModule } from '@angular/material/toolbar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { NavigationEnd, Router, RouterModule, RouterOutlet } from '@angular/router';
import { Subscription } from 'rxjs';
import { filter } from 'rxjs/operators';
import { JwtService, Role } from './services/jwt.service';
import { SignedInAccountService } from './services/signed-in-account.service';
import { ThemeService } from './services/theme.service';
import { VersionService } from './services/version.service';
import { FrontendConfigService } from './services/frontend-config.service';
import { RoleChangeService } from './services/role-change.service';
import { TokenExpiryService } from './services/token-expiry.service';
import { NavSectionsService } from './services/nav-sections.service';
import { UnsavedChangesService } from './services/unsaved-changes.service';
import { NavSectionComponent } from './common/nav-section/nav-section.component';
import { DiploLogoComponent } from './common/diplo-logo.component';
import { ApiService } from './core';
import { KEY_CHAIN_ROLES } from './key-management/key-chain.service';
import { urlPath } from './common/url-path.util';
import { CurrentDocsPageService } from './docs/current-docs-page.service';
import { DOCS_BASE_URL, docsUrl } from './docs/docs-pages';

/**
 * Whether the URL is the login page, which has no toolbar or navigation. Compares the
 * whole path, so the page of an item whose ID starts with "login" keeps them, and so
 * does the not-found page for an address below /login.
 */
export function isLoginUrl(url: string): boolean {
  const path = urlPath(url);
  return path === '/login' || path === '/login/';
}

@Component({
  selector: 'app-root',
  imports: [
    RouterOutlet,
    MatCardModule,
    MatButtonModule,
    MatToolbarModule,
    MatIconModule,
    MatSnackBarModule,
    MatTooltipModule,
    MatMenuModule,
    MatSidenavModule,
    MatListModule,
    MatDividerModule,
    RouterModule,
    NavSectionComponent,
    DiploLogoComponent,
  ],
  templateUrl: './app.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './app.component.scss',
  host: { '[class.app-shell]': 'shouldShowToolbar' },
})
export class AppComponent implements OnInit, OnDestroy {
  logout() {
    // Single sign-on leaves the client at once, so the question comes before the logout.
    if (!this.unsavedChanges.confirmLeave()) return;
    this.apiService.logout();
    this.router.navigate(['/login']);
  }
  shouldShowToolbar = true;
  /** The documentation page of the open page, for Help for this page in the help menu. */
  protected readonly currentDocsPage = inject(CurrentDocsPageService);
  protected readonly docsUrl = docsUrl;
  protected readonly docsHome = DOCS_BASE_URL;
  sidenavOpened = false;
  sidenavMode: 'over' | 'side' = 'side';
  @ViewChild('mainContent', { read: ElementRef }) private mainContent?: ElementRef<HTMLElement>;
  private routerSubscription?: Subscription;
  private breakpointSubscription?: Subscription;

  private readonly frontendConfig = inject(FrontendConfigService);
  readonly unsavedChanges = inject(UnsavedChangesService);

  constructor(
    private router: Router,
    public apiService: ApiService,
    private breakpointObserver: BreakpointObserver,
    public jwtService: JwtService,
    public themeService: ThemeService,
    public versionService: VersionService,
    private readonly tokenExpiry: TokenExpiryService,
    private readonly roleChange: RoleChangeService,
    private navSections: NavSectionsService
  ) {}

  ngOnInit(): void {
    // Listen to route changes to determine when to show toolbar
    this.routerSubscription = this.router.events
      .pipe(filter((event) => event instanceof NavigationEnd))
      .subscribe((event: NavigationEnd) => {
        this.shouldShowToolbar = !isLoginUrl(event.url);
        this.navSections.navigatedTo(event.urlAfterRedirects);
        this.checkBackendVersion();
      });

    // Initial check for current route
    this.shouldShowToolbar = !isLoginUrl(this.router.url);

    // Warn about an expiring session on every page
    this.tokenExpiry.start();
    this.roleChange.start();

    // Set up responsive behavior for sidenav
    this.breakpointSubscription = this.breakpointObserver
      .observe([Breakpoints.Handset])
      .subscribe((result) => {
        if (result.matches) {
          // Mobile: use overlay mode and close by default
          this.sidenavMode = 'over';
          this.sidenavOpened = false;
        } else {
          // Desktop: use side mode and open by default
          this.sidenavMode = 'side';
          this.sidenavOpened = true;
        }
      });
  }

  ngOnDestroy(): void {
    this.tokenExpiry.stop();
    this.roleChange.stop();
    if (this.routerSubscription) {
      this.routerSubscription.unsubscribe();
    }
    if (this.breakpointSubscription) {
      this.breakpointSubscription.unsubscribe();
    }
  }

  /**
   * Compare client and backend builds once logged in, so a mismatch is visible on every page.
   */
  private checkBackendVersion(): void {
    if (this.shouldShowToolbar && this.apiService.getAuthenticationStatus()) {
      void this.versionService.check(this.apiService.getBaseUrl());
      // Tells which accounts this instance manages.
      void this.frontendConfig.getConfig();
    }
  }

  /** Who is signed in and for which tenant, for the account menu. */
  readonly account = inject(SignedInAccountService);

  /** First letter of the signed-in client or user, shown in the account button. */
  get accountInitial(): string {
    return (this.account.name ?? '').charAt(0).toUpperCase() || '?';
  }

  /** Whether the Administration section has an entry for the caller on this instance. */
  get hasAdministration(): boolean {
    return (
      this.hasRole(['tenants:manage', 'secrets:manage', 'audit:read']) ||
      (this.hasRole('clients:manage') && this.managesClients) ||
      (this.hasRole('users:manage') && this.managesUsers)
    );
  }

  /** People are managed here only with Keycloak; until the mode is known the entry stays. */
  get managesUsers(): boolean {
    const mode = this.frontendConfig.authMode;
    return mode === null || mode === 'keycloak';
  }

  /** With another identity provider, that provider manages the API clients. */
  get managesClients(): boolean {
    return this.frontendConfig.authMode !== 'generic';
  }

  /**
   * Move focus to the main content. The link's own fragment would resolve against
   * `<base href="/">` and leave the current page, so it is not followed.
   */
  skipToMainContent(event: Event): void {
    event.preventDefault();
    this.mainContent?.nativeElement.focus();
  }

  toggleSidenav(): void {
    this.sidenavOpened = !this.sidenavOpened;
  }

  /**
   * Close sidenav when navigating on mobile devices
   */
  closeSidenavOnMobile(): void {
    if (this.sidenavMode === 'over') {
      this.sidenavOpened = false;
    }
  }

  get canAutoRefresh(): boolean {
    return this.apiService.canRefreshToken();
  }

  navigateToClientManagement(): void {
    this.router.navigate(['/clients']);
  }

  readonly keyChainRoles = KEY_CHAIN_ROLES;

  /**
   * Check if user has permission to manage Keycloak clients
   */
  hasRole(role: Role | Role[]): boolean {
    if (Array.isArray(role)) {
      return role.some((r) => this.jwtService.hasRole(r));
    } else {
      return this.jwtService.hasRole(role);
    }
  }
}
