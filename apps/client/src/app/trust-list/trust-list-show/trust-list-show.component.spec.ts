import { NEVER } from 'rxjs';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { client } from '@eudiplo/sdk-core';
import { beforeEach, vi } from 'vitest';

import { ApiService } from '../../core';
import { CredentialConfigService } from '../../issuance/credential-config/credential-config.service';
import { IssuanceConfigService } from '../../issuance/issuance-config/issuance-config.service';
import { PresentationManagementService } from '../../presentation/presentation-config/presentation-management.service';
import { FrontendConfigService } from '../../services/frontend-config.service';
import { JwtService, type Role } from '../../services/jwt.service';
import { ConfigDocumentService } from '../../config-portability/config-document.service';
import { TrustListShowComponent } from './trust-list-show.component';
import { expectAvailable, expectUnavailable } from '../../common/unavailable-action.testing';
import { grantEveryRole } from '../../common/role-lock.testing';
import { effectiveRoles } from '../../services/role-grants';
import { answerIssuerMetadata } from '../../issuance/issuance-config/issuance-config.testing';

// The tests are about what the actions do; role locks have their own tests.
beforeEach(() => grantEveryRole());

/** Answers the trust list requests of the page with this body and status, and no versions. */
function serveTrustList(trustList: object, status = 200): void {
  client.setConfig({
    fetch: async (request: RequestInfo | URL) => {
      const path = new URL(request instanceof Request ? request.url : String(request)).pathname;
      if (path.endsWith('/versions')) {
        return new Response('[]', { headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify(trustList), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });
}

describe('TrustListShowComponent', () => {
  let component: TrustListShowComponent;
  let fixture: ComponentFixture<TrustListShowComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TrustListShowComponent],
      providers: [provideRouter([])],
    }).compileComponents();

    fixture = TestBed.createComponent(TrustListShowComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('links a bare e-mail address and a mailto: URI with one mailto: prefix', () => {
    expect(component.mailtoUri('info@example.com')).toBe('mailto:info@example.com');
    expect(component.mailtoUri('mailto:info@example.com')).toBe('mailto:info@example.com');
  });

  it('does not link a URL stored as e-mail address before 10.0', () => {
    expect(component.isEmail('info@example.com')).toBe(true);
    expect(component.isEmail('https://example.com/contact')).toBe(false);
  });

  it('joins the operator address without separators for missing parts', () => {
    expect(
      component.operatorAddressLine({ streetAddress: 'Example Street 1', country: 'DE' })
    ).toBe('Example Street 1, DE');
    expect(
      component.operatorAddressLine({
        streetAddress: 'Example Street 1',
        postalCode: '10115',
        locality: 'Berlin',
        country: 'DE',
      })
    ).toBe('Example Street 1, 10115 Berlin, DE');
    expect(
      component.operatorContactLine({
        contactUri: 'trust@example.com',
        website: 'https://example.com/',
      })
    ).toBe('trust@example.com · https://example.com/');
  });
});

describe('TrustListShowComponent public URL', () => {
  const trustList = {
    id: 'membership-issuers',
    tenantId: 'membership-demo',
    description: 'Issuers accepted for membership checks',
    entityConfig: [],
  };

  async function render(publicUrl: string | undefined) {
    serveTrustList(trustList);
    await TestBed.configureTestingModule({
      imports: [TrustListShowComponent],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { paramMap: convertToParamMap({ id: trustList.id }) } },
        },
        // The admin signed in with the Compose-internal address.
        {
          provide: ApiService,
          useValue: { getBaseUrl: () => 'http://eudiplo:3000', sessionEnded$: NEVER },
        },
        {
          provide: FrontendConfigService,
          useValue: { getConfig: async () => ({ configImportMode: 'disabled', publicUrl }) },
        },
        { provide: CredentialConfigService, useValue: { loadConfigurations: async () => [] } },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(TrustListShowComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.publicUrl).not.toBe(''));
    fixture.detectChanges();
    return fixture;
  }

  function shownUrl(fixture: ComponentFixture<TrustListShowComponent>): string | undefined {
    const element = fixture.nativeElement as HTMLElement;
    return element.querySelector<HTMLInputElement>('.public-url-section input')?.value;
  }

  afterEach(() => {
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined) });
  });

  it('shows the URL under the public URL of the backend, not the instance URL', async () => {
    const fixture = await render('https://eudiplo.example.com');

    expect(shownUrl(fixture)).toBe(
      'https://eudiplo.example.com/issuers/membership-demo/trust-list/membership-issuers'
    );
    expect(fixture.nativeElement.textContent).not.toContain('did not report its public URL');
    expect(
      (fixture.nativeElement as HTMLElement)
        .querySelector('button[mattooltip="Copy URL"]')
        ?.getAttribute('aria-label')
    ).toBe('Copy URL');
  });

  it('falls back to the instance URL with a warning when the backend reports no public URL', async () => {
    const fixture = await render(undefined);

    expect(shownUrl(fixture)).toBe(
      'http://eudiplo:3000/issuers/membership-demo/trust-list/membership-issuers'
    );
    expect(fixture.nativeElement.textContent).toContain('did not report its public URL');
  });

  it('shows the profile, the scheme information and what a list of an earlier release lacks', async () => {
    Object.assign(trustList, {
      profile: 'pid-providers',
      scheme: null,
      upgradeIssues: [{ path: 'scheme', code: 'TRUST_LIST_SCHEME_MISSING', message: 'Add it.' }],
    });
    try {
      const fixture = await render('https://eudiplo.example.com');
      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';

      expect(text).toContain('PID providers (ETSI TS 119 602 Annex D)');
      expect(text).toContain('This list needs an update');
      expect(text).toContain('Add it.');
      expect(text).toContain('No scheme information yet.');
    } finally {
      for (const key of ['profile', 'scheme', 'upgradeIssues']) {
        delete (trustList as Record<string, unknown>)[key];
      }
    }
  });

  it('shows the scheme information, with defaults marked, and the identifiers a list replaces', async () => {
    Object.assign(trustList, {
      profile: 'wallet-providers',
      scheme: {
        name: 'Example scheme',
        operatorAddress: {
          streetAddress: 'Example Street 1',
          country: 'DE',
          contactUri: 'trust@example.com',
          website: 'https://example.com/',
        },
        informationUri: 'https://example.com/scheme',
        legalNotice: 'Notice',
      },
      identifiers: { issuanceServiceType: 'https://rulebook.example/Issuance' },
    });
    try {
      const fixture = await render('https://eudiplo.example.com');
      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';

      expect(text).toContain('EU:Example scheme');
      expect(text).toContain('(default: the tenant name)');
      expect(text).toContain('Example Street 1, DE');
      expect(text).toContain(
        'https://eudiplo.example.com/issuers/membership-demo/trust-list/membership-issuers/versions (default)'
      );
      expect(text).toContain('Notice');
      expect(text).toContain('Issuance service type');
      expect(text).toContain('https://rulebook.example/Issuance');
    } finally {
      for (const key of ['profile', 'scheme', 'identifiers']) {
        delete (trustList as Record<string, unknown>)[key];
      }
    }
  });

  it('shows the wallet solution of each entity and labels the wallet providers of a mixed 10.x list', async () => {
    const info = {
      name: 'Provider',
      contactUri: 'info@example.com',
      website: 'https://e.example/',
    };
    Object.assign(trustList, {
      profile: 'eaa-providers',
      upgradeIssues: [{ path: 'entities', code: 'TRUST_LIST_PROFILE_MIXED', message: 'Split.' }],
      entityConfig: [
        { type: 'external', providerType: 'wallet-provider', info },
        {
          type: 'external',
          info,
          walletSolution: { name: 'Example Wallet', uniqueIdentifier: 'urn:example:wallet:1' },
        },
      ],
    });
    try {
      const fixture = await render('https://eudiplo.example.com');
      const element = fixture.nativeElement as HTMLElement;
      const tags = [...element.querySelectorAll('.tag.legacy')];
      expect(tags.map((tag) => tag.textContent?.trim())).toEqual(['Wallet provider (10.x)']);
      for (const header of element.querySelectorAll<HTMLElement>('mat-expansion-panel-header')) {
        header.click();
      }
      fixture.detectChanges();
      await fixture.whenStable();
      expect(element.textContent).toContain('Example Wallet');
      expect(element.textContent).toContain('urn:example:wallet:1');
    } finally {
      for (const key of ['profile', 'upgradeIssues']) {
        delete (trustList as Record<string, unknown>)[key];
      }
      trustList.entityConfig = [];
    }
  });
});

