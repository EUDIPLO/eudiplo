import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { MATERIAL_ANIMATIONS } from '@angular/material/core';
import { MatTabGroupHarness } from '@angular/material/tabs/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CredentialConfig } from '@eudiplo/sdk-core';
import { JwtService } from '../../../services/jwt.service';

import { CredentialConfigShowComponent } from './credential-config-show.component';
import { renderDownloadButton } from '../../../config-portability/config-document.testing';
import { CredentialConfigService } from '../credential-config.service';
import { effectiveRoles } from '../../../services/role-grants';
import { CLAIM_FORMAT_LABELS } from '../../../utils/claim-formats';

describe('CredentialConfigShowComponent', () => {
  let component: CredentialConfigShowComponent;
  let fixture: ComponentFixture<CredentialConfigShowComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CredentialConfigShowComponent],
      providers: [provideRouter([])],
    }).compileComponents();

    fixture = TestBed.createComponent(CredentialConfigShowComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('summarizes hosted type metadata: display name fallback and SCA transaction data types', () => {
    component.config = {
      id: 'payment',
      config: { format: 'dc+sd-jwt' },
      vct: {
        display: [{ locale: 'en', name: 'Payment card', description: 'For payments' }],
        category: 'urn:eu:europa:ec:eudi:sua:sca',
        transaction_data_types: { 'urn:eudi:sca:payment:1': {} },
      },
    } as unknown as CredentialConfig;

    expect(component.vctName).toBe('Payment card');
    expect(component.vctDescription).toBe('For payments');
    expect(component.vctTransactionDataTypes).toEqual(['urn:eudi:sca:payment:1']);
  });

  it('prefers name and lists no transaction data types without them', () => {
    component.config = {
      id: 'pid',
      config: { format: 'dc+sd-jwt' },
      vct: { name: 'PID', display: [{ locale: 'en', name: 'Card' }] },
    } as unknown as CredentialConfig;

    expect(component.vctName).toBe('PID');
    expect(component.vctTransactionDataTypes).toEqual([]);
  });
});

