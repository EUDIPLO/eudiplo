import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { FormBuilder } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltip } from '@angular/material/tooltip';
import { By } from '@angular/platform-browser';
import { convertToParamMap, provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JwtService } from '../../services/jwt.service';
import { KeyChainService } from '../key-chain.service';
import { KeyCreateWizardComponent } from './key-create-wizard.component';
import { TEST_ROOT_CERTIFICATE_PEM } from '../../utils/certificate-validator.testing';

const TEST_CERTIFICATE = TEST_ROOT_CERTIFICATE_PEM.trim();

describe('KeyCreateWizardComponent', () => {
  let fixture: ComponentFixture<KeyCreateWizardComponent>;
  let roles: string[];
  let snackBar: { open: ReturnType<typeof vi.fn> };
  let keyChainImport: ReturnType<typeof vi.fn>;

  async function create(granted: string[]): Promise<KeyCreateWizardComponent> {
    roles = granted;
    await TestBed.configureTestingModule({
      imports: [KeyCreateWizardComponent],
      providers: [
        provideRouter([]),
        {
          provide: KeyChainService,
          useValue: {
            getProviders: vi.fn().mockResolvedValue({ providers: [], default: 'db' }),
            import: keyChainImport,
          },
        },
        {
          provide: JwtService,
          useValue: {
            hasRole: (role: string | string[]) => [role].flat().some((r) => roles.includes(r)),
          },
        },
      ],
    }).compileComponents();
    TestBed.overrideProvider(MatSnackBar, { useValue: snackBar });
    fixture = TestBed.createComponent(KeyCreateWizardComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    return fixture.componentInstance;
  }

  beforeEach(() => {
    keyChainImport = vi.fn();
    snackBar = { open: vi.fn().mockReturnValue({ onAction: () => of() }) };
  });

  it('offers a self-signed or an external access certificate, no registrar enrollment', async () => {
    const component = await create(['keys:manage', 'registrar:manage']);

    expect(component.accessSourceOptions.map((option) => option.value)).toEqual([
      'selfSigned',
      'external',
    ]);
  });

  it('marks only the key chain with root CA as recommended, also for screen readers', async () => {
    const component = await create(['keys:manage']);
    component.usageForm.patchValue({ usage: 'attestation' });
    fixture.detectChanges();

    const element: HTMLElement = fixture.nativeElement;
    const described = (value: string) =>
      (element.querySelector(`#chain-type-${value}-input`)!.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map((id) => element.querySelector(`#${id}`)?.textContent?.trim());
    expect(described('internalChain')).toEqual([
      'Recommended',
      'Create a key chain with embedded root CA and a signing key under it.',
    ]);
    expect(described('standalone')).toEqual(['Create a self-signed standalone key.']);
    expect(element.querySelectorAll('.recommended-badge')).toHaveLength(1);
  });

  it('keeps the user in the wizard while the key is created', async () => {
    const component = await create(['keys:manage']);
    component.usageForm.patchValue({ usage: 'access' });
    component.accessSourceForm.patchValue({ accessSource: 'selfSigned' });
    component.isSubmitting = true;
    fixture.detectChanges();

    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector<HTMLButtonElement>('button[aria-label="Cancel"]')!.disabled).toBe(
      true
    );
    const back = [...element.querySelectorAll<HTMLButtonElement>('button[matStepperPrevious]')];
    expect(back.at(-1)!.disabled).toBe(true);
    expect(component.stepper.steps.toArray().map((step) => step.editable)).toEqual([
      false,
      false,
      true,
    ]);
    // Create stays focusable and says why it waits.
    const creating = [...element.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes('Creating...')
    )!;
    expect(creating.disabled).toBe(false);
    expect(creating.getAttribute('aria-disabled')).toBe('true');
    expect(
      fixture.debugElement
        .queryAll(By.directive(MatTooltip))
        .find((tooltip) => tooltip.nativeElement === creating)!
        .injector.get(MatTooltip).message
    ).toBe('Creating the key chain…');
  });

  it('says which fields keep a key from being imported, focuses the first one and sends nothing', async () => {
    const component = await create(['keys:manage']);
    component.usageForm.patchValue({ usage: 'access' });
    component.accessSourceForm.patchValue({ accessSource: 'external' });
    fixture.detectChanges();
    component.stepper.selectedIndex = component.stepper.steps.length - 1;
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    const importButton = [...element.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes('Import Key & Certificate')
    )!;
    expect(importButton.disabled).toBe(false);
    expect(importButton.getAttribute('aria-disabled')).toBeNull();

    importButton.focus();
    importButton.click();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(document.activeElement?.getAttribute('formcontrolname')).toBe('externalPrivateKey');
    });
    expect(
      [...element.querySelectorAll('mat-error')].map((error) => error.textContent?.trim())
    ).toEqual([
      'Paste the private key or load a key file',
      'Paste the certificate chain or load certificate files',
    ]);
    // Both fields say they are required, to sight and to screen readers.
    for (const id of ['external-private-key', 'external-certificate-chain']) {
      const field = element.querySelector(`#${id}`) as HTMLTextAreaElement;
      expect(field.required).toBe(true);
      expect(field.getAttribute('aria-required')).toBe('true');
      expect(
        field.closest('mat-form-field')?.querySelector('.mat-mdc-form-field-required-marker')
      ).not.toBeNull();
    }
    expect(snackBar.open).toHaveBeenLastCalledWith(
      'Check the highlighted fields in Certificate.',
      'Close',
      expect.anything()
    );
    expect(keyChainImport).not.toHaveBeenCalled();
  });

  it('flags a certificate chain that is not certificates at the field and sends nothing', async () => {
    const component = await create(['keys:manage']);
    component.usageForm.patchValue({ usage: 'access' });
    component.accessSourceForm.patchValue({ accessSource: 'external' });
    fixture.detectChanges();
    component.stepper.selectedIndex = component.stepper.steps.length - 1;
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    component.configForm.patchValue({
      externalPrivateKey: '-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----',
    });
    const chain = element.querySelector(
      '[formcontrolname="externalCertificate"] textarea'
    ) as HTMLTextAreaElement;

    chain.value = 'not a certificate';
    chain.dispatchEvent(new Event('input'));
    chain.dispatchEvent(new Event('blur'));
    fixture.detectChanges();

    // Typing re-runs the key material validators, which must keep the field's own.
    expect(component.configForm.get('externalCertificate')!.hasError('certificate')).toBe(true);
    await component.createKey();
    fixture.detectChanges();
    expect(
      [...element.querySelectorAll('mat-error')].map((error) => error.textContent?.trim())
    ).toContain('Enter X.509 certificates as PEM or Base64 DER, or load certificate files.');
    expect(keyChainImport).not.toHaveBeenCalled();
  });

  it('lets a hidden certificate chain that is not certificates not block the form', async () => {
    const component = await create(['keys:manage']);
    component.usageForm.patchValue({ usage: 'access' });
    component.accessSourceForm.patchValue({ accessSource: 'external' });
    fixture.detectChanges();
    component.stepper.selectedIndex = component.stepper.steps.length - 1;
    fixture.detectChanges();
    const chain = (fixture.nativeElement as HTMLElement).querySelector(
      '[formcontrolname="externalCertificate"] textarea'
    ) as HTMLTextAreaElement;
    chain.value = 'not a certificate';
    chain.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(component.configForm.valid).toBe(false);

    component.accessSourceForm.patchValue({ accessSource: 'selfSigned' });
    fixture.detectChanges();

    expect(component.configForm.valid).toBe(true);
  });
});

