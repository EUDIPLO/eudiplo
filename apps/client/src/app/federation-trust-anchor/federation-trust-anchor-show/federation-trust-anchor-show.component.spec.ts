import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigDocumentService } from '../../config-portability/config-document.service';
import { ConfigOwnershipService } from '../../config-portability/config-ownership.service';
import { IssuanceConfigService } from '../../issuance/issuance-config/issuance-config.service';
import { PresentationManagementService } from '../../presentation/presentation-config/presentation-management.service';
import { JwtService, type Role } from '../../services/jwt.service';
import { FederationTrustAnchorService } from '../federation-trust-anchor.service';
import { FederationTrustAnchorShowComponent } from './federation-trust-anchor-show.component';
import { grantEveryRole } from '../../common/role-lock.testing';
import { effectiveRoles } from '../../services/role-grants';
import { answerIssuerMetadata } from '../../issuance/issuance-config/issuance-config.testing';

// The tests are about what the actions do; role locks have their own tests.
beforeEach(() => grantEveryRole());

const anchor = {
  id: 'eu-federation',
  tenantId: 'tenant',
  entityId: 'https://ta.example',
  description: 'EU federation',
  jwks: { keys: [{ kty: 'EC', kid: 'ta-2026', crv: 'P-256', x: 'x', y: 'y' }] },
};