describe('CredentialConfigShowComponent schema metadata', () => {
  function render(roles: string[], extra: Record<string, unknown> = {}): HTMLElement {
    TestBed.configureTestingModule({
      imports: [CredentialConfigShowComponent],
      providers: [
        provideRouter([]),
        {
          provide: JwtService,
          useValue: {
            hasRole: (role: string | string[]) =>
              [role].flat().some((r) => effectiveRoles(roles).includes(r)),
            // Read by the ownership notice the screen renders.
            canUseConfigPortability: () => false,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(CredentialConfigShowComponent);
    fixture.componentInstance.config = {
      id: 'pid',
      config: { format: 'dc+sd-jwt' },
      ...extra,
    } as unknown as CredentialConfig;
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  const linked = { schemaMeta: { id: 'https://catalog.example/schema-metadata/schema-1' } };

  it('offers no schema pages, which were removed with the sandbox registrar', () => {
    const page = render(['issuance:manage', 'registrar:manage']);

    expect(page.querySelector('[aria-label="Create schema for this configuration"]')).toBeNull();
  });

  it('shows the linked schema ID as text', () => {
    const page = render(['issuance:manage', 'registrar:manage'], linked);

    expect(page.querySelector('a[href*="/schema"]')).toBeNull();
    expect(page.textContent).toContain('https://catalog.example/schema-metadata/schema-1');
  });
});

describe('CredentialConfigShowComponent credential features', () => {
  async function settingsPage(extra: Record<string, unknown>): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      imports: [CredentialConfigShowComponent],
      providers: [
        provideRouter([]),
        { provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } },
        {
          provide: JwtService,
          useValue: { hasRole: () => true, canUseConfigPortability: () => false },
        },
      ],
    });
    const fixture = TestBed.createComponent(CredentialConfigShowComponent);
    fixture.componentInstance.config = {
      id: 'pid',
      config: { format: 'dc+sd-jwt' },
      ...extra,
    } as unknown as CredentialConfig;
    fixture.detectChanges();
    const tabs = await TestbedHarnessEnvironment.loader(fixture).getHarness(MatTabGroupHarness);
    await tabs.selectTab({ label: /Settings/ });
    return fixture.nativeElement as HTMLElement;
  }

  async function businessLogic(extra: Record<string, unknown>): Promise<string> {
    return (await settingsPage(extra)).textContent ?? '';
  }

  /** The value of a settings row, by its title. */
  function row(page: HTMLElement, title: string): string | undefined {
    const item = [...page.querySelectorAll('mat-list-item')].find(
      (element) => element.querySelector('[matListItemTitle]')?.textContent?.trim() === title
    );
    return item?.querySelector('[matListItemLine]')?.textContent?.replace(/\s+/g, ' ').trim();
  }

  it.each([
    [null, '1 hour (default)'],
    [1, '1 second'],
    [60, '1 minute'],
    [3600, '1 hour'],
  ])(
    'shows what the times are rounded to with a granularity of %s',
    async (timeGranularity, text) => {
      const page = await settingsPage({ lifeTime: 300, timeGranularity });
      expect(row(page, 'Times Rounded To')).toBe(text);
    }
  );

  it('shows the settings of the edit page that are left at their defaults', async () => {
    const page = await settingsPage({});

    expect(row(page, 'Signing Key Chain')).toBe('Default key chain');
    expect(row(page, 'Scope')).toBe('None');
    expect(row(page, 'SD-JWT Trust Format')).toBe('X.509 certificate chain (x5c header)');
    expect(row(page, 'Single Active Credential')).toBe('Disabled');
    expect(row(page, 'Supported Proof Types')).toBe('Attestation, JWT');
    expect(row(page, 'Attribute Provider')).toBe('None');
    expect(page.textContent).toContain('Not published.');
    expect(page.textContent).toContain('No interactive authorization required.');
    expect(page.textContent).not.toContain('Claim Source Rules');
    expect(page.textContent).not.toContain('Subject Binding');
  });

  it('shows signing, trust, proof types, reuse policy and claim source rules as configured', async () => {
    const page = await settingsPage({
      keyChain: { id: 'signer', usageType: 'attestation' },
      sdJwtTrustFormat: 'federation',
      activeCredentials: { enabled: true },
      claimSources: { claims: [{}, {}] },
      subjectBinding: { rules: [] },
      config: {
        format: 'dc+sd-jwt',
        scope: 'pid',
        proofTypesSupported: ['jwt'],
        credentialReusePolicy: {
          options: [{ details: ['once_only', 'rotating-batch'], batch_size: 10 }],
        },
      },
    });

    expect(row(page, 'Signing Key Chain')).toBe('signer (attestation)');
    expect(row(page, 'Scope')).toBe('pid');
    expect(row(page, 'SD-JWT Trust Format')).toBe('OpenID Federation (iss claim)');
    expect(row(page, 'Single Active Credential')).toContain('Enabled');
    expect(row(page, 'Supported Proof Types')).toBe('JWT');
    expect(row(page, 'Claim Source Rules')).toContain('2 rules');
    expect(row(page, 'Subject Binding')).toContain('A rule is configured');
    expect(page.textContent).toContain('Once only, Rotating batch');
    const batchSize = [...page.querySelectorAll('dt')].find(
      (term) => term.textContent?.trim() === 'Batch size'
    );
    expect(batchSize?.nextElementSibling?.textContent?.trim()).toBe('10');
    expect(page.textContent).not.toContain('Unused credentials reissue trigger');
    expect(page.textContent).not.toContain('further option');
  });

  it('says when the reuse policy has options the page does not show', async () => {
    const page = await settingsPage({
      config: {
        format: 'dc+sd-jwt',
        credentialReusePolicy: {
          options: [{ details: ['once_only'] }, { details: ['limited_time'] }],
        },
      },
    });
    expect(page.textContent?.replace(/\s+/g, ' ')).toContain(
      '1 further option; see the full configuration below.'
    );
  });

  it('shows no trust format for mDOC', async () => {
    const page = await settingsPage({ config: { format: 'mso_mdoc', docType: 'org.example.1' } });
    expect(row(page, 'SD-JWT Trust Format')).toBeUndefined();
  });

  it('lists the interactive authorization steps in order, with a link to the verification config', async () => {
    const page = await settingsPage({
      iaeActions: [
        { type: 'openid4vp_presentation', presentationConfigId: 'pid-check' },
        { type: 'redirect_to_web', url: 'https://example.com/form', description: 'Fill in' },
      ],
    });
    const steps = [...page.querySelectorAll('.iae-steps li')].map((step) => step.textContent ?? '');

    expect(steps).toHaveLength(2);
    expect(steps[0]).toContain('Step 1: OID4VP Presentation');
    expect(steps[1]).toContain('Step 2: Redirect to Web');
    expect(steps[1]).toContain('https://example.com/form');
    expect(
      page.querySelector<HTMLAnchorElement>('a[href="/presentation-config/pid-check"]')
    ).not.toBeNull();
  });

  it('says when credentials are revoked with their wallet unit', async () => {
    expect(
      await businessLogic({
        statusManagement: true,
        revokeWithWalletUnit: true,
        config: { format: 'dc+sd-jwt', keyAttestationsRequired: {} },
      })
    ).toContain('Enabled: credentials are revoked when their wallet unit attestation is revoked');
  });

  it('says that revocation relies on the wallet attestation without a key attestation', async () => {
    expect(await businessLogic({ statusManagement: true, revokeWithWalletUnit: true })).toContain(
      'revoked with their wallet attestation, which the built-in authorization server must require'
    );
  });

  it('says when they are not', async () => {
    const page = await businessLogic({});
    expect(page).toContain('Revoke with Wallet Unit');
    expect(page).not.toContain('Enabled: credentials are revoked');
    expect(page).toMatch(/Key Attestation\s*Not required/);
  });

  it('shows which authorization servers may authorize the credential', async () => {
    expect(row(await settingsPage({}), 'Authorization Servers')).toBe(
      'Every authorization server of the issuer settings'
    );
    TestBed.resetTestingModule();

    expect(
      row(
        await settingsPage({ authorizationServers: ['keycloak', 'pid-login'] }),
        'Authorization Servers'
      )
    ).toBe('Only keycloak, pid-login');
  });

  it('links the issuance policy the configuration names', async () => {
    expect(row(await settingsPage({}), 'Issuance Policy')).toBe('None');
    TestBed.resetTestingModule();

    expect(row(await settingsPage({ policyId: 'qeaa' }), 'Issuance Policy')).toBe('qeaa');
    const link = document.querySelector<HTMLAnchorElement>('a[href="/issuance-policies/qeaa"]');
    expect(link?.textContent?.trim()).toBe('qeaa');
  });

  it('shows the key attestation requirement it depends on, with its levels', async () => {
    const config = (keyAttestationsRequired: object) => ({
      config: { format: 'dc+sd-jwt', keyAttestationsRequired },
    });
    expect(await businessLogic(config({}))).toContain('Required, no level constraints');
    TestBed.resetTestingModule();
    expect(
      await businessLogic(
        config({ key_storage: ['iso_18045_high'], user_authentication: ['iso_18045_moderate'] })
      )
    ).toContain('Required: key storage ISO 18045 High; user authentication ISO 18045 Moderate');
  });
});

describe('CredentialConfigShowComponent loading', () => {
  it('says why the configuration could not be loaded instead of a blank page', async () => {
    const component = new CredentialConfigShowComponent(
      {
        getConfig: vi.fn().mockRejectedValue({ statusCode: 403, message: 'Forbidden resource' }),
      } as never,
      {} as never,
      { snapshot: { paramMap: { get: () => 'pid' } } } as never,
      { open: vi.fn() } as never,
      { navigate: vi.fn() } as never,
      {} as never
    );

    component.loadConfig();

    await vi.waitFor(() =>
      expect(component.loadError).toBe('Failed to load credential config: Forbidden resource')
    );
  });
});

describe('CredentialConfigShowComponent download', () => {
  it('downloads the configuration document', async () => {
    const downloadWithFeedback = vi.fn().mockResolvedValue(undefined);
    const component = new CredentialConfigShowComponent(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { downloadWithFeedback } as never
    );
    component.config = { id: 'pid' } as never;

    await component.downloadConfig();

    expect(downloadWithFeedback).toHaveBeenCalledWith('CredentialConfig', 'pid');
  });

  it('disables the button while the document is being downloaded', async () => {
    const button = await renderDownloadButton(CredentialConfigShowComponent, {
      providers: [
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { paramMap: convertToParamMap({ id: 'pid' }) } },
        },
        {
          provide: CredentialConfigService,
          useValue: { getConfig: async () => ({ id: 'pid', config: { format: 'dc+sd-jwt' } }) },
        },
      ],
      loaded: (component) => !!component.config,
      downloading: ['CredentialConfig', 'pid'],
    });

    expect(button?.getAttribute('aria-disabled')).toBe('true');
    expect(button?.getAttribute('aria-busy')).toBe('true');
  });

  it('stays enabled while another resource is being downloaded', async () => {
    const button = await renderDownloadButton(CredentialConfigShowComponent, {
      providers: [
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { paramMap: convertToParamMap({ id: 'pid' }) } },
        },
        {
          provide: CredentialConfigService,
          useValue: { getConfig: async () => ({ id: 'pid', config: { format: 'dc+sd-jwt' } }) },
        },
      ],
      loaded: (component) => !!component.config,
      downloading: ['CredentialConfig', 'other'],
    });

    expect(button).not.toBeNull();
    expect(button?.getAttribute('aria-disabled')).not.toBe('true');
    expect(button?.getAttribute('aria-busy')).toBe('false');
  });
});

