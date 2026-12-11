import { effectiveRoles } from './services/role-grants';
import { BreakpointObserver } from '@angular/cdk/layout';
import { Component, signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { MATERIAL_ANIMATIONS } from '@angular/material/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { By } from '@angular/platform-browser';
import { provideRouter, Router, RouterLink } from '@angular/router';
import { NEVER, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppComponent, isLoginUrl } from './app.component';
import { CurrentDocsPageService } from './docs/current-docs-page.service';
import { SignedInAccountService } from './services/signed-in-account.service';
import { type AuthMode, FrontendConfigService } from './services/frontend-config.service';
import { ApiService } from './core';
import { VersionService } from './services/version.service';
import { JwtService, roles as allRoles, type Role } from './services/jwt.service';
import {
  NAV_SECTION_ROUTES,
  NavSectionsService,
  type NavSection,
} from './services/nav-sections.service';

describe('AppComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent],
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });
});

@Component({ template: '' })
class EmptyPageComponent {}

// The app-shell class gives the shell the window's height, so the toolbar and the side
// navigation stay in place and only the content panel scrolls
describe('AppComponent shell height', () => {
  it('marks the host as the app shell on pages with the toolbar, not on the login page', async () => {
    TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideRouter([
          { path: 'login', component: EmptyPageComponent },
          { path: 'dashboard', component: EmptyPageComponent },
          { path: 'clients/:id', component: EmptyPageComponent },
        ]),
      ],
    });
    const fixture = TestBed.createComponent(AppComponent);
    const host = fixture.nativeElement as HTMLElement;
    const router = TestBed.inject(Router);
    fixture.detectChanges();

    await router.navigateByUrl('/dashboard');
    fixture.detectChanges();
    expect(host.classList).toContain('app-shell');

    await router.navigateByUrl('/login');
    fixture.detectChanges();
    expect(host.classList).not.toContain('app-shell');

    // An item whose ID starts with "login" is not the login page.
    await router.navigateByUrl('/clients/login-service');
    fixture.detectChanges();
    expect(host.classList).toContain('app-shell');
  });
});

