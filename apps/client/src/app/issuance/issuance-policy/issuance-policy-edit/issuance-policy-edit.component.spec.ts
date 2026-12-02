import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfigOwnershipService } from '../../../config-portability/config-ownership.service';
import { PresentationManagementService } from '../../../presentation/presentation-config/presentation-management.service';
import { JwtService } from '../../../services/jwt.service';
import { TrustListService } from '../../../trust-list/trust-list.service';
import { IssuancePolicyService } from '../issuance-policy.service';
import { IssuancePolicyEditComponent } from './issuance-policy-edit.component';

const policy = {
  id: 'qeaa',
  tenantId: 'tenant',
  oid: '1.3.6.1.4.1.99999.1',
  description: 'Qualified attestations',
  rules: { statusManagementRequired: true, keyAttestationRequired: false },
  version: 1,
};

describe('IssuancePolicyEditComponent', () => {
  function render(
    params: { id?: string },
    service: Record<string, unknown>,
    roles: string[] = ['issuance:manage', 'presentation:read']
  ) {
    const loadConfigurations = vi.fn().mockResolvedValue([{ id: 'pid', description: 'PID' }]);
    TestBed.configureTestingModule({
      imports: [IssuancePolicyEditComponent],
      providers: [
        provideRouter([]),
        { provide: IssuancePolicyService, useValue: service },
        { provide: ConfigOwnershipService, useValue: { get: async () => undefined } },
        {
          provide: JwtService,
          useValue: {
            hasRole: (role: string | string[]) => [role].flat().some((r) => roles.includes(r)),
            canUseConfigPortability: () => false,
          },
        },
        { provide: PresentationManagementService, useValue: { loadConfigurations } },
        {
          provide: TrustListService,
          useValue: { getAll: async () => [{ id: 'wallets', description: 'Wallets' }] },
        },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { paramMap: convertToParamMap(params.id ? { id: params.id } : {}) },
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(IssuancePolicyEditComponent);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const snackBar = { open: vi.spyOn(fixture.debugElement.injector.get(MatSnackBar), 'open') };
    fixture.detectChanges();
    return {
      fixture,
      component: fixture.componentInstance,
      snackBar,
      navigate,
      loadConfigurations,
    };
  }

  async function loaded(fixture: ReturnType<typeof render>['fixture']): Promise<void> {
    await vi.waitFor(() => expect(fixture.componentInstance.loading).toBe(false));
    fixture.detectChanges();
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('creates a policy with only the rules that are set and opens its page', async () => {
    const create = vi.fn().mockResolvedValue({ ...policy, rules: {} });
    const { component, navigate } = render({}, { create });
    component.form.patchValue({
      id: 'qeaa',
      oid: ' 1.3.6.1.4.1.99999.1 ',
      description: '',
      rules: {
        requiredPresentationConfigId: 'pid',
        keyAttestationRequired: true,
        acceptedKeyStorageLevels: ['iso_18045_high'],
        maxCredentialLifetimeSeconds: 86400,
        issuanceMode: 'immediate',
      },
    });

    await component.onSubmit();

    expect(create).toHaveBeenCalledWith({
      id: 'qeaa',
      oid: '1.3.6.1.4.1.99999.1',
      description: null,
      rules: {
        requiredPresentationConfigId: 'pid',
        keyAttestationRequired: true,
        acceptedKeyStorageLevels: ['iso_18045_high'],
        maxCredentialLifetimeSeconds: 86400,
        issuanceMode: 'immediate',
      },
    });
    expect(navigate).toHaveBeenCalledWith(['/issuance-policies', 'qeaa']);
  });

  it('refuses an OID that is not dotted decimal and names the section', async () => {
    const create = vi.fn();
    const { component, snackBar } = render({}, { create });
    component.form.patchValue({ id: 'qeaa', oid: '1.3.06' });

    await component.onSubmit();

    expect(create).not.toHaveBeenCalled();
    expect(component.oidError).toContain('dotted decimal');
    expect(snackBar.open.mock.calls[0][0]).toContain('Policy');
  });

  it('sends only the description when nothing else changed, so the version stays', async () => {
    const update = vi.fn().mockResolvedValue(policy);
    const { component, fixture } = render(
      { id: 'qeaa' },
      { getById: vi.fn().mockResolvedValue(policy), update }
    );
    await loaded(fixture);
    expect(component.form.controls.id.disabled).toBe(true);

    component.form.controls.description.setValue('Renamed');
    component.form.markAsDirty();
    expect(component.startsNewVersion).toBe(false);
    await component.onSubmit();

    expect(update).toHaveBeenCalledWith('qeaa', { description: 'Renamed' });
  });

  it('sends the whole rules when one changed, and says it starts a new version', async () => {
    const update = vi.fn().mockResolvedValue({ ...policy, version: 2 });
    const { component, fixture, snackBar } = render(
      { id: 'qeaa' },
      { getById: vi.fn().mockResolvedValue(policy), update }
    );
    await loaded(fixture);

    component.form.controls.rules.controls.walletAttestationRequired.setValue(true);
    component.form.markAsDirty();
    fixture.detectChanges();
    expect(component.startsNewVersion).toBe(true);
    expect((fixture.nativeElement as HTMLElement).querySelector('output')?.textContent).toContain(
      'saving starts a new version'
    );
    await component.onSubmit();

    // The stored explicit false stays, so only the switched rule differs.
    expect(update).toHaveBeenCalledWith('qeaa', {
      rules: {
        walletAttestationRequired: true,
        keyAttestationRequired: false,
        statusManagementRequired: true,
      },
    });
    expect(snackBar.open.mock.calls[0][0]).toBe('Issuance policy updated (version 2)');
  });

  it("shows the backend's message naming the contradicted rule", async () => {
    const update = vi.fn().mockRejectedValue({
      statusCode: 400,
      message: 'Credential config pid contradicts maxCredentialLifetimeSeconds: lifeTime 7200',
    });
    const { component, fixture, snackBar, navigate } = render(
      { id: 'qeaa' },
      { getById: vi.fn().mockResolvedValue(policy), update }
    );
    await loaded(fixture);
    component.form.controls.rules.controls.maxCredentialLifetimeSeconds.setValue(3600);

    await component.onSubmit();

    expect(snackBar.open.mock.calls[0][0]).toContain(
      'Credential config pid contradicts maxCredentialLifetimeSeconds'
    );
    expect(navigate).not.toHaveBeenCalled();
    expect(component.saving).toBe(false);
  });

  it('offers to reload the stored policy when the backend reports a concurrent change', async () => {
    const getById = vi
      .fn()
      .mockResolvedValueOnce(policy)
      .mockResolvedValue({ ...policy, oid: '1.3.6.1.4.1.99999.7', version: 2 });
    const update = vi
      .fn()
      .mockRejectedValue({ statusCode: 409, message: 'The policy changed meanwhile' });
    const { component, fixture, snackBar } = render({ id: 'qeaa' }, { getById, update });
    await loaded(fixture);
    snackBar.open.mockReturnValue({ onAction: () => of(undefined) } as never);
    component.form.controls.oid.setValue('1.3.6.1.4.1.99999.3');
    component.form.markAsDirty();

    await component.onSubmit();

    expect(snackBar.open.mock.calls[0][0]).toContain('The policy changed meanwhile');
    expect(snackBar.open.mock.calls[0][1]).toBe('Reload policy');
    await vi.waitFor(() => expect(component.form.controls.oid.value).toBe('1.3.6.1.4.1.99999.7'));
    expect(component.form.dirty).toBe(false);
    // The snackbar's action held the focus; it continues from the heading.
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(document.activeElement?.tagName).toBe('H2');
    });
  });

  it('keeps a stored key storage level the form does not offer, and warns about it', async () => {
    const stored = { ...policy, rules: { acceptedKeyStorageLevels: ['iso_18045_basic'] } };
    const { component, fixture } = render(
      { id: 'qeaa' },
      { getById: vi.fn().mockResolvedValue(stored) }
    );
    await loaded(fixture);

    expect(component.keyStorageLevelOptions.map((option) => option.value)).toEqual([
      'iso_18045_high',
      'iso_18045_moderate',
      'iso_18045_basic',
    ]);
    expect(component.keyStorageLevelsUnreachable).toBe(true);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      'no credential config can meet these levels'
    );

    component.form.controls.rules.controls.acceptedKeyStorageLevels.setValue([
      'iso_18045_basic',
      'iso_18045_high',
    ]);
    expect(component.keyStorageLevelsUnreachable).toBe(false);
  });

  it('limits the OID to 255 and the description to 1000 characters', () => {
    const { component } = render({}, {});
    component.form.controls.oid.setValue(`1.${'1'.repeat(260)}`);
    component.form.controls.description.setValue('x'.repeat(1001));

    expect(component.oidError).toBe('Use at most 255 characters');
    expect(component.descriptionError).toBe('Use at most 1000 characters');
  });

  it('warns that a credential config cannot name a policy with approval yet', async () => {
    const { component, fixture } = render({}, {});
    component.form.controls.rules.controls.issuanceMode.setValue('deferred-with-approval');
    fixture.detectChanges();

    expect(component.reservedModeChosen).toBe(true);
    expect((fixture.nativeElement as HTMLElement).querySelector('[role="note"]')).not.toBeNull();
  });

  it('asks for the presentation config ID as text without presentation:read', () => {
    const { component, fixture, loadConfigurations } = render({}, {}, ['issuance:manage']);

    expect(component.canReadPresentationConfigs).toBe(false);
    expect(loadConfigurations).not.toHaveBeenCalled();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        'input[formControlName="requiredPresentationConfigId"]'
      )
    ).not.toBeNull();
  });

  it('shows a load error with Retry instead of an empty form', async () => {
    const getById = vi
      .fn()
      .mockRejectedValueOnce(new Error('Database unavailable'))
      .mockResolvedValue(policy);
    const { component, fixture } = render({ id: 'qeaa' }, { getById });
    await loaded(fixture);

    expect(component.loadError).toContain('Database unavailable');
    expect((fixture.nativeElement as HTMLElement).querySelector('form')).toBeNull();
    await component.load();
    fixture.detectChanges();
    expect(component.form.controls.oid.value).toBe('1.3.6.1.4.1.99999.1');
  });

  it('reports unsaved changes while the form is dirty', () => {
    const { component } = render({}, {});
    expect(component.hasUnsavedChanges()).toBe(false);
    component.form.markAsDirty();
    expect(component.hasUnsavedChanges()).toBe(true);
  });
});