describe('CredentialConfigShowComponent claim fields', () => {
  const fields = [
    {
      path: ['birthdate'],
      type: 'string',
      mandatory: true,
      disclosable: true,
      constraints: { pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      display: [{ locale: 'en-US', name: 'Date of birth' }],
    },
    {
      path: ['address'],
      type: 'object',
      constraints: {},
      children: [
        {
          path: ['country'],
          type: 'string',
          defaultValue: 'NL',
          disclosable: false,
          constraints: { minLength: 2, maxLength: 2 },
          display: [{ locale: 'de-DE', name: 'Land' }],
        },
      ],
    },
  ];

  /** The fixture of the last rendered page, for tests that change it afterwards. */
  let rendered: ComponentFixture<CredentialConfigShowComponent>;

  async function renderTab(
    label: RegExp,
    format = 'dc+sd-jwt',
    display?: object[],
    claims: object[] = fields
  ): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      imports: [CredentialConfigShowComponent],
      providers: [
        provideRouter([]),
        // Without animations the selected tab's body replaces the first one at once.
        { provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } },
        {
          provide: JwtService,
          useValue: { hasRole: () => true, canUseConfigPortability: () => false },
        },
      ],
    });
    const fixture = TestBed.createComponent(CredentialConfigShowComponent);
    fixture.componentInstance.config = {
      id: 'pid',
      config: { format, display },
      fields: claims,
    } as unknown as CredentialConfig;
    fixture.detectChanges();

    const tabs = await TestbedHarnessEnvironment.loader(fixture).getHarness(MatTabGroupHarness);
    await tabs.selectTab({ label });
    rendered = fixture;
    return fixture.nativeElement as HTMLElement;
  }

  /** What a claim's panel says under `label`. */
  function claimDetail(page: HTMLElement, key: string, label: string): string | undefined {
    const panel = Array.from(page.querySelectorAll('.claim-panel')).find(
      (element) => element.querySelector('.claim-path')?.textContent?.trim() === key
    );
    const term = Array.from(panel?.querySelectorAll('dt') ?? []).find(
      (element) => element.textContent?.trim() === label
    );
    return term?.nextElementSibling?.textContent?.replace(/\s+/g, ' ').trim();
  }

  function claimPanel(page: HTMLElement, key: string): string {
    const panel = Array.from(page.querySelectorAll('.claim-panel')).find(
      (element) => element.querySelector('.claim-path')?.textContent?.trim() === key
    );
    return panel?.textContent?.replace(/\s+/g, ' ') ?? '';
  }

  function claimSummary(page: HTMLElement, key: string): string {
    const panel = Array.from(page.querySelectorAll('.claim-panel')).find(
      (element) => element.querySelector('.claim-path')?.textContent?.trim() === key
    );
    return panel?.querySelector('mat-panel-description')?.textContent?.trim() ?? '';
  }

  it('previews a display without description or colors as the wallet default', async () => {
    const page = await renderTab(/Appearance/, 'dc+sd-jwt', [{ name: 'PID', locale: 'en-US' }]);
    expect(page.querySelector('.preview-name')?.textContent).toContain('PID');
    expect(page.querySelector('.preview-description')).toBeNull();
    expect(page.querySelector('.preview-note')?.textContent).toContain(
      'Wallets use their own colors where none are set.'
    );
    expect(page.querySelector('.preview-card')?.textContent).toContain('Wallet default');
  });

  it('previews every locale wallets receive of entries stored before the color and locale checks', async () => {
    const page = await renderTab(/Appearance/, 'dc+sd-jwt', [
      { name: 'PID', locale: 'en-US', background_color: '#12107C', text_color: 'navy' },
      { name: 'PID (copy)', locale: 'en-us' },
      { name: 'Ausweis', locale: 'de-DE' },
    ]);
    const previews = [...page.querySelectorAll('.preview-card')];
    expect(
      previews.map((preview) => preview.querySelector('.preview-locale')?.textContent)
    ).toEqual(['en-US', 'de-DE']);
    expect(previews[1].textContent).toContain('Ausweis');
    expect(page.textContent).toContain('Wallets do not receive some stored colors');
  });

  it('shows no default-color note when both colors are set', async () => {
    const page = await renderTab(/Appearance/, 'dc+sd-jwt', [
      { name: 'PID', locale: 'en-US', background_color: '#12107C', text_color: '#FFFFFF' },
    ]);
    expect(page.querySelector('.preview-name')).not.toBeNull();
    expect(page.querySelector('.preview-note')).toBeNull();
    expect(page.querySelector('.preview-card')?.textContent).toContain('#12107C');
    // The name is also plain text, readable whatever the configured text color is.
    expect(
      [...page.querySelectorAll('.preview-card dt')].map((term) => term.textContent?.trim())
    ).toContain('Display Name');
  });

  it('says that no display is configured', async () => {
    const page = await renderTab(/Appearance/);
    expect(page.textContent).toContain('No display configured');
  });

  it('lists every field in the order of the configuration, nested children included', async () => {
    const page = await renderTab(/Claims/);

    expect(
      [...page.querySelectorAll('.claim-panel .claim-path')].map((path) => path.textContent?.trim())
    ).toEqual(['birthdate', 'address', 'address.country']);
  });

  it('summarizes each claim in its header', async () => {
    const page = await renderTab(/Claims/);

    expect(claimSummary(page, 'birthdate')).toBe('string · disclosable · mandatory · constraints');
    expect(claimSummary(page, 'address')).toBe('object');
    expect(claimSummary(page, 'address.country')).toBe('string · constraints · default value');
  });

  it('shows type, default value, constraints and display labels of every field', async () => {
    const page = await renderTab(/Claims/);

    const birthdate = claimPanel(page, 'birthdate');
    expect(claimDetail(page, 'birthdate', 'Type')).toBe('string');
    expect(birthdate).toContain('"pattern": "^\\\\d{4}-\\\\d{2}-\\\\d{2}$"');
    expect(birthdate).toContain('en-US: Date of birth');
    expect(claimDetail(page, 'birthdate', 'Default Value')).toBe('None');

    const country = claimPanel(page, 'address.country');
    expect(claimDetail(page, 'address.country', 'Default Value')).toBe('NL');
    expect(country).toContain('"minLength": 2');
    expect(country).toContain('"maxLength": 2');
    expect(country).toContain('de-DE: Land');
  });

  it('says on SD-JWT claims whether each is disclosable', async () => {
    const page = await renderTab(/Claims/);

    expect(claimDetail(page, 'birthdate', 'Selectively Disclosable')).toBe('Yes');
    expect(claimDetail(page, 'address.country', 'Selectively Disclosable')).toBe('No');
  });

  it('says that a claim has no constraints when they are empty', async () => {
    const page = await renderTab(/Claims/);

    expect(claimDetail(page, 'address', 'Constraints')).toBe('None');
    expect(claimPanel(page, 'address')).not.toContain('{');
  });

  it('shows the namespace instead of disclosure on mdoc claims', async () => {
    const page = await renderTab(/Claims/, 'mso_mdoc');

    // Only a namespace the field names is shown as one; the issuer resolves the others.
    expect(claimDetail(page, 'birthdate', 'Namespace')).toBe(
      "None named: the parent's, else the document type's"
    );
    expect(claimPanel(page, 'birthdate')).not.toContain('Disclosable');
    expect(claimSummary(page, 'birthdate')).toBe('string · mandatory · constraints');
  });

  it('opens and closes all claims at once', async () => {
    const page = await renderTab(/Claims/);
    const expanded = () => page.querySelectorAll('.claim-panel.mat-expanded').length;
    const button = (name: string) =>
      [...page.querySelectorAll<HTMLButtonElement>('.claims-actions button')].find((b) =>
        b.textContent?.includes(name)
      );

    expect(expanded()).toBe(0);
    button('Expand all')?.click();
    rendered.detectChanges();
    expect(expanded()).toBe(3);
    button('Collapse all')?.click();
    rendered.detectChanges();
    expect(expanded()).toBe(0);
  });

  it('shows the namespace an mdoc claim names, and names array items with *', async () => {
    const page = await renderTab(/Claims/, 'mso_mdoc', undefined, [
      { path: ['given_name'], type: 'string', namespace: 'org.example.ns' },
      { path: ['tags'], type: 'array', children: [{ path: [null], type: 'string' }] },
    ]);

    expect(
      [...page.querySelectorAll('.claim-panel .claim-path')].map((path) => path.textContent?.trim())
    ).toEqual(['given_name', 'tags', 'tags.*']);
    expect(claimDetail(page, 'given_name', 'Namespace')).toBe('org.example.ns');
  });

  it('shows the value format of a claim, and what a claim leaves open', async () => {
    const page = await renderTab(/Claims/, 'dc+sd-jwt', undefined, [
      { path: ['birthdate'], type: 'string', format: 'date' },
    ]);

    expect(claimDetail(page, 'birthdate', 'Value format')).toBe(CLAIM_FORMAT_LABELS.date);
    expect(claimDetail(page, 'birthdate', 'Mandatory')).toBe('Not set');
    expect(claimDetail(page, 'birthdate', 'Selectively Disclosable')).toBe('Not configured');

    TestBed.resetTestingModule();
    expect(claimDetail(await renderTab(/Claims/), 'birthdate', 'Value format')).toBeUndefined();
  });

  it('shows the JSON Schema when a claim leaves type, mandatory or disclosure open', () => {
    const component = new CredentialConfigShowComponent(
      ...(Array.from({ length: 7 }, () => ({})) as never as ConstructorParameters<
        typeof CredentialConfigShowComponent
      >)
    );
    const parent = { path: ['tags'], type: 'array', mandatory: true, disclosable: true };
    const configWith = (field: object) =>
      ({
        id: 'pid',
        config: { format: 'dc+sd-jwt' },
        fields: [field],
      }) as unknown as CredentialConfig;

    component.config = configWith(parent);
    expect(component.showJsonSchemaSection).toBe(false);

    component.config = configWith({ ...parent, children: [{ path: [null], type: 'string' }] });
    expect(component.showJsonSchemaSection).toBe(true);
  });
});