describe('AppComponent navigation', () => {
  let fixture: ComponentFixture<AppComponent>;

  function renderNav(
    roles: Role[],
    authMode: AuthMode | null = null,
    frontendConfig: Partial<FrontendConfigService> = {
      authMode,
      getConfig: () => Promise.resolve(null),
    }
  ): HTMLElement {
    TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideRouter([{ path: '**', component: EmptyPageComponent }]),
        { provide: FrontendConfigService, useValue: frontendConfig },
        {
          provide: JwtService,
          useValue: {
            hasRole: (role: Role | Role[]) =>
              (Array.isArray(role) ? role : [role]).some((r) => effectiveRoles(roles).includes(r)),
            hasTenantContext: () => true,
            canUseConfigPortability: JwtService.prototype.canUseConfigPortability,
            getCaller: () => undefined,
          },
        },
      ],
    });
    fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  function menuItems(roles: Role[], authMode: AuthMode | null = null): string[] {
    return Array.from(
      renderNav(roles, authMode).querySelectorAll('mat-sidenav [matListItemTitle]'),
      (item) => item.textContent?.trim() ?? ''
    );
  }

  it.each<[AuthMode | null, string[], string[]]>([
    [null, ['API Clients', 'Users'], []],
    ['keycloak', ['API Clients', 'Users'], []],
    ['builtin', ['API Clients'], ['Users']],
    ['generic', [], ['API Clients', 'Users']],
  ])('with auth mode %s lists %j and hides %j', (authMode, listed, hidden) => {
    const items = menuItems(['clients:manage', 'users:manage'], authMode);

    for (const item of listed) expect(items).toContain(item);
    for (const item of hidden) expect(items).not.toContain(item);
  });

  it.each<[Role[], AuthMode | null, boolean]>([
    [['users:manage'], 'generic', false],
    [['users:manage'], 'builtin', false],
    [['users:manage'], 'keycloak', true],
    [['clients:manage'], 'generic', false],
    [['clients:manage'], 'builtin', true],
    [['audit:read'], 'generic', true],
  ])('with %j and auth mode %s shows the Administration section: %s', (roles, mode, shown) => {
    const nav = renderNav(roles, mode).querySelector('mat-sidenav')!;

    expect(nav.textContent?.includes('Administration')).toBe(shown);
  });

  // Matches the route guard in app.routes.ts and the backend audit log controller.
  it.each<[Role[], boolean]>([
    [['audit:read'], true],
    [['tenant:admin'], true],
    [['clients:manage', 'users:manage'], false],
  ])('lists Activity Logs for %j: %s', (roles, shown) => {
    expect(menuItems(roles).includes('Activity Logs')).toBe(shown);
  });

  // Matches the route guard in app.routes.ts and the backend secrets controller.
  it.each<[Role[], boolean]>([
    [['secrets:manage'], true],
    [['tenant:admin'], true],
    [['issuance:manage', 'presentation:manage', 'keys:export'], false],
  ])('lists Secrets under Administration for %j: %s', (roles, shown) => {
    const nav = renderNav(roles).querySelector('mat-sidenav')!;
    const titles = Array.from(
      nav.querySelectorAll('[matListItemTitle]'),
      (item) => item.textContent?.trim() ?? ''
    );

    expect(titles.includes('Secrets')).toBe(shown);
    expect(nav.textContent?.includes('Administration')).toBe(shown);
  });

  it('loads the auth mode once signed in and then hides the entries the instance lacks', async () => {
    let loadedMode: AuthMode | null = null;
    const getConfig = vi.fn(() => {
      loadedMode = 'builtin';
      return Promise.resolve(null);
    });
    const frontendConfig = {
      get authMode() {
        return loadedMode;
      },
      getConfig,
    } as unknown as FrontendConfigService;
    const element = renderNav(['clients:manage', 'users:manage'], null, frontendConfig);
    const titles = () =>
      Array.from(
        element.querySelectorAll('mat-sidenav [matListItemTitle]'),
        (item) => item.textContent?.trim() ?? ''
      );
    expect(titles()).toContain('Users');

    // Signed in, the next page loads the frontend config.
    vi.spyOn(TestBed.inject(ApiService), 'getAuthenticationStatus').mockReturnValue(true);
    vi.spyOn(TestBed.inject(VersionService), 'check').mockResolvedValue(undefined);
    await TestBed.inject(Router).navigateByUrl('/dashboard');

    expect(getConfig).toHaveBeenCalled();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(titles()).toContain('API Clients');
      expect(titles()).not.toContain('Users');
    });
  });

  // RouterLink only listens for click; on an anchor the browser turns Enter into one.
  it('renders every entry as a link, so Enter opens it', () => {
    const element = renderNav(allRoles);
    const entries = Array.from(element.querySelectorAll('mat-sidenav .mat-mdc-list-item'));
    expect(entries.length).toBeGreaterThan(0);
    expect(entries).toHaveLength(element.querySelectorAll('mat-sidenav [matListItemTitle]').length);
    for (const entry of entries) {
      expect(entry.tagName).toBe('A');
      expect(entry.getAttribute('href')).toMatch(/^\//);
    }
  });

  it('marks only the entry of the open page as the current page', async () => {
    const element = renderNav(allRoles);
    const router = TestBed.inject(Router);
    const entries = Array.from(element.querySelectorAll('mat-sidenav a.mat-mdc-list-item'));
    expect(entries.length).toBeGreaterThan(0);

    for (const entry of entries) {
      const href = entry.getAttribute('href')!;
      await router.navigateByUrl(href);

      // RouterLinkActive sets aria-current in a microtask after the navigation.
      await vi.waitFor(() => {
        const current = element.querySelectorAll('mat-sidenav [aria-current="page"]');
        expect(current, href).toHaveLength(1);
        expect(current[0], href).toBe(entry);
      });
    }
  });

  it.each<[string, Role[]]>([
    ['issuance', ['issuance:manage', 'issuance:offer']],
    ['verification', ['presentation:manage', 'presentation:request']],
    ['issuance and verification', ['issuance:manage', 'presentation:manage']],
  ])('lists Webhook Endpoints once for %s admins', (_, roles) => {
    expect(menuItems(roles).filter((item) => item === 'Webhook Endpoints')).toHaveLength(1);
  });

  // Matches the route guard in app.routes.ts and the backend trust list controller.
  it.each<[string, Role[]]>([
    ['issuance', ['issuance:manage', 'issuance:offer']],
    ['verification', ['presentation:manage', 'presentation:request']],
    ['issuance and verification', ['issuance:manage', 'presentation:manage']],
  ])('lists Trust Lists once for %s admins', (_, roles) => {
    expect(menuItems(roles).filter((item) => item === 'Trust Lists')).toHaveLength(1);
  });

  it('shows Config Portability only with tenant:admin or tenants:manage', () => {
    expect(menuItems(['tenant:admin'])).toContain('Config Portability');
    TestBed.resetTestingModule();
    expect(menuItems(['issuance:manage', 'presentation:manage'])).not.toContain(
      'Config Portability'
    );
  });

  // Matches the route guard in session-management.routes.ts and the backend session controllers.
  it.each<[Role[], string[]]>([
    // The manage roles include issuance:offer and presentation:request, which read sessions.
    [['issuance:manage'], ['All Sessions', 'Session Settings']],
    [['presentation:manage'], ['All Sessions', 'Session Settings']],
    // issuance:offer includes issuance:read, which reads the session settings.
    [['issuance:offer'], ['All Sessions', 'Session Settings']],
    [['issuance:read'], ['Session Settings']],
    [['sessions:read'], ['All Sessions']],
    [
      ['presentation:request', 'presentation:manage'],
      ['All Sessions', 'Session Settings'],
    ],
  ])('lists the session entries for %j', (roles, entries) => {
    expect(
      menuItems(roles).filter((item) => ['All Sessions', 'Session Settings'].includes(item))
    ).toEqual(entries);
  });

  // New Issuance needs issuance:offer, which includes issuance:read for the form's data and
  // which issuance:manage includes.
  it.each<[Role[], boolean]>([
    [['issuance:offer', 'issuance:manage'], true],
    [['issuance:offer'], true],
    [['issuance:manage'], true],
    [['presentation:request', 'credentials:status'], false],
  ])('lists New Issuance for %j: %s', (roles, shown) => {
    expect(menuItems(roles).includes('New Issuance')).toBe(shown);
  });

  // The configuration pages open with issuance:read, which issuance:offer includes.
  it('lists the issuance configuration pages for issuance:offer and issuance:read', () => {
    const items = menuItems(['issuance:offer']);
    expect(items).toContain('New Issuance');
    for (const entry of ['Credential Configs', 'Issuer Settings', 'Status Lists']) {
      expect(items).toContain(entry);
    }
    TestBed.resetTestingModule();
    const readOnly = menuItems(['issuance:read']);
    expect(readOnly).not.toContain('New Issuance');
    expect(readOnly).toContain('Credential Configs');
  });

  // Presentation configs and OIDC clients open with presentation:read.
  it('lists the verification configuration pages for presentation:read', () => {
    const items = menuItems(['presentation:read']);
    expect(items).toContain('Verification Configs');
    expect(items).not.toContain('New Verification');
  });

  it('leaves out the Credential Issuance section without an issuance role', () => {
    const element = renderNav(['presentation:request']);
    expect(element.querySelector('button[aria-controls="nav-section-issuance"]')).toBeNull();
  });

  it.each<[Role[], boolean]>([
    [['presentation:manage'], true],
    [['clients:manage'], false],
  ])('shows the Sessions header for %j: %s', (roles, shown) => {
    const header = renderNav(roles).querySelector('button[aria-controls="nav-section-sessions"]');
    expect(header !== null).toBe(shown);
  });

  // Either read role opens them, so issuance:offer and presentation:request see them too.
  it.each(['Webhook Endpoints', 'Trust Lists'])(
    'hides %s from clients that cannot read issuance or verification configuration',
    (entry) => {
      expect(menuItems(['sessions:read', 'keys:export', 'audit:read'])).not.toContain(entry);
      TestBed.resetTestingModule();
      expect(menuItems(['issuance:read'])).toContain(entry);
    }
  );
});