describe('KeyCreateWizardComponent errors', () => {
  let keyChainService: { import: ReturnType<typeof vi.fn> };
  let snackBar: { open: ReturnType<typeof vi.fn> };

  /** A wizard on the external access certificate step with this key and certificate. */
  function create(externalCertificate: string): KeyCreateWizardComponent {
    const component = TestBed.runInInjectionContext(
      () =>
        new KeyCreateWizardComponent(
          new FormBuilder(),
          keyChainService as never,
          {} as never,
          { navigate: vi.fn() } as never,
          snackBar as never
        )
    );
    component.usageForm.patchValue({ usage: 'access' });
    component.accessSourceForm.patchValue({ accessSource: 'external' });
    component.configForm.patchValue({
      externalPrivateKey: '-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----',
      externalCertificate,
    });
    return component;
  }

  beforeEach(() => {
    keyChainService = { import: vi.fn() };
    snackBar = { open: vi.fn() };
  });

  it('requires the key and certificate only while an earlier step chose to import them', () => {
    const component = create('');
    expect(component.configForm.valid).toBe(false);

    component.accessSourceForm.patchValue({ accessSource: 'selfSigned' });
    expect(component.configForm.valid).toBe(true);

    component.accessSourceForm.patchValue({ accessSource: 'external' });
    expect(component.configForm.valid).toBe(false);
    expect(component.createTooltip).toBe('');
  });

  it('asks for the certificate chain instead of importing without one', async () => {
    const component = create('  ');

    await component.createKey();

    expect(keyChainService.import).not.toHaveBeenCalled();
    expect(component.configForm.get('externalCertificate')?.hasError('required')).toBe(true);
    expect(component.configForm.get('externalCertificate')?.touched).toBe(true);
    expect(snackBar.open.mock.lastCall?.[0]).toBe('Check the highlighted fields in Certificate.');
  });

  it('asks for the private key instead of importing one of only spaces', async () => {
    const component = create(TEST_CERTIFICATE);
    component.configForm.patchValue({ externalPrivateKey: '  \n' });

    await component.createKey();

    expect(keyChainService.import).not.toHaveBeenCalled();
    expect(component.configForm.get('externalPrivateKey')?.hasError('required')).toBe(true);
  });

  it("shows the backend's reason when the import is rejected", async () => {
    keyChainService.import.mockRejectedValue({
      statusCode: 400,
      message: 'The certificate does not match the private key',
    });

    await create(TEST_CERTIFICATE).createKey();

    expect(snackBar.open.mock.lastCall?.[0]).toBe(
      'Failed to import key chain: The certificate does not match the private key'
    );
  });
});