describe('FederationTrustAnchorShowComponent', () => {
  function render(
    options: {
      roles?: Role[];
      service?: Record<string, unknown>;
      presentations?: () => Promise<unknown[]>;
      /**
       * What the issuer metadata tells about the issuance configuration: stored (the default),
       * none stored (false) or nothing ('unknown').
       */
      stored?: boolean | 'unknown';
    } = {}
  ) {
    const roles = options.roles ?? ['issuance:manage', 'presentation:manage'];
    const service = options.service ?? {
      getById: vi.fn().mockResolvedValue(anchor),
      delete: vi.fn().mockResolvedValue(undefined),
    };
    TestBed.configureTestingModule({
      imports: [FederationTrustAnchorShowComponent],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { paramMap: convertToParamMap({ id: 'eu-federation' }) } },
        },
        { provide: FederationTrustAnchorService, useValue: service },
        {
          provide: PresentationManagementService,
          useValue: {
            loadConfigurations:
              options.presentations ??
              (async () => [
                {
                  id: 'pid',
                  dcql_query: {
                    credentials: [
                      {
                        trusted_authorities: [
                          { type: 'openid_federation', values: ['https://ta.example'] },
                        ],
                      },
                    ],
                  },
                },
                { id: 'other', dcql_query: { credentials: [] } },
              ]),
          },
        },
        {
          provide: JwtService,
          useValue: {
            hasRole: (role: Role | Role[]) =>
              (Array.isArray(role) ? role : [role]).some((r) => effectiveRoles(roles).includes(r)),
            canUseConfigPortability: () => false,
            getTenantId: () => 'tenant',
          },
        },
        { provide: ConfigDocumentService, useValue: { isDownloading: () => false } },
        { provide: ConfigOwnershipService, useValue: { get: async () => undefined } },
      ],
    });
    const issuanceConfigService = TestBed.inject(IssuanceConfigService);
    const stored = options.stored ?? true;
    answerIssuerMetadata(issuanceConfigService, stored);
    // The issuance configuration of the tenant names the trust anchor.
    const getConfig = vi.spyOn(issuanceConfigService, 'getConfig').mockResolvedValue({
      federation: {
        trustAnchors: [{ entityId: 'https://ta.example', entityConfigurationUri: 'x' }],
      },
    } as never);
    const fixture = TestBed.createComponent(FederationTrustAnchorShowComponent);
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance, service, getConfig };
  }

  async function loaded(fixture: ReturnType<typeof render>['fixture']): Promise<HTMLElement> {
    const component = fixture.componentInstance;
    await vi.waitFor(() => expect(!!component.anchor && !component.references.loading).toBe(true));
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('leads back to the list while the trust anchor is still loading', () => {
    const { fixture } = render({
      service: { getById: () => new Promise(() => undefined), delete: vi.fn() },
    });
    const back = (fixture.nativeElement as HTMLElement).querySelector('a.back-link');

    expect(back?.textContent?.trim()).toContain('Federation Trust Anchors');
    expect(fixture.nativeElement.querySelector('output')?.textContent).toContain('Loading');
  });

  it('lists the pinned keys and the configurations naming the entity ID', async () => {
    const { fixture } = render({ roles: ['issuance:read', 'presentation:read'] });
    const element = await loaded(fixture);

    expect(element.textContent).toContain('https://ta.example');
    const keyRow = [...element.querySelectorAll('tr[mat-row] td')].map((td) =>
      td.textContent?.trim()
    );
    expect(keyRow).toEqual(['ta-2026', 'EC', 'P-256', '—', '—']);
    expect(element.querySelector('[aria-label="Open issuance configuration"]')).not.toBeNull();
    expect(element.querySelector('[aria-label="Open verification config pid"]')).not.toBeNull();
    expect(element.querySelector('[aria-label="Open verification config other"]')).toBeNull();
  });

  it('refuses up front to delete a trust anchor that known configurations name', async () => {
    const { fixture, service } = render({ roles: ['issuance:read', 'presentation:manage'] });
    await loaded(fixture);
    const confirm = vi.spyOn(window, 'confirm');
    const open = vi.spyOn(fixture.debugElement.injector.get(MatSnackBar), 'open');

    await fixture.componentInstance.delete();

    expect(open.mock.calls[0][0]).toBe(
      'Trust anchor "EU federation" (eu-federation) is still named by the issuance configuration' +
        ' and 1 verification config. Remove these references before deleting it.'
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(service['delete']).not.toHaveBeenCalled();
  });

  it('deletes a trust anchor no visible configuration names and returns to the list', async () => {
    const { fixture, service } = render({
      roles: ['presentation:manage'],
      presentations: async () => [],
    });
    await loaded(fixture);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

    await fixture.componentInstance.delete();

    expect(service['delete']).toHaveBeenCalledWith('eu-federation');
    expect(navigate).toHaveBeenCalledWith(['/federation-trust-anchor']);
  });

  const managers = [['tenant:admin'], ['issuance:manage', 'presentation:read']] as Role[][];

  // Reading a stored issuance configuration stores nothing, also with issuance:manage.
  it('lists a stored issuance configuration that names the trust anchor for a caller who manages it, and keeps Delete from asking', async () => {
    for (const roles of managers) {
      const { fixture, getConfig, service } = render({ roles });
      const element = await loaded(fixture);
      const confirm = vi.spyOn(window, 'confirm');

      expect(getConfig).toHaveBeenCalledOnce();
      expect(element.querySelector('[aria-label="Open issuance configuration"]')).not.toBeNull();
      expect(element.querySelector('app-issuance-config-not-read')).toBeNull();

      await fixture.componentInstance.delete();

      expect(confirm).not.toHaveBeenCalled();
      expect(service['delete']).not.toHaveBeenCalled();
      vi.restoreAllMocks();
      TestBed.resetTestingModule();
    }
  });

  // Such a caller's read stores nothing, so a proxy in front of the issuer metadata costs no answer.
  it('reads the issuance configuration for a caller who does not manage it when it cannot tell whether one is stored', async () => {
    const { fixture, getConfig } = render({
      roles: ['issuance:read', 'presentation:manage'],
      stored: 'unknown',
    });
    const element = await loaded(fixture);

    expect(getConfig).toHaveBeenCalledOnce();
    expect(element.querySelector('[aria-label="Open issuance configuration"]')).not.toBeNull();
    expect(element.querySelector('app-issuance-config-not-read')).toBeNull();
    expect(element.textContent).not.toContain('Could not load the issuance configuration.');
  });

  it('says that the stored issuance configuration could not be loaded, also to a caller who manages it', async () => {
    const { fixture, getConfig } = render({ roles: ['tenant:admin'] });
    getConfig.mockRejectedValue(new Error('offline'));
    const element = await loaded(fixture);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.textContent).toContain('Could not load the issuance configuration.');
    });

    expect(element.querySelector('app-issuance-config-not-read')).toBeNull();
    expect(element.querySelector('[aria-label="Open issuance configuration"]')).toBeNull();
  });

  // GET /api/issuer/config stores the default configuration for a caller with issuance:manage.
  it('does not read the issuance configuration of a tenant that has none for a caller who manages it: none names the trust anchor', async () => {
    for (const roles of managers) {
      const { fixture, getConfig } = render({ roles, stored: false });
      const element = await loaded(fixture);

      expect(getConfig).not.toHaveBeenCalled();
      expect(element.textContent).toContain(
        'The issuance configuration does not name this trust anchor.'
      );
      expect(element.querySelector('app-issuance-config-not-read')).toBeNull();
      expect(element.querySelector('[aria-label="Open issuance configuration"]')).toBeNull();
      TestBed.resetTestingModule();
    }
  });

  it('does not read the issuance configuration for a caller who manages it when it cannot tell whether one is stored, and says where to look', async () => {
    for (const roles of managers) {
      const { fixture, getConfig } = render({ roles, stored: 'unknown' });
      const element = await loaded(fixture);

      expect(getConfig).not.toHaveBeenCalled();
      expect(element.textContent?.replace(/\s+/g, ' ')).toContain(
        'This page could not find out whether the tenant has an issuance configuration, because the backend did not answer the request for the issuer metadata of the tenant (a proxy has to let /.well-known/openid-credential-issuer through). So with the issuance:manage role it did not read the configuration: that would create a default one for a tenant that has none, and so does opening Issuer Settings. To see whether it names this trust anchor (Trust tab, OpenID Federation), open Issuer Settings and choose Edit (in guided setup, then Show all settings). If it does, deleting the trust anchor or changing its entity ID is refused.'
      );
      expect(element.querySelector('app-issuance-config-not-read a')?.getAttribute('href')).toBe(
        '/issuance-config'
      );
      expect(element.querySelector('[aria-label="Open issuance configuration"]')).toBeNull();
      expect(element.textContent).not.toContain('does not name this trust anchor');
      // The verification configs are still looked up.
      expect(element.querySelector('[aria-label="Open verification config pid"]')).not.toBeNull();
      TestBed.resetTestingModule();
    }
  });

  it('leaves it to the backend to refuse a delete for the issuance configuration it did not read', async () => {
    const refusal =
      'Federation trust anchor "eu-federation" (https://ta.example) is still named by the issuance configuration (federation.trustAnchors). Remove these references before deleting it.';
    const service = {
      getById: vi.fn().mockResolvedValue(anchor),
      delete: vi.fn().mockRejectedValue({
        statusCode: 409,
        errorCode: 'FEDERATION_TRUST_ANCHOR_IN_USE',
        message: refusal,
        references: [{ kind: 'IssuanceConfig' }],
      }),
    };
    const { fixture, getConfig } = render({
      service,
      roles: ['tenant:admin'],
      presentations: async () => [],
      stored: 'unknown',
    });
    await loaded(fixture);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const open = vi.spyOn(fixture.debugElement.injector.get(MatSnackBar), 'open');

    await fixture.componentInstance.delete();
    const element = await loaded(fixture);

    expect(service.delete).toHaveBeenCalledWith('eu-federation');
    expect(open.mock.calls[0][0]).toBe(`Error deleting trust anchor: ${refusal}`);
    // Not even the reload after the refusal reads it.
    expect(getConfig).not.toHaveBeenCalled();
    // The answer outlasts the snackbar, next to the notice that the page did not look.
    expect(element.querySelector('mat-card-content.reference-list')?.textContent).toContain(
      `The last delete was refused: ${refusal}`
    );
  });

  it('forgets the refusal of the last delete when the next one fails for another reason', async () => {
    const service = {
      getById: vi.fn().mockResolvedValue(anchor),
      delete: vi
        .fn()
        .mockRejectedValueOnce({
          statusCode: 409,
          errorCode: 'FEDERATION_TRUST_ANCHOR_IN_USE',
          message: 'Still named by the issuance configuration.',
        })
        .mockRejectedValueOnce({ statusCode: 500, message: 'Internal server error' }),
    };
    const { fixture } = render({
      service,
      roles: ['tenant:admin'],
      presentations: async () => [],
      stored: 'unknown',
    });
    await loaded(fixture);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);

    await fixture.componentInstance.delete();
    expect((await loaded(fixture)).textContent).toContain('The last delete was refused');

    // A declined question starts no delete, so the answer to the last one stays.
    confirm.mockReturnValueOnce(false);
    await fixture.componentInstance.delete();
    expect((await loaded(fixture)).textContent).toContain('The last delete was refused');

    await fixture.componentInstance.delete();
    expect(service.delete).toHaveBeenCalledTimes(2);
    expect((await loaded(fixture)).textContent).not.toContain('The last delete was refused');
  });

  it('reloads the references when the backend refuses the delete for references', async () => {
    const service = {
      getById: vi.fn().mockResolvedValue(anchor),
      delete: vi.fn().mockRejectedValue({ statusCode: 409, message: 'still named by' }),
    };
    const { fixture } = render({
      service,
      roles: ['presentation:manage'],
      presentations: async () => [],
    });
    await loaded(fixture);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const load = vi.spyOn(fixture.componentInstance.references, 'load');

    await fixture.componentInstance.delete();

    expect(load).toHaveBeenCalledWith('https://ta.example');
  });

  it('asks with the generic consequence when no configuration names the anchor', async () => {
    const { fixture } = render({ roles: ['presentation:manage'], presentations: async () => [] });
    await loaded(fixture);

    expect(fixture.componentInstance.deleteQuestion()).toBe(
      'Delete trust anchor "EU federation" (eu-federation)? If a configuration names its entity ID,' +
        ' the delete is refused and the configurations are named. This cannot be undone.'
    );
  });

  it('waits for the references before asking to delete', async () => {
    let resolve!: (configs: unknown[]) => void;
    const { fixture } = render({
      presentations: () => new Promise((done) => (resolve = done)),
    });
    await vi.waitFor(() => expect(fixture.componentInstance.references.loading).toBe(true));
    fixture.detectChanges();
    const confirm = vi.spyOn(window, 'confirm');

    const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      'button[aria-label="Delete trust anchor"]'
    )!;
    expect(button.getAttribute('aria-disabled')).toBe('true');
    await fixture.componentInstance.delete();
    expect(confirm).not.toHaveBeenCalled();
    resolve([]);
  });

  it('reports a refused delete and allows another attempt', async () => {
    const service = {
      getById: vi.fn().mockResolvedValue(anchor),
      delete: vi.fn().mockRejectedValue({ statusCode: 500, message: 'Database unavailable' }),
    };
    const { fixture } = render({
      service,
      roles: ['presentation:manage'],
      presentations: async () => [],
    });
    await loaded(fixture);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const open = vi.spyOn(fixture.debugElement.injector.get(MatSnackBar), 'open');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');

    await fixture.componentInstance.delete();

    expect(open.mock.calls[0][0]).toContain('Database unavailable');
    expect(fixture.componentInstance.deleting).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('still shows the trust anchor when its references cannot be loaded', async () => {
    const { fixture } = render({
      presentations: async () => {
        throw new Error('Database unavailable');
      },
    });
    const element = await loaded(fixture);

    expect(element.textContent).toContain('Could not load the verification configs.');
    expect(element.textContent).toContain('https://ta.example');
  });

  it('does not delete when the question is declined', async () => {
    const { fixture, service } = render({
      roles: ['presentation:manage'],
      presentations: async () => [],
    });
    await loaded(fixture);
    vi.spyOn(window, 'confirm').mockReturnValue(false);

    await fixture.componentInstance.delete();

    expect(service['delete']).not.toHaveBeenCalled();
  });

  it('says which role shows the references it cannot read', async () => {
    const { fixture } = render({ roles: ['presentation:manage'] });
    const element = await loaded(fixture);

    expect(element.textContent).toContain('You need the issuance:read role');
    expect(element.querySelector('[aria-label="Open verification config pid"]')).not.toBeNull();
  });

  it('shows a load error with Retry', async () => {
    const getById = vi
      .fn()
      .mockRejectedValueOnce(new Error('Database unavailable'))
      .mockResolvedValue(anchor);
    const { fixture, component } = render({ service: { getById } });
    await vi.waitFor(() => expect(component.loadError).toContain('Database unavailable'));
    fixture.detectChanges();

    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('app-load-error button:last-of-type')!
      .click();
    await loaded(fixture);

    expect(getById).toHaveBeenCalledTimes(2);
    expect(component.loadError).toBe('');
    await vi.waitFor(() => expect(document.activeElement?.tagName).toBe('H2'));
  });

  it('says before the edit that a side the caller does not manage names the trust anchor', async () => {
    const { fixture } = render({ roles: ['issuance:manage', 'presentation:read'] });
    const element = await loaded(fixture);

    expect(
      element.querySelector('app-restriction-notice [role="status"] span')?.textContent?.trim()
    ).toBe(
      'This trust anchor is used for presentations (1 verification config), so changing it also needs the presentation:manage role, which you do not have. tenant:admin includes it.'
    );
  });

  it('shows no such notice to a caller who manages both sides, or only reads', async () => {
    const both = render();
    expect(
      (await loaded(both.fixture)).querySelector('app-restriction-notice [role="status"] span')
    ).toBeNull();
    TestBed.resetTestingModule();

    const reader = render({ roles: ['issuance:read', 'presentation:read'] });
    expect(
      (await loaded(reader.fixture)).querySelector('app-restriction-notice [role="status"] span')
    ).toBeNull();
  });

  it('says what a reference it cannot see would mean for a change', async () => {
    const { fixture } = render({ roles: ['presentation:manage'] });
    const element = await loaded(fixture);

    expect(element.textContent?.replace(/\s+/g, ' ')).toContain(
      'If it does, changing the trust anchor also needs the issuance:manage role.'
    );
    expect(element.querySelector('app-restriction-notice [role="status"] span')).toBeNull();
  });

  it('says the same for verification configs it cannot see', async () => {
    const { fixture } = render({ roles: ['issuance:manage'] });
    const element = await loaded(fixture);

    expect(element.textContent?.replace(/\s+/g, ' ')).toContain(
      'If one does, changing the trust anchor also needs the presentation:manage role.'
    );
  });

  it('does not tell a reader what a change would need', async () => {
    const { fixture } = render({ roles: ['issuance:read'] });
    const element = await loaded(fixture);

    expect(element.textContent).toContain('You need the presentation:read role');
    expect(element.textContent).not.toContain('also needs');
  });
});
