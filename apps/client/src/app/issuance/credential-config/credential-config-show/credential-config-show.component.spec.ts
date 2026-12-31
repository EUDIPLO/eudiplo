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

  it.each([
    [null, '1 hour (default)'],
    [1, '1 second'],
    [60, '1 minute'],
    [3600, '1 hour'],
  ])('shows what the times are rounded to with a granularity of %s', (timeGranularity, text) => {
    const page = render(['issuance:manage'], { lifeTime: 300, timeGranularity });
    const row = [...page.querySelectorAll('mat-list-item')].find((item) =>
      item.textContent?.includes('Times Rounded To')
    );
    expect(row?.querySelector('[matListItemLine]')?.textContent?.trim()).toBe(text);
  });

  it('shows the linked schema ID as text', () => {
    const page = render(['issuance:manage', 'registrar:manage'], linked);

    expect(page.querySelector('a[href*="/schema"]')).toBeNull();
    expect(page.textContent).toContain('https://catalog.example/schema-metadata/schema-1');
  });
});

describe('CredentialConfigShowComponent credential features', () => {
  async function businessLogic(extra: Record<string, unknown>): Promise<string> {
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
    await tabs.selectTab({ label: /Business Logic/ });
    return (fixture.nativeElement as HTMLElement).textContent ?? '';
  }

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
    expect(page).toContain('Key AttestationNot required');
  });

  it('shows which authorization servers may authorize the credential', async () => {
    expect(await businessLogic({})).toContain(
      'Authorization ServersEvery authorization server of the issuer settings'
    );
    TestBed.resetTestingModule();

    expect(await businessLogic({ authorizationServers: ['keycloak', 'pid-login'] })).toContain(
      'Authorization ServersOnly keycloak, pid-login'
    );
  });

  it('links the issuance policy the configuration names', async () => {
    expect(await businessLogic({})).not.toContain('Issuance Policy');
    TestBed.resetTestingModule();

    expect(await businessLogic({ policyId: 'qeaa' })).toContain('Issuance Policyqeaa');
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

  async function renderTab(
    label: RegExp,
    format = 'dc+sd-jwt',
    display?: object[]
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
      fields,
    } as unknown as CredentialConfig;
    fixture.detectChanges();

    const tabs = await TestbedHarnessEnvironment.loader(fixture).getHarness(MatTabGroupHarness);
    await tabs.selectTab({ label });
    return fixture.nativeElement as HTMLElement;
  }

  function claimCard(page: HTMLElement, path: string): string {
    const item = Array.from(page.querySelectorAll('.claim-metadata-item')).find(
      (element) => element.querySelector('.claim-path')?.textContent?.trim() === path
    );
    return item?.textContent ?? '';
  }

  function matrixRow(page: HTMLElement, key: string): string {
    const row = Array.from(page.querySelectorAll('.claims-matrix-row')).find(
      (element) => element.querySelector('.field-path code')?.textContent?.trim() === key
    );
    return row?.textContent ?? '';
  }

  it('previews a display without description or colors as the wallet default', async () => {
    const page = await renderTab(/Visual/, 'dc+sd-jwt', [{ name: 'PID', locale: 'en-US' }]);
    expect(page.querySelector('.preview-name')?.textContent).toContain('PID');
    expect(page.querySelector('.preview-description')).toBeNull();
    expect(page.querySelector('.preview-note')?.textContent).toContain(
      'Wallets use their own colors where none are set.'
    );
  });

  it('previews what wallets receive of entries stored before the color and locale checks', async () => {
    const page = await renderTab(/Visual/, 'dc+sd-jwt', [
      { name: 'PID', locale: 'en-US', background_color: '#12107C', text_color: 'navy' },
      { name: 'PID (copy)', locale: 'en-us' },
      { name: 'PID', locale: 'de-DE' },
    ]);
    expect(page.querySelectorAll('.locale-chips mat-chip')).toHaveLength(2);
    expect(page.textContent).toContain('Wallets do not receive some stored colors');
  });

  it('shows no default-color note when both colors are set', async () => {
    const page = await renderTab(/Visual/, 'dc+sd-jwt', [
      { name: 'PID', locale: 'en-US', background_color: '#12107C', text_color: '#FFFFFF' },
    ]);
    expect(page.querySelector('.preview-name')).not.toBeNull();
    expect(page.querySelector('.preview-note')).toBeNull();
  });

  it('shows type, default value and constraints of every field, nested children included', async () => {
    const page = await renderTab(/Visual/);

    const birthdate = claimCard(page, 'birthdate');
    expect(birthdate).toContain('Type: string');
    expect(birthdate).toContain('Constraints');
    expect(birthdate).toContain('"pattern": "^\\\\d{4}-\\\\d{2}-\\\\d{2}$"');

    const country = claimCard(page, 'address > country');
    expect(country).toContain('Type: string');
    expect(country).toContain('Default Value');
    expect(country).toContain('NL');
    expect(country).toContain('"minLength": 2');
    expect(country).toContain('Land');
  });

  it('lists nested children with their constraints and display labels in the matrix', async () => {
    const page = await renderTab(/Claims/);

    const birthdate = matrixRow(page, 'birthdate');
    expect(birthdate).toContain('"pattern"');
    expect(birthdate).toContain('en-US: Date of birth');

    const country = matrixRow(page, 'address.country');
    expect(country).toContain('NL');
    expect(country).toContain('"maxLength": 2');
    expect(country).toContain('de-DE: Land');
  });

  it('says on SD-JWT cards whether each claim is disclosable', async () => {
    const page = await renderTab(/Visual/);

    expect(claimCard(page, 'birthdate')).toContain('Disclosable');
    expect(claimCard(page, 'address > country')).toContain('Non-disclosable');
  });

  it('leaves empty constraints out of the card', async () => {
    expect(claimCard(await renderTab(/Visual/), 'address')).not.toContain('Constraints');
  });

  it('leaves empty constraints out of the matrix', async () => {
    const row = matrixRow(await renderTab(/Claims/), 'address');

    expect(row).toContain('object');
    expect(row).not.toContain('{');
  });

  it('shows no disclosure chip on mdoc claims, where the matrix says N/A', async () => {
    const page = await renderTab(/Visual/, 'mso_mdoc');

    expect(claimCard(page, 'birthdate')).toContain('Type: string');
    expect(claimCard(page, 'birthdate')).not.toContain('Disclosable');
  });

  it('names array items with * in the card heading, as the matrix does', () => {
    const component = new CredentialConfigShowComponent(
      ...(Array.from({ length: 7 }, () => ({})) as never as ConstructorParameters<
        typeof CredentialConfigShowComponent
      >)
    );

    expect(component.claimPathLabel(['tags', null])).toBe('tags > *');
    expect(component.claimPathLabel(['address', 'country'])).toBe('address > country');
  });

  it('shows the JSON Schema when a nested child leaves a matrix cell empty', () => {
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