describe('TrustListShowComponent references', () => {
  const trustList = {
    id: 'membership-issuers',
    tenantId: 'membership-demo',
    description: 'Membership issuers',
    entityConfig: [],
  };
  // Names the list by trustListId, as the schema form writes it.
  const referencing = {
    id: 'membership',
    description: 'Membership card',
    schemaMeta: { trustedAuthorities: [{ trustListId: trustList.id }] },
  };
  const unrelated = { id: 'pid', description: 'PID', schemaMeta: { trustedAuthorities: [] } };
  // Another list whose id starts with the id of this one.
  const otherListCard = {
    id: 'legacy-card',
    description: 'Legacy card',
    schemaMeta: {
      trustedAuthorities: [
        { frameworkType: 'etsi_tl', value: `<TENANT_URL>/trust-list/${trustList.id}-old` },
      ],
    },
  };

  /** A presentation config whose only credential query accepts issuers from these lists. */
  function presentationConfig(id: string, description: string, refs: object[]) {
    return {
      id,
      description,
      dcql_query: {
        credentials: [
          {
            id: 'card',
            format: 'dc+sd-jwt',
            meta: { vct_values: ['urn:membership'] },
            trusted_authorities: [{ type: 'etsi_tl', values: refs }],
          },
        ],
      },
    };
  }
  const checkById = presentationConfig('door-check', 'Door check', [{ trustListId: trustList.id }]);
  const checkByUrl = presentationConfig('age-check', 'Age check', [
    { url: `<TENANT_URL>/trust-list/${trustList.id}` },
  ]);
  // Another list whose id starts with the id of this one.
  const checkOtherList = presentationConfig('legacy-check', 'Legacy check', [
    { url: `https://eudiplo.example.com/issuers/membership-demo/trust-list/${trustList.id}-old` },
  ]);

  async function render(
    roles: Role[],
    loaders: {
      credentialConfigs?: () => Promise<unknown[]>;
      presentationConfigs?: () => Promise<unknown[]>;
      issuanceConfig?: () => Promise<unknown>;
      /**
       * What the issuer metadata tells about the issuance configuration: stored (the default),
       * none stored (false) or nothing ('unknown').
       */
      issuanceConfigStored?: boolean | 'unknown';
    } = {}
  ) {
    serveTrustList(trustList);
    const load = vi.fn(loaders.credentialConfigs ?? (async () => []));
    const loadPresentations = vi.fn(loaders.presentationConfigs ?? (async () => []));
    await TestBed.configureTestingModule({
      imports: [TrustListShowComponent],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { paramMap: convertToParamMap({ id: trustList.id }) } },
        },
        { provide: ApiService, useValue: { getBaseUrl: () => undefined, sessionEnded$: NEVER } },
        { provide: FrontendConfigService, useValue: { getConfig: async () => undefined } },
        { provide: CredentialConfigService, useValue: { loadConfigurations: load } },
        {
          provide: PresentationManagementService,
          useValue: { loadConfigurations: loadPresentations },
        },
        {
          provide: JwtService,
          useValue: {
            hasRole: (role: Role | Role[]) =>
              [role].flat().some((r) => effectiveRoles(roles).includes(r)),
            canUseConfigPortability: () => false,
            getTenantId: () => 'tenant',
          },
        },
      ],
    }).compileComponents();
    // The real service decides whether the issuance configuration is read at all.
    const stored = loaders.issuanceConfigStored ?? true;
    answerIssuerMetadata(TestBed.inject(IssuanceConfigService), stored);
    vi.spyOn(TestBed.inject(IssuanceConfigService), 'getConfig').mockImplementation(
      (loaders.issuanceConfig ?? (async () => undefined)) as never
    );

    const fixture = TestBed.createComponent(TrustListShowComponent);
    fixture.detectChanges();
    return { fixture, load, loadPresentations };
  }

  /** The card with this title, once its text contains `expected`. */
  async function referencesCard(
    fixture: ComponentFixture<TrustListShowComponent>,
    expected: string,
    title = 'Referenced by Credential Configs'
  ): Promise<Element> {
    let card: Element | undefined;
    await vi.waitFor(() => {
      fixture.detectChanges();
      const cards = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('mat-card'));
      card = cards.find((c) => c.querySelector('mat-card-title')?.textContent?.trim() === title);
      expect(card?.textContent).toContain(expected);
    });
    return card!;
  }

  async function referencesText(
    fixture: ComponentFixture<TrustListShowComponent>,
    expected: string,
    title?: string
  ): Promise<string> {
    return (await referencesCard(fixture, expected, title)).textContent ?? '';
  }

  const presentationsTitle = 'Referenced by Verification Configs';

  afterEach(() => {
    vi.restoreAllMocks();
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined) });
  });

  /** The notice above the header that a side the caller does not manage references the list. */
  async function otherSideNotice(
    fixture: ComponentFixture<TrustListShowComponent>
  ): Promise<string | undefined> {
    // Both reference lookups have ended once their cards no longer say "Loading".
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('Loading');
    });
    return (fixture.nativeElement as HTMLElement)
      .querySelector('app-restriction-notice [role="status"] span')
      ?.textContent?.trim();
  }

  it('says before the edit that verification configs of the side the caller does not manage reference the list', async () => {
    const { fixture } = await render(['issuance:manage', 'presentation:read'], {
      credentialConfigs: async () => [referencing],
      presentationConfigs: async () => [checkById, checkByUrl],
    });

    expect(await otherSideNotice(fixture)).toBe(
      'This trust list is used for presentations (2 verification configs), so changing it also needs the presentation:manage role, which you do not have. tenant:admin includes it.'
    );
  });

  it('says so for a credential config when the caller manages only the presentation side', async () => {
    const { fixture } = await render(['presentation:manage', 'issuance:read'], {
      credentialConfigs: async () => [referencing],
    });

    expect(await otherSideNotice(fixture)).toBe(
      'This trust list is used for issuance (1 credential config), so changing it also needs the issuance:manage role, which you do not have. tenant:admin includes it.'
    );
  });

  it('says so for the issuance configuration, which checks wallet attestations against the list', async () => {
    const byId = await render(['presentation:manage', 'issuance:read'], {
      issuanceConfig: async () => ({ walletProviderTrustLists: [{ trustListId: trustList.id }] }),
    });
    expect(await otherSideNotice(byId.fixture)).toBe(
      'This trust list is used for issuance (the issuance configuration), so changing it also needs the issuance:manage role, which you do not have. tenant:admin includes it.'
    );
    TestBed.resetTestingModule();

    const ofServer = await render(['presentation:manage', 'issuance:read'], {
      credentialConfigs: async () => [referencing],
      issuanceConfig: async () => ({
        authorizationServers: [
          {
            walletProviderTrustLists: [{ url: `<TENANT_URL>/trust-list/${trustList.id}` }],
          },
        ],
      }),
    });
    expect(await otherSideNotice(ofServer.fixture)).toContain(
      '(1 credential config and the issuance configuration)'
    );
  });

  it('shows no notice when the issuance configuration cannot be loaded or names another list', async () => {
    const failed = await render(['presentation:manage', 'issuance:read'], {
      issuanceConfig: async () => {
        throw new Error('down');
      },
    });
    expect(await otherSideNotice(failed.fixture)).toBeUndefined();
    TestBed.resetTestingModule();

    const other = await render(['presentation:manage', 'issuance:read'], {
      issuanceConfig: async () => ({ walletProviderTrustLists: [{ trustListId: 'other-list' }] }),
    });
    expect(await otherSideNotice(other.fixture)).toBeUndefined();
  });

  it('shows no such notice to a caller who manages the sides that reference the list, or only reads', async () => {
    const loaders = {
      credentialConfigs: async () => [referencing],
      presentationConfigs: async () => [checkById],
    };
    const both = await render(['tenant:admin'], loaders);
    expect(await otherSideNotice(both.fixture)).toBeUndefined();
    TestBed.resetTestingModule();

    const ownSide = await render(['issuance:manage', 'presentation:read'], {
      credentialConfigs: loaders.credentialConfigs,
    });
    expect(await otherSideNotice(ownSide.fixture)).toBeUndefined();
    TestBed.resetTestingModule();

    // A reader changes nothing: Edit is locked and names the role.
    const reader = await render(['issuance:read', 'presentation:read'], loaders);
    expect(await otherSideNotice(reader.fixture)).toBeUndefined();
  });

  it('says what a reference it cannot see would mean for a change', async () => {
    const { fixture } = await render(['issuance:manage']);

    const text = await referencesText(
      fixture,
      'You need the presentation:read role',
      presentationsTitle
    );
    expect(text.replace(/\s+/g, ' ')).toContain(
      'If one does, changing the list also needs the presentation:manage role.'
    );
    expect(await otherSideNotice(fixture)).toBeUndefined();
  });

  it('says the same for the issuance side, whose issuance configuration it cannot see either', async () => {
    const { fixture } = await render(['presentation:manage']);

    const text = await referencesText(fixture, 'You need the issuance:read role');
    expect(text.replace(/\s+/g, ' ')).toContain(
      'to see which credential configs reference this trust list, and whether the issuance configuration does. If one does, changing the list also needs the issuance:manage role.'
    );
    // Said once, and without a link to a page this role cannot open.
    expect(text).not.toContain('does not read the issuance configuration');
    const card = await referencesCard(fixture, 'You need the issuance:read role');
    expect(card.querySelector('a')).toBeNull();
  });

  it('does not tell a reader what a change would need', async () => {
    const { fixture } = await render(['issuance:read']);

    const text = await referencesText(
      fixture,
      'You need the presentation:read role',
      presentationsTitle
    );
    expect(text).not.toContain('also needs');
  });

  it('lists the issuance configuration that checks wallet attestations against the list, and keeps Delete from asking', async () => {
    const { fixture } = await render(['presentation:manage', 'issuance:read'], {
      issuanceConfig: async () => ({ walletProviderTrustLists: [{ trustListId: trustList.id }] }),
    });

    const card = await referencesCard(
      fixture,
      'Issuance configuration (wallet and key attestations)'
    );
    expect(card.querySelector('a[aria-label="Open issuance configuration"]')).not.toBeNull();
    // The row says what references the list, so the card does not claim that nothing does.
    expect(card.textContent).not.toContain('No credential configs');

    const confirm = vi.spyOn(globalThis, 'confirm');
    const snackBar = vi.spyOn(fixture.debugElement.injector.get(MatSnackBar), 'open');
    fixture.componentInstance.delete();

    expect(confirm).not.toHaveBeenCalled();
    expect(snackBar).toHaveBeenCalledWith(
      'Trust list "Membership issuers" (membership-issuers) is still referenced by' +
        ' the issuance configuration. Remove these references before deleting it.',
      'Close',
      expect.anything()
    );
  });

  it('names every kind of reference in one list when Delete is kept from asking', async () => {
    const { fixture } = await render(['presentation:manage', 'issuance:read'], {
      credentialConfigs: async () => [referencing],
      presentationConfigs: async () => [checkById],
      issuanceConfig: async () => ({ walletProviderTrustLists: [{ trustListId: trustList.id }] }),
    });
    await referencesCard(fixture, 'Issuance configuration (wallet and key attestations)');
    await referencesCard(fixture, 'Door check', presentationsTitle);

    const snackBar = vi.spyOn(fixture.debugElement.injector.get(MatSnackBar), 'open');
    fixture.componentInstance.delete();

    expect(snackBar.mock.lastCall?.[0]).toBe(
      'Trust list "Membership issuers" (membership-issuers) is still referenced by' +
        ' 1 credential config, the issuance configuration and 1 verification config.' +
        ' Remove these references before deleting it.'
    );
  });

  // Such a caller's read stores nothing, so a proxy in front of the issuer metadata costs no answer.
  it('lists the issuance configuration for a caller who does not manage it when it cannot tell whether one is stored', async () => {
    const issuanceConfig = vi.fn(async () => ({
      walletProviderTrustLists: [{ trustListId: trustList.id }],
    }));
    const { fixture } = await render(['presentation:manage', 'issuance:read'], {
      issuanceConfig,
      issuanceConfigStored: 'unknown',
    });

    const card = await referencesCard(
      fixture,
      'Issuance configuration (wallet and key attestations)'
    );
    expect(card.querySelector('a[aria-label="Open issuance configuration"]')).not.toBeNull();
    expect(card.querySelector('app-issuance-config-not-read')).toBeNull();
    expect(issuanceConfig).toHaveBeenCalled();
  });

  const issuanceManagers = [['tenant:admin'], ['issuance:manage', 'presentation:read']] as Role[][];

  // Reading a stored issuance configuration stores nothing, also with issuance:manage.
  it('lists a stored issuance configuration that checks against the list for a caller who manages the issuance side, and keeps Delete from asking', async () => {
    for (const roles of issuanceManagers) {
      const issuanceConfig = vi.fn(async () => ({
        walletProviderTrustLists: [{ trustListId: trustList.id }],
      }));
      const { fixture } = await render(roles, { issuanceConfig });

      const card = await referencesCard(
        fixture,
        'Issuance configuration (wallet and key attestations)'
      );
      expect(issuanceConfig).toHaveBeenCalledOnce();
      expect(card.querySelector('app-issuance-config-not-read')).toBeNull();

      const confirm = vi.spyOn(globalThis, 'confirm');
      const snackBar = vi.spyOn(fixture.debugElement.injector.get(MatSnackBar), 'open');
      fixture.componentInstance.delete();

      expect(confirm).not.toHaveBeenCalled();
      expect(snackBar.mock.lastCall?.[0]).toBe(
        'Trust list "Membership issuers" (membership-issuers) is still referenced by' +
          ' the issuance configuration. Remove these references before deleting it.'
      );
      vi.restoreAllMocks();
      TestBed.resetTestingModule();
    }
  });

  // GET /api/issuer/config stores the default configuration for a caller with issuance:manage.
  it('does not read the issuance configuration of a tenant that has none for a caller who manages the issuance side: it references no list', async () => {
    const issuanceConfig = vi.fn(async () => ({
      walletProviderTrustLists: [{ trustListId: trustList.id }],
    }));
    for (const roles of issuanceManagers) {
      const { fixture } = await render(roles, { issuanceConfig, issuanceConfigStored: false });
      const text = await referencesText(
        fixture,
        'The issuance configuration does not check wallet and key attestations against this list.'
      );
      expect(text).not.toContain('could not find out');
      TestBed.resetTestingModule();
    }

    expect(issuanceConfig).not.toHaveBeenCalled();
  });

  it('does not read the issuance configuration for a caller who manages the issuance side when it cannot tell whether one is stored', async () => {
    const issuanceConfig = vi.fn(async () => ({
      walletProviderTrustLists: [{ trustListId: trustList.id }],
    }));
    for (const roles of issuanceManagers) {
      const { fixture } = await render(roles, { issuanceConfig, issuanceConfigStored: 'unknown' });
      const text = await referencesText(fixture, 'could not find out');
      expect(text).not.toContain('Issuance configuration (wallet');
      // The page says what it leaves out, and where to look.
      expect(text.replace(/\s+/g, ' ')).toContain(
        'This page could not find out whether the tenant has an issuance configuration, because the backend did not answer the request for the issuer metadata of the tenant (a proxy has to let /.well-known/openid-credential-issuer through). So with the issuance:manage role it did not read the configuration: that would create a default one for a tenant that has none, and so does opening Issuer Settings. To see whether it checks wallet and key attestations against this list (wallet provider trust lists on the Trust tab, or of an authorization server on the Wallet access tab), open Issuer Settings and choose Edit (in guided setup, then Show all settings).'
      );
      TestBed.resetTestingModule();
    }

    expect(issuanceConfig).not.toHaveBeenCalled();
  });

  it('lists the credential configs that reference the list', async () => {
    const { fixture } = await render(['issuance:manage'], {
      credentialConfigs: async () => [referencing, unrelated, otherListCard],
    });

    const card = await referencesCard(fixture, 'Membership card');
    expect(card.textContent).not.toContain('PID');
    expect(card.textContent).not.toContain('Legacy card');
    const link = card.querySelector('a');
    expect(link?.getAttribute('href')).toBe('/credential-config/membership');
    expect(link?.getAttribute('aria-label')).toBe('Open credential config Membership card');
  });

  // GET /api/issuer/credentials needs issuance:read; "none" would invite deleting a used list.
  it('tells verifier admins that they cannot see the credential config references', async () => {
    const { fixture, load } = await render(['presentation:manage'], {
      credentialConfigs: async () => [referencing],
    });

    const text = await referencesText(fixture, 'You need the issuance:read role');
    expect(text).not.toContain('No credential configs');
    expect(load).not.toHaveBeenCalled();
  });

  it('says it is loading instead of claiming that no config uses the list', async () => {
    const { fixture } = await render(['issuance:manage'], {
      credentialConfigs: () => new Promise(() => undefined),
    });

    const text = await referencesText(fixture, 'Loading credential configs');
    expect(text).not.toContain('No credential configs');
    // <output> is a status live region, so screen readers announce the loading state.
    const output = (fixture.nativeElement as HTMLElement).querySelector('output');
    expect(output?.textContent?.trim()).toBe('Loading credential configs…');
  });

  it('reports a failed load instead of claiming that no config uses the list', async () => {
    const { fixture } = await render(['issuance:manage'], {
      credentialConfigs: async () => {
        throw new Error('503');
      },
    });

    const text = await referencesText(fixture, 'Could not load the credential configs');
    expect(text).not.toContain('No credential configs');
  });

  it('lists and links the verification configs that accept issuers from the list', async () => {
    const { fixture } = await render(['presentation:manage'], {
      presentationConfigs: async () => [checkById, checkByUrl, checkOtherList],
    });

    const card = await referencesCard(fixture, 'Door check', presentationsTitle);
    expect(card.textContent).toContain('Age check');
    expect(card.textContent).not.toContain('Legacy check');
    const links = Array.from(card.querySelectorAll('a')).map((a) => a.getAttribute('href'));
    expect(links).toEqual(['/presentation-config/door-check', '/presentation-config/age-check']);
    expect(card.querySelector('a')?.getAttribute('aria-label')).toBe(
      'Open verification config Door check'
    );
  });

  it('says that no verification config references the list', async () => {
    const { fixture } = await render(['presentation:manage'], {
      presentationConfigs: async () => [checkOtherList],
    });

    const text = await referencesText(
      fixture,
      'No verification configs reference this trust list.',
      presentationsTitle
    );
    expect(text).not.toContain('Legacy check');
  });

  // GET /api/verifier/config admits presentation:read, which presentation:request includes.
  it('reads the verification configs with presentation:read', async () => {
    const { fixture, loadPresentations } = await render(['issuance:manage', 'presentation:read'], {
      presentationConfigs: async () => [checkById],
    });

    await referencesCard(fixture, 'Door check', presentationsTitle);
    expect(loadPresentations).toHaveBeenCalledOnce();
  });

  it('tells issuer admins that they cannot see the verification config references', async () => {
    const { fixture, loadPresentations } = await render(['issuance:manage'], {
      presentationConfigs: async () => [checkById],
    });

    const text = await referencesText(
      fixture,
      'You need the presentation:read role',
      presentationsTitle
    );
    expect(text).not.toContain('No verification configs');
    expect(loadPresentations).not.toHaveBeenCalled();
  });

  it('says it is loading the verification configs instead of claiming that none uses the list', async () => {
    const { fixture } = await render(['presentation:manage'], {
      presentationConfigs: () => new Promise(() => undefined),
    });

    const card = await referencesCard(fixture, 'Loading verification configs', presentationsTitle);
    expect(card.textContent).not.toContain('No verification configs');
    expect(card.querySelector('output')?.textContent?.trim()).toBe('Loading verification configs…');
  });

  it('reports a failed verification config load instead of claiming that none uses the list', async () => {
    const { fixture } = await render(['presentation:manage'], {
      presentationConfigs: async () => {
        throw new Error('503');
      },
    });

    const card = await referencesCard(
      fixture,
      'Could not load the verification configs',
      presentationsTitle
    );
    expect(card.textContent).not.toContain('No verification configs');
    expect(card.querySelector('[role="alert"]')).not.toBeNull();
  });

  describe('delete question', () => {
    function askedQuestion(fixture: ComponentFixture<TrustListShowComponent>): string {
      const confirm = vi.spyOn(globalThis, 'confirm').mockReturnValue(false);
      fixture.componentInstance.delete();
      expect(confirm).toHaveBeenCalledOnce();
      return confirm.mock.calls[0][0] as string;
    }

    /** Answers DELETE with `status` and records it; other requests as `serveTrustList`. */
    function answerDelete(status: number, body?: object): string[] {
      const deletes: string[] = [];
      client.setConfig({
        fetch: async (request: RequestInfo | URL) => {
          const req = request instanceof Request ? request : new Request(String(request));
          if (req.method === 'DELETE') {
            deletes.push(req.url);
            return new Response(body ? JSON.stringify(body) : null, {
              status,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          const list = new URL(req.url).pathname.endsWith('/versions') ? [] : trustList;
          return new Response(JSON.stringify(list), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        },
      });
      return deletes;
    }

    // The backend refuses to delete a list that configs reference; the page says so up front.
    it('does not ask or send the delete while configs it sees reference the list', async () => {
      const { fixture } = await render(['issuance:manage', 'presentation:manage'], {
        credentialConfigs: async () => [referencing, unrelated],
        presentationConfigs: async () => [checkById, checkByUrl],
      });
      await referencesCard(fixture, 'Age check', presentationsTitle);
      await referencesCard(fixture, 'Membership card');
      const deletes = answerDelete(204);
      const confirm = vi.spyOn(globalThis, 'confirm');
      // MatSnackBarModule in the component's imports provides its own MatSnackBar.
      const snackBar = vi.spyOn(fixture.debugElement.injector.get(MatSnackBar), 'open');

      fixture.componentInstance.delete();
      await fixture.whenStable();

      expect(confirm).not.toHaveBeenCalled();
      expect(deletes).toEqual([]);
      expect(snackBar).toHaveBeenCalledWith(
        'Trust list "Membership issuers" (membership-issuers) is still referenced by' +
          ' 1 credential config and 2 verification configs. Remove these references before' +
          ' deleting it.',
        'Close',
        expect.anything()
      );
    });

    it('names the references it sees even when it cannot read the other kind', async () => {
      const { fixture } = await render(['presentation:manage'], {
        presentationConfigs: async () => [checkById],
      });
      await referencesCard(fixture, 'Door check', presentationsTitle);
      const confirm = vi.spyOn(globalThis, 'confirm');
      const snackBar = vi.spyOn(fixture.debugElement.injector.get(MatSnackBar), 'open');

      fixture.componentInstance.delete();

      expect(confirm).not.toHaveBeenCalled();
      expect(snackBar).toHaveBeenCalledWith(
        'Trust list "Membership issuers" (membership-issuers) is still referenced by' +
          ' 1 verification config. Remove these references before deleting it.',
        'Close',
        expect.anything()
      );
    });

    // References it cannot see (a role, a failed load, the issuance configuration) are the
    // backend's to report.
    it('asks for a list it sees no references to and says the backend refuses used lists', async () => {
      const { fixture } = await render(['presentation:manage'], {
        presentationConfigs: async () => {
          throw new Error('503');
        },
      });
      await referencesCard(fixture, 'Could not load the verification configs', presentationsTitle);

      expect(askedQuestion(fixture)).toBe(
        'Delete trust list "Membership issuers" (membership-issuers)? If a configuration still' +
          ' references it, the delete is refused and the configurations are named.' +
          ' This cannot be undone.'
      );
    });

    it('names a list without description by its id', async () => {
      const { fixture } = await render(['issuance:manage']);
      await referencesCard(fixture, 'No credential configs');
      fixture.componentInstance.trustList!.description = undefined;

      expect(askedQuestion(fixture)).toMatch(/^Delete trust list "membership-issuers"\? /);
    });

    it('loads the references again when the backend refuses the delete', async () => {
      let presentationConfigs: unknown[] = [];
      const { fixture, loadPresentations } = await render(['presentation:manage'], {
        presentationConfigs: async () => presentationConfigs,
      });
      await referencesCard(fixture, 'No verification configs', presentationsTitle);
      // Another admin adds a reference after the page loaded.
      presentationConfigs = [checkById];
      const deletes = answerDelete(409, {
        statusCode: 409,
        errorCode: 'TRUST_LIST_IN_USE',
        message: 'Trust list "membership-issuers" is still referenced by 1 presentation config.',
        references: [{ kind: 'PresentationConfig', id: 'door-check' }],
      });
      vi.spyOn(globalThis, 'confirm').mockReturnValue(true);

      fixture.componentInstance.delete();

      await referencesCard(fixture, 'Door check', presentationsTitle);
      expect(deletes).toHaveLength(1);
      expect(loadPresentations).toHaveBeenCalledTimes(2);
      expect(fixture.componentInstance.deleting).toBe(false);
    });

    it('replaces a failed load with the references after a refused delete', async () => {
      let fail = true;
      const { fixture } = await render(['presentation:manage'], {
        presentationConfigs: async () => {
          if (fail) throw new Error('503');
          return [checkById];
        },
      });
      await referencesCard(fixture, 'Could not load the verification configs', presentationsTitle);
      fail = false;
      answerDelete(409, {
        statusCode: 409,
        errorCode: 'TRUST_LIST_IN_USE',
        message: 'Trust list "membership-issuers" is still referenced by 1 presentation config.',
        references: [{ kind: 'PresentationConfig', id: 'door-check' }],
      });
      vi.spyOn(globalThis, 'confirm').mockReturnValue(true);

      fixture.componentInstance.delete();

      const card = await referencesCard(fixture, 'Door check', presentationsTitle);
      expect(card.textContent).not.toContain('Could not load');
    });

    it('does not reload the references when the delete fails for another reason', async () => {
      const { fixture, loadPresentations } = await render(['presentation:manage']);
      await referencesCard(fixture, 'No verification configs', presentationsTitle);
      answerDelete(500, { statusCode: 500, message: 'Internal Server Error' });
      vi.spyOn(globalThis, 'confirm').mockReturnValue(true);
      const snackBar = vi.spyOn(fixture.debugElement.injector.get(MatSnackBar), 'open');

      fixture.componentInstance.delete();

      await vi.waitFor(() => expect(fixture.componentInstance.deleting).toBe(false));
      expect(snackBar).toHaveBeenCalled();
      expect(loadPresentations).toHaveBeenCalledTimes(1);
    });

    it('does not send a second delete while one runs', async () => {
      const { fixture } = await render(['issuance:manage']);
      await referencesCard(fixture, 'No credential configs');
      const deletes: string[] = [];
      client.setConfig({
        fetch: async (request: RequestInfo | URL) => {
          deletes.push(String(request instanceof Request ? request.url : request));
          return new Promise<Response>(() => undefined);
        },
      });
      vi.spyOn(globalThis, 'confirm').mockReturnValue(true);

      fixture.componentInstance.delete();
      fixture.componentInstance.delete();

      await vi.waitFor(() => expect(deletes).toHaveLength(1));
      expect(fixture.componentInstance.deleting).toBe(true);
    });

    it('says that the issuance configuration could not be checked, and looks again after a refused delete', async () => {
      let fail = true;
      const issuanceConfig = vi.fn(async () => {
        if (fail) throw new Error('503');
        return { walletProviderTrustLists: [{ trustListId: trustList.id }] };
      });
      const { fixture } = await render(['presentation:manage', 'issuance:read'], {
        issuanceConfig,
      });
      await referencesText(
        fixture,
        'Could not check whether the issuance configuration references this trust list.'
      );
      expect(await otherSideNotice(fixture)).toBeUndefined();

      fail = false;
      answerDelete(409, {
        statusCode: 409,
        errorCode: 'TRUST_LIST_IN_USE',
        message:
          'Trust list "membership-issuers" is still referenced by the issuance configuration.',
        references: [{ kind: 'IssuanceConfig' }],
      });
      vi.spyOn(globalThis, 'confirm').mockReturnValue(true);
      fixture.componentInstance.delete();

      await referencesCard(fixture, 'Issuance configuration (wallet and key attestations)');
      expect(issuanceConfig).toHaveBeenCalledTimes(2);
    });
  });
});

describe('TrustListShowComponent delete', () => {
  const trustList = { id: 'membership-issuers', tenantId: 'membership-demo', entityConfig: [] };
  const refusal = {
    statusCode: 409,
    errorCode: 'TRUST_LIST_IN_USE',
    message:
      'Trust list "membership-issuers" is still referenced by 1 presentation config ("membership"). Remove these references before deleting the trust list.',
    references: [{ kind: 'PresentationConfig', id: 'membership' }],
  };

  /**
   * Serves the list and answers its DELETE with `status` and `body`, or not at
   * all with `'never'`. Returns the URLs of the DELETE requests.
   */
  function serve(status: number | 'never', body?: object): string[] {
    const deletes: string[] = [];
    client.setConfig({
      fetch: async (request: RequestInfo | URL) => {
        const req = request instanceof Request ? request : new Request(String(request));
        if (req.method === 'DELETE') {
          deletes.push(req.url);
          if (status === 'never') return new Promise<Response>(() => undefined);
          return body
            ? new Response(JSON.stringify(body), {
                status,
                headers: { 'Content-Type': 'application/json' },
              })
            : new Response(null, { status });
        }
        const list = new URL(req.url).pathname.endsWith('/versions') ? [] : trustList;
        return new Response(JSON.stringify(list), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });
    return deletes;
  }

  async function render() {
    await TestBed.configureTestingModule({
      imports: [TrustListShowComponent],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { paramMap: convertToParamMap({ id: trustList.id }) } },
        },
        { provide: ApiService, useValue: { getBaseUrl: () => undefined, sessionEnded$: NEVER } },
        { provide: FrontendConfigService, useValue: { getConfig: async () => undefined } },
        { provide: CredentialConfigService, useValue: { loadConfigurations: async () => [] } },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(TrustListShowComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.trustList).toBeDefined());
    // MatSnackBarModule in the component's imports provides its own MatSnackBar.
    const snackBar = vi.spyOn(fixture.debugElement.injector.get(MatSnackBar), 'open');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    return { fixture, component: fixture.componentInstance, snackBar, navigate };
  }

  afterEach(() => {
    vi.restoreAllMocks();
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined) });
  });

  it("shows the backend's reason when the list is still referenced, and stays on the page", async () => {
    serve(409, refusal);
    const { component, snackBar, navigate } = await render();
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    component.delete();

    await vi.waitFor(() =>
      expect(snackBar).toHaveBeenCalledWith(
        `Error deleting trust list: ${refusal.message}`,
        'Close',
        expect.anything()
      )
    );
    expect(navigate).not.toHaveBeenCalled();
  });

  it('keeps the refusal that names the references on the page until the next delete', async () => {
    const kept = `The last delete was refused: ${refusal.message}`;
    serve(409, refusal);
    const { fixture, component, snackBar } = await render();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const text = () => {
      fixture.detectChanges();
      return (fixture.nativeElement as HTMLElement).textContent;
    };

    component.delete();
    await vi.waitFor(() => expect(text()).toContain(kept));
    // Above both cards, as the refusal can name configurations of either.
    const page = fixture.nativeElement as HTMLElement;
    expect(page.querySelector('p.refusal')?.textContent).toContain(kept);
    expect(page.querySelector('.references p.refusal')).toBeNull();

    // A declined question starts no delete, so the answer to the last one stays.
    confirm.mockReturnValueOnce(false);
    component.delete();
    expect(text()).toContain(kept);

    // Another failure says nothing about the references.
    serve(500, { statusCode: 500, message: 'Internal server error' });
    component.delete();
    await vi.waitFor(() =>
      expect(snackBar).toHaveBeenLastCalledWith(
        'Error deleting trust list: Internal server error',
        'Close',
        expect.anything()
      )
    );
    expect(text()).not.toContain('The last delete was refused');
  });

  it('keeps Delete focusable while the list is deleted: a second click sends one request', async () => {
    const deletes = serve('never');
    const { fixture } = await render();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fixture.detectChanges();
    const remove = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      'button[aria-label="Delete list"]'
    )!;
    // Clicks are held back until the ownership lookup of the managed resource has answered.
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(remove.getAttribute('aria-busy')).toBeNull();
    });
    expectAvailable(fixture, remove, 'Delete list');

    remove.click();
    fixture.detectChanges();
    remove.click();
    fixture.detectChanges();

    await vi.waitFor(() => expect(deletes).toHaveLength(1));
    expect(confirm).toHaveBeenCalledOnce();
    expectUnavailable(fixture, remove, 'Deleting the trust list…');
  });

  it('returns to the list after deleting', async () => {
    serve(204);
    const { component, snackBar, navigate } = await render();
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    component.delete();

    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith(['/trust-list']));
    expect(snackBar).toHaveBeenCalledWith('Trust list deleted', 'Close', { duration: 3000 });
  });
});