describe('CredentialConfigShowComponent delete', () => {
  function create(
    deleteConfiguration: ReturnType<typeof vi.fn>,
    navigate = vi.fn(),
    snackBar = { open: vi.fn() }
  ) {
    const component = new CredentialConfigShowComponent(
      { deleteConfiguration } as never,
      {} as never,
      {} as never,
      snackBar as never,
      { navigate } as never,
      {} as never
    );
    component.config = { id: 'pid' } as never;
    return component;
  }

  afterEach(() => vi.restoreAllMocks());

  it('deletes once after confirming and returns to the list, ignoring a second click', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    let finish!: () => void;
    const deleteConfiguration = vi.fn(
      () => new Promise<void>((resolve) => (finish = () => resolve()))
    );
    const navigate = vi.fn();
    const component = create(deleteConfiguration, navigate);

    const first = component.deleteConfig();
    expect(component.deleting).toBe(true);
    await component.deleteConfig();
    finish();
    await first;

    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(window.confirm).toHaveBeenCalledWith(
      'Delete credential config "pid"? This cannot be undone.'
    );
    expect(deleteConfiguration).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(['../'], expect.anything());
    expect(component.deleting).toBe(false);
  });

  it('reports a failed delete with the reason and stays on the page', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const navigate = vi.fn();
    const snackBar = { open: vi.fn() };
    const component = create(
      vi.fn().mockRejectedValue({ statusCode: 409, message: 'In use' }),
      navigate,
      snackBar
    );

    await component.deleteConfig();

    expect(snackBar.open.mock.lastCall?.[0]).toBe('Failed to delete configuration: In use');
    expect(navigate).not.toHaveBeenCalled();
    expect(component.deleting).toBe(false);
  });
});

