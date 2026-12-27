import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltip } from '@angular/material/tooltip';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerFieldFocus } from '../../common/field-to-fix.util';
import { ConfigOwnershipService } from '../../config-portability/config-ownership.service';
import { IssuanceConfigService } from '../../issuance/issuance-config/issuance-config.service';
import { PresentationManagementService } from '../../presentation/presentation-config/presentation-management.service';
import { JwtService } from '../../services/jwt.service';
import { effectiveRoles } from '../../services/role-grants';
import { EditorComponent } from '../../utils/editor/editor.component';
import { EditorStub } from '../../utils/editor/editor.testing';
import { FederationTrustAnchorService } from '../federation-trust-anchor.service';
import { FederationTrustAnchorEditComponent } from './federation-trust-anchor-edit.component';
import { answerIssuerMetadata } from '../../issuance/issuance-config/issuance-config.testing';

const jwks = { keys: [{ kty: 'EC' as const, kid: 'ta-2026', crv: 'P-256', x: 'x', y: 'y' }] };
const anchor = {
  id: 'eu-federation',
  tenantId: 'tenant',
  entityId: 'https://ta.example',
  description: 'EU federation',
  jwks,
};

describe('FederationTrustAnchorEditComponent', () => {
  /**
   * What the issuer metadata tells about the issuance configuration when a form renders:
   * stored, none stored (false) or nothing (undefined).
   */
  let issuanceConfigStored: boolean | undefined;

  beforeEach(() => {
    issuanceConfigStored = true;
  });

  function render(
    params: { id?: string; entityId?: string; from?: string },
    service: Record<string, unknown>,
    issuanceEntityIds = ['https://ta.example'],
    /** The caller's roles; every role when left out. */
    roles?: string[],
    /** The entity IDs the tenant's one verification config names. */
    presentationEntityIds: string[] = []
  ) {
    TestBed.configureTestingModule({
      imports: [FederationTrustAnchorEditComponent],
      providers: [
        provideRouter([]),
        { provide: FederationTrustAnchorService, useValue: service },
        { provide: ConfigOwnershipService, useValue: { get: async () => undefined } },
        {
          provide: JwtService,
          useValue: {
            hasRole: (role: string | string[]) =>
              !roles || [role].flat().some((r) => effectiveRoles(roles).includes(r)),
            canUseConfigPortability: () => false,
            getTenantId: () => 'tenant',
          },
        },
        {
          provide: PresentationManagementService,
          useValue: {
            loadConfigurations: async () => [
              {
                id: 'pid',
                dcql_query: {
                  credentials: [
                    {
                      trusted_authorities: [
                        { type: 'openid_federation', values: presentationEntityIds },
                      ],
                    },
                  ],
                },
              },
            ],
          },
        },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              paramMap: convertToParamMap(params.id ? { id: params.id } : {}),
              queryParamMap: convertToParamMap({
                ...(params.entityId ? { entityId: params.entityId } : {}),
                ...(params.from ? { from: params.from } : {}),
              }),
            },
          },
        },
      ],
    });
    TestBed.overrideComponent(FederationTrustAnchorEditComponent, {
      remove: { imports: [EditorComponent] },
      add: { imports: [EditorStub] },
    });
    const issuanceConfigService = TestBed.inject(IssuanceConfigService);
    answerIssuerMetadata(issuanceConfigService, issuanceConfigStored ?? 'unknown');
    // The trust anchors the tenant's issuance configuration names, as they are at each request.
    const getConfig = vi.spyOn(issuanceConfigService, 'getConfig').mockImplementation(
      async () =>
        ({
          federation: { trustAnchors: issuanceEntityIds.map((entityId) => ({ entityId })) },
        }) as never
    );
    const fixture = TestBed.createComponent(FederationTrustAnchorEditComponent);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const snackBar = { open: vi.spyOn(fixture.debugElement.injector.get(MatSnackBar), 'open') };
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance, snackBar, navigate, getConfig };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('fills in the entity ID a configuration screen links with', () => {
    const { component } = render({ entityId: 'https://ta.example' }, {});

    expect(component.form.controls.entityId.value).toBe('https://ta.example');
    expect(component.form.controls.id.enabled).toBe(true);
  });

  it('registers a trust anchor and opens its page', async () => {
    const create = vi.fn().mockResolvedValue(anchor);
    const { component, navigate } = render({}, { create });
    component.form.setValue({
      id: 'eu-federation',
      entityId: 'https://ta.example ',
      description: '',
      jwks: { $schema: 'x', ...jwks } as never,
    });

    await component.onSubmit();

    expect(create).toHaveBeenCalledWith({
      id: 'eu-federation',
      entityId: 'https://ta.example',
      description: null,
      jwks,
    });
    expect(navigate).toHaveBeenCalledWith(['/federation-trust-anchor', 'eu-federation']);
  });

  it('says to return to the form that opened the page instead of opening the trust anchor', async () => {
    const create = vi.fn().mockResolvedValue(anchor);
    const { component, fixture, navigate, snackBar } = render(
      { entityId: 'https://ta.example', from: 'form' },
      { create }
    );
    component.form.patchValue({ id: 'eu-federation', jwks: jwks as never });
    const submit = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      'button[type="submit"]'
    )!;
    submit.focus();

    await component.onSubmit();
    fixture.detectChanges();

    expect(create).toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(snackBar.open).not.toHaveBeenCalled();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('form')).toBeNull();
    const heading = element.querySelector('app-return-to-form h3');
    expect(heading?.textContent?.trim()).toBe('Trust anchor "EU federation" registered');
    expect(document.activeElement).toBe(heading);
    expect(element.querySelector('app-return-to-form a')?.getAttribute('href')).toBe(
      '/federation-trust-anchor/eu-federation'
    );
  });

  it('reports the registration in a snackbar when the user left the page meanwhile', async () => {
    let resolve!: (value: typeof anchor) => void;
    const create = vi.fn().mockReturnValue(new Promise((r) => (resolve = r)));
    const { component, fixture, navigate, snackBar } = render({ from: 'form' }, { create });
    component.form.patchValue({
      id: 'eu-federation',
      entityId: 'https://ta.example',
      jwks: jwks as never,
    });

    const registering = component.onSubmit();
    fixture.destroy();
    resolve({ ...anchor, description: null as never });
    await registering;

    expect(component.registeredForForm).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
    expect(snackBar.open).toHaveBeenCalledWith(
      'Trust anchor "eu-federation" registered.',
      'Close',
      { duration: 5000 }
    );
  });

  it('rejects an entity ID the backend would reject before sending', async () => {
    const create = vi.fn();
    const { component } = render({}, { create });
    component.form.patchValue({ id: 'ta', entityId: 'http://ta.example?x', jwks });

    await component.onSubmit();

    expect(create).not.toHaveBeenCalled();
    expect(component.entityIdError).toBe(
      'Enter an https URL with a host and without query or fragment'
    );
  });

  it('says which fields keep a trust anchor from saving and focuses the first one', async () => {
    const create = vi.fn();
    const { fixture, component, snackBar } = render({}, { create });
    component.form.patchValue({ id: 'ta', jwks });
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    const save = page.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(save.getAttribute('aria-disabled')).toBeNull();

    save.focus();
    save.click();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(document.activeElement?.getAttribute('formcontrolname')).toBe('entityId');
    });
    expect(snackBar.open).toHaveBeenLastCalledWith(
      'Check the highlighted fields in Trust Anchor.',
      'Close',
      expect.anything()
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('waits while the trust anchor is saved: a second click sends nothing', async () => {
    const create = vi.fn(() => new Promise(() => undefined));
    const { fixture, component } = render({}, { create });
    component.form.patchValue({ id: 'ta', entityId: 'https://ta.example', jwks });
    fixture.detectChanges();
    const save = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      'button[type="submit"]'
    )!;

    save.click();
    fixture.detectChanges();
    save.click();
    await new Promise((resolve) => setTimeout(resolve));

    expect(create).toHaveBeenCalledOnce();
    expect(save.disabled).toBe(false);
    expect(save.getAttribute('aria-disabled')).toBe('true');
    expect(
      fixture.debugElement
        .queryAll(By.directive(MatTooltip))
        .find((tooltip) => tooltip.nativeElement === save)!
        .injector.get(MatTooltip).message
    ).toBe('Saving the trust anchor…');
  });

  it('names Federation Keys and focuses the key editor when only the key set is missing', async () => {
    const create = vi.fn();
    const { fixture, component, snackBar } = render({}, { create });
    component.form.patchValue({ id: 'ta', entityId: 'https://ta.example', jwks: null });
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    // Stands in for the editor's own focus, which puts the focus on Monaco's input.
    const focusEditor = vi.fn();
    registerFieldFocus(page.querySelector('app-editor')!, focusEditor);

    page.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(focusEditor).toHaveBeenCalledOnce();
    });
    expect(snackBar.open).toHaveBeenLastCalledWith(
      'Check the highlighted fields in Federation Keys.',
      'Close',
      expect.anything()
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('loads the trust anchor to edit, keeps its ID and sends the changes', async () => {
    const update = vi.fn().mockResolvedValue(anchor);
    const { component, fixture, navigate } = render(
      { id: 'eu-federation' },
      { getById: vi.fn().mockResolvedValue(anchor), update }
    );
    await vi.waitFor(() => expect(component.loading).toBe(false));
    fixture.detectChanges();

    expect(component.form.controls.id.disabled).toBe(true);
    expect(component.form.getRawValue()).toMatchObject({
      id: 'eu-federation',
      entityId: 'https://ta.example',
      description: 'EU federation',
    });
    component.form.controls.description.setValue('Renamed');
    await component.onSubmit();

    expect(update).toHaveBeenCalledWith('eu-federation', {
      entityId: 'https://ta.example',
      description: 'Renamed',
      jwks,
    });
    expect(navigate).toHaveBeenCalledWith(['/federation-trust-anchor', 'eu-federation']);
  });

  it('warns that the change is refused while configurations name the stored entity ID', async () => {
    const { component, fixture } = render(
      { id: 'eu-federation' },
      { getById: vi.fn().mockResolvedValue(anchor) },
      ['https://ta.example'],
      ['presentation:manage', 'issuance:read'],
      ['https://ta.example']
    );
    await vi.waitFor(() => expect(component.loading).toBe(false));
    expect(component.entityIdChangeWarning).toBe('');

    component.form.controls.entityId.setValue('https://new-ta.example');
    await vi.waitFor(() =>
      expect(component.entityIdChangeWarning).toBe(
        'https://ta.example is named by the issuance configuration and 1 verification config, so' +
          ' the change is refused. To move, register the new entity ID as another trust anchor and' +
          ' switch the configurations to it.'
      )
    );
    fixture.detectChanges();
    // The form looked into the issuance configuration, so it does not say where to look.
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('app-issuance-config-not-read')
    ).toBeNull();
  });

  it('refuses up front to change an entity ID that known configurations name', async () => {
    const update = vi.fn();
    const { component, snackBar } = render(
      { id: 'eu-federation' },
      { getById: vi.fn().mockResolvedValue(anchor), update },
      [],
      undefined,
      ['https://ta.example']
    );
    await vi.waitFor(() => expect(component.loading).toBe(false));
    component.form.controls.entityId.setValue('https://new-ta.example');
    await vi.waitFor(() => expect(component.entityIdChangeBlocked).toBe(true));

    await component.onSubmit();

    expect(snackBar.open.mock.calls[0][0]).toContain(
      'https://ta.example is named by 1 verification config, so the change is refused'
    );
    expect(update).not.toHaveBeenCalled();
  });

  const managers = [[['tenant:admin']], [['issuance:manage', 'presentation:read']]];

  // Reading a stored issuance configuration stores nothing, also with issuance:manage.
  it.each(managers)(
    'refuses up front as %j to change an entity ID that the stored issuance configuration names',
    async (roles) => {
      const update = vi.fn();
      const { component, fixture, getConfig, snackBar } = render(
        { id: 'eu-federation' },
        { getById: vi.fn().mockResolvedValue(anchor), update },
        ['https://ta.example'],
        roles
      );
      await vi.waitFor(() => expect(component.loading || component.references.loading).toBe(false));
      component.form.controls.entityId.setValue('https://new-ta.example');
      fixture.detectChanges();

      expect(getConfig).toHaveBeenCalledOnce();
      expect(component.entityIdChangeBlocked).toBe(true);
      expect(component.entityIdChangeWarning).toContain(
        'https://ta.example is named by the issuance configuration, so the change is refused.'
      );
      const page = fixture.nativeElement as HTMLElement;
      expect(page.querySelector('app-issuance-config-not-read')).toBeNull();
      // Where to remove the reference, in a new tab so that the form keeps the change.
      const warning = page.querySelector('.entity-id-warning');
      expect(warning?.textContent?.replace(/\s+/g, ' ')).toContain(
        'The issuance configuration names it in Issuer Settings (opens in a new tab): choose Edit (in guided setup, then Show all settings), then the Trust tab, OpenID Federation.'
      );
      const link = warning?.querySelector('a');
      expect(link?.getAttribute('href')).toBe('/issuance-config');
      expect(link?.getAttribute('target')).toBe('_blank');

      // Save looks again before it refuses.
      await component.onSubmit();
      expect(getConfig).toHaveBeenCalledTimes(2);
      expect(snackBar.open.mock.lastCall?.[0]).toContain(
        'https://ta.example is named by the issuance configuration, so the change is refused.'
      );
      expect(update).not.toHaveBeenCalled();
      expect(component.saving).toBe(false);
    }
  );

  it.each(managers)(
    'sends an entity ID change as %j once the issuance configuration no longer names the stored one',
    async (roles) => {
      const update = vi.fn().mockResolvedValue({ ...anchor, entityId: 'https://new-ta.example' });
      const named = ['https://ta.example'];
      const { component, fixture, getConfig } = render(
        { id: 'eu-federation' },
        { getById: vi.fn().mockResolvedValue(anchor), update },
        named,
        roles
      );
      await vi.waitFor(() => expect(component.loading || component.references.loading).toBe(false));
      component.form.controls.entityId.setValue('https://new-ta.example');
      fixture.detectChanges();
      expect(component.entityIdChangeBlocked).toBe(true);

      // Removed in Issuer Settings, in another tab, since the form looked.
      named.length = 0;
      await component.onSubmit();

      expect(getConfig).toHaveBeenCalledTimes(2);
      expect(update).toHaveBeenCalledOnce();
      expect(update.mock.calls[0][1]).toMatchObject({ entityId: 'https://new-ta.example' });
    }
  );

  it('leaves an entity ID change to the backend when the verification configs cannot be looked up again at Save', async () => {
    const update = vi.fn().mockResolvedValue({ ...anchor, entityId: 'https://new-ta.example' });
    const { component, fixture } = render(
      { id: 'eu-federation' },
      { getById: vi.fn().mockResolvedValue(anchor), update },
      [],
      ['tenant:admin'],
      ['https://ta.example']
    );
    await vi.waitFor(() => expect(component.loading || component.references.loading).toBe(false));
    component.form.controls.entityId.setValue('https://new-ta.example');
    fixture.detectChanges();
    expect(component.entityIdChangeBlocked).toBe(true);

    vi.spyOn(TestBed.inject(PresentationManagementService), 'loadConfigurations').mockRejectedValue(
      new Error('offline')
    );
    await component.onSubmit();

    expect(update).toHaveBeenCalledOnce();
  });

  // Without issuance:manage the notice above the form says who can remove the reference.
  it('does not send a caller who cannot edit the issuance configuration to its form', async () => {
    const { component, fixture } = render(
      { id: 'eu-federation' },
      { getById: vi.fn().mockResolvedValue(anchor), update: vi.fn() },
      ['https://ta.example'],
      ['presentation:manage', 'issuance:read']
    );
    await vi.waitFor(() => expect(component.loading || component.references.loading).toBe(false));
    component.form.controls.entityId.setValue('https://new-ta.example');
    fixture.detectChanges();

    const warning = (fixture.nativeElement as HTMLElement).querySelector('.entity-id-warning');
    expect(warning?.textContent).toContain('is named by the issuance configuration');
    expect(warning?.querySelector('a')).toBeNull();
  });

  it('leaves an entity ID change to the backend when looking again at Save fails', async () => {
    const update = vi.fn().mockResolvedValue({ ...anchor, entityId: 'https://new-ta.example' });
    const { component, fixture, getConfig } = render(
      { id: 'eu-federation' },
      { getById: vi.fn().mockResolvedValue(anchor), update },
      ['https://ta.example'],
      ['tenant:admin']
    );
    await vi.waitFor(() => expect(component.loading || component.references.loading).toBe(false));
    component.form.controls.entityId.setValue('https://new-ta.example');
    fixture.detectChanges();
    expect(component.entityIdChangeBlocked).toBe(true);

    getConfig.mockRejectedValueOnce(new Error('offline'));
    await component.onSubmit();

    expect(update).toHaveBeenCalledOnce();
  });

  // GET /api/issuer/config stores the default configuration for a caller with issuance:manage.
  it.each(managers)(
    'does not read the issuance configuration of a tenant that has none as %j, and sends an entity ID change',
    async (roles) => {
      issuanceConfigStored = false;
      const update = vi.fn().mockResolvedValue({ ...anchor, entityId: 'https://new-ta.example' });
      const { component, fixture, getConfig } = render(
        { id: 'eu-federation' },
        { getById: vi.fn().mockResolvedValue(anchor), update },
        ['https://ta.example'],
        roles
      );
      await vi.waitFor(() => expect(component.loading || component.references.loading).toBe(false));
      component.form.controls.entityId.setValue('https://new-ta.example');
      fixture.detectChanges();

      expect(component.entityIdChangeBlocked).toBe(false);
      expect(
        (fixture.nativeElement as HTMLElement).querySelector('app-issuance-config-not-read')
      ).toBeNull();
      await component.onSubmit();

      expect(getConfig).not.toHaveBeenCalled();
      expect(update).toHaveBeenCalledOnce();
    }
  );

  it.each(managers)(
    'does not read the issuance configuration as %j when it cannot tell whether one is stored, and says where to look before an entity ID change',
    async (roles) => {
      issuanceConfigStored = undefined;
      const { component, fixture, getConfig } = render(
        { id: 'eu-federation' },
        { getById: vi.fn().mockResolvedValue(anchor) },
        ['https://ta.example'],
        roles
      );
      await vi.waitFor(() => expect(component.loading || component.references.loading).toBe(false));
      fixture.detectChanges();
      const element = fixture.nativeElement as HTMLElement;
      expect(element.querySelector('.entity-id-warning')).toBeNull();

      component.form.controls.entityId.setValue('https://new-ta.example');
      fixture.detectChanges();

      expect(getConfig).not.toHaveBeenCalled();
      expect(component.entityIdChangeBlocked).toBe(false);
      expect(
        element.querySelector('.entity-id-warning span')?.textContent?.replace(/\s+/g, ' ').trim()
      ).toBe(
        'If a configuration names https://ta.example, the change is refused. To move, register the' +
          ' new entity ID as another trust anchor and switch the configurations to it. This form' +
          ' could not find out whether the tenant has an issuance configuration, because the' +
          ' backend did not answer the request for the issuer metadata of the tenant (a proxy has' +
          ' to let /.well-known/openid-credential-issuer through). So with the issuance:manage' +
          ' role it did not read the configuration: that would create a default one for a tenant' +
          ' that has none, and so does opening Issuer Settings. To see whether it names this trust' +
          ' anchor (Trust tab, OpenID Federation), open Issuer Settings (opens in a new tab) and' +
          ' choose Edit (in guided setup, then Show all settings).'
      );
      const link = element.querySelector('.entity-id-warning a')!;
      expect(link.getAttribute('href')).toBe('/issuance-config');
      expect(link.getAttribute('target')).toBe('_blank');
    }
  );

  it('shows the backend refusal of an entity ID change for the issuance configuration it did not read', async () => {
    const refusal =
      'Federation trust anchor "eu-federation" (https://ta.example) is still named by the issuance configuration (federation.trustAnchors). Remove these references before changing its entity ID.';
    const update = vi.fn().mockRejectedValue({
      statusCode: 409,
      errorCode: 'FEDERATION_TRUST_ANCHOR_IN_USE',
      message: refusal,
      references: [{ kind: 'IssuanceConfig' }],
    });
    issuanceConfigStored = undefined;
    const { component, fixture, snackBar, navigate, getConfig } = render(
      { id: 'eu-federation' },
      { getById: vi.fn().mockResolvedValue(anchor), update },
      ['https://ta.example'],
      ['tenant:admin']
    );
    await vi.waitFor(() => expect(component.loading || component.references.loading).toBe(false));
    component.form.controls.entityId.setValue('https://new-ta.example');

    await component.onSubmit();
    await vi.waitFor(() => expect(component.references.loading).toBe(false));
    fixture.detectChanges();

    expect(update).toHaveBeenCalledOnce();
    expect(snackBar.open.mock.calls[0][0]).toBe(`Failed to update the trust anchor: ${refusal}`);
    expect(navigate).not.toHaveBeenCalled();
    // Not even the reload after the refusal reads it, and the form still says where to look.
    expect(getConfig).not.toHaveBeenCalled();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.entity-id-warning a')
    ).not.toBeNull();
    // The answer outlasts the snackbar, and Save stays available for when it no longer holds.
    expect(component.entityIdChangeWarning).toBe(
      `The last save was refused: ${refusal} To move, register the new entity ID as another` +
        ' trust anchor and switch the configurations to it.'
    );
    expect(component.entityIdChangeBlocked).toBe(false);

    // A save that fails for another reason says nothing about the configurations.
    update.mockRejectedValueOnce({ statusCode: 500, message: 'Internal server error' });
    await component.onSubmit();

    expect(update).toHaveBeenCalledTimes(2);
    expect(component.entityIdChangeWarning).toBe(
      'If a configuration names https://ta.example, the change is refused. To move, register the' +
        ' new entity ID as another trust anchor and switch the configurations to it.'
    );
  });

  it('keeps the backend refusal in front of a verification config the reload after it finds', async () => {
    const refusal =
      'Federation trust anchor "eu-federation" (https://ta.example) is still named by the issuance configuration (federation.trustAnchors) and 1 presentation config ("pid"). Remove these references before changing its entity ID.';
    const update = vi.fn().mockRejectedValue({
      statusCode: 409,
      errorCode: 'FEDERATION_TRUST_ANCHOR_IN_USE',
      message: refusal,
    });
    // A verification config that names the trust anchor only once the form has loaded.
    const named: string[] = [];
    issuanceConfigStored = undefined;
    const { component, snackBar } = render(
      { id: 'eu-federation' },
      { getById: vi.fn().mockResolvedValue(anchor), update },
      ['https://ta.example'],
      ['tenant:admin'],
      named
    );
    await vi.waitFor(() => expect(component.loading || component.references.loading).toBe(false));
    component.form.controls.entityId.setValue('https://new-ta.example');
    named.push('https://ta.example');

    await component.onSubmit();
    await vi.waitFor(() => expect(component.references.describe()).toBe('1 verification config'));

    // The refusal also names the issuance configuration, which the form did not read.
    expect(component.entityIdChangeWarning).toBe(
      `The last save was refused: ${refusal} To move, register the new entity ID as another` +
        ' trust anchor and switch the configurations to it.'
    );
    // What the form now sees keeps the next save from being sent.
    expect(component.entityIdChangeBlocked).toBe(true);
    await component.onSubmit();
    expect(update).toHaveBeenCalledOnce();
    // It did not look into the issuance configuration, so the backend's answer still says more.
    expect(component.entityIdChangeWarning).toContain(`The last save was refused: ${refusal}`);
    expect(snackBar.open.mock.lastCall?.[0]).toBe(component.entityIdChangeWarning);
  });

  it('names what it sees now, not an earlier refusal, once it looked everywhere again', async () => {
    const refusal =
      'Federation trust anchor "eu-federation" (https://ta.example) is still named by the issuance configuration (federation.trustAnchors) and 1 presentation config ("pid"). Remove these references before changing its entity ID.';
    const update = vi.fn().mockRejectedValue({
      statusCode: 409,
      errorCode: 'FEDERATION_TRUST_ANCHOR_IN_USE',
      message: refusal,
    });
    // Both name the trust anchor only once the form has loaded.
    const inIssuance: string[] = [];
    const inVerification: string[] = [];
    const { component, snackBar } = render(
      { id: 'eu-federation' },
      { getById: vi.fn().mockResolvedValue(anchor), update },
      inIssuance,
      ['tenant:admin'],
      inVerification
    );
    await vi.waitFor(() => expect(component.loading || component.references.loading).toBe(false));
    component.form.controls.entityId.setValue('https://new-ta.example');
    inIssuance.push('https://ta.example');
    inVerification.push('https://ta.example');
    await component.onSubmit();
    await vi.waitFor(() =>
      expect(component.references.describe()).toBe(
        'the issuance configuration and 1 verification config'
      )
    );
    expect(component.entityIdChangeWarning).toContain(`The last save was refused: ${refusal}`);

    // The user removes one of the two references and saves again.
    inIssuance.length = 0;
    await component.onSubmit();

    const now =
      'https://ta.example is named by 1 verification config, so the change is refused. To move, register the new entity ID as another trust anchor and switch the configurations to it.';
    expect(component.entityIdChangeWarning).toBe(now);
    expect(snackBar.open.mock.lastCall?.[0]).toBe(now);
    expect(update).toHaveBeenCalledOnce();
  });

  it('looks up once at Save for both the other side and the entity ID change', async () => {
    const update = vi.fn().mockResolvedValue(anchor);
    const inIssuance = ['https://ta.example'];
    const { component, snackBar, getConfig } = render(
      { id: 'eu-federation' },
      { getById: vi.fn().mockResolvedValue(anchor), update },
      inIssuance,
      ['presentation:manage', 'issuance:read'],
      ['https://ta.example']
    );
    await vi.waitFor(() => expect(component.loading || component.references.loading).toBe(false));
    component.form.controls.entityId.setValue('https://new-ta.example');
    expect(component.otherSideNotice).not.toBe('');

    // The other side removes its reference; the caller's own verification config still names it.
    inIssuance.length = 0;
    await component.onSubmit();

    expect(getConfig).toHaveBeenCalledTimes(2);
    expect(update).not.toHaveBeenCalled();
    expect(snackBar.open.mock.lastCall?.[0]).toContain(
      'https://ta.example is named by 1 verification config, so the change is refused.'
    );
  });

  it('warns generally when no visible configuration names the stored entity ID', async () => {
    const { component } = render(
      { id: 'eu-federation' },
      { getById: vi.fn().mockResolvedValue(anchor) },
      [],
      ['presentation:manage', 'issuance:read']
    );
    await vi.waitFor(() => expect(component.loading).toBe(false));

    component.form.controls.entityId.setValue('https://new-ta.example');

    expect(component.entityIdChangeBlocked).toBe(false);
    expect(component.entityIdChangeWarning).toBe(
      'If a configuration names https://ta.example, the change is refused. To move, register the' +
        ' new entity ID as another trust anchor and switch the configurations to it.'
    );
  });

  it('reports a failed update and stays on the form', async () => {
    const update = vi.fn().mockRejectedValue({ statusCode: 409, message: 'Already registered' });
    const { component, navigate, snackBar } = render(
      { id: 'eu-federation' },
      { getById: vi.fn().mockResolvedValue(anchor), update }
    );
    await vi.waitFor(() => expect(component.loading).toBe(false));

    await component.onSubmit();

    expect(snackBar.open.mock.calls[0][0]).toContain('Failed to update the trust anchor');
    expect(snackBar.open.mock.calls[0][0]).toContain('Already registered');
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each([
    ['no key', { keys: [] }],
    ['a key without kid', { keys: [{ kty: 'EC' }] }],
    ['another member', { keys: [{ kty: 'EC', kid: 'a' }], extra: true }],
  ])('refuses a JWK set with %s before sending', async (_, value) => {
    const create = vi.fn();
    const { component } = render({}, { create });
    component.form.setValue({
      id: 'ta',
      entityId: 'https://ta.example',
      description: '',
      jwks: value as never,
    });

    await component.onSubmit();

    expect(component.form.controls.jwks.hasError('invalidSchema')).toBe(true);
    expect(create).not.toHaveBeenCalled();
  });

  it('shows a load error instead of an empty form', async () => {
    const { component, fixture } = render(
      { id: 'eu-federation' },
      { getById: vi.fn().mockRejectedValue(new Error('Database unavailable')) }
    );
    await vi.waitFor(() => expect(component.loading).toBe(false));
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('app-load-error')?.textContent).toContain('Database unavailable');
    expect(element.querySelector('form')).toBeNull();
  });

  it('shows the backend issue of a key at the key editor', async () => {
    const create = vi.fn().mockRejectedValue({
      statusCode: 400,
      message: 'Validation failed',
      errors: [{ path: ['jwks', 'keys', 0, 'd'], message: "'d' is a private key member" }],
    });
    const { component, snackBar } = render({}, { create });
    component.form.setValue({ id: 'ta', entityId: 'https://ta.example', description: '', jwks });

    await component.onSubmit();

    expect(component.jwksError).toBe("'d' is a private key member");
    expect(snackBar.open.mock.calls[0][0]).toBe(
      'Failed to register the trust anchor. Check the highlighted fields.'
    );
  });

  it('says before the edit that the issuance configuration, which the caller does not manage, names the trust anchor', async () => {
    const { component, fixture } = render(
      { id: 'eu-federation' },
      { getById: vi.fn().mockResolvedValue(anchor) },
      ['https://ta.example'],
      ['presentation:manage', 'issuance:read']
    );
    await vi.waitFor(() => expect(component.loading || component.references.loading).toBe(false));
    fixture.detectChanges();

    expect(
      (fixture.nativeElement as HTMLElement)
        .querySelector('app-restriction-notice [role="status"] span')
        ?.textContent?.trim()
    ).toBe(
      'This trust anchor is used for issuance (the issuance configuration), so changing it also needs the issuance:manage role, which you do not have. tenant:admin includes it.'
    );
  });

  it('shows no such notice when the caller manages the side that names the trust anchor', async () => {
    const { component, fixture } = render(
      { id: 'eu-federation' },
      { getById: vi.fn().mockResolvedValue(anchor) },
      [],
      ['presentation:manage', 'issuance:read'],
      ['https://ta.example']
    );
    await vi.waitFor(() => expect(component.loading || component.references.loading).toBe(false));
    fixture.detectChanges();
    // The form found the verification config, on the side the caller manages.
    expect(component.references.describe()).toBe('1 verification config');

    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        'app-restriction-notice [role="status"] span'
      )
    ).toBeNull();
  });

  it('keeps Save unavailable with the reason while the page sees that the other side names the trust anchor', async () => {
    const update = vi.fn();
    const { component, fixture, snackBar } = render(
      { id: 'eu-federation' },
      { getById: vi.fn().mockResolvedValue(anchor), update },
      ['https://ta.example'],
      ['presentation:manage', 'issuance:read']
    );
    await vi.waitFor(() => expect(component.loading || component.references.loading).toBe(false));
    fixture.detectChanges();
    const reason =
      'This trust anchor is used for issuance (the issuance configuration), so changing it also needs the issuance:manage role, which you do not have. tenant:admin includes it.';

    const save = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      'button[type="submit"]'
    )!;
    expect(save.getAttribute('aria-disabled')).toBe('true');
    expect(component.saveTooltip).toBe(reason);

    // Enter in a field submits without showing the tooltip, so the handler says it.
    await component.onSubmit();

    expect(update).not.toHaveBeenCalled();
    expect(snackBar.open.mock.calls[0][0]).toBe(reason);
  });

  it('looks again at Save, and sends once the other side no longer names the trust anchor', async () => {
    const update = vi.fn().mockResolvedValue(anchor);
    const named = ['https://ta.example'];
    const { component } = render(
      { id: 'eu-federation' },
      { getById: vi.fn().mockResolvedValue(anchor), update },
      named,
      ['presentation:manage', 'issuance:read']
    );
    await vi.waitFor(() => expect(component.loading || component.references.loading).toBe(false));
    await component.onSubmit();
    expect(update).not.toHaveBeenCalled();

    // A colleague takes the trust anchor out of the issuance configuration meanwhile.
    named.length = 0;
    await component.onSubmit();

    expect(component.otherSideNotice).toBe('');
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('does not keep the refusal of a new trust anchor, whose entity ID can still change', async () => {
    const create = vi.fn().mockRejectedValue({
      statusCode: 403,
      errorCode: 'REFERENCED_BY_OTHER_SIDE',
      code: 'REFERENCED_BY_OTHER_SIDE',
      message:
        'Federation trust anchor https://ta.example is used for presentations, so this also needs the role presentation:manage.',
    });
    const { component, fixture, snackBar } = render({}, { create }, [], ['issuance:manage']);
    component.form.patchValue({ id: 'ta', entityId: 'https://ta.example', jwks });

    await component.onSubmit();
    fixture.detectChanges();

    expect(snackBar.open.mock.calls[0][0]).toContain('is used for presentations');
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('app-restriction-notice [role="status"]')
    ).toBeNull();
  });

  it('keeps a refusal for a reference it cannot see above the form, with Save still available', async () => {
    const refused = {
      statusCode: 403,
      errorCode: 'REFERENCED_BY_OTHER_SIDE',
      code: 'REFERENCED_BY_OTHER_SIDE',
      message:
        'Federation trust anchor https://ta.example is used for presentations, so this also needs the role presentation:manage.',
    };
    const update = vi.fn().mockRejectedValue(refused);
    // Without presentation:read the page cannot see the verification config that names it.
    const { component, fixture, snackBar } = render(
      { id: 'eu-federation' },
      { getById: vi.fn().mockResolvedValue(anchor), update },
      [],
      ['issuance:manage']
    );
    await vi.waitFor(() => expect(component.loading || component.references.loading).toBe(false));
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('app-restriction-notice [role="status"]')).toBeNull();

    await component.onSubmit();
    fixture.detectChanges();

    expect(snackBar.open.mock.calls[0][0]).toBe(
      `Failed to update the trust anchor: ${refused.message}`
    );
    expect(
      element.querySelector('app-restriction-notice [role="status"] span')?.textContent?.trim()
    ).toBe(refused.message);
    // The role may have been granted meanwhile, so Save sends again.
    expect(element.querySelector('button[type="submit"]')?.getAttribute('aria-disabled')).not.toBe(
      'true'
    );

    // The reason still holds when the next save fails for another reason.
    update.mockRejectedValue({ statusCode: 500, message: 'Internal server error' });
    await component.onSubmit();
    fixture.detectChanges();
    expect(
      element.querySelector('app-restriction-notice [role="status"] span')?.textContent?.trim()
    ).toBe(refused.message);
  });
});