describe('KeyCreateWizardComponent imports', () => {
  let snackBar: { open: ReturnType<typeof vi.fn> };
  const key = '-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----';
  const certificate = TEST_CERTIFICATE;
  let keyChainService: { import: ReturnType<typeof vi.fn> };

  function create(): KeyCreateWizardComponent {
    const component = TestBed.runInInjectionContext(
      () =>
        new KeyCreateWizardComponent(
          new FormBuilder(),
          keyChainService as never,
          {} as never,
          { navigate: vi.fn() } as never,
          snackBar as never
        )
    );
    component.configForm.patchValue({ externalPrivateKey: key, externalCertificate: certificate });
    return component;
  }

  /** A wizard on the External CA Chain step of an attestation key. */
  function externalCaChain(): KeyCreateWizardComponent {
    const component = create();
    component.usageForm.patchValue({ usage: 'attestation' });
    component.caSourceForm.patchValue({ keyChainType: 'externalCaChain' });
    component.configForm.patchValue({ rotationIntervalDays: 45, certValidityDays: 200 });
    return component;
  }

  beforeEach(() => {
    keyChainService = { import: vi.fn().mockResolvedValue({ id: 'imported' }) };
    snackBar = { open: vi.fn() };
  });

  it('counts a key read from a selected file as unsaved changes', async () => {
    const component = create();
    component.usageForm.patchValue({ usage: 'access' });
    component.accessSourceForm.patchValue({ accessSource: 'external' });
    const selected = (...files: File[]) => ({ target: { files } }) as unknown as Event;

    component.configForm.markAsPristine();
    expect(component.hasUnsavedChanges()).toBe(false);
    await component.onPrivateKeyFileSelected(selected(new File([`${key}\n`], 'key.pem')));
    expect(component.configForm.value.externalPrivateKey).toBe(`${key}\n`);
    expect(component.hasUnsavedChanges()).toBe(true);
  });

  it('imports an External CA Chain as an internal chain with rotation', async () => {
    await externalCaChain().createKey();

    expect(keyChainService.import).toHaveBeenCalledWith(
      expect.objectContaining({
        keyPem: key,
        usageType: 'attestation',
        type: 'internalChain',
        crt: [certificate],
        rotationPolicy: { enabled: true, intervalDays: 45, certValidityDays: 200 },
      })
    );
    expect(snackBar.open.mock.lastCall?.[0]).toBe('CA imported and signing key created.');
  });

  it('imports an External CA Chain as an internal chain without rotation', async () => {
    const component = externalCaChain();
    component.configForm.patchValue({ rotationEnabled: false });

    await component.createKey();

    expect(keyChainService.import).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'internalChain',
        rotationPolicy: { enabled: false, intervalDays: undefined, certValidityDays: 200 },
      })
    );
    expect(component.getSummary()).toContainEqual({ label: 'Rotation', value: 'Off' });
  });

  it('lets an invalid interval not block the form while rotation is off', () => {
    const component = externalCaChain();
    component.configForm.patchValue({ rotationIntervalDays: 0 });
    expect(component.configForm.valid).toBe(false);

    component.configForm.patchValue({ rotationEnabled: false });
    expect(component.configForm.valid).toBe(true);

    component.configForm.patchValue({ rotationEnabled: true });
    expect(component.configForm.valid).toBe(false);
  });

  it('imports a status list External CA Chain as an internal chain with rotation', async () => {
    const component = externalCaChain();
    component.usageForm.patchValue({ usage: 'statusList' });

    await component.createKey();

    expect(keyChainService.import).toHaveBeenCalledWith(
      expect.objectContaining({
        usageType: 'statusList',
        type: 'internalChain',
        rotationPolicy: { enabled: true, intervalDays: 45, certValidityDays: 200 },
      })
    );
  });

  it('imports an External Certificate as a standalone key chain', async () => {
    const component = create();
    component.usageForm.patchValue({ usage: 'access' });
    component.accessSourceForm.patchValue({ accessSource: 'external' });

    await component.createKey();

    const [dto] = keyChainService.import.mock.lastCall!;
    expect(dto).toMatchObject({ usageType: 'access', type: 'standalone', crt: [certificate] });
    expect(dto.rotationPolicy).toBeUndefined();
    expect(snackBar.open.mock.lastCall?.[0]).toBe('Key and certificate imported.');
  });

  it('imports an externally issued status list certificate as a standalone key chain', async () => {
    const component = create();
    component.usageForm.patchValue({ usage: 'statusList' });
    component.caSourceForm.patchValue({ keyChainType: 'standalone' });
    component.configForm.patchValue({ useExternalCertificate: true });

    await component.createKey();

    expect(keyChainService.import).toHaveBeenCalledWith(
      expect.objectContaining({ usageType: 'statusList', type: 'standalone' })
    );
  });
});