describe('AppComponent session expiry', () => {
  it('warns on any page before a token without refresh expires', async () => {
    const open = vi.fn<(message: string, action: string) => object>(() => ({
      onAction: () => NEVER,
      afterDismissed: () => NEVER,
    }));
    TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideRouter([]),
        { provide: MatSnackBar, useValue: { open } },
        {
          provide: ApiService,
          useValue: {
            accessToken: 'token',
            getAuthenticationStatus: () => true,
            getTokenTimeRemaining: () => 4 * 60_000,
            canRefreshToken: () => false,
            getBaseUrl: () => undefined,
            getClientId: () => undefined,
            tokenRenewed$: NEVER,
            sessionEnded$: NEVER,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();

    await vi.waitFor(() => expect(open).toHaveBeenCalled());
    expect(open.mock.calls[0][0]).toBe('Your session expires in 4 minutes. Save your work.');
    fixture.destroy();
  });
});

describe('AppComponent help menu', () => {
  function helpLinks(
    baseUrl: string | undefined,
    docsPage?: string
  ): { text: string; href: string | null }[] {
    TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideRouter([]),
        { provide: CurrentDocsPageService, useValue: { page: signal(docsPage) } },
        {
          provide: ApiService,
          useValue: {
            accessToken: '',
            getAuthenticationStatus: () => false,
            getTokenTimeRemaining: () => 0,
            canRefreshToken: () => false,
            getBaseUrl: () => baseUrl,
            getClientId: () => undefined,
            tokenRenewed$: NEVER,
            sessionEnded$: NEVER,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(AppComponent);
    fixture.componentInstance.shouldShowToolbar = true;
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    (element.querySelector('button[aria-label="Help and resources"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const links = Array.from(document.querySelectorAll('.mat-mdc-menu-panel a'), (link) => ({
      text: link.querySelector('span')?.textContent?.trim() ?? '',
      href: link.getAttribute('href'),
    }));
    fixture.destroy();
    return links;
  }

  it("links the instance's management API reference", () => {
    expect(helpLinks('https://eudiplo.example')).toContainEqual({
      text: 'API reference of this instance',
      href: 'https://eudiplo.example/api/docs',
    });
  });

  it('opens the documentation of the open page first', () => {
    expect(helpLinks('https://eudiplo.example', 'issuance/issuance-policies')[0]).toEqual({
      text: 'Help for this page (opens in a new tab)',
      href: 'https://docs.eudiplo.dev/issuance/issuance-policies',
    });
  });

  it('leaves the API reference out while no instance is configured', () => {
    // No page is named here, so Help for this page is left out too.
    expect(helpLinks(undefined).map((link) => link.text)).toEqual([
      'Documentation (opens in a new tab)',
      'GitHub',
      'Discord community',
    ]);
  });
});

describe('AppComponent account menu', () => {
  function openAccountMenu(
    clientId: string | undefined,
    account?: Partial<SignedInAccountService>
  ) {
    TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideRouter([]),
        ...(account ? [{ provide: SignedInAccountService, useValue: account }] : []),
        {
          provide: ApiService,
          useValue: {
            accessToken: '',
            getAuthenticationStatus: () => false,
            getTokenTimeRemaining: () => 0,
            canRefreshToken: () => false,
            getBaseUrl: () => 'https://eudiplo.example',
            getClientId: () => clientId,
            tokenRenewed$: NEVER,
            sessionEnded$: NEVER,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(AppComponent);
    fixture.componentInstance.shouldShowToolbar = true;
    fixture.detectChanges();
    const trigger = (fixture.nativeElement as HTMLElement).querySelector(
      'button[aria-label="Account menu"]'
    ) as HTMLButtonElement;
    trigger.click();
    fixture.detectChanges();
    return { fixture, trigger, panel: document.querySelector('.mat-mdc-menu-panel')! };
  }

  it('shows the initial of the client and names client and instance in the menu', () => {
    const { fixture, trigger, panel } = openAccountMenu('local-admin');

    expect(trigger.textContent?.trim()).toBe('L');
    expect(panel.querySelector('.account-summary-client')?.textContent?.trim()).toBe(
      'Client ID: local-admin'
    );
    expect(panel.querySelector('.account-summary-instance')?.textContent?.trim()).toBe(
      'Instance: https://eudiplo.example'
    );
    // Logout, the only entry, refers to the summary, which screen readers skip in a menu
    const items = panel.querySelectorAll('[role="menuitem"]');
    expect(items).toHaveLength(1);
    expect(items[0].textContent?.trim()).toContain('Logout');
    expect(items[0].getAttribute('aria-describedby')).toBe('account-summary');
    fixture.destroy();
  });

  it('shows a placeholder initial while the client is unknown', () => {
    const { fixture, trigger } = openAccountMenu(undefined);
    expect(trigger.textContent?.trim()).toBe('?');
    fixture.destroy();
  });

  it('names the tenant the signed-in client acts in', () => {
    const { fixture, panel } = openAccountMenu('local-admin', {
      isSso: false,
      name: 'local-admin',
      tenant: 'acme',
    });

    expect(panel.querySelector('.account-summary-tenant')?.textContent?.trim()).toBe(
      'Tenant: acme'
    );
    fixture.destroy();
  });

  it('names a user signed in with SSO, who has no client ID', () => {
    const { fixture, trigger, panel } = openAccountMenu(undefined, {
      isSso: true,
      name: 'alice',
      tenant: 'acme',
    });

    expect(trigger.textContent?.trim()).toBe('A');
    expect(panel.querySelector('.account-summary-client')?.textContent?.trim()).toBe('User: alice');
    expect(panel.querySelector('.account-summary-tenant')?.textContent?.trim()).toBe(
      'Tenant: acme'
    );
    fixture.destroy();
  });
});

describe('AppComponent navigation toggle', () => {
  function render(handset: boolean) {
    TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideRouter([]),
        // jsdom fires no transitionend, so the drawer settles only without animations.
        { provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } },
        {
          provide: BreakpointObserver,
          useValue: { observe: () => of({ matches: handset, breakpoints: {} }) },
        },
      ],
    });
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const toggle = element.querySelector(
      'button[aria-label="Toggle navigation"]'
    ) as HTMLButtonElement;
    return { fixture, element, toggle };
  }

  it('names the menu button after the navigation it controls', () => {
    const { element, toggle } = render(false);

    expect(toggle.querySelector('mat-icon')?.textContent?.trim()).toBe('menu');
    expect(element.querySelector(`#${toggle.getAttribute('aria-controls')}`)?.tagName).toBe(
      'MAT-SIDENAV'
    );
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('reports whether the navigation is open on a phone', () => {
    const { fixture, toggle } = render(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('reports the navigation closed when the user taps the backdrop', async () => {
    const { fixture, element, toggle } = render(true);
    toggle.click();
    fixture.detectChanges();
    const backdrop = element.querySelector('.mat-drawer-backdrop') as HTMLElement;
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(backdrop.classList).toContain('mat-drawer-shown');
    });

    backdrop.click();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
    });

    toggle.click();
    fixture.detectChanges();
    expect(backdrop.classList).toContain('mat-drawer-shown');
  });

  it('collapses and reopens the side-mode navigation', () => {
    const { fixture, element, toggle } = render(false);
    const sidenav = element.querySelector('mat-sidenav') as HTMLElement;

    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(sidenav.classList).not.toContain('mat-drawer-opened');

    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(sidenav.classList).toContain('mat-drawer-opened');
  });

  it('keeps the side-mode navigation open on Escape', async () => {
    const { fixture, element, toggle } = render(false);
    const sidenav = element.querySelector('mat-sidenav') as HTMLElement;

    sidenav.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27 }));
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(sidenav.classList).toContain('mat-drawer-opened');
  });
});

