import { effectiveRoles } from '../services/role-grants';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { client } from '@eudiplo/sdk-core';
import { Subject } from 'rxjs';
import { vi } from 'vitest';

import { ApiService } from '../core';
import { GrafanaLinkService } from '../services/grafana-link.service';
import { JwtService } from '../services/jwt.service';
import { DashboardComponent } from './dashboard.component';
import { DashboardService } from './dashboard.service';
import {
  DEFAULT_DASHBOARD_SECTIONS,
  DashboardPreferencesService,
} from './dashboard-preferences.service';

/** The tenant's public issuer metadata, which says whether the tenant has issuer settings. */
const issuerMetadata = '/.well-known/openid-credential-issuer/issuers/acme';

const statusCounts = (counts: Record<string, number> = {}) => ({
  active: 0,
  fetched: 0,
  completed: 0,
  expired: 0,
  failed: 0,
  cancelled: 0,
  ...counts,
});

describe('DashboardComponent', () => {
  let roles: string[];
  /** Emits like JwtService when a caller with other roles was loaded. */
  let callerChanged: Subject<void>;
  /** Whether JwtService has the caller's roles. */
  let callerLoaded: boolean;
  let loadCaller: ReturnType<typeof vi.fn>;
  let responses: Record<string, unknown>;
  /** HTTP status per path whose answer is not 200; a path without answer fails with 500. */
  let statuses: Record<string, number>;
  let requests: string[];
  let fixture: ComponentFixture<DashboardComponent>;
  let grafanaEnabled: boolean;
  let preferences: {
    load: () => object;
    save: ReturnType<typeof vi.fn>;
    reset: ReturnType<typeof vi.fn>;
  };

  /** Waits until the dashboard data has loaded, then renders it. */
  async function settle(): Promise<void> {
    const service = TestBed.inject(DashboardService);
    await vi.waitFor(() => {
      if (service.isLoading) throw new Error('still loading');
    });
    fixture.detectChanges();
  }

  async function render(): Promise<HTMLElement> {
    fixture = TestBed.createComponent(DashboardComponent);
    fixture.detectChanges();
    await settle();
    return fixture.nativeElement as HTMLElement;
  }

  const text = (element: Element | null) => element?.textContent?.replace(/\s+/g, ' ').trim();

  beforeEach(() => {
    // Day boundaries and links must not move while a test runs.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 11, 15, 30));
    roles = [];
    callerChanged = new Subject();
    callerLoaded = true;
    loadCaller = vi.fn(async () => undefined);
    grafanaEnabled = false;
    preferences = {
      load: () => ({ ...DEFAULT_DASHBOARD_SECTIONS }),
      save: vi.fn(),
      reset: vi.fn(),
    };
    responses = {
      '/api/key-chain/providers/health': [],
      // The tenant has issuer settings, so the dashboard reads them.
      [issuerMetadata]: { credential_issuer: 'http://localhost:3000/issuers/acme' },
    };
    statuses = {};
    requests = [];
    client.setConfig({
      baseUrl: 'http://localhost:3000',
      fetch: vi.fn<typeof fetch>(async (input) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        requests.push(url.pathname);
        // Stats of one bucket or of the whole window may get their own answer.
        const range = url.searchParams.has('createdTo')
          ? '?bucket'
          : url.searchParams.has('createdFrom')
            ? '?window'
            : '';
        let body =
          url.pathname + range in responses
            ? responses[url.pathname + range]
            : responses[url.pathname];
        // Stats always report the retention; tests that do not care keep two weeks.
        if (url.pathname === '/api/session/stats' && body && !('retention' in (body as object))) {
          body = {
            ...(body as object),
            retention: { ttlSeconds: 14 * 86_400, cleanupMode: 'full' },
          };
        }
        return new Response(JSON.stringify(body ?? { statusCode: 500 }), {
          status: statuses[url.pathname] ?? (body === undefined ? 500 : 200),
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    });
    TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [
        provideRouter([]),
        { provide: ApiService, useValue: { getBaseUrl: () => 'http://localhost:3000' } },
        {
          provide: JwtService,
          useValue: {
            hasRole: (role: string | string[]) =>
              [role].flat().some((r) => effectiveRoles(roles).includes(r)),
            callerChanged$: callerChanged,
            getCaller: () =>
              callerLoaded ? { subject: 'shop', tenantId: 'acme', roles } : undefined,
            getTenantId: () => 'acme',
            loadCaller,
          },
        },
        {
          provide: GrafanaLinkService,
          useValue: { getConfig: () => Promise.resolve(), isEnabled: () => grafanaEnabled },
        },
        {
          provide: DashboardPreferencesService,
          useValue: preferences,
        },
      ],
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined) });
    vi.useRealTimers();
  });

  it('shows failed session counts as unavailable and retries on request', async () => {
    // sessions:read reads no key chains, which would add health signals.
    roles = ['sessions:read'];
    responses['/api/session'] = { items: [], total: 0, page: 1, pageSize: 5, totalPages: 0 };

    const page = await render();

    const card = Array.from(page.querySelectorAll('.stat-card-link')).find(
      (link) => text(link.querySelector('.stat-label')) === 'Pending sessions'
    );
    expect(text(card?.querySelector('.stat-value') ?? null)).toBe('–');
    expect(text(card?.querySelector('.stat-note') ?? null)).toBe('Could not be loaded');
    expect(text(page.querySelector('.warnings-card'))).toContain('Could not load session counts.');
    expect(page.querySelector('.health-card')).toBeNull();

    responses['/api/session/stats'] = {
      issuance: {
        total: 3,
        byStatus: statusCounts({ active: 3 }),
        failureCodes: [],
        lastCompletedAt: null,
      },
    };
    const retry = Array.from(page.querySelectorAll('.warnings-card button')).find(
      (button) => text(button) === 'refresh Retry'
    ) as HTMLButtonElement;
    retry.click();
    await settle();

    expect(text(card?.querySelector('.stat-value') ?? null)).toBe('3');
    expect(page.querySelector('.warnings-card')).toBeNull();
  });

  it('links recent sessions to their page and says what they are', async () => {
    roles = ['presentation:request'];
    responses['/api/verifier/config'] = [{ id: 'age-check' }];
    responses['/api/session/stats'] = {
      presentation: {
        total: 1,
        byStatus: statusCounts({ failed: 1 }),
        failureCodes: [],
        lastCompletedAt: null,
      },
    };
    responses['/api/session'] = {
      items: [
        {
          id: '9c100000-0000-4000-8000-000000000004',
          status: 'failed',
          updatedAt: '2026-10-10T09:00:00.000Z',
          requestId: 'age-check',
          reference: 'case-42',
          failureCode: 'trust_chain_not_trusted',
        },
      ],
      total: 1,
      page: 1,
      pageSize: 5,
      totalPages: 1,
    };

    const page = await render();

    const row = page.querySelector('.activity-row') as HTMLAnchorElement;
    expect(row.getAttribute('href')).toBe(
      '/session-management/9c100000-0000-4000-8000-000000000004'
    );
    expect(text(row.querySelector('strong'))).toBe('Verification failed');
    expect(text(row.querySelector('small'))).toBe(
      'age-check · case-42 · trust_chain_not_trusted · 9c100000'
    );
  });

  it('links a warning to the page that fixes it', async () => {
    roles = ['presentation:manage'];
    responses['/api/key-chain'] = [
      {
        id: 'access',
        usageType: 'access',
        activeCertificate: { pem: 'pem', notAfter: '2999-01-01T00:00:00.000Z' },
      },
    ];
    responses['/api/verifier/config'] = [{ id: 'pid' }];
    responses['/api/trust-list'] = [];

    const page = await render();

    const action = page.querySelector('.warnings-card a') as HTMLAnchorElement;
    expect(text(action)).toBe('Add Trust List');
    expect(action.getAttribute('href')).toBe('/trust-list/create');
  });

  it('hides the health card when no signal applies to the role', async () => {
    roles = ['clients:manage'];

    const page = await render();

    expect(page.querySelector('.health-card')).toBeNull();
    expect(page.querySelector('.warnings-card')).toBeNull();
    expect(requests).toEqual([]);
  });

  it('names the configuration in the accessible name of each registration certificate link', async () => {
    roles = ['presentation:manage'];
    responses['/api/key-chain'] = [];
    responses['/api/trust-list'] = [{ id: 'list' }];
    const part = (value: unknown) =>
      btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    const expired = `${part({ alg: 'ES256' })}.${part({ exp: 1 })}.c2ln`;
    responses['/api/verifier/config'] = [
      { id: 'age-1', description: 'Age check', registration_cert: { jwt: expired } },
      { id: 'age-2', description: 'Age check', registration_cert: { jwt: expired } },
    ];

    const page = await render();

    const links = [...page.querySelectorAll<HTMLAnchorElement>('.warnings-card a')].filter((link) =>
      link.textContent?.includes('Open Security Tab')
    );
    expect(links.map((link) => link.getAttribute('aria-label'))).toEqual([
      'Open the Security tab of verification config "Age check" (age-1)',
      'Open the Security tab of verification config "Age check" (age-2)',
    ]);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/presentation-config/age-1#security',
      '/presentation-config/age-2#security',
    ]);
  });

  it('says which health signals could not be loaded instead of guessing', async () => {
    roles = ['presentation:manage'];
    responses['/api/key-chain'] = [];
    responses['/api/verifier/config'] = [{ id: 'pid' }];
    delete responses['/api/key-chain/providers/health'];

    const page = await render();

    const health = text(page.querySelector('.health-card'));
    expect(health).not.toContain('Registrar');
    expect(health).toContain('KMS: Could not be loaded');
    expect(health).toContain('Access Certificate: Missing');
    expect(text(page.querySelector('.warnings-card'))).toContain('Could not load trust lists.');
    // A missing certificate is marked as a problem; a signal that did not load is not marked
    const signals = Array.from(page.querySelectorAll('.health-card .signal'));
    const signal = (label: string) =>
      signals.find((row) => text(row.querySelector('.signal-label'))?.startsWith(label));
    expect(signal('Access Certificate')?.classList).toContain('tone-danger');
    expect(signal('KMS')?.classList).toContain('tone-neutral');
  });

  it('counts unreachable KMS providers in the health card', async () => {
    roles = ['presentation:manage'];
    responses['/api/key-chain'] = [];
    responses['/api/verifier/config'] = [{ id: 'pid' }];
    responses['/api/trust-list'] = [{ id: 'list' }];
    responses['/api/key-chain/providers/health'] = [
      { providerId: 'db', type: 'db', ok: true },
      { providerId: 'vault', type: 'vault', ok: false },
    ];

    const page = await render();

    expect(text(page.querySelector('.health-card'))).toContain('KMS: 1 of 2 unreachable');
  });

  it('shows configuration counts to callers who cannot read sessions', async () => {
    roles = ['keys:manage'];
    responses['/api/key-chain'] = [];

    const page = await render();

    expect(
      Array.from(page.querySelectorAll('.stat-card-link'), (link) => [
        text(link.querySelector('.stat-label')),
        text(link.querySelector('.stat-value')),
      ])
    ).toEqual([['Key Chains', '0']]);
  });

  it('shows session figures instead of configuration counts to issuance managers', async () => {
    // issuance:manage includes issuance:offer, which reads sessions.
    roles = ['issuance:manage'];
    responses['/api/key-chain'] = [];
    responses['/api/issuer/credentials'] = [{ id: 'pid' }, { id: 'mdl' }];
    responses['/api/issuer/config'] = { id: 'config' };
    responses['/api/session/stats'] = {};
    responses['/api/session'] = { items: [], total: 0, page: 1, pageSize: 5, totalPages: 0 };

    const page = await render();

    expect(
      Array.from(page.querySelectorAll('.stat-card-link'), (link) => [
        text(link.querySelector('.stat-label')),
        text(link.querySelector('.stat-value')),
      ])
    ).toEqual([
      ['Sessions · 7 days', '0'],
      ['Success rate · 7 days', '–'],
      ['Failed · 7 days', '0'],
      ['Pending sessions', '0'],
    ]);
  });

  it('loads its figures and sections again once the roles are loaded, for example by a Retry', async () => {
    responses['/api/key-chain'] = [];
    responses['/api/session/stats'] = {
      issuance: {
        total: 2,
        byStatus: statusCounts({ active: 2 }),
        failureCodes: [],
        lastCompletedAt: null,
      },
    };
    responses['/api/session'] = { items: [], total: 2, page: 1, pageSize: 5, totalPages: 1 };
    responses['/api/issuer/credentials'] = [{ id: 'pid' }, { id: 'mdl' }];
    responses['/api/issuer/config'] = { id: 'config' };
    const saved = { ...DEFAULT_DASHBOARD_SECTIONS, quickActions: false };
    const load = vi
      .fn()
      .mockReturnValueOnce({ ...DEFAULT_DASHBOARD_SECTIONS })
      .mockReturnValueOnce(saved);
    preferences.load = load;
    callerLoaded = false;
    const page = await render();
    expect(page.querySelectorAll('.stat-card-link')).toHaveLength(0);
    expect(text(page.querySelector('.subtitle'))).toBe('Your roles could not be loaded');
    expect(page.querySelector('.updated-at')).toBeNull();
    expect(text(page.querySelector('.roles-missing-card'))).toContain('Could not load your roles');

    Array.from(page.querySelectorAll<HTMLButtonElement>('.roles-missing-card button'))
      .find((button) => text(button) === 'refresh Retry')
      ?.click();
    expect(loadCaller).toHaveBeenCalledWith({ reload: true });

    roles = ['issuance:manage'];
    callerLoaded = true;
    callerChanged.next();
    fixture.detectChanges();
    await settle();

    expect(load).toHaveBeenCalledTimes(2);
    expect(fixture.componentInstance.sections).toEqual(saved);
    expect(
      Array.from(page.querySelectorAll('.stat-card-link'), (link) =>
        text(link.querySelector('.stat-value'))
      )
    ).toEqual(['2', '–', '0', '2']);
    expect(page.querySelector('.roles-missing-card')).toBeNull();
  });

  it('shows a failed recent activity request with a way to the session list', async () => {
    roles = ['issuance:offer'];
    responses['/api/session/stats'] = {
      issuance: {
        total: 2,
        byStatus: statusCounts({ active: 2 }),
        failureCodes: [],
        lastCompletedAt: null,
      },
    };

    const page = await render();

    const card = page.querySelector('.recent-activity-card');
    expect(text(card)).toContain('Recent activity could not be loaded');
    expect(card?.querySelector('a[href="/session-management"]')).not.toBeNull();
  });

  it('shows spinners and disables refreshing while loading', async () => {
    roles = ['issuance:offer'];
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined) });

    fixture = TestBed.createComponent(DashboardComponent);
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;

    expect(page.querySelector('.stat-card mat-spinner')).not.toBeNull();
    expect(page.querySelector('mat-progress-bar')).not.toBeNull();
    const refresh = page.querySelector(
      'button[aria-label="Refresh dashboard"]'
    ) as HTMLButtonElement;
    expect(refresh.disabled).toBe(true);
    expect(page.querySelector('.warnings-card')).toBeNull();
  });

  it('offers Grafana in the header when it is configured', async () => {
    roles = ['clients:manage'];
    grafanaEnabled = true;

    const page = await render();

    expect(page.querySelector('.header-actions button[aria-label="Open Grafana"]')).not.toBeNull();
  });

  it('shows no setup guide or blocked hint before the first load finished', async () => {
    roles = ['issuance:manage', 'issuance:offer'];
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined) });

    fixture = TestBed.createComponent(DashboardComponent);
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;

    expect(text(page)).not.toContain('Getting Started');
    expect(page.querySelector('.actions-hint')).toBeNull();
  });

  it('tells monitoring users what their roles allow', async () => {
    roles = ['sessions:read'];
    responses['/api/session/stats'] = {
      issuance: {
        total: 1,
        byStatus: statusCounts({ active: 1 }),
        failureCodes: [],
        lastCompletedAt: null,
      },
    };
    responses['/api/session'] = { items: [], total: 1, page: 1, pageSize: 5, totalPages: 1 };

    const page = await render();

    expect(text(page.querySelector('.subtitle'))).toBe(
      'Monitoring access: your roles cannot change the issuance or presentation setup'
    );
  });

  it('opens the existing access key chain from the setup guide', async () => {
    roles = ['issuance:manage', 'keys:manage'];
    responses['/api/key-chain'] = [{ id: 'kc', usageType: 'access' }];
    responses['/api/issuer/credentials'] = [];
    responses['/api/issuer/config'] = { id: 'config' };

    const page = await render();

    const configure = Array.from(page.querySelectorAll('.setup-card a')).find(
      (link) => text(link) === 'verified Configure'
    );
    expect(configure?.getAttribute('href')).toBe('/keys/kc');
  });

  it('counts only the setup steps it shows', async () => {
    roles = ['issuance:manage'];
    // A key chain without a usable access certificate: the issuance steps stay hidden
    responses['/api/key-chain'] = [{ id: 'kc', usageType: 'access' }];
    responses['/api/issuer/credentials'] = [];
    responses['/api/issuer/config'] = { id: 'config' };

    const page = await render();

    expect(page.querySelectorAll('.setup-step')).toHaveLength(2);
    expect(text(page.querySelector('.setup-progress'))).toBe('1 of 2 steps done');
  });

  describe('on a tenant without issuer settings', () => {
    beforeEach(() => {
      responses[issuerMetadata] = { statusCode: 404, error: 'well_known_error' };
      statuses[issuerMetadata] = 404;
      responses['/api/session'] = { items: [], total: 0, page: 1, pageSize: 5, totalPages: 0 };
      responses['/api/session/stats'] = {};
      responses['/api/key-chain'] = [
        {
          id: 'access',
          usageType: 'access',
          activeCertificate: { pem: 'pem', notAfter: '2999-01-01T00:00:00.000Z' },
        },
      ];
      responses['/api/issuer/credentials'] = [{ id: 'pid' }];
    });

    it('sends a manager from the setup guide to the issuer settings form without reading them', async () => {
      roles = ['issuance:manage'];

      const page = await render();

      // The read would store the default settings.
      expect(requests).not.toContain('/api/issuer/config');
      expect(text(page.querySelector('.subtitle'))).toBe('Setup incomplete');
      const step = Array.from(page.querySelectorAll('.setup-step')).find(
        (item) => text(item.querySelector('strong')) === 'Issuer Settings'
      );
      expect(step?.classList.contains('completed')).toBe(false);
      const configure = step?.querySelector('a');
      expect(text(configure ?? null)).toBe('settings Configure');
      expect(configure?.getAttribute('href')).toBe('/issuance-config/edit');
      expect(text(page.querySelector('.setup-progress'))).toBe('3 of 4 steps done');
      expect(text(page.querySelector('#issue-track-heading .status-badge'))).toBe(
        'No issuer settings'
      );
      expect(page.querySelector('.action-issue')?.getAttribute('aria-disabled')).toBe('true');
      // The setup guide has the link, so the hint does not repeat it.
      expect(text(page.querySelector('.actions-hint'))).toBe(
        'info Issuance is blocked: No issuer settings.'
      );
    });

    // No setup guide once verification is set up, so the hint itself links to the form.
    it('links a manager of a tenant that already verifies to the issuer settings form', async () => {
      roles = ['issuance:manage', 'presentation:manage'];
      responses['/api/verifier/config'] = [{ id: 'pid' }];
      responses['/api/trust-list'] = [];

      const page = await render();

      expect(requests).not.toContain('/api/issuer/config');
      expect(page.querySelector('.setup-card')).toBeNull();
      const hint = page.querySelector('.actions-hint');
      expect(text(hint)).toBe(
        'info Issuance is blocked: No issuer settings. Configure issuer settings'
      );
      expect(hint?.querySelector('a')?.getAttribute('href')).toBe('/issuance-config/edit');
    });

    it('tells an issuance:offer user whom to ask', async () => {
      roles = ['issuance:offer'];

      const page = await render();

      expect(requests).not.toContain('/api/issuer/config');
      expect(page.querySelector('.setup-card')).toBeNull();
      expect(page.querySelector('.action-issue')?.getAttribute('aria-disabled')).toBe('true');
      expect(text(page.querySelector('.actions-hint'))).toBe(
        'info Issuance is blocked: No issuer settings; ask a user with issuance:manage to configure them.'
      );
    });
  });

  it('ticks the issuer settings step of a tenant that has them', async () => {
    roles = ['issuance:manage'];
    responses['/api/key-chain'] = [
      {
        id: 'access',
        usageType: 'access',
        activeCertificate: { pem: 'pem', notAfter: '2999-01-01T00:00:00.000Z' },
      },
    ];
    responses['/api/issuer/credentials'] = [];
    responses['/api/issuer/config'] = { id: 'config' };

    const page = await render();

    const step = Array.from(page.querySelectorAll('.setup-step')).find(
      (item) => text(item.querySelector('strong')) === 'Issuer Settings'
    );
    expect(step?.classList.contains('completed')).toBe(true);
    expect(step?.querySelector('a')).toBeNull();
  });

  it('tells issuance:offer users whom to ask for what blocks issuance', async () => {
    roles = ['issuance:offer'];
    responses['/api/session/stats'] = {
      issuance: { total: 0, byStatus: statusCounts(), failureCodes: [], lastCompletedAt: null },
    };
    responses['/api/session'] = { items: [], total: 0, page: 1, pageSize: 5, totalPages: 0 };
    responses['/api/key-chain'] = [
      {
        id: 'access',
        usageType: 'access',
        activeCertificate: { pem: 'pem', notAfter: '2999-01-01T00:00:00.000Z' },
      },
    ];
    responses['/api/issuer/credentials'] = [];
    responses['/api/issuer/config'] = { id: 'config' };

    const page = await render();

    expect(text(page.querySelector('.actions-hint'))).toBe(
      'info Issuance is blocked: No credential config; ask a user with issuance:manage to create one.'
    );
  });

  it('offers to create a key chain only to keys:manage, and says so to others', async () => {
    roles = ['issuance:manage'];
    responses['/api/key-chain'] = [];
    responses['/api/issuer/credentials'] = [];
    responses['/api/issuer/config'] = { id: 'config' };

    const page = await render();

    const setup = page.querySelector('.setup-card')!;
    expect(setup.querySelector('a[href="/keys/create"]')).toBeNull();
    expect(text(setup)).toContain('Creating key chains needs the keys:manage role.');
    expect(text(setup)).toContain('Creating an access key chain needs the keys:manage role.');
  });

  // Readers can open the key chain, and registrar:manage can request a certificate there.
  it('links readers to the existing access key chain to view it', async () => {
    roles = ['issuance:manage', 'registrar:manage'];
    responses['/api/key-chain'] = [{ id: 'kc', usageType: 'access' }];
    responses['/api/issuer/credentials'] = [];
    responses['/api/issuer/config'] = { id: 'config' };

    const page = await render();

    const view = Array.from(page.querySelectorAll('.setup-card a')).find(
      (link) => text(link) === 'verified View key chain'
    );
    expect(view?.getAttribute('href')).toBe('/keys/kc');
    expect(text(page.querySelector('.setup-card'))).not.toContain('needs the keys:manage role');
  });

  describe('for users who read sessions', () => {
    const stats = {
      presentation: {
        total: 4,
        byStatus: statusCounts({ active: 1, completed: 2, failed: 1 }),
        failureCodes: [{ code: 'trust_chain_not_trusted', count: 1 }],
        lastCompletedAt: null,
      },
    };

    beforeEach(() => {
      roles = ['issuance:offer', 'presentation:request', 'issuance:manage'];
      responses['/api/verifier/config'] = [{ id: 'pid' }];
      responses['/api/key-chain'] = [];
      responses['/api/issuer/credentials'] = [];
      responses['/api/issuer/config'] = { id: 'config' };
      responses['/api/session'] = { items: [], total: 0, page: 1, pageSize: 5, totalPages: 0 };
      responses['/api/session/stats'] = stats;
    });

    it('leads with key figures over the window that open the matching sessions', async () => {
      // All time, the window and each bucket differ, so every tile shows which one it reads.
      responses['/api/session/stats'] = {
        presentation: {
          total: 20,
          byStatus: statusCounts({ active: 1, completed: 10, failed: 9 }),
          failureCodes: [],
          lastCompletedAt: null,
        },
      };
      responses['/api/session/stats?window'] = stats;
      responses['/api/session/stats?bucket'] = {
        presentation: {
          total: 1,
          byStatus: statusCounts({ failed: 1 }),
          failureCodes: [],
          lastCompletedAt: null,
        },
      };

      const page = await render();

      const tiles = Array.from(page.querySelectorAll('.stat-card-link'), (link) => ({
        label: text(link.querySelector('.stat-label')),
        value: text(link.querySelector('.stat-value')),
        note: text(link.querySelector('.stat-note')),
        href: decodeURIComponent(link.getAttribute('href') ?? ''),
      }));
      expect(tiles.map(({ label, value, note }) => [label, value, note])).toEqual([
        ['Sessions · 7 days', '4', '1 today'],
        ['Success rate · 7 days', '67%', 'of 3 finished'],
        ['Failed · 7 days', '1', '1 today'],
        ['Pending sessions', '1', 'waiting for a wallet'],
      ]);
      expect(tiles.map(({ href }) => href)).toEqual([
        '/session-management?createdFrom=2026-10-05',
        '/session-management?createdFrom=2026-10-05&status=completed&status=failed&status=expired',
        '/session-management?createdFrom=2026-10-05&status=failed',
        '/session-management?status=active&status=fetched',
      ]);
    });

    it('draws the trend of sessions and failures over the window next to their figures', async () => {
      const page = await render();

      const trends = Array.from(page.querySelectorAll('.stat-card-link'))
        .filter((link) => link.querySelector('svg.sparkline'))
        .map((link) => text(link.querySelector('.stat-label')));
      expect(trends).toEqual(['Sessions · 7 days', 'Failed · 7 days']);
      expect(page.querySelector('.sparkline')?.getAttribute('aria-hidden')).toBe('true');
    });

    it('draws no trend when no session was created in the window', async () => {
      responses['/api/session/stats?bucket'] = {
        presentation: {
          total: 0,
          byStatus: statusCounts(),
          failureCodes: [],
          lastCompletedAt: null,
        },
      };

      const page = await render();

      expect(page.querySelector('.sparkline')).toBeNull();
    });

    it('shows the week by day and links each failure reason to its sessions', async () => {
      const page = await render();

      const card = page.querySelector('.activity-card');
      expect(card?.querySelectorAll('app-activity-chart .column')).toHaveLength(7);
      expect(card?.querySelector('.retention-note')).toBeNull();
      const reason = card?.querySelector('.failure-codes a');
      expect(reason?.getAttribute('aria-label')).toBe('trust_chain_not_trusted: 1 failed session');
      // The most frequent reason sets the full width of the bars
      expect((reason?.querySelector('.failure-bar') as HTMLElement | null)?.style.width).toBe(
        '100%'
      );
      expect(decodeURIComponent(reason?.getAttribute('href') ?? '')).toBe(
        '/session-management?status=failed&createdFrom=2026-10-05&failureCode=trust_chain_not_trusted'
      );
    });

    it('shows the last 24 hours by hour when sessions are deleted after a day', async () => {
      responses['/api/session/stats'] = {
        ...stats,
        retention: { ttlSeconds: 86_400, cleanupMode: 'full' },
      };
      responses['/api/session/stats?bucket'] = {
        presentation: {
          total: 2,
          byStatus: statusCounts({ completed: 2 }),
          failureCodes: [],
          lastCompletedAt: null,
        },
      };

      const page = await render();

      expect(text(page.querySelector('.activity-card .retention-note'))).toBe(
        'info Only the last 24 hours: sessions are deleted 1 day after creation.'
      );
      expect(page.querySelectorAll('.activity-card app-activity-chart .column')).toHaveLength(24);
      expect(text(page.querySelector('.stat-card-link .stat-label'))).toBe('Sessions · 24 hours');
      expect(text(page.querySelector('.stat-card-link .stat-note'))).toBe('2 this hour');
    });

    it.each([
      [7_200, 'Only the last 2 hours: sessions are deleted 2 hours after creation.'],
      [5_400, 'Only the last hour: sessions are deleted 90 minutes after creation.'],
      [90, 'Only the last hour: sessions are deleted 90 seconds after creation.'],
      [3 * 86_400, 'Only the last 3 days: sessions are deleted 3 days after creation.'],
    ])('explains a window shortened by a retention of %i seconds', async (ttlSeconds, note) => {
      responses['/api/session/stats'] = {
        ...stats,
        retention: { ttlSeconds, cleanupMode: 'full' },
      };

      const page = await render();

      expect(text(page.querySelector('.activity-card .retention-note'))).toBe(`info ${note}`);
    });

    it('says when no session failed in the window', async () => {
      responses['/api/session/stats?window'] = {
        presentation: {
          total: 2,
          byStatus: statusCounts({ completed: 2 }),
          failureCodes: [],
          lastCompletedAt: null,
        },
      };

      const page = await render();

      expect(text(page.querySelector('.failure-codes .no-failures'))).toBe(
        'check_circle No failed sessions in the last 7 days'
      );
    });

    it('shows when the failure reasons of the window could not be loaded', async () => {
      responses['/api/session/stats?window'] = undefined;

      const page = await render();

      expect(text(page.querySelector('.failure-codes .card-state'))).toBe(
        'error_outline Could not be loaded'
      );
      expect(page.querySelectorAll('.activity-card app-activity-chart .column')).toHaveLength(7);
    });

    it('links each status of the overview to its sessions', async () => {
      const page = await render();

      const failed = Array.from(page.querySelectorAll('.session-overview-card a.status-link')).find(
        (link) => text(link)?.includes('Failed')
      );
      expect(failed?.getAttribute('aria-label')).toBe('1 Failed');
      expect(text(failed?.querySelector('.status-count') ?? null)).toBe('1');
      expect(text(failed?.querySelector('.status-share') ?? null)).toBe('25%');
      expect(text(page.querySelector('.session-overview-card .header-meta'))).toBe('4 total');
      expect(failed?.getAttribute('href')).toBe('/session-management?status=failed');
    });

    it('says when failed sessions carry no failure code instead of all clear', async () => {
      responses['/api/session/stats'] = {
        issuance: {
          total: 2,
          byStatus: statusCounts({ failed: 2 }),
          failureCodes: [],
          lastCompletedAt: null,
        },
      };

      const page = await render();

      const reasons = page.querySelector('.failure-codes');
      expect(text(reasons?.querySelector('.no-failures') ?? null)).toBe(
        'info 2 failed sessions have no failure code. Show them'
      );
      expect(decodeURIComponent(reasons?.querySelector('a')?.getAttribute('href') ?? '')).toBe(
        '/session-management?status=failed&createdFrom=2026-10-05'
      );
    });

    it('shows when the activity could not be loaded but keeps the window', async () => {
      const fetchImpl = client.getConfig().fetch!;
      client.setConfig({
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(input instanceof Request ? input.url : String(input));
          return url.searchParams.has('createdTo')
            ? new Response(JSON.stringify({ statusCode: 503 }), {
                status: 503,
                headers: { 'Content-Type': 'application/json' },
              })
            : fetchImpl(input, init);
        },
      });

      const page = await render();

      expect(text(page.querySelector('.activity-chart-slot'))).toBe(
        'error_outline Could not be loaded'
      );
      expect(text(page.querySelector('.activity-card mat-card-subtitle'))).toBe(
        'Sessions created in the last 7 days, by outcome'
      );
      const failed = Array.from(page.querySelectorAll('.stat-card-link')).find((link) =>
        text(link.querySelector('.stat-label'))?.startsWith('Failed')
      );
      expect(decodeURIComponent(failed?.getAttribute('href') ?? '')).toBe(
        '/session-management?createdFrom=2026-10-05&status=failed'
      );
    });

    it('hides a section on request and shows all sections again', async () => {
      const page = await render();
      fixture.componentInstance.customizePanelOpen = true;
      fixture.detectChanges();

      const panel = page.querySelector('.customization-card');
      expect(Array.from(panel?.querySelectorAll('mat-checkbox') ?? [], (box) => text(box))).toEqual(
        ['Sessions by outcome', 'Recent activity', 'Session overview', 'Quick actions']
      );
      expect(panel?.querySelector('.focus-option')).toBeNull();

      (panel?.querySelector('mat-checkbox input') as HTMLInputElement).click();
      fixture.detectChanges();
      expect(page.querySelector('.activity-card')).toBeNull();
      expect(preferences.save).toHaveBeenCalledWith({
        ...DEFAULT_DASHBOARD_SECTIONS,
        activity: false,
      });

      const showAll = Array.from(panel?.querySelectorAll('button') ?? []).find((button) =>
        text(button)?.includes('Show all sections')
      ) as HTMLButtonElement;
      showAll.click();
      fixture.detectChanges();
      expect(preferences.reset).toHaveBeenCalledOnce();
      expect(page.querySelector('.activity-card')).not.toBeNull();
    });
  });
});