describe('KeyCreateWizardComponent certificate from a CSR', () => {
  let keyChainService: { create: ReturnType<typeof vi.fn>; import: ReturnType<typeof vi.fn> };
  let router: { navigate: ReturnType<typeof vi.fn> };
  let snackBar: { open: ReturnType<typeof vi.fn> };

  function create(): KeyCreateWizardComponent {
    return TestBed.runInInjectionContext(
      () =>
        new KeyCreateWizardComponent(
          new FormBuilder(),
          keyChainService as never,
          {} as never,
          router as never,
          snackBar as never
        )
    );
  }

  beforeEach(() => {
    keyChainService = {
      create: vi.fn().mockResolvedValue({ id: 'created' }),
      import: vi.fn(),
    };
    router = { navigate: vi.fn() };
    snackBar = { open: vi.fn() };
  });

  it('creates an access key without key material and opens its page for the CSR', async () => {
    const component = create();
    component.usageForm.patchValue({ usage: 'access' });
    component.accessSourceForm.patchValue({ accessSource: 'external' });
    component.configForm.patchValue({ externalCertificateSource: 'csr' });

    expect(component.importsExternalKey).toBe(false);
    // Without a key to import, the empty key and certificate fields do not block Create.
    expect(component.configForm.valid).toBe(true);
    await component.createKey();

    expect(keyChainService.import).not.toHaveBeenCalled();
    expect(keyChainService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        usageType: 'access',
        type: 'standalone',
        rotationPolicy: expect.objectContaining({ enabled: false }),
      })
    );
    expect(router.navigate).toHaveBeenCalledWith(['/keys', 'created'], {
      queryParams: { certificate: 'request' },
    });
    expect(snackBar.open.mock.lastCall?.[0]).toContain('Create its CSR on this page');
    expect(component.getSummary()).toContainEqual({
      label: 'Type',
      value: 'Standalone (Certificate requested with a CSR)',
    });
  });

  it('creates an attestation key for a CSR when the external certificate option is checked', async () => {
    const component = create();
    component.usageForm.patchValue({ usage: 'attestation' });
    component.caSourceForm.patchValue({ keyChainType: 'standalone' });
    component.configForm.patchValue({
      useExternalCertificate: true,
      externalCertificateSource: 'csr',
    });

    await component.createKey();

    expect(keyChainService.create).toHaveBeenCalledWith(
      expect.objectContaining({ usageType: 'attestation', type: 'standalone' })
    );
  });

  it('always imports the CA key of an External CA Chain', () => {
    const component = create();
    component.usageForm.patchValue({ usage: 'attestation' });
    component.caSourceForm.patchValue({ keyChainType: 'externalCaChain' });
    component.configForm.patchValue({ externalCertificateSource: 'csr' });

    expect(component.requestsCertificate).toBe(false);
    expect(component.importsExternalKey).toBe(true);
    expect(component.configForm.get('externalPrivateKey')?.hasError('required')).toBe(true);
    expect(component.configForm.get('externalCertificate')?.hasError('required')).toBe(true);
  });
});

