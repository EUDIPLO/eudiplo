import { ComponentFixture, TestBed } from '@angular/core/testing';
import { IssuanceConfigService } from '../../issuance/issuance-config/issuance-config.service';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ErrorStateMatcher } from '@angular/material/core';
import { MatExpansionPanel } from '@angular/material/expansion';
import { MatTooltip } from '@angular/material/tooltip';
import { By } from '@angular/platform-browser';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { client } from '@eudiplo/sdk-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigOwnershipService } from '../../config-portability/config-ownership.service';
import { PresentationManagementService } from '../../presentation/presentation-config/presentation-management.service';
import { JwtService } from '../../services/jwt.service';
import { effectiveRoles, type Role } from '../../services/role-grants';
import {
  OTHER_TEST_ROOT_CERTIFICATE_PEM,
  TEST_ROOT_CERTIFICATE_PEM,
} from '../../utils/certificate-validator.testing';
import { TrustListEditComponent } from './trust-list-edit.component';

describe('TrustListEditComponent', () => {
  let component: TrustListEditComponent;
  let fixture: ComponentFixture<TrustListEditComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TrustListEditComponent],
      providers: [provideRouter([])],
    }).compileComponents();

    fixture = TestBed.createComponent(TrustListEditComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

/** Scheme fields for tests that are not about them. */
const testScheme = {
  name: 'Test scheme',
  operatorAddress: {
    streetAddress: 'Example Street 1',
    country: 'DE',
    contactUri: 'operator@example.com',
    website: 'https://operator.example/',
  },
  informationUri: 'https://operator.example/scheme',
  policyUri: 'https://operator.example/policy',
};

describe('TrustListEditComponent save', () => {
  let snackBar: { open: ReturnType<typeof vi.fn> };
  let fetchStub: ReturnType<typeof vi.fn<typeof fetch>>;
  const fetchCalls = (method: string) =>
    fetchStub.mock.calls.filter(([input]) => (input as Request).method === method).length;

  beforeEach(() => {
    snackBar = { open: vi.fn() };
    fetchStub = vi.fn<typeof fetch>(async (input) => {
      const request = input as Request;
      const rejected = request.method === 'POST';
      return new Response(
        JSON.stringify(
          rejected
            ? {
                statusCode: 400,
                message: 'Validation failed',
                errors: [
                  { path: ['entities', 0, 'issuerCertPem'], message: 'Invalid PEM' },
                  { path: ['entities', 0, 'info', 'uri'], message: 'Invalid URL' },
                  { path: ['entities', 0, 'type'], message: 'Invalid option' },
                ],
              }
            : // The tenant's key chains: one can sign the trust list.
              [{ id: 'trust-list-signing', usageType: 'trustList' }]
        ),
        { status: rejected ? 400 : 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    client.setConfig({ fetch: fetchStub });
  });

  afterEach(() => {
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined) });
  });

  it('sends the e-mail address and web site, and no phone when it is empty', async () => {
    const component = new TrustListEditComponent(
      { snapshot: { paramMap: { get: () => null } } } as never,
      { navigate: vi.fn() } as never,
      snackBar as never,
      { get: () => ({ destroyed: true }) } as never,
      new ErrorStateMatcher()
    );
    component.ngOnInit();
    component.form.patchValue({ id: 'trust-list', scheme: testScheme });
    component.addExternalEntity();
    component.entitiesArray.at(0).patchValue({
      issuerCertPem: 'pem',
      revocationCertPem: 'pem',
      infoName: 'Example',
      infoContactUri: 'info@example.com',
      infoWebsite: 'https://example.com/',
    });

    await component.onSubmit();

    const post = fetchStub.mock.calls.find(([input]) => (input as Request).method === 'POST');
    const body = await (post?.[0] as Request).clone().json();
    expect(body.entities[0].info).toEqual({
      name: 'Example',
      lang: 'en',
      contactUri: 'info@example.com',
      website: 'https://example.com/',
    });
  });

  /** A create page with the scheme filled in and one external entity. */
  function createPage() {
    const component = new TrustListEditComponent(
      { snapshot: { paramMap: { get: () => null } } } as never,
      { navigate: vi.fn() } as never,
      snackBar as never,
      { get: () => ({ destroyed: true }) } as never,
      new ErrorStateMatcher()
    );
    component.ngOnInit();
    component.form.patchValue({ id: 'trust-list', scheme: testScheme });
    component.addExternalEntity();
    component.entitiesArray.at(0).patchValue({
      issuerCertPem: 'pem',
      revocationCertPem: 'pem',
      infoName: 'Example',
      infoContactUri: 'info@example.com',
      infoWebsite: 'https://example.com/',
    });
    return component;
  }

  async function sentBody(): Promise<Record<string, any>> {
    const post = fetchStub.mock.calls.find(([input]) => (input as Request).method === 'POST');
    return (post?.[0] as Request).clone().json();
  }

  it('sends the scheme, the profile and only the identifiers that are set', async () => {
    const component = createPage();
    component.form.patchValue({
      scheme: { policyKind: 'legalNotice', legalNotice: 'Notice' },
      identifiers: { issuanceServiceType: 'https://rulebook.example/SvcType/Issuance' },
    });

    await component.onSubmit();

    const body = await sentBody();
    expect(body['profile']).toBe('eaa-providers');
    expect(body['scheme']).toEqual({
      name: 'Test scheme',
      operatorAddress: testScheme.operatorAddress,
      informationUri: 'https://operator.example/scheme',
      legalNotice: 'Notice',
    });
    expect(body['identifiers']).toEqual({
      issuanceServiceType: 'https://rulebook.example/SvcType/Issuance',
    });
    expect(body['entities'][0]).not.toHaveProperty('walletSolution');
  });

  it('asks a wallet providers list for the Annex E fields and sends the wallet solution', async () => {
    const component = createPage();
    component.form.patchValue({
      profile: 'wallet-providers',
      scheme: { informationUri: 'https://operator.example/scheme' },
    });
    const entity = component.entitiesArray.at(0);

    for (const name of [
      'walletSolutionName',
      'walletSolutionUniqueIdentifier',
      'infoCountry',
      'infoPhone',
      'infoUri',
      'infoStreetAddress',
    ]) {
      expect(entity.get(name)?.hasError('required')).toBe(true);
    }
    await component.onSubmit();
    expect(fetchCalls('POST')).toBe(0);

    entity.patchValue({
      walletSolutionName: 'Example Wallet',
      walletSolutionUniqueIdentifier: 'urn:example:wallet:1',
      infoCountry: 'DE',
      infoPhone: '+49-30-1234567',
      infoUri: 'https://example.com/terms',
      infoStreetAddress: 'Example Street 1',
      infoMemberState: 'DE',
    });
    await component.onSubmit();

    const body = await sentBody();
    expect(body['profile']).toBe('wallet-providers');
    expect(body['identifiers']).toBeUndefined();
    expect(body['entities'][0].walletSolution).toEqual({
      name: 'Example Wallet',
      uniqueIdentifier: 'urn:example:wallet:1',
    });

    // Back to eaa-providers, the wallet solution is disabled and the phone optional again.
    component.form.patchValue({ profile: 'eaa-providers' });
    entity.patchValue({ walletSolutionName: '', infoPhone: '' });
    expect(entity.get('walletSolutionName')?.disabled).toBe(true);
    expect(entity.get('infoPhone')?.valid).toBe(true);
  });

  it('does not let hidden fields of another profile or policy kind block Save', async () => {
    const component = createPage();
    // Invalid in the identifiers, which only an eaa-providers list shows, and a policy URI that
    // the legal notice replaces.
    component.form.patchValue({ identifiers: { loteType: 'not a uri' } });
    component.form.patchValue({
      profile: 'pid-providers',
      scheme: {
        informationUri: 'https://operator.example/scheme',
        policyKind: 'legalNotice',
        policyUri: 'not a uri',
        legalNotice: 'Notice',
      },
    });
    component.entitiesArray.at(0).patchValue({
      infoCountry: 'DE',
      infoPhone: '+49-30-1234567',
      infoUri: 'https://example.com/terms',
      infoStreetAddress: 'Example Street 1',
      infoMemberState: 'DE',
      infoTradeName: 'VATDE-123456789',
      walletSolutionName: '',
    });
    expect(component.form.get('identifiers')?.disabled).toBe(true);
    expect(component.entitiesArray.at(0).get('walletSolutionName')?.disabled).toBe(true);

    await component.onSubmit();

    const body = await sentBody();
    expect(body['profile']).toBe('pid-providers');
    expect(body['identifiers']).toBeUndefined();
    expect(body['scheme']).toMatchObject({ legalNotice: 'Notice' });
    expect(body['scheme']).not.toHaveProperty('policyUri');
    expect(body['entities'][0].info.tradeName).toBe('VATDE-123456789');
    expect(body['entities'][0]).not.toHaveProperty('walletSolution');
  });

  it('asks every list for the scheme information URI and PID lists for the street address and Member State', () => {
    const component = createPage();
    component.form.patchValue({ scheme: { informationUri: '' } });
    expect(component.form.get('scheme.informationUri')?.hasError('required')).toBe(true);

    component.form.patchValue({ profile: 'pid-providers' });
    const entity = component.entitiesArray.at(0);
    expect(entity.get('infoStreetAddress')?.hasError('required')).toBe(true);
    expect(entity.get('infoMemberState')?.hasError('required')).toBe(true);
    entity.patchValue({ infoMemberState: 'EL' });
    expect(entity.get('infoMemberState')?.hasError('memberState')).toBe(true);
    entity.patchValue({ infoCountry: 'XX', infoUri: 'not a uri' });
    expect(entity.get('infoCountry')?.hasError('country')).toBe(true);
    expect(entity.get('infoUri')?.hasError('uri')).toBe(true);

    component.form.patchValue({ profile: 'eaa-providers' });
    expect(entity.get('infoMemberState')?.disabled).toBe(true);
    expect(entity.get('infoStreetAddress')?.valid).toBe(true);
  });

  it('refuses a scheme country the API does not accept and names the exceptions', () => {
    const component = createPage();
    const country = component.form.get('scheme.operatorAddress.country')!;
    country.setValue('XX');
    country.markAsTouched();
    expect(component.schemeCountryError()).toContain('"UK" for the United Kingdom');
    country.setValue('EL');
    expect(country.valid).toBe(true);
  });

  /** The sentence of the 403 for a list that a side the caller does not manage references. */
  const usedForPresentations =
    'Trust list "trust-list" is used for presentations, so this also needs the role presentation:manage.';

  it.each([
    // A new list can take another ID, so the form keeps no notice.
    ['a new list under an ID the other side references', null, 'POST', ''],
    ['an update of a list the other side references', 'trust-list', 'PUT', usedForPresentations],
  ])(
    'shows the refusal of %s, and keeps it on the form of a stored list',
    async (_, routeId, method, notice) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      fetchStub.mockImplementation(async (input) => {
        const refused = (input as Request).method === method;
        return new Response(
          JSON.stringify(
            refused
              ? {
                  statusCode: 403,
                  errorCode: 'REFERENCED_BY_OTHER_SIDE',
                  code: 'REFERENCED_BY_OTHER_SIDE',
                  message: usedForPresentations,
                }
              : [{ id: 'trust-list-signing', usageType: 'trustList' }]
          ),
          { status: refused ? 403 : 200, headers: { 'Content-Type': 'application/json' } }
        );
      });
      const navigate = vi.fn();
      const component = new TrustListEditComponent(
        { snapshot: { paramMap: { get: () => null } } } as never,
        { navigate } as never,
        snackBar as never,
        { get: () => ({ destroyed: true }) } as never,
        new ErrorStateMatcher()
      );
      component.ngOnInit();
      // The ID of the list being edited, without loading it.
      component.trustListId = routeId;
      component.form.patchValue({ id: 'trust-list', scheme: testScheme });
      component.addExternalEntity();
      component.entitiesArray.at(0).patchValue({
        issuerCertPem: 'pem',
        revocationCertPem: 'pem',
        infoName: 'Example',
        infoContactUri: 'info@example.com',
        infoWebsite: 'https://example.com/',
      });

      await component.onSubmit();

      expect(fetchCalls(method)).toBe(1);
      expect(snackBar.open.mock.lastCall?.[0]).toBe(
        `Failed to save trust list: ${usedForPresentations}`
      );
      expect(component.otherSideNotice).toBe(notice);
      expect(navigate).not.toHaveBeenCalled();
      expect(component.saving).toBe(false);
      vi.restoreAllMocks();
    }
  );

  it('shows rejected fields under the field, and lists the rest', async () => {
    const component = new TrustListEditComponent(
      { snapshot: { paramMap: { get: () => null } } } as never,
      { navigate: vi.fn() } as never,
      snackBar as never,
      { get: () => ({ destroyed: true }) } as never,
      new ErrorStateMatcher()
    );
    component.ngOnInit();
    component.form.patchValue({ id: 'trust-list', scheme: testScheme });
    component.addExternalEntity();
    component.entitiesArray.at(0).patchValue({
      issuerCertPem: 'not a pem',
      revocationCertPem: 'not a pem',
      infoName: 'Example',
      infoContactUri: 'info@example.com',
      infoWebsite: 'https://example.com/',
    });

    const first = component.onSubmit();
    // A second click while the first save runs sends nothing.
    await component.onSubmit();
    await first;

    expect(fetchCalls('POST')).toBe(1);
    expect(snackBar.open.mock.lastCall?.[0]).toBe(
      'Failed to save trust list. Check the highlighted fields. entities.0.type: Invalid option'
    );
    expect(component.fieldError('entities.0.issuerCertPem')).toBe('Invalid PEM');
    expect(component.fieldError('entities.0.infoUri')).toBe('Invalid URL');
    expect(component.saving).toBe(false);

    // The panel opens once and stays open while the user fixes the field.
    const entity = component.entitiesArray.at(0);
    expect(component.rejectedEntities.has(entity)).toBe(true);
    entity.patchValue({ infoUri: 'https://issuer.example' });
    expect(entity.get('infoUri')?.valid).toBe(true);
    expect(component.rejectedEntities.has(entity)).toBe(true);
  });
});

describe('TrustListEditComponent loading the trust list', () => {
  const trustList = {
    id: 'membership-issuers',
    tenantId: 'membership-demo',
    description: 'Issuers accepted for membership checks',
    keyChainId: 'trust-list-signing',
    profile: 'eaa-providers',
    scheme: {
      name: 'Membership issuers',
      operatorAddress: {
        streetAddress: 'Example Street 1',
        country: 'DE',
        contactUri: 'operator@example.com',
        website: 'https://operator.example/',
      },
      informationUri: 'https://operator.example/scheme',
      policyUri: 'https://operator.example/policy',
    },
    entityConfig: [
      {
        type: 'internal',
        issuerKeyChainId: 'issuer-keys',
        revocationKeyChainId: 'status-keys',
        info: {
          name: 'Own Issuer',
          contactUri: 'info@example.com',
          website: 'https://example.com/',
        },
      },
      {
        type: 'external',
        issuerCertPem: TEST_ROOT_CERTIFICATE_PEM,
        revocationCertPem: OTHER_TEST_ROOT_CERTIFICATE_PEM,
        info: {
          name: 'Example Wallet Provider',
          contactUri: 'mailto:info@example.com',
          website: 'https://example.com/',
          phone: '+49-30-1234567',
        },
      },
    ],
  };
  const keyChains = [
    { id: 'issuer-keys', usageType: 'attestation', description: 'Issuer keys' },
    { id: 'status-keys', usageType: 'statusList' },
    { id: 'trust-list-signing', usageType: 'trustList' },
  ];
  const failure = { statusCode: 500, message: 'Internal server error' };

  /** What the backend answers: a body, or a status with the failure body; `null` never answers. */
  type Answer = { status: number; body: object } | null;
  let answers: { trustList: Answer; keyChains: Answer };
  let keyChainRequests: number;
  /** Creates and updates the page sent. */
  let saveRequests: number;
  /**
   * What the tenant's issuer metadata tells about its issuance configuration: stored, none
   * stored (404) or nothing (502).
   */
  let issuerMetadata: 'stored' | 'none' | 'unknown';

  /** The answer of the issuer metadata endpoint; undefined for any other path. */
  function issuerMetadataAnswer(path: string): Response | undefined {
    if (!path.includes('/.well-known/openid-credential-issuer/')) return undefined;
    if (issuerMetadata === 'none') {
      return json({ status: 404, body: { error: 'well_known_error' } });
    }
    return issuerMetadata === 'stored'
      ? json({
          status: 200,
          body: { credential_issuer: 'https://issuer.example/issuers/membership-demo' },
        })
      : json({ status: 502, body: {} });
  }

  function json(answer: { status: number; body: object }): Response {
    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  beforeEach(() => {
    answers = {
      trustList: { status: 200, body: trustList },
      keyChains: { status: 200, body: keyChains },
    };
    keyChainRequests = 0;
    saveRequests = 0;
    roles = undefined;
    verificationConfigs = [];
    issuerMetadata = 'stored';
    client.setConfig({
      baseUrl: 'http://localhost:3000',
      fetch: async (input: RequestInfo | URL) => {
        const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
        const metadata = issuerMetadataAnswer(path);
        if (metadata) return metadata;
        const isKeyChains = path.endsWith('/api/key-chain');
        if (isKeyChains) keyChainRequests++;
        if (input instanceof Request && input.method !== 'GET') saveRequests++;
        const answer = isKeyChains ? answers.keyChains : answers.trustList;
        return answer ? json(answer) : new Promise<Response>(() => undefined);
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined) });
  });

  /** The caller's roles; every role when unset. */
  let roles: Role[] | undefined;
  /** The verification configs of the tenant, for a caller who reads them. */
  let verificationConfigs: unknown[];

  /** Opens the edit page of the trust list, or the page at `url`, under its real route. */
  async function render(url = `/trust-list/${trustList.id}/edit`) {
    await TestBed.configureTestingModule({
      imports: [TrustListEditComponent],
      providers: [
        provideRouter([
          { path: 'trust-list/create', component: TrustListEditComponent },
          { path: 'trust-list/:id/edit', component: TrustListEditComponent },
        ]),
        { provide: ConfigOwnershipService, useValue: { get: async () => undefined } },
        {
          provide: JwtService,
          useValue: {
            canUseConfigPortability: () => false,
            hasRole: (role: Role | Role[]) =>
              !roles || [role].flat().some((r) => effectiveRoles(roles!).includes(r)),
            getTenantId: () => 'membership-demo',
          },
        },
        {
          provide: PresentationManagementService,
          useValue: { loadConfigurations: async () => verificationConfigs },
        },
      ],
    }).compileComponents();
    // The component's MatSnackBarModule provides its own snackbar service.
    const snackBar = vi.spyOn(MatSnackBar.prototype, 'open');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');
    const harness = await RouterTestingHarness.create();
    const component = await harness.navigateByUrl(url, TrustListEditComponent);
    const page = harness.routeNativeElement!;
    return { harness, component, page, snackBar, navigate };
  }

  function buttons(page: HTMLElement, text: string): HTMLButtonElement[] {
    return [...page.querySelectorAll<HTMLButtonElement>('button')].filter((button) =>
      button.textContent?.trim().endsWith(text)
    );
  }

  /** The text the select of this form control shows. */
  function selected(page: HTMLElement, control: string): string | undefined {
    return page.querySelector(`mat-select[formcontrolname="${control}"]`)?.textContent?.trim();
  }

  function hints(page: HTMLElement, text: string): Element[] {
    return [...page.querySelectorAll('mat-hint')].filter(
      (hint) => hint.textContent?.trim() === text
    );
  }

  /** Where the back link and Cancel lead, once the form is shown. */
  async function exits(url?: string): Promise<{ backLink: string; cancel: string }> {
    const { harness, page } = await render(url);
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(page.querySelector('form')).not.toBeNull();
    });
    const cancel = [...page.querySelectorAll('a')].find((a) => a.textContent?.trim() === 'Cancel');
    return {
      backLink: page.querySelector('a.back-link')!.getAttribute('href')!,
      cancel: cancel!.getAttribute('href')!,
    };
  }

  it('says that presentations use the list and keeps Save from sending, until the caller manages them', async () => {
    roles = ['issuance:manage', 'presentation:read'];
    verificationConfigs = [
      {
        id: 'door-check',
        dcql_query: {
          credentials: [
            {
              trusted_authorities: [{ type: 'etsi_tl', values: [{ trustListId: trustList.id }] }],
            },
          ],
        },
      },
    ];
    const reason =
      'This trust list is used for presentations (1 verification config), so changing it also needs the presentation:manage role, which you do not have. tenant:admin includes it.';
    const { harness, component, page, snackBar } = await render();
    const notice = () =>
      page.querySelector('app-restriction-notice [role="status"] span')?.textContent?.trim();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(notice()).toBe(reason);
    });
    const save = buttons(page, 'Save Changes')[0];
    expect(save.getAttribute('aria-disabled')).toBe('true');
    expect(component.saveTooltip).toBe(reason);

    // Enter in a field submits without showing the tooltip, so the handler says it.
    await component.onSubmit();
    expect(saveRequests).toBe(0);
    expect(snackBar.mock.lastCall?.[0]).toBe(reason);

    // The role arrives while the form is open: its entries are not lost to a reload.
    roles = ['tenant:admin'];
    harness.detectChanges();
    expect(notice()).toBeUndefined();
    expect(save.getAttribute('aria-disabled')).not.toBe('true');
  });

  it('looks again at Save, and sends once the other side no longer references the list', async () => {
    roles = ['issuance:manage', 'presentation:read'];
    verificationConfigs = [
      {
        id: 'door-check',
        dcql_query: {
          credentials: [
            {
              trusted_authorities: [{ type: 'etsi_tl', values: [{ trustListId: trustList.id }] }],
            },
          ],
        },
      },
    ];
    const { harness, component } = await render();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(component.saveBlockedByOtherSide).toContain('1 verification config');
    });
    await component.onSubmit();
    expect(saveRequests).toBe(0);

    // A colleague removes the reference while the form, with its entries, stays open.
    verificationConfigs = [];
    await component.onSubmit();

    expect(component.saveBlockedByOtherSide).toBe('');
    expect(saveRequests).toBe(1);
  });

  it('returns from editing to the trust list on Cancel and by the back link', async () => {
    expect(await exits()).toEqual({
      backLink: `/trust-list/${trustList.id}`,
      cancel: `/trust-list/${trustList.id}`,
    });
  });

  it('returns from creating to the list on Cancel and by the back link', async () => {
    expect(await exits('/trust-list/create')).toEqual({
      backLink: '/trust-list',
      cancel: '/trust-list',
    });
  });

  it('says it is loading and shows no form until the trust list arrives', async () => {
    answers.trustList = null;
    const { page } = await render();

    // <output> is a status live region, so screen readers announce the loading state.
    expect(page.querySelector('output')?.textContent?.trim()).toBe('Loading trust list…');
    expect(page.querySelector('form')).toBeNull();
    expect(buttons(page, 'Add Internal Entity')).toHaveLength(0);
    expect(page.querySelector('app-load-error')).toBeNull();
    // The way back is there before the trust list arrives
    expect(page.querySelector('a.back-link')?.getAttribute('href')).toBe(
      `/trust-list/${trustList.id}`
    );
  });

  it('stays on the page and says why the trust list could not be loaded', async () => {
    answers.trustList = { status: 500, body: failure };
    const { harness, page, navigate, snackBar } = await render();

    await vi.waitFor(() => {
      harness.detectChanges();
      expect(page.querySelector('app-load-error [role="alert"]')?.textContent).toContain(
        'Failed to load trust list: Internal server error'
      );
    });
    expect(page.querySelector('form')).toBeNull();
    expect(page.querySelector('output')).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
    // The card's alert says it once; a snackbar would announce it a second time.
    expect(snackBar).not.toHaveBeenCalled();
    const back = page.querySelector('app-load-error a');
    expect(back?.textContent?.trim()).toBe('Back to the list');
    expect(back?.getAttribute('href')).toBe('/trust-list');
  });

  it('shows the stored trust list after a retry and focuses the heading', async () => {
    answers.trustList = { status: 500, body: failure };
    const { harness, component, page } = await render();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(buttons(page, 'Retry')).toHaveLength(1);
    });

    answers.trustList = { status: 200, body: trustList };
    const retry = buttons(page, 'Retry')[0];
    retry.focus();
    retry.click();
    harness.detectChanges();
    expect(page.querySelector('app-load-error')).toBeNull();
    expect(page.querySelector('output')?.textContent?.trim()).toBe('Loading trust list…');

    await vi.waitFor(() => {
      harness.detectChanges();
      expect(page.querySelector('form')).not.toBeNull();
      // The retry removed the focused Retry button with the error card.
      expect(document.activeElement).toBe(page.querySelector('h2'));
    });
    expect(page.querySelector<HTMLInputElement>('input[formcontrolname="id"]')?.value).toBe(
      trustList.id
    );
    // The key chains had loaded, so the retry of the page did not request them again.
    expect(keyChainRequests).toBe(1);
    expect(
      component.entitiesArray.value.map((entity: { infoName: string }) => entity.infoName)
    ).toEqual(['Own Issuer', 'Example Wallet Provider']);
    expect(component.entitiesArray.at(1).value).toMatchObject({
      infoContactUri: 'mailto:info@example.com',
      infoWebsite: 'https://example.com/',
      infoPhone: '+49-30-1234567',
    });
  });

  it('opens an entity stored before 10.0 with its missing web site and e-mail address marked', async () => {
    answers.trustList = {
      status: 200,
      body: {
        ...trustList,
        entityConfig: [
          trustList.entityConfig[0],
          {
            ...trustList.entityConfig[1],
            info: { name: 'Legacy Provider', contactUri: 'https://example.com/contact' },
          },
        ],
      },
    };
    const { harness, component, page } = await render();
    await vi.waitFor(() => expect(component.loading).toBe(false));
    harness.detectChanges();

    const legacy = component.entitiesArray.at(1);
    expect(component.rejectedEntities.has(legacy)).toBe(true);
    expect(component.rejectedEntities.has(component.entitiesArray.at(0))).toBe(false);
    expect(legacy.get('infoWebsite')?.touched).toBe(true);
    expect(legacy.get('infoContactUri')?.touched).toBe(true);
    const descriptions = [...page.querySelectorAll('mat-panel-description')].map((element) =>
      element.textContent?.trim()
    );
    expect(descriptions[1]).toBe('Check the highlighted fields');
    const errors = [...page.querySelectorAll('mat-error')].map((error) =>
      error.textContent?.trim()
    );
    expect(errors).toEqual(
      expect.arrayContaining([
        'Enter one e-mail address in ASCII characters, for example info@example.com.',
        'Enter a website; ETSI TS 119 602 requires one.',
      ])
    );
  });

  it('says under Profile what saving another profile than the stored one changes', async () => {
    answers.trustList = {
      status: 200,
      body: {
        ...trustList,
        profile: 'wallet-providers',
        entityConfig: [trustList.entityConfig[1]],
      },
    };
    const { harness, component, page } = await render();
    await vi.waitFor(() => expect(component.loading).toBe(false));
    harness.detectChanges();
    expect(page.querySelector('.profile-warning')).toBeNull();

    component.form.patchValue({ profile: 'eaa-providers' });
    harness.detectChanges();

    expect(page.querySelector('.profile-warning')?.textContent).toContain(
      'Published as Wallet providers (ETSI TS 119 602 Annex E) so far'
    );
    expect(page.querySelector('.profile-warning')?.textContent).toContain(
      'The wallet solutions of the entities are removed.'
    );
  });

  describe('a wallet providers list the issuance configuration checks attestations against', () => {
    const stored = {
      ...trustList,
      profile: 'wallet-providers',
      entityConfig: [trustList.entityConfig[1]],
    };
    const refusal =
      'Trust list "membership-issuers" publishes the wallet providers that the issuance configuration (wallet provider trust lists) checks wallet and key attestations against. Keep profile "wallet-providers", or remove these references first.';
    const inUse = { statusCode: 409, errorCode: 'TRUST_LIST_PROFILE_IN_USE', message: refusal };
    /** Requests for the issuance configuration, and saves, that the form sent. */
    let issuanceConfigReads: number;
    let puts: number;
    /** Requests for the issuer metadata that the form sent. */
    let issuerMetadataRequests: number;
    /** What the backend answers to a read of the issuance configuration. */
    let issuanceConfigAnswer: { status: number; body: object };
    /** What the backend answers to a save. */
    let saveAnswer: { status: number; body: object };

    beforeEach(() => {
      issuanceConfigReads = 0;
      puts = 0;
      issuerMetadataRequests = 0;
      issuanceConfigAnswer = {
        status: 200,
        body: { walletProviderTrustLists: [{ trustListId: stored.id }] },
      };
      saveAnswer = { status: 409, body: inUse };
      client.setConfig({
        fetch: async (input: RequestInfo | URL) => {
          const request = input instanceof Request ? input : new Request(input);
          const path = new URL(request.url).pathname;
          const metadata = issuerMetadataAnswer(path);
          if (metadata) {
            issuerMetadataRequests++;
            return metadata;
          }
          if (path.endsWith('/api/key-chain')) return json({ status: 200, body: keyChains });
          if (path.endsWith('/api/issuer/config')) {
            issuanceConfigReads++;
            return json(issuanceConfigAnswer);
          }
          if (path.endsWith('/api/issuer/credentials')) return json({ status: 200, body: [] });
          if (request.method === 'PUT') {
            puts++;
            return json(saveAnswer);
          }
          return json({ status: 200, body: stored });
        },
      });
    });

    const warning = (page: HTMLElement) =>
      page.querySelector('.profile-warning')?.textContent?.replace(/\s+/g, ' ').trim();

    const managers = [[['tenant:admin']], [['issuance:manage', 'presentation:read']]] as [Role[]][];

    // Reading a stored issuance configuration stores nothing, also with issuance:manage.
    const definite =
      'The issuance configuration checks wallet and key attestations against this list, so saving it without Wallet providers is refused until the issuance configuration no longer references the list.';
    const conditional =
      'If the issuance configuration checks wallet and key attestations against this list, saving it without Wallet providers is refused';

    it.each(managers)(
      'reads the stored issuance configuration as %j: Profile says before the save that it is refused and where to remove the reference, and Save looks again before it refuses',
      async (held) => {
        roles = held;
        const { harness, component, page, snackBar } = await render();
        await vi.waitFor(() => expect(component.loading).toBe(false));
        // Keeping Wallet providers takes nothing from the list, so nothing is looked up.
        expect(issuanceConfigReads).toBe(0);

        component.form.patchValue({ profile: 'eaa-providers' });
        await vi.waitFor(() => expect(issuanceConfigReads).toBe(1));
        await vi.waitFor(() => {
          harness.detectChanges();
          expect(warning(page)).toContain(definite);
        });
        expect(page.querySelector('app-issuance-config-not-read')).toBeNull();
        // In a new tab, so that the form keeps what was entered.
        expect(warning(page)).toContain(
          'Remove the reference in Issuer Settings (opens in a new tab): choose Edit (in guided setup, then Show all settings), then the wallet provider trust lists on the Trust tab, or of an authorization server on the Wallet access tab.'
        );
        const link = page.querySelector('.profile-warning a');
        expect(link?.getAttribute('href')).toBe('/issuance-config');
        expect(link?.getAttribute('target')).toBe('_blank');

        // Save looks again, and neither asks nor sends while the reference is there.
        const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
        await component.onSubmit();
        harness.detectChanges();
        expect(issuanceConfigReads).toBe(2);
        expect(confirm).not.toHaveBeenCalled();
        expect(puts).toBe(0);
        expect(snackBar.mock.lastCall?.[0]).toBe(definite);
        expect(component.saving).toBe(false);

        // Another profile change does not look again.
        component.form.patchValue({ profile: 'wallet-providers' });
        component.form.patchValue({ profile: 'pid-providers' });
        harness.detectChanges();
        expect(issuanceConfigReads).toBe(2);
      }
    );

    it.each(managers)(
      'sends the save as %j once the issuance configuration no longer references the list',
      async (held) => {
        roles = held;
        saveAnswer = { status: 200, body: stored };
        const { harness, component, page } = await render();
        await vi.waitFor(() => expect(component.loading).toBe(false));
        component.form.patchValue({ profile: 'eaa-providers' });
        await vi.waitFor(() => {
          harness.detectChanges();
          expect(warning(page)).toContain(definite);
        });

        // Removed in Issuer Settings, in another tab, since the form looked.
        issuanceConfigAnswer = { status: 200, body: { walletProviderTrustLists: [] } };
        const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
        await component.onSubmit();
        harness.detectChanges();

        expect(issuanceConfigReads).toBe(2);
        expect(confirm).toHaveBeenCalledOnce();
        expect(puts).toBe(1);
      }
    );

    it('leaves the save to the backend when looking again at Save fails', async () => {
      roles = ['tenant:admin'];
      const { harness, component, page } = await render();
      await vi.waitFor(() => expect(component.loading).toBe(false));
      component.form.patchValue({ profile: 'eaa-providers' });
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(warning(page)).toContain(definite);
      });

      issuanceConfigAnswer = { status: 500, body: { message: 'down' } };
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
      await component.onSubmit();
      harness.detectChanges();

      expect(confirm).toHaveBeenCalledOnce();
      expect(puts).toBe(1);
      expect(component.saving).toBe(false);
      // The backend refused for the reference, so the way to it stays.
      expect(warning(page)).toContain(`The last save was refused: ${refusal}`);
      expect(page.querySelector('.profile-warning a')?.getAttribute('href')).toBe(
        '/issuance-config'
      );
    });

    it('links to Issuer Settings after a refusal for a reference the form had not found', async () => {
      roles = ['tenant:admin'];
      issuanceConfigAnswer = { status: 200, body: { walletProviderTrustLists: [] } };
      const { harness, component, page } = await render();
      await vi.waitFor(() => expect(component.loading).toBe(false));
      component.form.patchValue({ profile: 'eaa-providers' });
      await vi.waitFor(() => expect(issuanceConfigReads).toBe(1));
      harness.detectChanges();
      expect(page.querySelector('.profile-warning a')).toBeNull();

      // Added to the issuance configuration since the form looked.
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      await component.onSubmit();
      harness.detectChanges();

      expect(puts).toBe(1);
      expect(warning(page)).toContain(`The last save was refused: ${refusal}`);
      const link = page.querySelector('.profile-warning a');
      expect(link?.getAttribute('href')).toBe('/issuance-config');
      expect(link?.getAttribute('target')).toBe('_blank');
    });

    it('sends a save after a failed lookup without looking again', async () => {
      roles = ['tenant:admin'];
      issuanceConfigAnswer = { status: 500, body: { message: 'down' } };
      const { harness, component, page } = await render();
      await vi.waitFor(() => expect(component.loading).toBe(false));
      component.form.patchValue({ profile: 'eaa-providers' });
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(warning(page)).toContain(conditional);
      });

      vi.spyOn(window, 'confirm').mockReturnValue(true);
      await component.onSubmit();

      expect(issuanceConfigReads).toBe(1);
      expect(puts).toBe(1);
    });

    it('says what the backend would do after a read of the issuance configuration that failed, and looks again with the next profile change', async () => {
      roles = ['tenant:admin'];
      issuanceConfigAnswer = { status: 500, body: { message: 'down' } };
      const { harness, component, page } = await render();
      await vi.waitFor(() => expect(component.loading).toBe(false));

      component.form.patchValue({ profile: 'eaa-providers' });
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(warning(page)).toContain(conditional);
      });
      expect(issuanceConfigReads).toBe(1);
      // The form tried to read, so it does not say that it did not.
      expect(page.querySelector('app-issuance-config-not-read')).toBeNull();
      expect(page.querySelector('.profile-warning a')).toBeNull();

      issuanceConfigAnswer = {
        status: 200,
        body: { walletProviderTrustLists: [{ trustListId: stored.id }] },
      };
      component.form.patchValue({ profile: 'pid-providers' });
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(warning(page)).toContain(definite);
      });
      expect(issuanceConfigReads).toBe(2);
    });

    // GET /api/issuer/config stores the default configuration for a caller with issuance:manage.
    it.each(managers)(
      'does not read the issuance configuration of a tenant that has none as %j, and says nothing about it',
      async (held) => {
        roles = held;
        issuerMetadata = 'none';
        const { harness, component, page } = await render();
        await vi.waitFor(() => expect(component.loading).toBe(false));

        const lookup = vi.spyOn(TestBed.inject(IssuanceConfigService), 'lookUpStoredConfig');
        component.form.patchValue({ profile: 'eaa-providers' });
        // The lookup ran to its end, without a request for the configuration.
        await vi.waitFor(() => expect(lookup).toHaveBeenCalledOnce());
        expect(await lookup.mock.results[0].value).toEqual({ lookup: 'none-stored' });
        expect(issuerMetadataRequests).toBe(1);
        // The form has taken the answer before the page is read.
        await vi.waitFor(() =>
          expect(
            (component as unknown as { walletReferenceLookup?: string }).walletReferenceLookup
          ).toBe('none-stored')
        );
        harness.detectChanges();

        expect(warning(page)).toContain('Published as Wallet providers');
        expect(warning(page)).not.toContain('issuance configuration');
        expect(page.querySelector('app-issuance-config-not-read')).toBeNull();
        expect(issuanceConfigReads).toBe(0);
      }
    );

    it.each(managers)(
      'does not read the issuance configuration as %j when it cannot tell whether one is stored: Profile says where to look, and the backend refusal stays on screen',
      async (held) => {
        roles = held;
        issuerMetadata = 'unknown';
        const { harness, component, page, snackBar } = await render();
        await vi.waitFor(() => expect(component.loading).toBe(false));

        component.form.patchValue({ profile: 'eaa-providers' });

        await vi.waitFor(() => {
          harness.detectChanges();
          expect(warning(page)).toContain(
            'If the issuance configuration checks wallet and key attestations against this list, saving it without Wallet providers is refused until the issuance configuration no longer references the list. This form could not find out whether the tenant has an issuance configuration, because the backend did not answer the request for the issuer metadata of the tenant (a proxy has to let /.well-known/openid-credential-issuer through). So with the issuance:manage role it did not read the configuration: that would create a default one for a tenant that has none, and so does opening Issuer Settings. To see whether it checks wallet and key attestations against this list (wallet provider trust lists on the Trust tab, or of an authorization server on the Wallet access tab), open Issuer Settings (opens in a new tab) and choose Edit (in guided setup, then Show all settings).'
          );
        });
        const link = page.querySelector('.profile-warning a')!;
        expect(link.getAttribute('href')).toBe('/issuance-config');
        expect(link.getAttribute('target')).toBe('_blank');

        // The form cannot know, so the save goes out and the backend's refusal is shown.
        vi.spyOn(window, 'confirm').mockReturnValue(true);
        await component.onSubmit();
        harness.detectChanges();
        expect(puts).toBe(1);
        expect(snackBar.mock.lastCall?.[0]).toBe(`Failed to save trust list: ${refusal}`);
        expect(warning(page)).toContain(`The last save was refused: ${refusal}`);
        expect(warning(page)).not.toContain('If the issuance configuration checks');
        // The reference is known now, so the form says where to remove it, not where to look.
        expect(warning(page)).toContain('Remove the reference in Issuer Settings');
        expect(page.querySelector('app-issuance-config-not-read')).toBeNull();
        expect(page.querySelector('.profile-warning a')?.getAttribute('href')).toBe(
          '/issuance-config'
        );

        // The reference may be gone by now, so Save sends again.
        const save = buttons(page, 'Save Changes')[0];
        expect(save.getAttribute('aria-disabled')).not.toBe('true');
        await component.onSubmit();
        expect(puts).toBe(2);

        // Keeping Wallet providers needs no warning.
        component.form.patchValue({ profile: 'wallet-providers' });
        harness.detectChanges();
        expect(page.querySelector('.profile-warning')).toBeNull();
        expect(issuanceConfigReads).toBe(0);
      }
    );

    it('says in its own words why the save was refused when the backend sends no sentence', async () => {
      roles = ['tenant:admin'];
      // The form does not read the reference, so the save reaches the backend.
      issuerMetadata = 'unknown';
      // The backend names the code `code`; the client reads either name.
      saveAnswer = { status: 409, body: { statusCode: 409, code: 'TRUST_LIST_PROFILE_IN_USE' } };
      const { harness, component, page } = await render();
      await vi.waitFor(() => expect(component.loading).toBe(false));
      component.form.patchValue({ profile: 'eaa-providers' });
      vi.spyOn(window, 'confirm').mockReturnValue(true);

      await component.onSubmit();
      harness.detectChanges();

      expect(puts).toBe(1);
      expect(warning(page)).toContain(
        'The last save was refused: The issuance configuration checks wallet and key attestations against this list. Remove the list there first, or keep Wallet providers.'
      );
    });

    it('forgets the refusal of the last save when the next one fails for another reason', async () => {
      roles = ['tenant:admin'];
      issuerMetadata = 'unknown';
      const { harness, component, page } = await render();
      await vi.waitFor(() => expect(component.loading).toBe(false));
      component.form.patchValue({ profile: 'eaa-providers' });
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      await component.onSubmit();
      harness.detectChanges();
      expect(warning(page)).toContain('The last save was refused');

      saveAnswer = { status: 500, body: { statusCode: 500, message: 'Internal server error' } };
      await component.onSubmit();
      harness.detectChanges();

      expect(puts).toBe(2);
      expect(warning(page)).not.toContain('The last save was refused');
      // What may still hold is said again.
      expect(warning(page)).toContain('If the issuance configuration checks');
    });

    it('keeps any save from a caller who reads the issuance configuration without managing it', async () => {
      roles = ['presentation:manage', 'issuance:read'];
      const reason =
        'This trust list is used for issuance (the issuance configuration), so changing it also needs the issuance:manage role, which you do not have. tenant:admin includes it.';
      const { harness, component, page, snackBar } = await render();
      await vi.waitFor(() => expect(component.saveBlockedByOtherSide).toBe(reason));

      const readsForTheNotice = issuanceConfigReads;
      // The form starts a lookup of its own while the profile changes, but not for this caller.
      const lookup = vi.spyOn(TestBed.inject(IssuanceConfigService), 'lookUpStoredConfig');
      component.form.patchValue({ profile: 'eaa-providers' });
      expect(lookup).not.toHaveBeenCalled();
      harness.detectChanges();

      // That reason covers the profile too, so Profile adds nothing about the issuance configuration.
      expect(warning(page)).toContain('Published as Wallet providers');
      expect(warning(page)).not.toContain('issuance configuration');
      expect(page.querySelector('.profile-warning a')).toBeNull();
      expect(issuanceConfigReads).toBe(readsForTheNotice);
      await component.onSubmit();
      expect(puts).toBe(0);
      expect(snackBar.mock.lastCall?.[0]).toBe(reason);
    });

    it('says nothing about the issuance configuration while a new list is created', async () => {
      roles = ['tenant:admin'];
      const { harness, component, page } = await render('/trust-list/create');

      component.form.patchValue({ profile: 'wallet-providers' });
      component.form.patchValue({ profile: 'eaa-providers' });
      harness.detectChanges();

      expect(page.querySelector('.profile-warning')).toBeNull();
      expect(issuanceConfigReads).toBe(0);
    });
  });

  /** A list of 10.x that mixes an attestation provider with a wallet provider. */
  const mixedList = {
    ...trustList,
    entityConfig: [
      trustList.entityConfig[0],
      { ...trustList.entityConfig[1], providerType: 'wallet-provider' },
    ],
    upgradeIssues: [
      { path: 'entities', code: 'TRUST_LIST_PROFILE_MIXED', message: 'Split the list.' },
    ],
  };

  it('says for a mixed 10.x list, to a caller who manages the issuance configuration, that saving may be refused', async () => {
    answers.trustList = { status: 200, body: mixedList };
    roles = ['tenant:admin'];
    // The form cannot tell whether an issuance configuration is stored, so it does not read it.
    issuerMetadata = 'unknown';
    const { harness, component, page } = await render();
    await vi.waitFor(() => expect(component.loading).toBe(false));

    // Saved as it is, the list no longer publishes its wallet providers as such.
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(page.querySelector('.profile-warning')?.textContent?.replace(/\s+/g, ' ')).toContain(
        'If the issuance configuration checks wallet and key attestations against this list, saving it without Wallet providers is refused'
      );
    });
    expect(page.querySelector('.profile-warning a')?.getAttribute('href')).toBe('/issuance-config');
  });

  it('suggests Wallet providers when a mixed 10.x list holds only its former wallet providers', async () => {
    answers.trustList = { status: 200, body: mixedList };
    // Without a role for the issuance side, Profile says nothing about its configuration.
    roles = ['presentation:manage'];
    const { harness, component, page } = await render();
    await vi.waitFor(() => expect(component.loading).toBe(false));
    harness.detectChanges();
    expect(page.querySelector('.profile-warning')).toBeNull();

    component.removeEntity(0);
    harness.detectChanges();

    expect(page.querySelector('.profile-warning')?.textContent).toContain(
      'Every remaining entity was a wallet provider in 10.x: choose Wallet providers'
    );
  });

  it.each([
    [[], 3000],
    [['The subject of the signing certificate names country DE.'], 15000],
  ])('shows the warnings %j of a save for %d ms', async (warnings, duration) => {
    const { component, snackBar } = await render();
    await vi.waitFor(() => {
      expect(component.loading).toBe(false);
      expect(component.loadingKeyChains).toBe(false);
    });
    answers.trustList = { status: 200, body: { ...trustList, warnings } };

    await component.onSubmit();

    expect(snackBar).toHaveBeenLastCalledWith(
      warnings.length
        ? `Trust list updated successfully. ${warnings[0]}`
        : 'Trust list updated successfully',
      'Close',
      { duration }
    );
  });

  it('labels the wallet providers of a mixed 10.x list and asks once before saving it as one profile', async () => {
    answers.trustList = {
      status: 200,
      body: {
        ...trustList,
        entityConfig: [
          trustList.entityConfig[0],
          { ...trustList.entityConfig[1], providerType: 'wallet-provider' },
        ],
        upgradeIssues: [
          { path: 'entities', code: 'TRUST_LIST_PROFILE_MIXED', message: 'Split the list.' },
        ],
      },
    };
    const { harness, component, page, snackBar } = await render();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(component.loading).toBe(false);
      expect(component.loadingKeyChains).toBe(false);
    });
    harness.detectChanges();

    const tags = [...page.querySelectorAll('.legacy-tag')].map((tag) => tag.textContent?.trim());
    expect(tags).toEqual(['Wallet provider (10.x)']);

    // A real confirmation before the save; declining sends nothing.
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await component.onSubmit();
    expect(saveRequests).toBe(0);
    expect(confirm.mock.lastCall?.[0]).toContain(
      'This list mixed wallet providers and attestation providers in 10.x.'
    );
    confirm.mockReturnValue(true);
    await component.onSubmit();
    expect(saveRequests).toBe(1);
    expect(snackBar).not.toHaveBeenCalledWith(
      expect.stringContaining('Save again'),
      expect.anything(),
      expect.anything()
    );
  });

  it('lists what a wallet providers list stored by 10.x lacks and marks those fields', async () => {
    answers.trustList = {
      status: 200,
      body: {
        ...trustList,
        profile: 'wallet-providers',
        scheme: null,
        entityConfig: [trustList.entityConfig[1]],
        upgradeIssues: [
          { path: 'scheme', code: 'TRUST_LIST_SCHEME_MISSING', message: 'Add the scheme.' },
          {
            path: 'entities.0.walletSolution',
            code: 'TRUST_LIST_WALLET_SOLUTION_MISSING',
            message: 'Add walletSolution.',
          },
        ],
      },
    };
    const { harness, component, page } = await render();
    await vi.waitFor(() => expect(component.loading).toBe(false));
    harness.detectChanges();

    const issues = [...page.querySelectorAll('.upgrade-issues li')].map((item) =>
      item.textContent?.trim()
    );
    expect(issues).toEqual(['Add the scheme.', 'Add Wallet Solution.']);
    expect(
      [...page.querySelectorAll('.upgrade-group')].map((group) => group.textContent?.trim())
    ).toEqual(['Scheme Information', 'External Entity #1']);
    const entity = component.entitiesArray.at(0);
    expect(component.rejectedEntities.has(entity)).toBe(true);
    expect(entity.get('walletSolutionName')?.touched).toBe(true);
    expect(entity.get('infoCountry')?.hasError('required')).toBe(true);
    expect(component.form.get('scheme.name')?.touched).toBe(true);
    const errors = [...page.querySelectorAll('mat-error')].map((error) =>
      error.textContent?.trim()
    );
    expect(errors).toEqual(
      expect.arrayContaining([
        'Enter the name of the scheme.',
        'Enter the name of the wallet solution.',
      ])
    );
  });

  it('explains a missing e-mail address and web site under their fields', async () => {
    const { component } = await render();
    await vi.waitFor(() => expect(component.loading).toBe(false));
    component.entitiesArray.at(0).patchValue({ infoContactUri: '', infoWebsite: 'example.com' });

    expect(component.electronicAddressError(0, 'infoContactUri')).toBe(
      'Enter an e-mail address; ETSI TS 119 602 requires one.'
    );
    expect(component.electronicAddressError(0, 'infoWebsite')).toBe(
      'Enter an http or https URI, for example https://example.com/.'
    );
    expect(component.electronicAddressError(0, 'infoPhone')).toBe('');
    expect(component.form.invalid).toBe(true);
  });

  it('leaves the focus alone when the trust list loads on the first try', async () => {
    const { harness, page } = await render();

    await vi.waitFor(() => {
      harness.detectChanges();
      expect(page.querySelector('form')).not.toBeNull();
    });
    await harness.fixture.whenRenderingDone();
    expect(document.activeElement).not.toBe(page.querySelector('h2'));
  });

  /** A trust list without entityConfig, as lists created before EUDIPLO stored it. */
  const publishedEntity = {
    TrustedEntityInformation: {
      TEName: [{ lang: 'de', value: 'Published Issuer' }],
      TEAddress: {
        TEPostalAddress: [{ lang: 'de', Country: 'DE', Locality: 'Berlin' }],
      },
    },
    TrustedEntityServices: [
      {
        ServiceInformation: {
          ServiceTypeIdentifier: 'http://uri.etsi.org/19602/SvcType/PubEAA/Issuance',
          ServiceDigitalIdentity: { X509Certificates: [{ val: 'SVNTVUVS' }] },
        },
      },
      {
        ServiceInformation: {
          ServiceTypeIdentifier: 'http://uri.etsi.org/19602/SvcType/PubEAA/Revocation',
          ServiceDigitalIdentity: { X509Certificates: [{ val: 'UkVWT0tF' }] },
        },
      },
    ],
  };

  for (const [shape, data] of [
    // Since 9.0, and for older lists once renewed
    ['under LoTE', { LoTE: { TrustedEntitiesList: [publishedEntity] } }],
    // Lists not rewritten since an earlier release
    ['without the LoTE wrapper', { TrustedEntitiesList: [publishedEntity] }],
  ] as const) {
    it(`opens a list without stored entities with its published entities (${shape})`, async () => {
      answers.trustList = { status: 200, body: { ...trustList, entityConfig: null, data } };
      const { harness, component, page } = await render();
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(page.querySelector('form')).not.toBeNull();
      });

      expect(component.entitiesArray.length).toBe(1);
      expect(component.entitiesArray.at(0).getRawValue()).toMatchObject({
        type: 'external',
        issuerCertPem: '-----BEGIN CERTIFICATE-----\nSVNTVUVS\n-----END CERTIFICATE-----',
        revocationCertPem: '-----BEGIN CERTIFICATE-----\nUkVWT0tF\n-----END CERTIFICATE-----',
        infoName: 'Published Issuer',
        infoLang: 'de',
        infoCountry: 'DE',
        infoLocality: 'Berlin',
      });
    });
  }

  // A defence: the page loads the trust list again only after a failed load, which leaves no entities.
  it('replaces the entities of an earlier load instead of adding to them', async () => {
    const { component } = await render();
    await vi.waitFor(() => expect(component.loading).toBe(false));

    await component.load();

    expect(component.entitiesArray).toHaveLength(2);
  });

  it('says next to the key chain selects that the key chains failed to load', async () => {
    answers.keyChains = { status: 500, body: failure };
    const { harness, component, page, snackBar } = await render();
    await vi.waitFor(() => {
      harness.detectChanges();
      // The signing key chain and the internal entity's issuer and revocation key chains.
      expect(hints(page, 'Could not load key chains.')).toHaveLength(3);
    });
    expect(snackBar).toHaveBeenCalledWith(
      'Failed to load key chains: Internal server error',
      'Close',
      expect.anything()
    );
    // One retry under the signing key chain, one under the internal entity's key chains.
    expect(buttons(page, 'Retry loading key chains')).toHaveLength(2);
    // The selects show the stored key chains instead of looking empty.
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(selected(page, 'keyChainId')).toBe('trust-list-signing');
      expect(selected(page, 'issuerKeyChainId')).toBe('issuer-keys');
      expect(selected(page, 'revocationKeyChainId')).toBe('status-keys');
    });

    // A retry that fails again keeps the button, and the focus on it.
    const retry = buttons(page, 'Retry loading key chains')[1];
    const requests = keyChainRequests;
    retry.focus();
    retry.click();
    // A second click while the first retry runs sends nothing.
    retry.click();
    harness.detectChanges();
    expect(retry.getAttribute('aria-disabled')).toBe('true');
    expect(retry.getAttribute('aria-busy')).toBe('true');
    expect(hints(page, 'Loading key chains…')).toHaveLength(3);
    await vi.waitFor(() => expect(component.loadingKeyChains).toBe(false));
    harness.detectChanges();
    expect(keyChainRequests).toBe(requests + 1);
    expect(buttons(page, 'Retry loading key chains')[1]).toBe(retry);
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute('aria-busy')).toBe('false');
    expect(snackBar).toHaveBeenCalledTimes(2);

    // Once the key chains are loaded, focus moves to the first select the button was for.
    answers.keyChains = { status: 200, body: keyChains };
    retry.click();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(buttons(page, 'Retry loading key chains')).toHaveLength(0);
      expect(document.activeElement?.getAttribute('formcontrolname')).toBe('issuerKeyChainId');
    });
    expect(hints(page, 'Could not load key chains.')).toHaveLength(0);
    expect(component.attestationKeyChains.map((keyChain) => keyChain.id)).toEqual(['issuer-keys']);
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(selected(page, 'issuerKeyChainId')).toBe('Issuer keys (issuer-keys)');
    });
    // The stored choices were kept while the key chains could not be loaded.
    expect(component.entitiesArray.at(0).value).toMatchObject({
      issuerKeyChainId: 'issuer-keys',
      revocationKeyChainId: 'status-keys',
    });
  });

  it('shows the stored key chains while the key chains are loading', async () => {
    answers.keyChains = null;
    const { harness, page } = await render();

    await vi.waitFor(() => {
      harness.detectChanges();
      expect(hints(page, 'Loading key chains…')).toHaveLength(3);
      expect(selected(page, 'keyChainId')).toBe('trust-list-signing');
      expect(selected(page, 'issuerKeyChainId')).toBe('issuer-keys');
    });
  });

  it('says why an empty key chain select is empty once it is touched', async () => {
    answers.keyChains = { status: 500, body: failure };
    const { harness, component, page } = await render();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(hints(page, 'Could not load key chains.')).toHaveLength(3);
    });

    component.addInternalEntity();
    component.entitiesArray.at(2).get('issuerKeyChainId')?.markAsTouched();
    harness.detectChanges();

    // The error replaces the hint, so it repeats why the select is empty.
    const errors = [...page.querySelectorAll('mat-error')].map((error) =>
      error.textContent?.trim()
    );
    expect(errors).toEqual(['The key chains could not be loaded.']);
  });

  it('asks for a key chain when a required key chain select is left empty', async () => {
    const { harness, component, page } = await render();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(page.querySelector('form')).not.toBeNull();
      expect(component.loadingKeyChains).toBe(false);
    });

    component.addInternalEntity();
    component.entitiesArray.at(2).get('revocationKeyChainId')?.markAsTouched();
    harness.detectChanges();

    const errors = [...page.querySelectorAll('mat-error')].map((error) =>
      error.textContent?.trim()
    );
    expect(errors).toEqual(['Select a key chain.']);
  });

  it('says why an internal entity has no key chain to select, and links to create one', async () => {
    // Only the external entity is stored, and the tenant has no key chains besides the one that
    // signs the trust list.
    answers.trustList = {
      status: 200,
      body: { ...trustList, entityConfig: [trustList.entityConfig[1]] },
    };
    answers.keyChains = { status: 200, body: [keyChains[2]] };
    const { harness, component, page } = await render();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(page.querySelector('form')).not.toBeNull();
      expect(component.loadingKeyChains).toBe(false);
    });

    buttons(page, 'Add Internal Entity')[0].click();
    harness.detectChanges();

    const noIssuer = 'No credential signing key chains. Create one in Keys.';
    const noRevocation = 'No status list or credential signing key chains. Create one in Keys.';
    expect(hints(page, noIssuer)).toHaveLength(1);
    expect(hints(page, noRevocation)).toHaveLength(1);
    // The signing key chain select has its key chain, so it keeps its usual hint and gets no link.
    expect(hints(page, 'Key chain used to sign the trust list JWT')).toHaveLength(1);
    expect(hints(page, 'No trust list key chains. Create one in Keys.')).toHaveLength(0);
    // The links open in a new tab, so the form keeps what was entered.
    const links = [...page.querySelectorAll<HTMLAnchorElement>('a[href^="/keys/create"]')];
    expect(
      links.map((link) => [link.getAttribute('href'), link.target, link.textContent?.trim()])
    ).toEqual([
      [
        '/keys/create?usage=attestation&from=form',
        '_blank',
        expect.stringMatching(/Create credential signing key chain\s+\(opens in a new tab\)$/),
      ],
      [
        '/keys/create?usage=statusList&from=form',
        '_blank',
        expect.stringMatching(/Create status list key chain\s+\(opens in a new tab\)$/),
      ],
    ]);
    expect(buttons(page, 'Reload key chains')).toHaveLength(1);
    expect(buttons(page, 'Retry loading key chains')).toHaveLength(0);

    // With the entity named, Save points at the empty selects, whose error replaces the hint and
    // repeats why they are empty.
    component.entitiesArray.at(1).patchValue({
      infoName: 'Own Issuer',
      infoContactUri: 'info@example.com',
      infoWebsite: 'https://example.com/',
    });
    harness.detectChanges();
    buttons(page, 'Save Changes')[0].click();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(document.activeElement?.getAttribute('formcontrolname')).toBe('issuerKeyChainId');
    });
    const errors = [...page.querySelectorAll('mat-error')].map((error) =>
      error.textContent?.trim()
    );
    expect(errors).toEqual([noIssuer, noRevocation]);
    expect(saveRequests).toBe(0);
  });

  it('on create, says that no trust list key chain can sign the list, and links to create one', async () => {
    answers.trustList = null;
    answers.keyChains = { status: 200, body: [keyChains[0], keyChains[1]] };
    const { harness, component, page } = await render('/trust-list/create');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(buttons(page, 'Reload key chains')).toHaveLength(1);
    });
    // Without a selection, a create signs with a trust list key chain of the tenant, of which
    // there is none, so saving would fail.
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(selected(page, 'keyChainId')).toBe('Any trust list key chain of the tenant');
    });
    // So the form cannot be sent. The select looks filled in, so instead of a hint it shows the
    // reason as its error at once, without being touched first.
    const signing = component.form.get('keyChainId')!;
    expect(signing.hasError('signingKeyChain')).toBe(true);
    const errors = () =>
      [...page.querySelectorAll('mat-error')].map((error) => error.textContent?.trim());
    expect(errors()).toEqual(['No trust list key chains. Create one in Keys.']);
    expect(hints(page, 'Key chain used to sign the trust list JWT')).toHaveLength(0);
    const links = [...page.querySelectorAll<HTMLAnchorElement>('a[href^="/keys/create"]')];
    expect(
      links.map((link) => [link.getAttribute('href'), link.target, link.textContent?.trim()])
    ).toEqual([
      [
        '/keys/create?usage=trustList&from=form',
        '_blank',
        expect.stringMatching(/Create trust list key chain\s+\(opens in a new tab\)$/),
      ],
    ]);

    // Created in the other tab: Reload removes the error, the link and itself, and focus moves to
    // the signing key chain select.
    answers.keyChains = { status: 200, body: keyChains };
    const reload = buttons(page, 'Reload key chains')[0];
    reload.focus();
    reload.click();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(buttons(page, 'Reload key chains')).toHaveLength(0);
      expect(document.activeElement?.getAttribute('formcontrolname')).toBe('keyChainId');
    });
    expect(page.querySelector('a[href^="/keys/create"]')).toBeNull();
    expect(hints(page, 'Key chain used to sign the trust list JWT')).toHaveLength(1);
    expect(errors()).toEqual([]);
    expect(signing.value).toBe('');
    expect(signing.valid).toBe(true);
  });

  it('on edit, the empty signing option keeps the current trust list key chain', async () => {
    const { harness, component, page } = await render();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(page.querySelector('form')).not.toBeNull();
      expect(component.loadingKeyChains).toBe(false);
    });

    const signing = component.form.get('keyChainId')!;
    signing.setValue('');
    signing.markAsTouched();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(selected(page, 'keyChainId')).toBe('Keep the current key chain');
    });
    expect(hints(page, 'Key chain used to sign the trust list JWT')).toHaveLength(1);
    expect(signing.valid).toBe(true);
    expect(page.querySelector('a[href^="/keys/create"]')).toBeNull();

    // Saving leaves keyChainId out, so the backend keeps the current key chain.
    const sent: Request[] = [];
    client.setConfig({
      fetch: async (input: RequestInfo | URL) => {
        const request = input instanceof Request ? input : new Request(input);
        sent.push(request.clone());
        return json({ status: 200, body: trustList });
      },
    });
    await component.onSubmit();
    const update = sent.find((request) => request.method === 'PUT');
    expect(new URL(update!.url).pathname).toMatch(/\/api\/trust-list\/membership-issuers$/);
    const body = (await update!.json()) as Record<string, unknown>;
    expect(body).not.toHaveProperty('keyChainId');
    expect(body['entities']).toHaveLength(2);
    // The saved list's page, as federation trust anchors open theirs
    expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith([
      '/trust-list',
      'membership-issuers',
    ]);
  });

  it('on edit, does not save with a signing key chain of another usage, selected or kept', async () => {
    // The current signing key chain now signs credentials, so the tenant has no trust list key
    // chain, and an update that names it or keeps it fails.
    answers.keyChains = {
      status: 200,
      body: [keyChains[0], keyChains[1], { id: 'trust-list-signing', usageType: 'attestation' }],
    };
    const { harness, component, page, snackBar, navigate } = await render();
    const errors = () =>
      [...page.querySelectorAll('mat-error')].map((error) => error.textContent?.trim());
    // The select looks filled in, so it shows why at once, without being touched first.
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(errors()).toEqual([
        'This is not a trust list key chain, so saving fails. Choose another.',
      ]);
    });
    const signing = component.form.get('keyChainId')!;
    expect(signing.hasError('signingKeyChain')).toBe(true);
    // Save sends nothing the backend refuses: it points at the select instead.
    buttons(page, 'Save Changes')[0].click();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(document.activeElement?.getAttribute('formcontrolname')).toBe('keyChainId');
    });
    expect(snackBar).toHaveBeenLastCalledWith(
      'Check the highlighted fields in Basic Information.',
      'Close',
      expect.anything()
    );
    expect(navigate).not.toHaveBeenCalled();

    // Keeping the current key chain keeps the same key chain, so it fails the same way.
    signing.setValue('');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(selected(page, 'keyChainId')).toBe('Keep the current key chain');
    });
    expect(errors()).toEqual([
      'The current key chain is not a trust list key chain, so saving fails. Choose another.',
    ]);
    expect(signing.hasError('signingKeyChain')).toBe(true);
    expect(
      [...page.querySelectorAll('a[href^="/keys/create"]')].map((link) => link.getAttribute('href'))
    ).toEqual(['/keys/create?usage=trustList&from=form']);
    expect(buttons(page, 'Reload key chains')).toHaveLength(1);
  });

  it('on edit, does not save with a signing key chain that no longer exists, selected or kept', async () => {
    answers.keyChains = { status: 200, body: [keyChains[0], keyChains[1]] };
    const { harness, component, page } = await render();
    const errors = () =>
      [...page.querySelectorAll('mat-error')].map((error) => error.textContent?.trim());
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(errors()).toEqual(['This key chain does not exist, so saving fails. Choose another.']);
    });

    component.form.get('keyChainId')!.setValue('');
    harness.detectChanges();
    expect(errors()).toEqual([
      'The current key chain does not exist, so saving fails. Choose another.',
    ]);
    expect(component.form.get('keyChainId')!.invalid).toBe(true);
  });

  it('shows the signing key chain error at once when the trust list arrives after the key chains', async () => {
    answers.keyChains = { status: 200, body: [keyChains[0], keyChains[1]] };
    let releaseTrustList!: () => void;
    const trustListArrives = new Promise<void>((resolve) => (releaseTrustList = resolve));
    client.setConfig({
      fetch: async (input: RequestInfo | URL) => {
        const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
        if (path.endsWith('/api/key-chain')) return json(answers.keyChains!);
        await trustListArrives;
        return json(answers.trustList!);
      },
    });
    const { harness, component, page } = await render();
    await vi.waitFor(() => expect(component.attestationKeyChains).toHaveLength(1));

    releaseTrustList();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(
        [...page.querySelectorAll('mat-error')].map((error) => error.textContent?.trim())
      ).toEqual(['This key chain does not exist, so saving fails. Choose another.']);
    });
  });

  it('keeps an issue the backend put at the signing key chain when the key chains reload', async () => {
    const { harness, component, page } = await render();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(page.querySelector('form')).not.toBeNull();
      expect(component.loadingKeyChains).toBe(false);
    });
    const signing = component.form.get('keyChainId')!;
    signing.setErrors({ server: 'Rejected by the backend' });

    // The user returns from creating a key chain in another tab.
    component.openKeyChainCreation(page);
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(keyChainRequests).toBe(2));
    await vi.waitFor(() => expect(component.loadingKeyChains).toBe(false));

    expect(component.fieldError('keyChainId')).toBe('Rejected by the backend');
    // Editing the field removes it.
    signing.setValue('');
    expect(component.fieldError('keyChainId')).toBe('');
  });

  it('on create, does not block an empty signing key chain while the key chains are unknown', async () => {
    answers.trustList = null;
    answers.keyChains = { status: 200, body: [keyChains[0], keyChains[1]] };
    const { harness, component, page } = await render('/trust-list/create');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(buttons(page, 'Reload key chains')).toHaveLength(1);
    });
    const signing = component.form.get('keyChainId')!;
    expect(signing.hasError('signingKeyChain')).toBe(true);

    // After a failed reload nothing is known about the key chains, so the select only says that
    // and offers a retry; the backend answers for a save.
    answers.keyChains = { status: 500, body: failure };
    buttons(page, 'Reload key chains')[0].click();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(buttons(page, 'Retry loading key chains')).toHaveLength(1);
    });
    expect(signing.valid).toBe(true);
    expect(hints(page, 'Could not load key chains.')).toHaveLength(1);
    expect(page.querySelector('a[href^="/keys/create"]')).toBeNull();
  });

  it('reloads the key chains after one was created, keeping the focus while one is missing', async () => {
    // Neither a credential signing nor a status list key chain exists.
    answers.keyChains = { status: 200, body: [keyChains[2]] };
    const { harness, component, page } = await render();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(buttons(page, 'Reload key chains')).toHaveLength(1);
    });
    const createLinks = () =>
      [...page.querySelectorAll('a[href^="/keys/create"]')].map((link) =>
        link.getAttribute('href')
      );
    expect(createLinks()).toEqual([
      '/keys/create?usage=attestation&from=form',
      '/keys/create?usage=statusList&from=form',
    ]);
    const header = () => page.querySelector('mat-panel-description')?.textContent?.trim();
    // The stored issuer key chain is not among the loaded ones.
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(selected(page, 'issuerKeyChainId')).toBe('issuer-keys (does not exist)');
    });
    expect(header()).toBe('Check the selected key chains');

    // A reload that fails keeps the button, now to retry, and the focus on it. Nothing is known
    // about the key chains then, so the links go and the stored key chain gets no reason.
    answers.keyChains = { status: 500, body: failure };
    const reload = buttons(page, 'Reload key chains')[0];
    reload.focus();
    reload.click();
    harness.detectChanges();
    expect(reload.getAttribute('aria-busy')).toBe('true');
    expect(hints(page, 'Loading key chains…')).toHaveLength(3);
    await vi.waitFor(() => expect(component.loadingKeyChains).toBe(false));
    harness.detectChanges();
    expect(buttons(page, 'Retry loading key chains')).toContain(reload);
    expect(createLinks()).toEqual([]);
    expect(document.activeElement).toBe(reload);
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(selected(page, 'issuerKeyChainId')).toBe('issuer-keys');
    });
    expect(header()).toBe('Using system certificates');

    // A status list key chain was created in the other tab; the issuer still has none, so the
    // same button stays to reload, with the focus on it.
    answers.keyChains = { status: 200, body: [keyChains[1], keyChains[2]] };
    reload.click();
    await vi.waitFor(() => expect(component.loadingKeyChains).toBe(false));
    harness.detectChanges();
    expect(createLinks()).toEqual(['/keys/create?usage=attestation&from=form']);
    expect(buttons(page, 'Reload key chains')).toEqual([reload]);
    expect(document.activeElement).toBe(reload);

    // With both created, the links and the button are gone and focus moves to the first select.
    answers.keyChains = { status: 200, body: keyChains };
    reload.click();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(buttons(page, 'Reload key chains')).toHaveLength(0);
      expect(document.activeElement?.getAttribute('formcontrolname')).toBe('issuerKeyChainId');
    });
    expect(page.querySelector('a[href^="/keys/create"]')).toBeNull();
    expect(hints(page, 'Key chain used for credential signing')).toHaveLength(1);
    expect(hints(page, 'Key chain used for status list signing')).toHaveLength(1);
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(selected(page, 'issuerKeyChainId')).toBe('Issuer keys (issuer-keys)');
      expect(selected(page, 'revocationKeyChainId')).toBe('status-keys');
    });
    expect(header()).toBe('Using system certificates');
  });

  /** Opens the select of this form control and reads its option groups and options. */
  async function openOptions(harness: RouterTestingHarness, page: HTMLElement, control: string) {
    page.querySelector<HTMLElement>(`mat-select[formcontrolname="${control}"]`)!.click();
    let options: (string | undefined)[] = [];
    await vi.waitFor(() => {
      harness.detectChanges();
      options = [...document.querySelectorAll('mat-option')].map((option) =>
        option.textContent?.trim()
      );
      expect(options.length).toBeGreaterThan(0);
    });
    const groups = [...document.querySelectorAll('mat-optgroup .mat-mdc-optgroup-label')].map(
      (label) => label.textContent?.trim()
    );
    return { groups, options };
  }

  /** The stored list, whose internal entity uses its credential signing key chain for revocation. */
  const revokedWithIssuerKeys = {
    status: 200,
    body: {
      ...trustList,
      entityConfig: [
        { ...trustList.entityConfig[0], revocationKeyChainId: 'issuer-keys' },
        trustList.entityConfig[1],
      ],
    },
  };

  it('offers credential signing key chains for revocation when no status list key chain exists', async () => {
    answers.trustList = revokedWithIssuerKeys;
    answers.keyChains = { status: 200, body: [keyChains[0], keyChains[2]] };
    const { harness, component, page } = await render();

    await vi.waitFor(() => {
      harness.detectChanges();
      expect(component.loadingKeyChains).toBe(false);
      expect(selected(page, 'revocationKeyChainId')).toBe('Issuer keys (issuer-keys)');
    });
    // They sign the status lists then, so the select offers them and says why.
    expect(
      hints(
        page,
        'No status list key chains, so a credential signing key chain signs the status lists.'
      )
    ).toHaveLength(1);
    expect(page.querySelector('mat-panel-description')?.textContent?.trim()).toBe(
      'Using system certificates'
    );
    // The select is not empty, so nothing asks for a status list key chain.
    expect(page.querySelector('a[href^="/keys/create"]')).toBeNull();
    expect(buttons(page, 'Reload key chains')).toHaveLength(0);
    // Only credential signing key chains, under their own heading; not the trust list key chain.
    expect(await openOptions(harness, page, 'revocationKeyChainId')).toEqual({
      groups: ['Credential signing key chains'],
      options: ['Issuer keys (issuer-keys)'],
    });
  });

  it('offers credential signing key chains after the status list ones, for pinned status lists', async () => {
    answers.trustList = revokedWithIssuerKeys;
    const { harness, component, page } = await render();

    await vi.waitFor(() => {
      harness.detectChanges();
      expect(component.loadingKeyChains).toBe(false);
      expect(selected(page, 'revocationKeyChainId')).toBe('Issuer keys (issuer-keys)');
    });
    // The backend accepts it, so no reason and no "check" in the header, but the hint says which
    // status lists it signs.
    const pinnedOnly =
      'A credential signing key chain signs only the status lists pinned to it; the others are signed by a status list key chain.';
    expect(hints(page, pinnedOnly)).toHaveLength(1);
    expect(page.querySelector('mat-panel-description')?.textContent?.trim()).toBe(
      'Using system certificates'
    );

    // Choosing a status list key chain drops the hint, and the credential signing key chain stays
    // offered, so the choice can be undone.
    component.entitiesArray.at(0).get('revocationKeyChainId')?.setValue('status-keys');
    harness.detectChanges();
    expect(hints(page, pinnedOnly)).toHaveLength(0);
    expect(hints(page, 'Key chain used for status list signing')).toHaveLength(1);
    // Status list key chains first, then the credential signing ones under their own heading.
    expect(await openOptions(harness, page, 'revocationKeyChainId')).toEqual({
      groups: [
        'Status list key chains',
        'Credential signing key chains (for status lists pinned to them)',
      ],
      options: ['status-keys', 'Issuer keys (issuer-keys)'],
    });
  });

  it('says why a stored revocation key chain of another usage type is not offered', async () => {
    answers.trustList = {
      status: 200,
      body: {
        ...trustList,
        entityConfig: [
          { ...trustList.entityConfig[0], revocationKeyChainId: 'trust-list-signing' },
          trustList.entityConfig[1],
        ],
      },
    };
    const { harness, page } = await render();

    await vi.waitFor(() => {
      harness.detectChanges();
      expect(selected(page, 'revocationKeyChainId')).toBe(
        'trust-list-signing (not a status list or credential signing key chain)'
      );
    });
    expect(
      hints(
        page,
        'This is not a status list or credential signing key chain; saving still puts its certificate in the trust list. Choose another.'
      )
    ).toHaveLength(1);
    expect(page.querySelector('mat-panel-description')?.textContent?.trim()).toBe(
      'Check the selected key chains'
    );
  });

  it('says why a stored key chain is not among the loaded key chains', async () => {
    // issuer-keys now signs status lists, trust-list-signing signs credentials, status-keys is gone.
    answers.keyChains = {
      status: 200,
      body: [
        { id: 'issuer-keys', usageType: 'statusList' },
        { id: 'trust-list-signing', usageType: 'attestation' },
      ],
    };
    const { harness, component, page } = await render();

    await vi.waitFor(() => {
      harness.detectChanges();
      expect(selected(page, 'keyChainId')).toBe('trust-list-signing (not a trust list key chain)');
      expect(selected(page, 'issuerKeyChainId')).toBe(
        'issuer-keys (not a credential signing key chain)'
      );
      expect(selected(page, 'revocationKeyChainId')).toBe('status-keys (does not exist)');
    });
    // The select shows what Save sends, and its hint what saving does with it.
    expect(component.form.get('keyChainId')?.value).toBe('trust-list-signing');
    expect(component.entitiesArray.at(0).value).toMatchObject({
      issuerKeyChainId: 'issuer-keys',
      revocationKeyChainId: 'status-keys',
    });
    // Saving fails with that signing key chain, so its select shows that as its error.
    expect(
      [...page.querySelectorAll('mat-error')].map((error) => error.textContent?.trim())
    ).toEqual(['This is not a trust list key chain, so saving fails. Choose another.']);
    expect(
      hints(
        page,
        'This is not a credential signing key chain; saving still puts its certificate in the trust list. Choose another.'
      )
    ).toHaveLength(1);
    expect(
      hints(page, 'This key chain does not exist, so saving fails. Choose another.')
    ).toHaveLength(1);
    // The first entity's panel is collapsed, so its header says the key chains need a look.
    const descriptions = [...page.querySelectorAll('mat-panel-description')].map((description) =>
      description.textContent?.trim()
    );
    expect(descriptions).toEqual(['Check the selected key chains', 'Using external certificates']);
  });

  it('reloads the key chains once the user returns from creating one in another tab', async () => {
    answers.keyChains = { status: 200, body: [keyChains[2]] };
    const { harness, component, page } = await render();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(buttons(page, 'Reload key chains')).toHaveLength(1);
    });
    // Returning to the tab without having followed a create link loads nothing; a reload would
    // set loadingKeyChains at once.
    window.dispatchEvent(new Event('focus'));
    expect(component.loadingKeyChains).toBe(false);

    const link = page.querySelector<HTMLAnchorElement>(
      'a[href="/keys/create?usage=attestation&from=form"]'
    )!;
    // The test opens no tab.
    link.addEventListener('click', (event) => event.preventDefault());
    link.focus();
    link.click();
    answers.keyChains = { status: 200, body: keyChains };
    window.dispatchEvent(new Event('focus'));

    // Both key chains exist now, so the links are gone and focus moves to the first select.
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(page.querySelector('a[href^="/keys/create"]')).toBeNull();
      expect(document.activeElement?.getAttribute('formcontrolname')).toBe('issuerKeyChainId');
    });
    expect(keyChainRequests).toBe(2);
    // Only the first return reloads.
    window.dispatchEvent(new Event('focus'));
    expect(component.loadingKeyChains).toBe(false);
    expect(keyChainRequests).toBe(2);
  });

  it('retries the failed key chains with the trust list', async () => {
    answers.trustList = { status: 500, body: failure };
    answers.keyChains = { status: 500, body: failure };
    const { harness, component, page } = await render();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(buttons(page, 'Retry')).toHaveLength(1);
      expect(component.keyChainsLoadError).not.toBe('');
    });

    answers.trustList = { status: 200, body: trustList };
    answers.keyChains = { status: 200, body: keyChains };
    buttons(page, 'Retry')[0].click();

    await vi.waitFor(() => {
      harness.detectChanges();
      expect(page.querySelector('form')).not.toBeNull();
      expect(hints(page, 'Could not load key chains.')).toHaveLength(0);
    });
    expect(buttons(page, 'Retry loading key chains')).toHaveLength(0);
  });

  describe('Save', () => {
    /** Renders the page at `url` and waits for its form and key chains. */
    async function renderForm(url?: string) {
      const rendered = await render(url);
      await vi.waitFor(() => {
        rendered.harness.detectChanges();
        expect(rendered.page.querySelector('form')).not.toBeNull();
        expect(rendered.component.loadingKeyChains).toBe(false);
      });
      return rendered;
    }

    const headers = (page: HTMLElement) => [
      ...page.querySelectorAll<HTMLElement>('mat-expansion-panel-header'),
    ];
    const errors = (page: HTMLElement) =>
      [...page.querySelectorAll('mat-error')].map((error) => error.textContent?.trim());

    it('opens the collapsed entity that keeps the trust list from saving and focuses the field', async () => {
      const { harness, component, page, snackBar } = await renderForm();
      // Only the last entity opens, so the first one's missing name is out of sight.
      component.entitiesArray.at(0).patchValue({ infoName: '' });
      harness.detectChanges();
      expect(headers(page)[0].getAttribute('aria-expanded')).toBe('false');
      expect(errors(page)).toEqual([]);

      // Save is not disabled for an incomplete form: a click says what is missing.
      const save = buttons(page, 'Save Changes')[0];
      expect(save.disabled).toBe(false);
      expect(save.getAttribute('aria-disabled')).toBeNull();
      save.click();

      await vi.waitFor(() => {
        harness.detectChanges();
        expect(document.activeElement?.getAttribute('formcontrolname')).toBe('infoName');
      });
      const panels = [...page.querySelectorAll('mat-expansion-panel')];
      expect(panels[0].contains(document.activeElement)).toBe(true);
      expect(headers(page).map((header) => header.getAttribute('aria-expanded'))).toEqual([
        'true',
        'false',
      ]);
      expect(errors(page)).toEqual(['Entity name is required']);
      expect(snackBar).toHaveBeenLastCalledWith(
        'Check the highlighted fields in Internal Entity #1.',
        'Close',
        expect.anything()
      );
      expect(saveRequests).toBe(0);
      // Collapsed again by opening the other entity, its header still says it needs a look.
      headers(page)[1].click();
      harness.detectChanges();
      expect(headers(page)[0].getAttribute('aria-expanded')).toBe('false');
      expect(page.querySelector('mat-panel-description')?.textContent?.trim()).toBe(
        'Check the highlighted fields'
      );
    });

    it('names every entity with an error and asks for missing certificates', async () => {
      const { harness, component, page, snackBar } = await renderForm();
      component.entitiesArray.at(1).patchValue({ issuerCertPem: '' });
      component.addInternalEntity();
      component.entitiesArray.at(2).patchValue({
        infoName: 'Own Issuer',
        infoContactUri: 'info@example.com',
        infoWebsite: 'https://example.com/',
        issuerKeyChainId: 'issuer-keys',
        revocationKeyChainId: 'status-keys',
      });
      harness.detectChanges();

      buttons(page, 'Save Changes')[0].click();

      await vi.waitFor(() => {
        harness.detectChanges();
        expect(headers(page).map((header) => header.getAttribute('aria-expanded'))).toEqual([
          'false',
          'true',
          'false',
        ]);
      });
      expect(snackBar).toHaveBeenLastCalledWith(
        'Check the highlighted fields in External Entity #2.',
        'Close',
        expect.anything()
      );
      expect(errors(page)).toEqual(['Enter or load the issuer certificate.']);
      expect(saveRequests).toBe(0);
    });

    it('does not send an entered certificate that is not a certificate and says why', async () => {
      const { harness, page, snackBar } = await renderForm();
      const fields = page.querySelectorAll<HTMLTextAreaElement>(
        '[formcontrolname="issuerCertPem"] textarea'
      );
      const issuer = fields[fields.length - 1];
      issuer.value = 'not a certificate';
      issuer.dispatchEvent(new Event('input'));
      harness.detectChanges();

      buttons(page, 'Save Changes')[0].click();

      await vi.waitFor(() => {
        harness.detectChanges();
        expect(errors(page)).toEqual([
          'Enter one X.509 certificate as PEM or Base64 DER, or load a certificate file.',
        ]);
      });
      expect(snackBar).toHaveBeenLastCalledWith(
        'Check the highlighted fields in External Entity #2.',
        'Close',
        expect.anything()
      );
      expect(saveRequests).toBe(0);
    });

    it('asks for the ID, the scheme and an entity on a new trust list, starting at the ID', async () => {
      const { harness, page, snackBar } = await renderForm('/trust-list/create');

      buttons(page, 'Create Trust List')[0].click();

      await vi.waitFor(() => {
        harness.detectChanges();
        expect(document.activeElement?.getAttribute('formcontrolname')).toBe('id');
      });
      expect(errors(page)).toEqual([
        'ID is required',
        'Enter the name of the scheme.',
        'Enter the street address.',
        'Enter the country of the scheme operator, for example DE.',
        'Enter an e-mail address; ETSI TS 119 602 requires one.',
        'Enter a website; ETSI TS 119 602 requires one.',
        'Enter where users find information about the scheme and the list.',
        'Enter the URI of the policy of the scheme.',
      ]);
      expect(snackBar).toHaveBeenLastCalledWith(
        'Check the highlighted fields in Basic Information, Scheme Information. Add at least one trusted entity.',
        'Close',
        expect.anything()
      );
      expect(saveRequests).toBe(0);
    });

    it('moves focus to Add Internal Entity when no entity is listed', async () => {
      answers.trustList = { status: 200, body: { ...trustList, entityConfig: [] } };
      const { harness, page, snackBar } = await renderForm();

      buttons(page, 'Save Changes')[0].click();

      await vi.waitFor(() => {
        harness.detectChanges();
        expect(document.activeElement).toBe(buttons(page, 'Add Internal Entity')[0]);
      });
      expect(snackBar).toHaveBeenLastCalledWith(
        'Add at least one trusted entity.',
        'Close',
        expect.anything()
      );
      expect(saveRequests).toBe(0);
    });

    it('says in an entity header only what its fields show', async () => {
      const { harness, component, page } = await renderForm();
      const descriptions = () =>
        [...page.querySelectorAll('mat-panel-description')].map((description) =>
          description.textContent?.trim()
        );
      // A chosen provider type is touched but valid; the empty fields next to it show no error yet.
      component.addInternalEntity();
      component.entitiesArray.at(2).get('providerType')?.markAsTouched();
      harness.detectChanges();
      expect(errors(page)).toEqual([]);
      expect(descriptions()[2]).toBe('Using system certificates');

      buttons(page, 'Save Changes')[0].click();
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(descriptions()[2]).toBe('Check the highlighted fields');
      });

      // After a Save, a new entity shows its errors at once, as Material's form fields do.
      component.addExternalEntity();
      harness.detectChanges();
      expect(descriptions()[3]).toBe('Check the highlighted fields');
      expect(errors(page)).toContain('Enter or load the issuer certificate.');
    });

    it('says a certificate is missing only once its field was touched', async () => {
      const { harness, component, page } = await renderForm();
      component.addExternalEntity();
      harness.detectChanges();
      expect(errors(page)).toEqual([]);

      component.entitiesArray.at(2).get('issuerCertPem')?.markAsTouched();
      harness.detectChanges();
      expect(errors(page)).toEqual(['Enter or load the issuer certificate.']);
    });

    it('focuses a field its opening panel still hides once the panel has expanded', async () => {
      const { harness, component, page } = await renderForm();
      component.entitiesArray.at(0).patchValue({ infoName: '' });
      harness.detectChanges();
      const panel = harness
        .routeDebugElement!.queryAll(By.directive(MatExpansionPanel))[0]
        .injector.get(MatExpansionPanel);
      const name = page.querySelector<HTMLInputElement>('input[formcontrolname="infoName"]')!;
      const save = buttons(page, 'Save Changes')[0];
      // A browser refuses the focus while the opening transition still hides the panel's content.
      let refused = 0;
      const refuseFocus = () => {
        const focus = name.focus.bind(name);
        name.focus = () => {
          name.focus = focus;
          refused++;
        };
      };

      refuseFocus();
      save.focus();
      save.click();
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(refused).toBe(1);
      });
      expect(document.activeElement).toBe(save);
      panel.afterExpand.emit();
      expect(document.activeElement).toBe(name);

      // Focus the user has moved meanwhile stays where it is.
      panel.close();
      harness.detectChanges();
      refuseFocus();
      save.focus();
      save.click();
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(refused).toBe(2);
      });
      const addEntity = buttons(page, 'Add External Entity')[0];
      addEntity.focus();
      panel.afterExpand.emit();
      expect(document.activeElement).toBe(addEntity);

      // A panel closed again before it expanded leaves the focus alone, then and later.
      panel.close();
      harness.detectChanges();
      refuseFocus();
      save.focus();
      save.click();
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(refused).toBe(3);
      });
      panel.close();
      panel.afterExpand.emit();
      expect(document.activeElement).toBe(save);
    });

    it("shows the backend's issue under a certificate field", async () => {
      const { harness, page, snackBar } = await renderForm();
      answers.trustList = {
        status: 400,
        body: {
          statusCode: 400,
          message: 'Validation failed',
          errors: [
            { path: ['entities', 1, 'info', 'uri'], message: 'Invalid URL' },
            { path: ['entities', 1, 'issuerCertPem'], message: 'Invalid PEM' },
          ],
        },
      };
      const save = buttons(page, 'Save Changes')[0];

      save.click();

      await vi.waitFor(() => {
        harness.detectChanges();
        expect(errors(page)).toEqual(['Invalid URL', 'Invalid PEM']);
      });
      expect(saveRequests).toBe(1);

      // Until a rejected field is edited, Save points at it instead of sending the same again.
      save.click();
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(document.activeElement?.getAttribute('formcontrolname')).toBe('infoUri');
      });
      expect(snackBar).toHaveBeenLastCalledWith(
        'Check the highlighted fields in External Entity #2.',
        'Close',
        expect.anything()
      );
      expect(saveRequests).toBe(1);
    });

    it('stays focusable and says why while the trust list is being saved', async () => {
      const { harness, component, page } = await renderForm();
      // The update never answers.
      answers.trustList = null;
      const save = buttons(page, 'Save Changes')[0];
      save.focus();
      save.click();
      harness.detectChanges();

      expect(component.saving).toBe(true);
      expect(save.disabled).toBe(false);
      expect(save.getAttribute('aria-disabled')).toBe('true');
      expect(document.activeElement).toBe(save);
      const tooltip = harness
        .routeDebugElement!.queryAll(By.directive(MatTooltip))
        .find((element) => element.nativeElement === save)!
        .injector.get(MatTooltip);
      expect(tooltip.message).toBe('Saving the trust list…');
      // A second click while the save runs sends nothing.
      save.click();
      await vi.waitFor(() => expect(saveRequests).toBe(1));
      await new Promise((resolve) => setTimeout(resolve));
      expect(saveRequests).toBe(1);
    });
  });
});