describe('TrustListShowComponent download', () => {
  const trustList = {
    id: 'membership-issuers',
    tenantId: 'membership-demo',
    description: 'Issuers accepted for membership checks',
    entityConfig: [],
  };

  async function render(
    downloadWithFeedback: ConfigDocumentService['downloadWithFeedback'],
    isDownloading: ConfigDocumentService['isDownloading'] = () => false
  ) {
    serveTrustList(trustList);
    await TestBed.configureTestingModule({
      imports: [TrustListShowComponent],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { paramMap: convertToParamMap({ id: trustList.id }) } },
        },
        { provide: ApiService, useValue: { getBaseUrl: () => undefined, sessionEnded$: NEVER } },
        { provide: FrontendConfigService, useValue: { getConfig: async () => undefined } },
        { provide: CredentialConfigService, useValue: { loadConfigurations: async () => [] } },
        {
          provide: ConfigDocumentService,
          useValue: { downloadWithFeedback, isDownloading },
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(TrustListShowComponent);
    fixture.detectChanges();
    let button: HTMLButtonElement | null = null;
    await vi.waitFor(() => {
      fixture.detectChanges();
      button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
        'button[aria-label="Download configuration"]'
      );
      expect(button).not.toBeNull();
    });
    return button as unknown as HTMLButtonElement;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined) });
  });

  it('names the header actions like their tooltips', async () => {
    const button = await render(vi.fn());
    const header = button.parentElement as HTMLElement;

    expect([...header.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(
      ['Edit list', 'Download configuration', 'Delete list']
    );
  });

  it('downloads the configuration of the list', async () => {
    const downloadWithFeedback = vi.fn().mockResolvedValue(undefined);
    const button = await render(downloadWithFeedback);

    button.click();

    expect(downloadWithFeedback).toHaveBeenCalledWith('TrustList', trustList.id);
  });
  it('disables the download while the document of the list is being downloaded', async () => {
    const button = await render(vi.fn(), (kind, id) => kind === 'TrustList' && id === trustList.id);

    expect(button.getAttribute('aria-disabled')).toBe('true');
  });
});