describe('KeyCreateWizardComponent internal chains', () => {
  let keyChainService: { create: ReturnType<typeof vi.fn> };
  let snackBar: { open: ReturnType<typeof vi.fn> };

  function create(): KeyCreateWizardComponent {
    const component = TestBed.runInInjectionContext(
      () =>
        new KeyCreateWizardComponent(
          new FormBuilder(),
          keyChainService as never,
          {} as never,
          { navigate: vi.fn() } as never,
          snackBar as never
        )
    );
    component.usageForm.patchValue({ usage: 'attestation' });
    component.caSourceForm.patchValue({ keyChainType: 'internalChain' });
    return component;
  }

  beforeEach(() => {
    keyChainService = { create: vi.fn().mockResolvedValue({ id: 'created' }) };
    snackBar = { open: vi.fn().mockReturnValue({ onAction: () => of() }) };
  });

  it('names the creation when the backend refuses it', async () => {
    keyChainService.create.mockRejectedValue({ statusCode: 400, message: 'Unknown KMS provider' });

    await create().createKey();

    expect(snackBar.open.mock.lastCall?.[0]).toBe(
      'Failed to create key chain: Unknown KMS provider'
    );
  });

  it('creates a federation entity key as a standalone key chain', async () => {
    const component = create();
    component.usageForm.patchValue({ usage: 'federation' });

    await component.createKey();

    expect(keyChainService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        usageType: 'federation',
        type: 'standalone',
        description: 'OpenID Federation Entity Key',
      })
    );
  });

  it('creates an authorization server key as a standalone key chain without certificate options', async () => {
    const component = create();
    component.usageForm.patchValue({ usage: 'authorizationServer' });
    component.configForm.patchValue({ useExternalCertificate: true });

    expect(component.isExternalCertificate).toBe(false);
    await component.createKey();

    expect(keyChainService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        usageType: 'authorizationServer',
        type: 'standalone',
        description: 'Authorization Server Key',
      })
    );
  });

  it('creates an internal chain with rotation by default', async () => {
    await create().createKey();

    expect(keyChainService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'internalChain',
        rotationPolicy: { enabled: true, intervalDays: 30, certValidityDays: 365 },
      })
    );
  });

  it('creates an internal chain without rotation', async () => {
    const component = create();
    component.configForm.patchValue({ rotationEnabled: false });

    await component.createKey();

    expect(keyChainService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'internalChain',
        rotationPolicy: { enabled: false, intervalDays: undefined, certValidityDays: 365 },
      })
    );
  });

  it('offers to create the status list key next, with its usage preselected', async () => {
    const router = { navigate: vi.fn() };
    snackBar.open.mockReturnValue({ onAction: () => of(undefined) });
    const component = TestBed.runInInjectionContext(
      () =>
        new KeyCreateWizardComponent(
          new FormBuilder(),
          keyChainService as never,
          {} as never,
          router as never,
          snackBar as never
        )
    );
    component.usageForm.patchValue({ usage: 'attestation' });

    await component.createKey();

    expect(router.navigate).toHaveBeenCalledWith(['/keys/create'], {
      queryParams: { usage: 'statusList' },
    });
  });

  it('offers the key chain type only for attestation and status list keys', () => {
    const component = create();
    const offered = (
      [
        'attestation',
        'statusList',
        'access',
        'authorizationServer',
        'trustList',
        'federation',
      ] as const
    ).filter((usage) => {
      component.usageForm.patchValue({ usage });
      return component.showKeyChainTypeStep;
    });

    expect(offered).toEqual(['attestation', 'statusList']);
  });

  it('starts a status list key on Key Chain with Root CA with rotation', () => {
    const component = TestBed.runInInjectionContext(
      () =>
        new KeyCreateWizardComponent(
          new FormBuilder(),
          keyChainService as never,
          {} as never,
          { navigate: vi.fn() } as never,
          snackBar as never
        )
    );
    component.usageForm.patchValue({ usage: 'statusList' });

    expect(component.selectedKeyChainType).toBe('internalChain');
    expect(component.rotationEnabled).toBe(true);
  });

  it('creates a status list key as an internal chain with rotation by default', async () => {
    const component = create();
    component.usageForm.patchValue({ usage: 'statusList' });
    component.configForm.patchValue({ rotationIntervalDays: 20 });

    await component.createKey();

    expect(keyChainService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        usageType: 'statusList',
        type: 'internalChain',
        description: 'Status List Signing Key',
        rotationPolicy: { enabled: true, intervalDays: 20, certValidityDays: 365 },
      })
    );
    expect(component.getSummary()).toContainEqual({
      label: 'Rotation Interval',
      value: '20 days',
    });
  });

  it('creates a standalone status list key without rotation', async () => {
    const component = create();
    component.usageForm.patchValue({ usage: 'statusList' });
    component.caSourceForm.patchValue({ keyChainType: 'standalone' });

    await component.createKey();

    expect(keyChainService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        usageType: 'statusList',
        type: 'standalone',
        rotationPolicy: expect.objectContaining({ enabled: false }),
      })
    );
  });

  it('blocks the form while the certificate validity is empty', () => {
    const component = create();
    component.configForm.patchValue({ certValidityDays: null });

    expect(component.configForm.valid).toBe(false);
  });

  it('lets hidden rotation fields not block a standalone key', () => {
    const component = create();
    component.configForm.patchValue({ certValidityDays: null, rotationIntervalDays: 0 });
    expect(component.configForm.valid).toBe(false);

    component.caSourceForm.patchValue({ keyChainType: 'standalone' });
    expect(component.configForm.valid).toBe(true);

    component.caSourceForm.patchValue({ keyChainType: 'internalChain' });
    expect(component.configForm.valid).toBe(false);
  });
});