describe('CredentialConfigShowComponent mDOC default namespace', () => {
  function create(config: Record<string, unknown>): CredentialConfigShowComponent {
    TestBed.configureTestingModule({
      imports: [CredentialConfigShowComponent],
      providers: [provideRouter([])],
    });
    const component = TestBed.createComponent(CredentialConfigShowComponent).componentInstance;
    component.config = config as unknown as CredentialConfig;
    return component;
  }

  it('groups default values of fields without a namespace under the docType namespace', () => {
    const component = create({
      id: 'mdl',
      config: { format: 'mso_mdoc', docType: 'org.iso.18013.5.1.mDL' },
      fields: [
        { path: ['given_name'], type: 'string', defaultValue: 'ERIKA' },
        {
          path: ['age_over_18'],
          type: 'boolean',
          namespace: 'org.example.1',
          defaultValue: true,
        },
      ],
    });

    // The issuer's default namespace, also when other namespaces have defaults.
    expect(component.defaultNamespaceValue).toBe('org.iso.18013.5.1');
    expect(component.claimsByNamespaceValue).toEqual({
      'org.iso.18013.5.1': { given_name: 'ERIKA' },
      'org.example.1': { age_over_18: true },
    });
  });

  it('names no default namespace for SD-JWT VC', () => {
    expect(
      create({ id: 'pid', config: { format: 'dc+sd-jwt' }, fields: [] }).defaultNamespaceValue
    ).toBeNull();
  });
});