describe('AppComponent skip link', () => {
  function render() {
    TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [provideRouter([{ path: 'login', component: EmptyPageComponent }])],
    });
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    return { fixture, element: fixture.nativeElement as HTMLElement };
  }

  it('is the first focusable element and moves focus to the main content', () => {
    const { element } = render();
    const link = element.querySelector('a, button, [tabindex="0"]') as HTMLAnchorElement;
    expect(link.textContent?.trim()).toBe('Skip to main content');

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(element.querySelector('#main-content'));
  });

  it('is left out on the login page', async () => {
    const { fixture, element } = render();
    await TestBed.inject(Router).navigateByUrl('/login');
    fixture.detectChanges();

    expect(element.querySelector('.skip-link')).toBeNull();
  });
});

describe('AppComponent collapsible navigation', () => {
  function render(
    hasRole: (role: Role | Role[]) => boolean = (role) =>
      [role].flat().some((r) => effectiveRoles(['issuance:manage']).includes(r))
  ) {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideRouter([
          { path: 'credential-config', component: EmptyPageComponent },
          { path: 'old-credential-config', redirectTo: 'credential-config' },
          { path: 'dashboard', component: EmptyPageComponent },
        ]),
        {
          provide: JwtService,
          useValue: {
            hasRole,
            hasTenantContext: () => true,
            canUseConfigPortability: JwtService.prototype.canUseConfigPortability,
            getCaller: () => undefined,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const header = () =>
      element.querySelector('button[aria-controls="nav-section-issuance"]') as HTMLButtonElement;
    const group = () => element.querySelector('#nav-section-issuance') as HTMLElement;
    return { fixture, element, header, group };
  }

  it('collapses and expands a section from its header', () => {
    const { fixture, header, group } = render();
    expect(header().getAttribute('aria-expanded')).toBe('true');
    expect(group().hidden).toBe(false);

    header().click();
    fixture.detectChanges();

    expect(header().getAttribute('aria-expanded')).toBe('false');
    expect(group().hidden).toBe(true);
    expect(group().textContent).toContain('Credential Configs');

    header().click();
    fixture.detectChanges();

    expect(header().getAttribute('aria-expanded')).toBe('true');
    expect(group().hidden).toBe(false);
  });

  it('opens a collapsed section when the user navigates to one of its pages', async () => {
    const { fixture, group } = render();
    TestBed.inject(NavSectionsService).toggle('issuance');
    fixture.detectChanges();
    expect(group().hidden).toBe(true);

    await TestBed.inject(Router).navigateByUrl('/credential-config');
    fixture.detectChanges();

    expect(group().hidden).toBe(false);
  });

  it('opens the section of the page a redirect leads to', async () => {
    const { fixture, group } = render();
    TestBed.inject(NavSectionsService).toggle('issuance');

    await TestBed.inject(Router).navigateByUrl('/old-credential-config');
    fixture.detectChanges();

    expect(group().hidden).toBe(false);
  });

  it('keeps a collapse while the user filters the page of the same section', async () => {
    const { fixture, header, group } = render();
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/credential-config');
    header().click();

    await router.navigateByUrl('/credential-config?q=pid');
    fixture.detectChanges();

    expect(group().hidden).toBe(true);
  });

  it('opens each section for every page it links to', () => {
    const { fixture, element } = render(() => true);
    const router = TestBed.inject(Router);
    const sections = TestBed.inject(NavSectionsService);

    for (const section of Object.keys(NAV_SECTION_ROUTES) as NavSection[]) {
      const group = fixture.debugElement.query(By.css(`#nav-section-${section}`));
      expect(group, section).not.toBeNull();
      expect(
        element.querySelector(`button[aria-controls="nav-section-${section}"]`)
      ).not.toBeNull();
      const links = group
        .queryAll(By.directive(RouterLink))
        .map((link) => router.serializeUrl(link.injector.get(RouterLink).urlTree!));
      expect(links.length, section).toBeGreaterThan(0);
      for (const link of links) expect(sections.sectionOf(link), link).toBe(section);
    }
  });
});

describe('isLoginUrl', () => {
  it.each(['/login', '/login?returnUrl=%2Fdashboard', '/login#top', '/login/'])(
    'takes %s for the login page',
    (url) => expect(isLoginUrl(url)).toBe(true)
  );

  // The shell must stay on the page of an item whose ID starts with "login".
  it.each([
    '/clients/login-service',
    '/login-help',
    '/login/unknown',
    '/webhook-endpoints/x?from=/login',
    '/',
  ])('keeps the toolbar and navigation on %s', (url) => expect(isLoginUrl(url)).toBe(false));
});