describe('KeyCreateWizardComponent signing algorithm', () => {
  let keyChainService: { create: ReturnType<typeof vi.fn>; getProviders: ReturnType<typeof vi.fn> };

  const providers = [
    {
      name: 'db',
      type: 'db',
      capabilities: {
        canCreate: true,
        canImport: true,
        canDelete: true,
        supportedAlgs: ['ES256', 'ES384', 'ES512'],
        defaultAlg: 'ES256',
      },
    },
    {
      name: 'hsm',
      type: 'pkcs11',
      capabilities: {
        canCreate: true,
        canImport: false,
        canDelete: true,
        supportedAlgs: ['ES384'],
        defaultAlg: 'ES384',
      },
    },
  ];

  async function create(): Promise<KeyCreateWizardComponent> {
    const component = TestBed.runInInjectionContext(
      () =>
        new KeyCreateWizardComponent(
          new FormBuilder(),
          keyChainService as never,
          { snapshot: { queryParamMap: new Map() } } as never,
          { navigate: vi.fn() } as never,
          { open: vi.fn().mockReturnValue({ onAction: () => of() }) } as never
        )
    );
    await component.loadKmsProviders();
    component.usageForm.patchValue({ usage: 'attestation' });
    component.caSourceForm.patchValue({ keyChainType: 'internalChain' });
    return component;
  }

  beforeEach(() => {
    keyChainService = {
      create: vi.fn().mockResolvedValue({ id: 'created' }),
      getProviders: vi.fn().mockResolvedValue({ providers, default: 'db' }),
    };
  });

  it("offers the provider's algorithms and preselects its default", async () => {
    const component = await create();

    expect(component.algorithmOptions.map((o) => o.value)).toEqual(['ES256', 'ES384', 'ES512']);
    expect(component.configForm.value.alg).toBe('ES256');

    component.configForm.patchValue({ kmsProvider: 'hsm' });
    expect(component.algorithmOptions.map((o) => o.value)).toEqual(['ES384']);
    expect(component.configForm.value.alg).toBe('ES384');
  });

  it('sends the chosen algorithm and names it in the summary', async () => {
    const component = await create();
    component.configForm.patchValue({ alg: 'ES512' });

    expect(component.getSummary()).toContainEqual({
      label: 'Algorithm',
      value: 'ES512 (ECDSA P-521)',
    });
    await component.createKey();

    expect(keyChainService.create).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'internalChain', alg: 'ES512' })
    );
  });

  it('keeps the chosen algorithm when the new provider offers it', async () => {
    const component = await create();
    component.configForm.patchValue({ alg: 'ES384' });

    component.configForm.patchValue({ kmsProvider: 'hsm' });
    expect(component.configForm.value.alg).toBe('ES384');

    component.configForm.patchValue({ alg: 'ES384', kmsProvider: 'db' });
    expect(component.configForm.value.alg).toBe('ES384');
  });

  it('does not ask for an algorithm when the key is imported', async () => {
    const component = await create();
    component.caSourceForm.patchValue({ keyChainType: 'externalCaChain' });

    expect(component.showAlgorithm).toBe(false);
  });

  it('asks for an algorithm when EUDIPLO creates the key for a CSR', async () => {
    const component = await create();
    component.usageForm.patchValue({ usage: 'access' });
    component.accessSourceForm.patchValue({ accessSource: 'external' });

    expect(component.showAlgorithm).toBe(false);
    component.configForm.patchValue({ externalCertificateSource: 'csr' });
    expect(component.showAlgorithm).toBe(true);
  });
});