describe('CredentialConfigShowComponent disable and enable', () => {
  function create(setDisabled: ReturnType<typeof vi.fn>, snackBar = { open: vi.fn() }) {
    const component = new CredentialConfigShowComponent(
      { setDisabled } as never,
      {} as never,
      {} as never,
      snackBar as never,
      {} as never,
      {} as never
    );
    component.config = { id: 'pid', version: 2, disabled: false } as unknown as CredentialConfig;
    return component;
  }

  afterEach(() => vi.restoreAllMocks());

  it('disables once after confirming, ignoring a second click, and shows the stored state', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    let finish!: (value: unknown) => void;
    const setDisabled = vi.fn(() => new Promise((resolve) => (finish = resolve)));
    const snackBar = { open: vi.fn() };
    const component = create(setDisabled, snackBar);

    const first = component.toggleDisabled();
    expect(component.togglingDisabled).toBe(true);
    await component.toggleDisabled();
    finish({ id: 'pid', version: 2, disabled: true });
    await first;

    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(vi.mocked(window.confirm).mock.lastCall?.[0]).toContain(
      'Disable credential config "pid"? New offers of it are refused'
    );
    expect(setDisabled).toHaveBeenCalledExactlyOnceWith('pid', true);
    expect(component.config?.disabled).toBe(true);
    expect(snackBar.open.mock.lastCall?.[0]).toBe('Credential config disabled');
    expect(component.togglingDisabled).toBe(false);
  });

  it('sends nothing when the confirmation is declined', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    const setDisabled = vi.fn();
    await create(setDisabled).toggleDisabled();
    expect(setDisabled).not.toHaveBeenCalled();
  });

  it('enables a disabled configuration', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const setDisabled = vi.fn().mockResolvedValue({ id: 'pid', disabled: false });
    const component = create(setDisabled);
    component.config = { id: 'pid', disabled: true } as unknown as CredentialConfig;
    await component.toggleDisabled();
    expect(setDisabled).toHaveBeenCalledWith('pid', false);
    expect(component.config?.disabled).toBe(false);
  });

  it('reports a failure with the reason and keeps the state', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const snackBar = { open: vi.fn() };
    const component = create(
      vi.fn().mockRejectedValue({ statusCode: 403, message: 'Forbidden' }),
      snackBar
    );
    await component.toggleDisabled();
    expect(snackBar.open.mock.lastCall?.[0]).toBe(
      'Failed to disable the credential config: Forbidden'
    );
    expect(component.config?.disabled).toBe(false);
    expect(component.togglingDisabled).toBe(false);
  });
});