describe('TrustListShowComponent loading the list', () => {
  const trustList = {
    id: 'membership-issuers',
    tenantId: 'membership-demo',
    description: 'Issuers accepted for membership checks',
    entityConfig: [],
  };

  /** Opens the page under its real route, so relative links resolve as in the app. */
  async function render(): Promise<RouterTestingHarness> {
    await TestBed.configureTestingModule({
      imports: [TrustListShowComponent],
      providers: [
        provideRouter([{ path: 'trust-list/:id', component: TrustListShowComponent }]),
        { provide: ApiService, useValue: { getBaseUrl: () => undefined, sessionEnded$: NEVER } },
        { provide: FrontendConfigService, useValue: { getConfig: async () => undefined } },
        { provide: CredentialConfigService, useValue: { loadConfigurations: async () => [] } },
      ],
    }).compileComponents();

    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/trust-list/${trustList.id}`, TrustListShowComponent);
    return harness;
  }

  function retryButton(harness: RouterTestingHarness): HTMLButtonElement | undefined {
    return [
      ...harness.routeNativeElement!.querySelectorAll<HTMLButtonElement>('app-load-error button'),
    ].find((button) => button.textContent?.includes('Retry'));
  }

  afterEach(() => {
    vi.restoreAllMocks();
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined) });
  });

  it('says it is loading while the list is requested', async () => {
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined) });
    const page = (await render()).routeNativeElement!;

    // <output> is a status live region, so screen readers announce the loading state.
    expect(page.querySelector('output')?.textContent?.trim()).toBe('Loading trust list…');
    expect(page.querySelector('app-load-error')).toBeNull();
  });

  it('leads back to the list while the list is still loading', async () => {
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined) });
    const back = (await render()).routeNativeElement!.querySelector('a.back-link');

    expect(back?.textContent?.trim()).toContain('Trust Lists');
    expect(back?.getAttribute('href')).toBe('/trust-list');
  });

  it('stays on the page and says why the list could not be loaded', async () => {
    serveTrustList(
      {
        statusCode: 404,
        message: 'Trust list membership-issuers not found',
      },
      404
    );
    const navigate = vi.spyOn(Router.prototype, 'navigate');
    const harness = await render();
    const page = harness.routeNativeElement!;

    await vi.waitFor(() => {
      harness.detectChanges();
      expect(page.querySelector('app-load-error [role="alert"]')?.textContent).toContain(
        'Failed to load trust list: Trust list membership-issuers not found'
      );
    });
    expect(page.querySelector('output')).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
    const back = page.querySelector('app-load-error a');
    expect(back?.textContent?.trim()).toBe('Back to the list');
    expect(back?.getAttribute('href')).toBe('/trust-list');
  });

  it('leaves the focus alone when the list loads on the first try', async () => {
    serveTrustList(trustList);
    const harness = await render();
    const page = harness.routeNativeElement!;

    await vi.waitFor(() => {
      harness.detectChanges();
      expect(page.querySelector('h2')?.textContent).toBe('Trust List Details');
    });
    await harness.fixture.whenRenderingDone();
    expect(document.activeElement).not.toBe(page.querySelector('h2'));
  });

  it('shows the list after a retry succeeds and focuses its heading', async () => {
    serveTrustList({ statusCode: 503, message: 'Service unavailable' }, 503);
    const harness = await render();
    const page = harness.routeNativeElement!;
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(retryButton(harness)).toBeDefined();
    });

    serveTrustList(trustList);
    const retry = retryButton(harness)!;
    retry.focus();
    retry.click();
    harness.detectChanges();
    expect(page.querySelector('app-load-error')).toBeNull();
    expect(page.querySelector('output')?.textContent?.trim()).toBe('Loading trust list…');

    await vi.waitFor(() => {
      harness.detectChanges();
      const heading = page.querySelector('h2');
      expect(heading?.textContent).toBe('Trust List Details');
      // The retry removed the focused Retry button with the error card.
      expect(document.activeElement).toBe(heading);
    });
    expect(page.querySelector('app-load-error')).toBeNull();
  });
});