describe('KeyCreateWizardComponent usage from the link', () => {
  function openedWith(usage: string | null): KeyCreateWizardComponent {
    const component = TestBed.runInInjectionContext(
      () =>
        new KeyCreateWizardComponent(
          new FormBuilder(),
          { getProviders: vi.fn().mockResolvedValue({ providers: [], default: 'db' }) } as never,
          { snapshot: { queryParamMap: new Map(usage ? [['usage', usage]] : []) } } as never,
          { navigate: vi.fn() } as never,
          { open: vi.fn() } as never
        )
    );
    component.ngOnInit();
    return component;
  }

  it('preselects the usage a link names', () => {
    expect(openedWith('federation').selectedUsage).toBe('federation');
  });

  it('leaves the usage open for an unknown or missing value', () => {
    expect(openedWith('bogus').selectedUsage).toBeNull();
    expect(openedWith(null).selectedUsage).toBeNull();
  });
});

describe('KeyCreateWizardComponent opened from a form in another tab', () => {
  let keyChainService: {
    create: ReturnType<typeof vi.fn>;
    import: ReturnType<typeof vi.fn>;
    getProviders: ReturnType<typeof vi.fn>;
  };
  let router: { navigate: ReturnType<typeof vi.fn> };
  let snackBar: { open: ReturnType<typeof vi.fn> };

  /** A wizard opened by a link of a form, such as /keys/create?usage=trustList&from=form. */
  function openedFromForm(usage: string, from: string | null = 'form'): KeyCreateWizardComponent {
    const component = TestBed.runInInjectionContext(
      () =>
        new KeyCreateWizardComponent(
          new FormBuilder(),
          keyChainService as never,
          {
            snapshot: { queryParamMap: convertToParamMap(from ? { usage, from } : { usage }) },
          } as never,
          router as never,
          snackBar as never
        )
    );
    component.ngOnInit();
    return component;
  }

  beforeEach(() => {
    keyChainService = {
      create: vi.fn().mockResolvedValue({ id: 'created' }),
      import: vi.fn().mockResolvedValue({ id: 'imported' }),
      getProviders: vi.fn().mockResolvedValue({ providers: [], default: 'db' }),
    };
    router = { navigate: vi.fn() };
    snackBar = { open: vi.fn().mockReturnValue({ onAction: () => of(undefined) }) };
  });

  it('knows it was opened from a form only with the marker', () => {
    expect(openedFromForm('trustList').openedFromForm).toBe(true);
    expect(openedFromForm('trustList', null).openedFromForm).toBe(false);
  });

  it('says to return to the form instead of offering the trust list page', async () => {
    const component = openedFromForm('trustList');
    component.configForm.patchValue({ description: 'Operator list' });

    await component.createKey();

    expect(keyChainService.create).toHaveBeenCalledWith(
      expect.objectContaining({ usageType: 'trustList', description: 'Operator list' })
    );
    expect(component.createdForForm).toEqual({
      id: 'created',
      heading: 'Key chain "Operator list" created',
    });
    expect(router.navigate).not.toHaveBeenCalled();
    expect(snackBar.open).not.toHaveBeenCalled();
  });

  it('does not offer the status list key next to an attestation key a form waits for', async () => {
    const component = openedFromForm('attestation');

    await component.createKey();

    expect(component.isInternalChain).toBe(true);
    expect(component.createdForForm?.heading).toBe('Key chain "Credential Signing Key" created');
    expect(router.navigate).not.toHaveBeenCalled();
    expect(snackBar.open).not.toHaveBeenCalled();
  });

  it('says to return to the form after an import', async () => {
    const component = openedFromForm('attestation');
    component.caSourceForm.patchValue({ keyChainType: 'standalone' });
    component.configForm.patchValue({
      useExternalCertificate: true,
      externalCertificateSource: 'import',
      externalPrivateKey: '-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----',
      externalCertificate: TEST_CERTIFICATE,
    });

    await component.createKey();

    expect(keyChainService.import).toHaveBeenCalled();
    expect(component.createdForForm).toEqual({
      id: 'imported',
      heading: 'Key chain "Credential Signing Key" imported',
    });
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('reports the key chain in a snackbar and stays put when the user left the wizard', async () => {
    const component = openedFromForm('trustList');
    component.configForm.patchValue({ description: 'Operator list' });

    const creating = component.createKey();
    component.ngOnDestroy();
    await creating;

    expect(component.createdForForm).toBeNull();
    expect(router.navigate).not.toHaveBeenCalled();
    expect(snackBar.open).toHaveBeenCalledWith('Key chain "Operator list" created.', 'Close', {
      duration: 5000,
    });
  });

  it('still opens the key page for a CSR, and says to return to the form afterwards', async () => {
    const component = openedFromForm('attestation');
    component.caSourceForm.patchValue({ keyChainType: 'standalone' });
    component.configForm.patchValue({
      useExternalCertificate: true,
      externalCertificateSource: 'csr',
    });

    await component.createKey();

    expect(component.createdForForm).toBeNull();
    expect(router.navigate).toHaveBeenCalledWith(['/keys', 'created'], {
      queryParams: { certificate: 'request' },
    });
    expect(snackBar.open.mock.lastCall?.[0]).toBe(
      'Key created. Create its CSR on this page and store the certificate your CA issues, then return to the tab with your form.'
    );
  });

  it('replaces the wizard with the new key chain and moves focus to it', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'keys/create', component: KeyCreateWizardComponent },
          { path: 'keys/:id', children: [] },
        ]),
        { provide: KeyChainService, useValue: keyChainService },
        { provide: JwtService, useValue: { hasRole: () => false } },
      ],
    });
    TestBed.overrideProvider(MatSnackBar, { useValue: snackBar });
    const harness = await RouterTestingHarness.create();
    const component = await harness.navigateByUrl(
      '/keys/create?usage=authorizationServer&from=form',
      KeyCreateWizardComponent
    );
    const element = harness.routeNativeElement!;
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');
    expect(element.querySelector('[aria-label="Cancel"]')).not.toBeNull();

    (document.activeElement as HTMLElement | null)?.blur();
    await component.createKey();
    harness.detectChanges();

    expect(navigate).not.toHaveBeenCalled();
    expect(element.querySelector('mat-stepper')).toBeNull();
    expect(element.querySelector('[aria-label="Cancel"]')).toBeNull();
    const heading = element.querySelector('app-return-to-form h3');
    expect(heading?.textContent?.trim()).toBe('Key chain "Authorization Server Key" created');
    expect(document.activeElement).toBe(heading);
    expect(element.textContent).toContain('Your form is still open in the tab you came from.');
    const link = element.querySelector<HTMLAnchorElement>('app-return-to-form a')!;
    expect(link.textContent?.trim()).toBe('Open key chain');
    expect(link.getAttribute('href')).toBe('/keys/created');
  });
});