describe('CredentialConfigShowComponent disabled state and roles', () => {
  function render(roles: string[], extra: Record<string, unknown> = {}): HTMLElement {
    TestBed.configureTestingModule({
      imports: [CredentialConfigShowComponent],
      providers: [
        provideRouter([]),
        {
          provide: JwtService,
          useValue: {
            hasRole: (role: string | string[]) =>
              [role].flat().some((r) => effectiveRoles(roles).includes(r)),
            canUseConfigPortability: () => false,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(CredentialConfigShowComponent);
    fixture.componentInstance.config = {
      id: 'pid',
      version: 3,
      config: { format: 'dc+sd-jwt' },
      ...extra,
    } as unknown as CredentialConfig;
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  const action = (page: HTMLElement) =>
    page.querySelector<HTMLButtonElement>('button.disable-action');

  it('shows the version, and a disabled configuration with its note and an Enable action', () => {
    const page = render(['issuance:manage'], { disabled: true });
    expect(page.textContent).toContain('Version 3');
    expect(page.textContent).toContain('Disabled: new offers are refused');
    expect(action(page)?.textContent).toContain('Enable');
  });

  it('locks the action for a reader without issuance:manage', () => {
    const button = action(render(['issuance:read']));
    expect(button?.textContent).toContain('Disable');
    expect(button?.getAttribute('aria-disabled')).toBe('true');
  });
});

describe('CredentialConfigShowComponent versions link and deleted configuration', () => {
  function create(query: Record<string, string>, getConfig: ReturnType<typeof vi.fn>) {
    TestBed.configureTestingModule({
      imports: [CredentialConfigShowComponent],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              paramMap: convertToParamMap({ id: 'pid' }),
              queryParamMap: convertToParamMap(query),
            },
          },
        },
        {
          provide: CredentialConfigService,
          useValue: { getConfig, getVersions: vi.fn().mockResolvedValue([]) },
        },
        {
          provide: JwtService,
          useValue: { hasRole: () => true, canUseConfigPortability: () => false },
        },
      ],
    });
    return TestBed.createComponent(CredentialConfigShowComponent);
  }

  it('opens the Versions tab for ?tab=versions, at the requested version', async () => {
    const fixture = create(
      { tab: 'versions', version: '2' },
      vi.fn().mockResolvedValue({ id: 'pid', version: 3, config: { format: 'dc+sd-jwt' } })
    );
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const tabs = await TestbedHarnessEnvironment.loader(fixture).getHarness(MatTabGroupHarness);
    expect(await (await tabs.getSelectedTab()).getLabel()).toContain('Versions');
    expect(fixture.componentInstance.requestedVersion).toBe(2);
  });

  it('still shows the versions of a deleted configuration', async () => {
    const fixture = create(
      {},
      vi.fn().mockRejectedValue({ statusCode: 404, message: 'not found' })
    );
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.componentInstance.deletedId).toBe('pid');
    expect(fixture.nativeElement.querySelector('app-credential-config-versions')).not.toBeNull();
  });
});
