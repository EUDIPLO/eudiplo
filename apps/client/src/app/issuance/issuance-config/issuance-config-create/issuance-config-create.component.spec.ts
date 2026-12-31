import { issuanceSettingsNotInForm } from '../../../config-portability/settings-not-in-form';
import { ApplicationRef, ElementRef, Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormBuilder } from '@angular/forms';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { client } from '@eudiplo/sdk-core';
import { EMPTY, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IssuanceConfigCreateComponent } from './issuance-config-create.component';
import { IssuanceConfigService } from '../issuance-config.service';
import { CredentialConfigService } from '../../credential-config/credential-config.service';
import { loseFocus } from '../../../common/settings-screen.testing';
import { expectAvailable, expectUnavailable } from '../../../common/unavailable-action.testing';
import { ConfigOwnershipService } from '../../../config-portability/config-ownership.service';
import { ApiService } from '../../../core';
import { FederationTrustAnchorService } from '../../../federation-trust-anchor/federation-trust-anchor.service';
import { KeyChainService } from '../../../key-management/key-chain.service';
import { PresentationManagementService } from '../../../presentation/presentation-config/presentation-management.service';
import { FrontendConfigService } from '../../../services/frontend-config.service';
import { JwtService } from '../../../services/jwt.service';
import { grantRoles } from '../../../common/role-lock.testing';
import { issuanceConfigSchema } from '../../../utils/schemas';
import { SecretService } from '../../../secrets/secret.service';
import {
  pemToBase64Der,
  TEST_ROOT_CERTIFICATE_PEM,
} from '../../../utils/certificate-validator.testing';

const config = {
  display: [{ name: 'Example Issuer', locale: 'en' }],
  authorizationServers: [{ type: 'built-in', id: 'issuer-built-in', enabled: true }],
  batchSize: 1,
  dPopRequired: true,
};

describe('issuer settings guided setup', () => {
  let component: IssuanceConfigCreateComponent;
  let service: { getConfig: ReturnType<typeof vi.fn>; saveConfiguration: ReturnType<typeof vi.fn> };
  let snackBar: { open: ReturnType<typeof vi.fn> };
  let setup: string | null;
  let keyChains: { getAll: ReturnType<typeof vi.fn> };
  let tenantId: string | null;
  let frontendConfig: { getConfig: ReturnType<typeof vi.fn> };
  let trustAnchors: {
    registeredEntityIds: ReturnType<typeof vi.fn>;
    registeredAnchors: ReturnType<typeof vi.fn>;
  };
  beforeEach(() => {
    tenantId = 'acme';
    keyChains = { getAll: vi.fn().mockResolvedValue([]) };
    frontendConfig = {
      getConfig: vi.fn().mockResolvedValue({ publicUrl: 'https://eudiplo.example.com' }),
    };
    setup = null;
    trustAnchors = {
      registeredEntityIds: vi.fn().mockReturnValue(undefined),
      registeredAnchors: vi.fn().mockResolvedValue([]),
    };
    snackBar = { open: vi.fn() };
    service = {
      getConfig: vi.fn().mockResolvedValue(config),
      saveConfiguration: vi.fn().mockResolvedValue({}),
    };
    // The secret picker of the chained authorization servers injects its services.
    component = TestBed.runInInjectionContext(
      () =>
        new IssuanceConfigCreateComponent(
          service as any,
          { navigate: vi.fn() } as any,
          { snapshot: { queryParamMap: { get: () => setup } } } as any,
          snackBar as any,
          {} as any,
          new FormBuilder(),
          {} as any,
          keyChains as any,
          frontendConfig as any,
          { getTenantId: () => tenantId } as any,
          { getBaseUrl: () => 'http://localhost:3000' } as any,
          { get: () => ({ destroyed: true }) } as any,
          trustAnchors as any
        )
    );
  });

  it('opens existing identity in direct editing and allows explicit guided setup', async () => {
    await component.loadConfigForEdit();
    expect(component.guidedMode).toBe(false);
    expect(component.form.valid).toBe(true); // Logo is optional.
    setup = 'true';
    await component.loadConfigForEdit();
    expect(component.guidedMode).toBe(true);
  });

  it('guides an issuer with no identity and validates before advancing', async () => {
    service.getConfig.mockResolvedValue({ ...config, display: [] });
    await component.loadConfigForEdit();
    expect(component.guidedMode).toBe(true);
    component.submitSettings();
    expect(component.activeStep).toBe(0);
    expect(component.stepError).toContain('Identity');
    expect(component.displays.at(0).get('name')!.touched).toBe(true);
    component.displays.at(0).get('name')!.setValue('Example Issuer');
    component.onInputEnter(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(component.activeStep).toBe(1);
    component.submitSettings();
    component.submitSettings();
    expect(component.activeStep).toBe(3);
    expect(service.saveConfiguration).not.toHaveBeenCalled();
    component.submitSettings();
    expect(service.saveConfiguration).toHaveBeenCalledOnce();
    expect(service.saveConfiguration.mock.calls[0][0]).toMatchObject(config);
  });

  it('saves external servers unchanged and the display settings it has no field for', async () => {
    const stored = {
      ...config,
      display: [
        {
          name: 'Example Issuer',
          locale: 'en',
          description: 'Kept as it is',
          logo: { uri: 'https://issuer.example/logo.png', alt_text: 'Logo', type: 'image/png' },
        },
      ],
      authorizationServers: [
        ...config.authorizationServers,
        {
          type: 'external',
          id: 'corporate-idp',
          issuer: 'https://auth.example.com',
          label: 'Corporate login',
          enabled: false,
          sessionBinding: { method: 'access_token_claim', claim: 'issuer_state' },
        },
      ],
    };
    service.getConfig.mockResolvedValue(stored);
    await component.loadConfigForEdit();
    component.submitSettings();

    const saved = service.saveConfiguration.mock.calls[0][0];
    expect(saved.display).toEqual(stored.display);
    expect(saved.authorizationServers[1]).toEqual(stored.authorizationServers[1]);

    await vi.waitFor(() => expect(component.loading).toBe(false));

    component.displays.at(0).get('logo.alt_text')!.setValue(' ');
    component.submitSettings();
    expect(service.saveConfiguration.mock.calls[1][0].display[0].logo).toEqual({
      uri: 'https://issuer.example/logo.png',
      type: 'image/png',
    });
    await vi.waitFor(() => expect(component.loading).toBe(false));

    // Without a logo there is nothing its other settings describe.
    component.displays.at(0).get('logo.uri')!.setValue('');
    component.submitSettings();
    expect(service.saveConfiguration.mock.calls[2][0].display).toEqual([
      { name: 'Example Issuer', locale: 'en', description: 'Kept as it is' },
    ]);
  });

  it('keeps the session binding of an external server when its type changes away and back', async () => {
    const external = {
      type: 'external',
      id: 'idp',
      issuer: 'https://auth.example.com',
      label: 'Login',
      enabled: true,
      sessionBinding: { method: 'access_token_claim', claim: 'offer_reference' },
    };
    // A setting new in the schema fails here: the form has to load and save it, too.
    const schema = issuanceConfigSchema
      .getSchema()
      .properties.authorizationServers.items.oneOf.find(
        (server: any) => server.properties.type.const === 'external'
      );
    expect(Object.keys(external).sort()).toEqual(Object.keys(schema.properties).sort());
    expect(Object.keys(external.sessionBinding)).toEqual(
      Object.keys(schema.properties.sessionBinding.properties)
    );
    // The form writes this method itself: a second one needs a choice.
    expect(schema.properties.sessionBinding.properties.method.const).toBe('access_token_claim');
    service.getConfig.mockResolvedValue({ ...config, authorizationServers: [external] });
    await component.loadConfigForEdit();
    const payload = () => component['buildConfigurationPayload']().authorizationServers![0];

    for (const type of ['chained', 'built-in'] as const) {
      component.onAuthorizationServerTypeChange(0, type);
      expect(payload()).not.toHaveProperty('sessionBinding');
      expect(payload()).not.toHaveProperty('sessionBindingClaim');
    }
    component.onAuthorizationServerTypeChange(0, 'external');
    component.authorizationServers.at(0).get('issuer')!.setValue(external.issuer);
    expect(payload()).toEqual(external);
  });

  it('starts a new external server with the usual session binding claim, which can be changed', async () => {
    await component.loadConfigForEdit();
    component.addAuthorizationServer();
    component.onAuthorizationServerTypeChange(1, 'external');
    const server = component.authorizationServers.at(1);
    const claim = server.get('sessionBindingClaim')!;
    expect(claim.value).toBe('issuer_state');
    server.patchValue({ id: 'idp', issuer: 'https://auth.example.com' });
    const saved = () => component['buildConfigurationPayload']().authorizationServers![1];

    claim.setValue(' offer_reference ');
    expect(saved()).toHaveProperty('sessionBinding', {
      method: 'access_token_claim',
      claim: 'offer_reference',
    });
    claim.setValue(' ');
    expect(saved()).not.toHaveProperty('sessionBinding');
  });

  it('shows a stored external server without a session binding as it is and still saves', async () => {
    const external = { type: 'external', id: 'idp', issuer: 'https://auth.example.com' };
    service.getConfig.mockResolvedValue({ ...config, authorizationServers: [external] });
    await component.loadConfigForEdit();
    component.onAuthorizationServerTypeChange(0, 'chained');
    component.onAuthorizationServerTypeChange(0, 'external');
    expect(component.authorizationServers.at(0).get('sessionBindingClaim')!.value).toBe('');

    component.authorizationServers.at(0).get('issuer')!.setValue(external.issuer);
    component.submitSettings();
    const [saved] = service.saveConfiguration.mock.calls[0][0].authorizationServers;
    expect(saved).toMatchObject(external);
    expect(saved).not.toHaveProperty('sessionBinding');
  });

  it('saves the session binding and logo text applied in JSON View', async () => {
    const applied = {
      ...config,
      display: [
        { name: 'A', locale: 'en', logo: { uri: 'https://a.example/a.png', alt_text: 'New' } },
      ],
      authorizationServers: [
        {
          type: 'external',
          id: 'idp',
          issuer: 'https://auth.example.com',
          label: 'Login',
          enabled: true,
          sessionBinding: { method: 'access_token_claim', claim: 'offer' },
        },
      ],
    };
    Object.assign(component, { dialog: { open: () => ({ afterClosed: () => of(applied) }) } });
    await component.loadConfigForEdit();
    component.viewAsJson();
    await vi.waitFor(() => expect(component.loadingConfig).toBe(false));
    component.submitSettings();
    expect(service.saveConfiguration.mock.calls[0][0]).toMatchObject(applied);
  });

  it('counts a disabled external server as disabled', async () => {
    service.getConfig.mockResolvedValue({
      ...config,
      authorizationServers: [
        { type: 'external', id: 'idp', issuer: 'https://auth.example.com', enabled: false },
      ],
    });
    await component.loadConfigForEdit();
    component.submitSettings();
    expect(component.stepError).toBe('Add at least one enabled authorization server.');
    expect(service.saveConfiguration).not.toHaveBeenCalled();

    component.authorizationServers.at(0).get('enabled')!.setValue(true);
    component.submitSettings();
    expect(service.saveConfiguration).toHaveBeenCalledOnce();
  });

  it('loads and saves shared wallet provider trust lists unchanged', async () => {
    const walletProviderTrustLists = [
      {
        url: 'https://trust.example/list',
        verifierKey: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' },
        verifierX509Der: pemToBase64Der(TEST_ROOT_CERTIFICATE_PEM),
      },
      {
        url: 'https://trust.example/pem',
        verifierKeyPem: '-----BEGIN PUBLIC KEY-----\nMFkw\n-----END PUBLIC KEY-----',
      },
      { trustListId: 'wallet-providers' },
    ];
    service.getConfig.mockResolvedValue({ ...config, walletProviderTrustLists });
    await component.loadConfigForEdit();
    expect(component.walletProviderTrustLists).toHaveLength(3);
    expect(component.form.valid).toBe(true);
    component.submitSettings();
    expect(service.saveConfiguration.mock.calls[0][0].walletProviderTrustLists).toEqual(
      walletProviderTrustLists
    );
  });

  it('keeps sealed refresh claims and warns before saving a change that stops them', async () => {
    service.getConfig.mockResolvedValue({
      ...config,
      authorizationServers: [
        {
          type: 'built-in',
          id: 'issuer-built-in',
          enabled: true,
          token: { refreshTokenClaims: 'token' },
        },
      ],
    });
    await component.loadConfigForEdit();
    const server = component.authorizationServers.at(0);
    expect(component.stopsSealedRefreshTokens(server)).toBe(false);

    component.submitSettings();
    expect(
      service.saveConfiguration.mock.calls[0][0].authorizationServers[0].token.refreshTokenClaims
    ).toBe('token');

    server.get('token.refreshTokenClaims')?.setValue('session');
    expect(component.stopsSealedRefreshTokens(server)).toBe(true);
    server.get('token.refreshTokenClaims')?.setValue('token');
    server.get('token.refreshTokenEnabled')?.setValue(false);
    expect(component.stopsSealedRefreshTokens(server)).toBe(true);

    component.removeAuthorizationServer(0);
    expect(component.removedSealedServerIds()).toEqual(['issuer-built-in']);
  });

  it('keeps the redirect URIs for requests without an offer, and leaves an empty list unset', async () => {
    const uris = ['https://wallet.example/cb', 'eu.wallet:/cb'];
    const vpServer = { type: 'oid4vp', enabled: true, presentationConfigId: 'pid' };
    service.getConfig.mockResolvedValue({
      ...config,
      authorizationServers: [
        { ...vpServer, id: 'open', walletInitiatedRedirectUris: uris },
        { ...vpServer, id: 'offers-only' },
      ],
    });
    await component.loadConfigForEdit();
    component.submitSettings();
    const saved = service.saveConfiguration.mock.calls[0][0].authorizationServers;
    expect(saved[0].walletInitiatedRedirectUris).toEqual(uris);
    expect(saved[1].walletInitiatedRedirectUris).toBeUndefined();
  });

  it('refuses a relative redirect URI or one with a fragment', async () => {
    service.getConfig.mockResolvedValue({
      ...config,
      authorizationServers: [{ type: 'oid4vp', id: 'vp', presentationConfigId: 'pid' }],
    });
    await component.loadConfigForEdit();
    const uris = component.authorizationServers.at(0).get('walletInitiatedRedirectUris')!;
    for (const invalid of [
      '/callback',
      'https://wallet.example/cb#x',
      'https://a.example/cb,https://b.example/cb',
    ]) {
      uris.setValue(`https://wallet.example/cb\n${invalid}`);
      expect(uris.getError('invalidRedirectUri')).toBe(invalid);
    }
    uris.setValue(Array.from({ length: 101 }, (_, i) => `https://w${i}.example/cb`).join('\n'));
    expect(uris.hasError('tooManyRedirectUris')).toBe(true);
    uris.setValue('https://wallet.example/cb');
    expect(uris.valid).toBe(true);
  });

  it('does not warn for a server stored without sealed refresh claims', async () => {
    await component.loadConfigForEdit();
    const server = component.authorizationServers.at(0);
    server.get('token.refreshTokenClaims')?.setValue('token');
    server.get('token.refreshTokenClaims')?.setValue('session');
    expect(component.stopsSealedRefreshTokens(server)).toBe(false);
    component.removeAuthorizationServer(0);
    expect(component.removedSealedServerIds()).toEqual([]);
  });

  it('preserves values across mode switches', async () => {
    await component.loadConfigForEdit();
    component.form.get('batchSize')!.setValue(5);
    const before = component.form.getRawValue();
    component.toggleGuidedMode();
    component.toggleGuidedMode();
    expect(component.form.getRawValue()).toEqual(before);
  });

  it('blocks saving on loading failure and supports retry', async () => {
    service.getConfig.mockRejectedValueOnce({ statusCode: 403, message: 'Forbidden resource' });
    await component.loadConfigForEdit();
    expect(component.loadError).toBe('Could not load issuer settings: Forbidden resource.');
    component.onSubmit();
    expect(service.saveConfiguration).not.toHaveBeenCalled();
    await component.loadConfigForEdit();
    expect(component.loadError).toBe('');
  });

  it('moves focus to the heading only after a retry loads the settings', async () => {
    const heading = document.body.appendChild(document.createElement('h1'));
    heading.tabIndex = -1;
    Object.assign(component, {
      injector: TestBed.inject(Injector),
      pageHeading: new ElementRef(heading),
    });
    /** Loads the settings while focus is lost, as after the Retry button was removed. */
    const load = async () => {
      loseFocus();
      await component.loadConfigForEdit();
      TestBed.inject(ApplicationRef).tick();
    };
    try {
      await load();
      expect(document.activeElement).not.toBe(heading);

      service.getConfig.mockRejectedValueOnce({ statusCode: 500, message: 'Unavailable' });
      await load();
      service.getConfig.mockRejectedValueOnce({ statusCode: 500, message: 'Unavailable' });
      await load();
      expect(component.loadError).not.toBe('');
      expect(document.activeElement).not.toBe(heading);

      await load();
      expect(component.loadError).toBe('');
      expect(document.activeElement).toBe(heading);
    } finally {
      heading.remove();
    }
  });

  it('opens JSON View only with loaded settings and says why it waits', async () => {
    const open = vi.fn(() => ({ afterClosed: () => EMPTY }));
    Object.assign(component, { dialog: { open } });
    await component.loadConfigForEdit();
    expect(component.jsonViewUnavailableReason).toBe('');
    component.viewAsJson();
    expect(open).toHaveBeenCalledOnce();
    expect((open.mock.calls[0] as unknown[])[1]).toMatchObject({
      data: { resource: { kind: 'IssuanceConfig' }, settingsNotInForm: issuanceSettingsNotInForm },
    });

    // The button stays clickable while it cannot be used, so the handler checks again.
    service.getConfig.mockRejectedValueOnce({ statusCode: 500, message: 'Unavailable' });
    const reload = component.loadConfigForEdit();
    expect(component.jsonViewUnavailableReason).toBe('Wait until the issuer settings have loaded');
    component.viewAsJson();
    await reload;
    expect(component.jsonViewUnavailableReason).toBe(
      'Retry loading the issuer settings before opening JSON View'
    );
    component.viewAsJson();
    expect(open).toHaveBeenCalledOnce();
  });

  it('opens no JSON View while a save runs, which would leave the dialog over the next screen', async () => {
    const open = vi.fn(() => ({ afterClosed: () => EMPTY }));
    Object.assign(component, { dialog: { open } });
    await component.loadConfigForEdit();
    service.saveConfiguration.mockReturnValue(new Promise(() => undefined));

    component.onSubmit();

    expect(service.saveConfiguration).toHaveBeenCalledOnce();
    expect(component.jsonViewUnavailableReason).toBe(
      'Wait until the issuer settings have been saved'
    );
    component.viewAsJson();
    expect(open).not.toHaveBeenCalled();
  });

  it("shows the backend's reason when saving is rejected", async () => {
    service.saveConfiguration.mockRejectedValue({
      statusCode: 409,
      error: 'Conflict',
      message:
        "Tenant 'tenant' is file-managed by provisioning. Detach it before changing it through the API or UI.",
    });
    await component.loadConfigForEdit();

    component.onSubmit();

    await vi.waitFor(() =>
      expect(snackBar.open.mock.lastCall?.[0]).toBe(
        "Failed to save configuration: Tenant 'tenant' is file-managed by provisioning. Detach it before changing it through the API or UI."
      )
    );
  });

  it('names every rejected field, since the form shows none of them at a field', async () => {
    service.saveConfiguration.mockRejectedValue({
      statusCode: 400,
      message: 'Validation failed',
      errors: ['a', 'b', 'c', 'd'].map((path) => ({
        path: ['display', 0, path],
        message: 'Invalid',
      })),
    });
    await component.loadConfigForEdit();

    component.onSubmit();

    await vi.waitFor(() =>
      expect(snackBar.open.mock.lastCall?.[0]).toBe(
        'Failed to save configuration: Validation failed (display.0.a: Invalid; ' +
          'display.0.b: Invalid; display.0.c: Invalid; display.0.d: Invalid)'
      )
    );
  });

  it('opens trust settings for missing prerequisites', async () => {
    await component.loadConfigForEdit();
    component.registrationCertificate.patchValue({ enabled: true, jwt: '' });
    component.onSubmit();
    expect(component.activeStep).toBe(2);
    expect(component.stepError).toContain('JWT');
    expect(component.expandedSections.has('registration')).toBe(true);
    component.registrationCertificate.patchValue({ enabled: false });
    component.federation.patchValue({ enabled: true });
    component.onSubmit();
    expect(component.stepError).toContain('trust anchor');
    expect(service.saveConfiguration).not.toHaveBeenCalled();
  });

  it('keeps a stored regional locale and starts a new language with an unused one', async () => {
    service.getConfig.mockResolvedValue({
      ...config,
      display: [{ name: 'Example Issuer', locale: 'en-US' }],
    });
    await component.loadConfigForEdit();
    component.addDisplay();
    expect(component.displays.at(1).value.locale).toBe('de');
    component.removeDisplay(1);

    component.onSubmit();

    const [payload] = service.saveConfiguration.mock.calls[0];
    expect(payload.display).toEqual([{ name: 'Example Issuer', locale: 'en-US' }]);
  });

  it('omits a display logo without a URI', async () => {
    await component.loadConfigForEdit();
    component.onSubmit();
    const [payload] = service.saveConfiguration.mock.calls[0];
    expect(payload.display).toEqual([{ name: 'Example Issuer', locale: 'en' }]);
  });

  it('keeps the federation entity settings the form does not edit', async () => {
    service.getConfig.mockResolvedValue({
      ...config,
      federation: {
        mode: 'hybrid',
        entityId: 'https://issuer.example/issuers/root',
        trustAnchors: [
          {
            entityId: 'https://trust.example',
            entityConfigurationUri: 'https://trust.example/config',
          },
        ],
        entityTypes: ['openid_credential_issuer', 'openid_credential_verifier'],
        authorityHints: ['https://intermediate.example'],
        includeTrustChain: true,
      },
    });
    await component.loadConfigForEdit();
    component.onSubmit();
    expect(service.saveConfiguration.mock.calls[0][0].federation).toMatchObject({
      entityId: 'https://issuer.example/issuers/root',
      entityTypes: ['openid_credential_issuer', 'openid_credential_verifier'],
      authorityHints: ['https://intermediate.example'],
      includeTrustChain: true,
    });
  });

  describe('federation entity ID', () => {
    const withAnchor = (entityId?: string) =>
      service.getConfig.mockResolvedValue({
        ...config,
        federation: {
          mode: 'hybrid',
          ...(entityId === undefined ? {} : { entityId }),
          trustAnchors: [
            {
              entityId: 'https://trust.example',
              entityConfigurationUri: 'https://trust.example/config',
            },
          ],
        },
      });

    it('sends a blank entity ID as not set', async () => {
      withAnchor();
      await component.loadConfigForEdit();
      component.federation.patchValue({ entityId: '' });
      component.onSubmit();
      const [payload] = service.saveConfiguration.mock.calls[0];
      expect(payload.federation).toBeTruthy();
      expect(payload.federation.entityId).toBeUndefined();
    });

    it('saves with federation off although a hidden entity ID is invalid', async () => {
      await component.loadConfigForEdit();
      component.federation.patchValue({ enabled: true, entityId: 'https://issuer.example/?a' });
      component.federation.patchValue({ enabled: false });
      component.onSubmit();
      expect(service.saveConfiguration).toHaveBeenCalled();
      expect(service.saveConfiguration.mock.calls[0][0].federation).toBeNull();
    });

    it('stops at the trust step for an entity ID with a query', async () => {
      withAnchor();
      await component.loadConfigForEdit();
      component.federation.patchValue({ entityId: 'https://issuer.example/?tenant=a' });
      component.onSubmit();
      expect(component.federation.get('entityId')?.hasError('pattern')).toBe(true);
      expect(component.activeStep).toBe(2);
      expect(service.saveConfiguration).not.toHaveBeenCalled();
    });
  });

  it('explicitly clears disabled trust settings and resets the PIN limit', async () => {
    service.getConfig.mockResolvedValue({
      ...config,
      txCodeMaxAttempts: 9,
      federation: {
        role: 'leaf',
        mode: 'hybrid',
        trustAnchors: [
          {
            entityId: 'https://trust.example',
            entityConfigurationUri: 'https://trust.example/config',
          },
        ],
      },
      registrationCertificate: { enabled: true, jwt: 'existing.jwt.value' },
    });
    await component.loadConfigForEdit();
    expect(component.federationEnabled).toBe(true);
    component.federation.patchValue({ enabled: false });
    component.registrationCertificate.patchValue({ enabled: false, jwt: '' });
    component.form.get('txCodeMaxAttempts')!.setValue(null);
    component.onSubmit();
    expect(service.saveConfiguration.mock.calls[0][0]).toMatchObject({
      federation: null,
      registrationCertificate: null,
      txCodeMaxAttempts: null,
    });
  });

  it('keeps signedMetadata, which the form has no control for, when saving', async () => {
    service.getConfig.mockResolvedValue({
      ...config,
      signedMetadata: { keyChainId: 'issuer-access', lifetimeSeconds: 600 },
    });
    await component.loadConfigForEdit();
    expect(component.signedMetadata).toEqual({ keyChainId: 'issuer-access', lifetimeSeconds: 600 });
    component.onSubmit();
    expect(service.saveConfiguration.mock.calls[0][0].signedMetadata).toEqual({
      keyChainId: 'issuer-access',
      lifetimeSeconds: 600,
    });
  });

  it('sends null for signedMetadata when the configuration has none', async () => {
    service.getConfig.mockResolvedValue({ ...config });
    await component.loadConfigForEdit();
    component.onSubmit();
    expect(service.saveConfiguration.mock.calls[0][0].signedMetadata).toBeNull();
  });

  it('saves the registration certificate JWT with the values kept for the next request', async () => {
    service.getConfig.mockResolvedValue({
      ...config,
      registrationCertificate: {
        enabled: true,
        jwt: 'existing.jwt.value',
        privacyPolicy: 'https://issuer.example/privacy',
        supportUri: 'https://issuer.example/support',
      },
    });
    await component.loadConfigForEdit();
    component.onSubmit();
    expect(service.saveConfiguration.mock.calls[0][0].registrationCertificate).toEqual({
      enabled: true,
      jwt: 'existing.jwt.value',
      privacyPolicy: 'https://issuer.example/privacy',
      supportUri: 'https://issuer.example/support',
    });
  });

  it('does not let hidden registration certificate fields block saving', async () => {
    service.getConfig.mockResolvedValue({
      ...config,
      registrationCertificate: {
        enabled: false,
        jwt: 'existing.jwt.value',
        supportUri: 'mailto:support@issuer.example',
      },
    });
    await component.loadConfigForEdit();
    expect(component.registrationCertificate.get('supportUri')!.disabled).toBe(true);
    component.onSubmit();
    expect(service.saveConfiguration.mock.calls[0][0].registrationCertificate).toEqual({
      enabled: false,
      jwt: 'existing.jwt.value',
      privacyPolicy: undefined,
      supportUri: 'mailto:support@issuer.example',
    });

    component.registrationCertificate.patchValue({ enabled: true });
    expect(component.registrationCertificate.get('supportUri')!.hasError('url')).toBe(true);
  });

  it('keeps the JWT of a turned-off registration certificate', async () => {
    service.getConfig.mockResolvedValue({
      ...config,
      registrationCertificate: { enabled: true, jwt: 'existing.jwt.value' },
    });
    await component.loadConfigForEdit();
    component.registrationCertificate.patchValue({ enabled: false });
    component.onSubmit();
    expect(service.saveConfiguration.mock.calls[0][0].registrationCertificate).toEqual({
      enabled: false,
      jwt: 'existing.jwt.value',
      privacyPolicy: undefined,
      supportUri: undefined,
    });
  });

  it('rejects duplicate and reserved authorization IDs before save', async () => {
    await component.loadConfigForEdit();
    component.authorizationServers.at(0).get('id')!.setValue('built-in');
    component.onSubmit();
    expect(component.stepError).toContain('reserved');
    expect(component.activeStep).toBe(1);
    component.authorizationServers.at(0).get('id')!.setValue('same');
    component.addAuthorizationServer();
    component.authorizationServers
      .at(1)
      .patchValue({ id: 'same', label: 'Second', enabled: false });
    component.onSubmit();
    expect(component.stepError).toContain('unique');
    expect(service.saveConfiguration).not.toHaveBeenCalled();
  });

  it('counts a moved authorization server as unsaved changes', async () => {
    await component.loadConfigForEdit();
    component.addAuthorizationServer();
    const first = component.authorizationServers.at(0);

    component.form.markAsPristine();
    // The first server cannot move up, so nothing changes.
    component.moveAuthorizationServer(0, 'up');
    expect(component.hasUnsavedChanges()).toBe(false);

    component.moveAuthorizationServer(0, 'down');
    expect(component.authorizationServers.at(1)).toBe(first);
    expect(component.hasUnsavedChanges()).toBe(true);
  });

  it('defaults the built-in token lifetime to 300 s and keeps explicit values', async () => {
    await component.loadConfigForEdit();
    expect(component.authorizationServers.at(0).get('token.lifetimeSeconds')!.value).toBe(300);
    component.onSubmit();
    expect(service.saveConfiguration.mock.calls[0][0].authorizationServers[0].token).toMatchObject({
      lifetimeSeconds: 300,
    });

    service.getConfig.mockResolvedValue({
      ...config,
      authorizationServers: [
        { ...config.authorizationServers[0], token: { lifetimeSeconds: 900 } },
      ],
    });
    await component.loadConfigForEdit();
    const payload = (component as any).buildConfigurationPayload();
    expect(payload.authorizationServers[0].token).toMatchObject({ lifetimeSeconds: 900 });
  });

  it('switches token lifetime defaults with the server type unless the user edited it', async () => {
    await component.loadConfigForEdit();
    component.removeAuthorizationServer(0);
    component.addAuthorizationServer();
    const lifetime = () => component.authorizationServers.at(0).get('token.lifetimeSeconds')!;
    expect(lifetime().value).toBe(3600);

    component.authorizationServers.at(0).get('type')!.setValue('built-in');
    component.onAuthorizationServerTypeChange(0, 'built-in');
    expect(lifetime().value).toBe(300);
    // The new group of the open panel stays open.
    expect(component.expandedServers.has(component.authorizationServers.at(0))).toBe(true);

    component.authorizationServers.at(0).get('type')!.setValue('chained');
    component.onAuthorizationServerTypeChange(0, 'chained');
    expect(lifetime().value).toBe(3600);

    lifetime().setValue(1200);
    lifetime().markAsDirty();
    component.authorizationServers.at(0).get('type')!.setValue('built-in');
    component.onAuthorizationServerTypeChange(0, 'built-in');
    expect(lifetime().value).toBe(1200);
  });

  describe('federation entity setup', () => {
    it('offers the URL the entity configuration is served under and applies it', async () => {
      await component.loadFederationSetup();
      expect(component.expectedEntityId).toBe('https://eudiplo.example.com/issuers/acme');
      expect(component.expectedEntityIdUsesInstanceUrl).toBe(false);
      component.useExpectedEntityId();
      expect(component.federation.get('entityId')!.value).toBe(
        'https://eudiplo.example.com/issuers/acme'
      );
      expect(component.federation.get('entityId')!.dirty).toBe(true);
      expect(component.entityIdDiffers).toBe(false);
    });

    it('falls back to the instance URL when the backend reports no public URL', async () => {
      frontendConfig.getConfig.mockResolvedValue({ configImportMode: 'none' });
      await component.loadFederationSetup();
      expect(component.expectedEntityId).toBe('http://localhost:3000/issuers/acme');
      expect(component.expectedEntityIdUsesInstanceUrl).toBe(true);
    });

    it('warns only about a set entity ID that differs from that URL', async () => {
      await component.loadFederationSetup();
      expect(component.entityIdDiffers).toBe(false);
      component.federation.get('entityId')!.setValue('https://proxy.example.com/acme');
      expect(component.entityIdDiffers).toBe(true);
      component.federation.get('entityId')!.setValue(' https://eudiplo.example.com/issuers/acme ');
      expect(component.entityIdDiffers).toBe(false);
    });

    it('says the federation key is missing only when an entity ID is set and none exists', async () => {
      keyChains.getAll.mockResolvedValue([{ id: 'attestation', usageType: 'attestation' }]);
      await component.loadFederationSetup();
      expect(component.federationKeyMissing).toBe(false);
      component.federation.get('entityId')!.setValue('https://eudiplo.example.com/issuers/acme');
      expect(component.federationKeyMissing).toBe(true);

      keyChains.getAll.mockResolvedValue([{ id: 'fed', usageType: 'federation' }]);
      await component.loadFederationSetup();
      expect(component.federationKeyMissing).toBe(false);
    });

    it('flags a token signing key that is no authorization server key chain of the tenant', async () => {
      keyChains.getAll.mockResolvedValue([
        { id: 'attestation', usageType: 'attestation' },
        { id: 'token', usageType: 'authorizationServer', description: 'Tokens' },
      ]);
      // Unknown until the key chains are loaded.
      expect(component.signingKeyIdInvalid('attestation')).toBe(false);

      await component.loadFederationSetup();

      expect(component.authorizationServerKeyChains).toEqual([
        { id: 'token', description: 'Tokens' },
      ]);
      expect(component.signingKeyIdInvalid('attestation')).toBe(true);
      expect(component.signingKeyIdInvalid('gone')).toBe(true);
      expect(component.signingKeyIdInvalid('token')).toBe(false);
      expect(component.signingKeyIdInvalid('')).toBe(false);
    });

    it('keeps a stored token signing key visible while the key chains are unknown', async () => {
      expect(component.signingKeyIdUnlisted('stored')).toBe(true);
      expect(component.signingKeyIdInvalid('stored')).toBe(false);

      keyChains.getAll.mockRejectedValue(new Error('offline'));
      await component.loadFederationSetup();
      expect(component.authorizationServerKeyChainsLoadFailed).toBe(true);
      expect(component.signingKeyIdUnlisted('stored')).toBe(true);

      keyChains.getAll.mockResolvedValue([{ id: 'stored', usageType: 'authorizationServer' }]);
      await component.loadFederationSetup();
      expect(component.authorizationServerKeyChainsLoadFailed).toBe(false);
      expect(component.signingKeyIdUnlisted('stored')).toBe(false);
    });

    it('labels authorization server keys by description and ID', () => {
      expect(
        component.authorizationServerKeyChainLabel({
          id: 'k1',
          description: 'Authorization Server Key',
        })
      ).toBe('Authorization Server Key (k1)');
      expect(component.authorizationServerKeyChainLabel({ id: 'k2' })).toBe('k2');
    });

    it('checks the key federation.entityKeyChainId pins', async () => {
      service.getConfig.mockResolvedValue({
        ...config,
        federation: {
          entityId: 'https://eudiplo.example.com/issuers/acme',
          trustAnchors: [{ entityId: 'https://ta.example.org' }],
          entityKeyChainId: 'pinned',
        },
      });
      await component.loadConfigForEdit();
      keyChains.getAll.mockResolvedValue([{ id: 'other', usageType: 'federation' }]);
      await component.loadFederationSetup();
      expect(component.federationKeyMissing).toBe(true);

      keyChains.getAll.mockResolvedValue([{ id: 'pinned', usageType: 'federation' }]);
      await component.loadFederationSetup();
      expect(component.federationKeyMissing).toBe(false);
    });

    it('suggests no entity ID when the frontend configuration could not be loaded', async () => {
      frontendConfig.getConfig.mockResolvedValue(null);
      await component.loadFederationSetup();
      expect(component.expectedEntityId).toBeNull();
      expect(component.expectedEntityIdUsesInstanceUrl).toBe(false);
    });

    it('reports a failed check and keeps the last known keys', async () => {
      await component.loadFederationSetup();
      component.federation.get('entityId')!.setValue('https://eudiplo.example.com/issuers/acme');
      expect(component.federationKeyMissing).toBe(true);

      keyChains.getAll.mockRejectedValue({ statusCode: 503, message: 'Service unavailable' });
      await component.checkFederationKeyAgain();
      expect(component.federationKeyMissing).toBe(true);
      expect(snackBar.open).toHaveBeenCalledWith(
        expect.stringContaining('Service unavailable'),
        expect.anything(),
        expect.anything()
      );
    });

    it('says when a check still finds no key and confirms a found one', async () => {
      component.federation.get('entityId')!.setValue('https://eudiplo.example.com/issuers/acme');
      await component.checkFederationKeyAgain();
      expect(component.federationKeyCheckMessage).toBe('Still no matching federation key.');

      keyChains.getAll.mockResolvedValue([{ id: 'fed', usageType: 'federation' }]);
      await component.checkFederationKeyAgain();
      expect(component.federationKeyCheckMessage).toBe('');
      expect(component.federationKeyMissing).toBe(false);
      expect(snackBar.open).toHaveBeenCalledWith('Federation key found', 'Close', {
        duration: 3000,
      });
    });

    it('marks the check as running until the key chains answer, also on failure', async () => {
      let reject!: (error: unknown) => void;
      keyChains.getAll.mockReturnValue(new Promise((_, r) => (reject = r)));
      const done = component.loadFederationSetup();
      expect(component.checkingFederationKey).toBe(true);
      reject({ statusCode: 500 });
      await done;
      expect(component.checkingFederationKey).toBe(false);
    });

    it('offers no entity ID without a tenant in the token', async () => {
      tenantId = null;
      await component.loadFederationSetup();
      expect(component.expectedEntityId).toBeNull();
      component.federation.get('entityId')!.setValue('https://eudiplo.example.com/issuers/acme');
      expect(component.entityIdDiffers).toBe(false);
    });

    it('does not claim the key is missing when the key chains could not be read', async () => {
      keyChains.getAll.mockRejectedValue({ statusCode: 403 });
      await component.loadFederationSetup();
      component.federation.get('entityId')!.setValue('https://eudiplo.example.com/issuers/acme');
      expect(component.hasFederationKey).toBeNull();
      expect(component.federationKeyMissing).toBe(false);
    });
  });

  describe('federation trust anchors', () => {
    const stored = {
      ...config,
      federation: {
        mode: 'hybrid',
        cacheTtlSeconds: 300,
        trustAnchors: [
          {
            entityId: 'https://stored.example',
            entityConfigurationUri: 'https://stored.example/.well-known/openid-federation',
          },
        ],
      },
    };

    function addAnchor(entityId: string) {
      component.addTrustAnchor();
      const anchor = component.trustAnchors.at(component.trustAnchors.length - 1);
      anchor.patchValue({
        entityId,
        entityConfigurationUri: `${entityId}/.well-known/openid-federation`,
      });
    }

    it('refuses a trust anchor this edit adds that is not registered', async () => {
      service.getConfig.mockResolvedValue(stored);
      trustAnchors.registeredEntityIds.mockReturnValue(new Set(['https://ta.example']));
      await component.loadConfigForEdit();
      addAnchor('https://unknown.example');

      expect((component as any).validateStep(2)).toBe(false);
      expect(component.stepError).toBe(
        'Register https://unknown.example as a federation trust anchor first, or choose a registered one.'
      );
    });

    it('does not save settings that add an unregistered trust anchor', async () => {
      service.getConfig.mockResolvedValue(stored);
      trustAnchors.registeredEntityIds.mockReturnValue(new Set(['https://ta.example']));
      await component.loadConfigForEdit();
      expect(trustAnchors.registeredAnchors).toHaveBeenCalled();
      addAnchor('https://unknown.example');

      component.submitSettings();

      expect(service.saveConfiguration).not.toHaveBeenCalled();
      expect(component.stepError).toContain('Register https://unknown.example');
    });

    it('keeps an unregistered trust anchor of the stored configuration and accepts registered ones', async () => {
      service.getConfig.mockResolvedValue(stored);
      trustAnchors.registeredEntityIds.mockReturnValue(new Set(['https://ta.example']));
      await component.loadConfigForEdit();
      addAnchor('https://ta.example');

      expect(component.newUnregisteredTrustAnchors).toEqual([]);
      expect((component as any).validateStep(2)).toBe(true);
    });

    it('leaves the check to the backend while the registered trust anchors are not loaded', async () => {
      await component.loadConfigForEdit();
      component.federation.get('enabled')!.setValue(true);
      addAnchor('https://unknown.example');

      expect((component as any).validateStep(2)).toBe(true);
    });

    it('derives the entity configuration URI of a picked trust anchor, keeping one entered by hand', () => {
      component.addTrustAnchor();
      const uri = component.trustAnchors.at(0).get('entityConfigurationUri')!;
      const anchor = { id: 'ta', tenantId: 't', entityId: 'https://ta.example/', jwks: {} };
      const other = { ...anchor, entityId: 'https://other.example' };

      component.onTrustAnchorSelected(0, { anchor, previous: '' });
      expect(uri.value).toBe('https://ta.example/.well-known/openid-federation');

      component.onTrustAnchorSelected(0, { anchor: other, previous: 'https://ta.example/' });
      expect(uri.value).toBe('https://other.example/.well-known/openid-federation');

      uri.setValue('https://mirror.example/.well-known/openid-federation');
      component.onTrustAnchorSelected(0, { anchor, previous: 'https://other.example' });
      expect(uri.value).toBe('https://mirror.example/.well-known/openid-federation');
    });
  });
});

describe('issuer settings Save', () => {
  afterEach(() => vi.restoreAllMocks());

  /** Renders the issuer settings once they can be saved; the save never answers. */
  async function render(credentialConfigs: unknown[] | Error = []) {
    const save = vi.fn(() => new Promise(() => undefined));
    vi.spyOn(client, 'get').mockResolvedValue({ data: [] } as any);
    await TestBed.configureTestingModule({
      imports: [IssuanceConfigCreateComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => null } } } },
        {
          provide: IssuanceConfigService,
          useValue: { getConfig: vi.fn().mockResolvedValue(config), saveConfiguration: save },
        },
        { provide: MatSnackBar, useValue: { open: vi.fn() } },
        { provide: MatDialog, useValue: { open: vi.fn() } },
        {
          provide: CredentialConfigService,
          useValue: {
            loadConfigurations:
              credentialConfigs instanceof Error
                ? vi.fn().mockRejectedValue(credentialConfigs)
                : vi.fn().mockResolvedValue(credentialConfigs),
          },
        },
        {
          provide: PresentationManagementService,
          useValue: { loadConfigurations: vi.fn().mockResolvedValue([]) },
        },
        { provide: KeyChainService, useValue: { getAll: vi.fn().mockResolvedValue([]) } },
        {
          provide: FrontendConfigService,
          useValue: { getConfig: vi.fn().mockResolvedValue(null) },
        },
        {
          provide: JwtService,
          useValue: {
            getTenantId: () => 'acme',
            canUseConfigPortability: () => false,
            hasRole: () => false,
          },
        },
        { provide: ApiService, useValue: { getBaseUrl: () => 'http://localhost:3000' } },
        {
          provide: FederationTrustAnchorService,
          useValue: {
            registeredEntityIds: vi.fn().mockReturnValue(undefined),
            registeredAnchors: vi.fn().mockResolvedValue([]),
          },
        },
        {
          provide: ConfigOwnershipService,
          useValue: { get: vi.fn().mockResolvedValue(undefined) },
        },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(IssuanceConfigCreateComponent);
    const component = fixture.componentInstance;
    fixture.detectChanges();
    await vi.waitFor(() => expect(component.loadingConfig).toBe(false));
    fixture.detectChanges();
    const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      'button[type="submit"]'
    )!;
    // Clicks are held back until the ownership lookup of the managed resource has answered.
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(button.getAttribute('aria-busy')).toBeNull();
    });
    return { fixture, component, save, button };
  }

  it('returns to Issuer Settings from the back link and from Cancel, and says whether there are changes', async () => {
    const { fixture, component } = await render();
    const page = fixture.nativeElement as HTMLElement;
    const backLink = page.querySelector<HTMLAnchorElement>('a.back-link')!;
    const cancel = [...page.querySelectorAll<HTMLAnchorElement>('.action-bar a')].find(
      (link) => link.textContent?.trim() === 'Cancel'
    )!;

    expect(page.querySelector('h1')?.textContent?.trim()).toBe('Issuer Settings');
    expect(backLink.getAttribute('aria-label')).toBe('Back to Issuer Settings');
    expect(backLink.getAttribute('href')).toBe('/');
    expect(cancel.getAttribute('href')).toBe(backLink.getAttribute('href'));
    // An added, empty row does not mark the form dirty, so the bar never claims there are no changes.
    expect(page.querySelector('.change-state')?.textContent?.trim()).toBe('');

    component.form.markAsDirty();
    fixture.detectChanges();
    expect(page.querySelector('.change-state')?.textContent?.trim()).toBe('Unsaved changes');
  });

  it('waits while the settings are saved: a second click sends nothing', async () => {
    const { fixture, save, button } = await render();
    expectAvailable(fixture, button);

    button.click();
    fixture.detectChanges();
    button.click();
    fixture.detectChanges();

    expect(save).toHaveBeenCalledOnce();
    expectUnavailable(fixture, button, 'Saving the issuer settings…');
  });

  it('steps back while idle and keeps Back focusable while the settings are saved', async () => {
    const { fixture, component, save, button } = await render();
    component.toggleGuidedMode();
    component.activeStep = 3;
    component.furthestStep = 3;
    fixture.detectChanges();
    const back = [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button'),
    ].find((candidate) => candidate.textContent?.trim() === 'Back')!;
    expectAvailable(fixture, back);
    back.click();
    expect(component.activeStep).toBe(2);
    component.activeStep = 3;
    fixture.detectChanges();

    button.click();
    fixture.detectChanges();
    back.click();
    fixture.detectChanges();

    expect(save).toHaveBeenCalledOnce();
    expect(component.activeStep).toBe(3);
    expectUnavailable(fixture, back, 'Saving the issuer settings…');
  });

  describe('an authorization server that credential configurations name', () => {
    const removeButton = (page: HTMLElement) =>
      page.querySelector<HTMLButtonElement>('button[aria-label="Remove authorization server 1"]')!;
    /** Opens the Wallet access tab, whose content is rendered only then, and returns the page. */
    async function walletAccess(
      rendered: Awaited<ReturnType<typeof render>>
    ): Promise<HTMLElement> {
      const { fixture, component } = rendered;
      component.activeStep = 1;
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(removeButton(fixture.nativeElement)).not.toBeNull();
      });
      return fixture.nativeElement;
    }
    const reason =
      'Cannot be removed: credential configurations pid, diploma name this authorization server. Change Authorization Servers there first, or disable this server instead.';

    it('says so, and is neither removed nor renamed', async () => {
      const rendered = await render([
        { id: 'pid', authorizationServers: ['issuer-built-in'] },
        { id: 'diploma', authorizationServers: ['issuer-built-in', 'keycloak'] },
        { id: 'open' },
      ]);
      const { fixture, component } = rendered;
      const page = await walletAccess(rendered);
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(page.querySelector('.named-by-credentials')).not.toBeNull();
      });
      const server = component.authorizationServers.at(0);

      expect(
        page.querySelector('.named-by-credentials')?.textContent?.replace(/\s+/g, ' ').trim()
      ).toBe(
        'info Credential configurations pid, diploma name this server under Authorization Servers. It cannot be removed or renamed while they do. While this server is disabled, wallets get those credentials only through another server they name.'
      );
      expectUnavailable(fixture, removeButton(page), reason);
      removeButton(page).click();
      expect(component.authorizationServers).toHaveLength(1);
      // The handler checks again, for a click the button lets through.
      const open = vi
        .spyOn((component as unknown as { snackBar: MatSnackBar }).snackBar, 'open')
        .mockReturnValue(undefined as never);
      component.removeAuthorizationServer(0);
      expect(component.authorizationServers).toHaveLength(1);
      expect(open).toHaveBeenCalledWith(reason, expect.anything(), expect.anything());

      server.get('id')!.setValue('renamed');
      expect(server.get('id')!.hasError('namedByCredentials')).toBe(true);
      server.get('id')!.markAsTouched();
      fixture.detectChanges();
      expect(
        [...page.querySelectorAll('mat-error')].map((error) => error.textContent?.trim())
      ).toContain(
        'Keep the ID issuer-built-in: credential configurations pid, diploma name it. Change Authorization Servers there first.'
      );
      expect(component.form.valid).toBe(false);
      server.get('id')!.setValue(' issuer-built-in ');
      expect(server.get('id')!.valid).toBe(true);
      // Disabling stays possible.
      server.get('enabled')!.setValue(false);
      expect(server.valid).toBe(true);

      // The check follows the row to the group of another type.
      component.onAuthorizationServerTypeChange(0, 'oid4vp');
      const changed = component.authorizationServers.at(0);
      expect(component.credentialsNaming(changed)).toEqual(['pid', 'diploma']);
      changed.get('id')!.setValue('renamed');
      expect(changed.get('id')!.hasError('namedByCredentials')).toBe(true);
    });

    it('counts the IDs the backend has as stored, not those JSON View applied', async () => {
      const rendered = await render([{ id: 'pid', authorizationServers: ['renamed'] }]);
      const { component } = rendered;
      await rendered.fixture.whenStable();

      await (
        component as unknown as { applyConfiguration(config: object): Promise<void> }
      ).applyConfiguration({
        ...config,
        authorizationServers: [{ type: 'built-in', id: 'renamed', enabled: true }],
      });

      // The row was never saved under this ID, so nothing keeps it.
      expect(component.credentialsNaming(component.authorizationServers.at(0))).toEqual([]);
      expect(component.serverRemovalBlockedReason(component.authorizationServers.at(0))).toBe('');
    });

    it('leaves other servers and added ones alone', async () => {
      const rendered = await render([{ id: 'pid', authorizationServers: ['other'] }]);
      const { fixture, component } = rendered;
      const page = await walletAccess(rendered);
      await fixture.whenStable();
      fixture.detectChanges();

      expect(page.querySelector('.named-by-credentials')).toBeNull();
      expectAvailable(fixture, removeButton(page), 'Remove authorization server 1');
      component.authorizationServers.at(0).get('id')!.setValue('other');
      expect(component.authorizationServers.at(0).valid).toBe(true);
      removeButton(page).click();
      expect(component.authorizationServers).toHaveLength(0);
    });

    it('words the notice, the reason and the ID error for one configuration', async () => {
      const rendered = await render([{ id: 'pid', authorizationServers: ['issuer-built-in'] }]);
      const { fixture, component } = rendered;
      const page = await walletAccess(rendered);
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(page.querySelector('.named-by-credentials')).not.toBeNull();
      });
      const server = component.authorizationServers.at(0);

      expect(
        page.querySelector('.named-by-credentials')?.textContent?.replace(/\s+/g, ' ').trim()
      ).toBe(
        'info Credential configuration pid names this server under Authorization Servers. It cannot be removed or renamed while it does. While this server is disabled, wallets get that credential only through another server it names.'
      );
      expect(component.serverRemovalBlockedReason(server)).toBe(
        'Cannot be removed: credential configuration pid names this authorization server. Change Authorization Servers there first, or disable this server instead.'
      );
      expect(component.serverIdError(server)).toBe(
        'Keep the ID issuer-built-in: credential configuration pid names it. Change Authorization Servers there first.'
      );
    });

    it('says that nothing is checked when the credential configurations cannot be loaded', async () => {
      const rendered = await render(new Error('offline'));
      const { fixture } = rendered;
      const page = await walletAccess(rendered);
      await fixture.whenStable();
      fixture.detectChanges();

      expect(page.querySelector('.named-by-credentials')).toBeNull();
      expectAvailable(fixture, removeButton(page), 'Remove authorization server 1');
      expect(
        page.querySelector('.bindings-not-checked span')?.textContent?.replace(/\s+/g, ' ').trim()
      ).toBe(
        'Could not load the credential configurations, so this form does not show which servers they name. Saving is refused when it removes or renames a server a credential configuration names.'
      );

      // Retry loads them, and the notice replaces the warning.
      TestBed.inject(CredentialConfigService).loadConfigurations = vi
        .fn()
        .mockResolvedValue([{ id: 'pid', authorizationServers: ['issuer-built-in'] }]);
      page.querySelector<HTMLButtonElement>('.bindings-not-checked button')!.click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(page.querySelector('.named-by-credentials')).not.toBeNull();
      });
      expect(page.querySelector('.bindings-not-checked')).toBeNull();
    });
  });
});

describe('issuer settings upstream client secret', () => {
  const field = 'IssuanceConfig:authorizationServers.*.upstream.clientSecret';
  const idp = {
    id: 'idp-secret',
    description: 'IdP client secret',
    source: { type: 'stored' },
    uses: [field],
    destinations: ['https://idp.example'],
    allowAnyDestination: false,
  };
  const webhookOnly = { ...idp, id: 'hook-key', uses: ['WebhookEndpoint:auth.config.value'] };
  const chained = (clientSecret?: unknown) => ({
    ...config,
    authorizationServers: [
      {
        type: 'chained',
        id: 'idp',
        label: 'IdP',
        enabled: true,
        upstream: { issuer: 'https://idp.example/realms/a', clientId: 'eudiplo', clientSecret },
      },
    ],
  });

  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  async function setup(
    stored: unknown,
    options: { roles?: string[]; getAll?: () => Promise<unknown>; keepLoading?: boolean } = {}
  ) {
    grantRoles(options.roles ?? ['issuance:manage', 'secrets:manage']);
    const getAll = vi.fn(options.getAll ?? (async () => [idp, webhookOnly]));
    TestBed.configureTestingModule({
      providers: [{ provide: SecretService, useValue: { getAll } }],
    });
    const service = {
      getConfig: vi.fn().mockResolvedValue(stored),
      saveConfiguration: vi.fn().mockResolvedValue({}),
    };
    const snackBar = { open: vi.fn() };
    const component = TestBed.runInInjectionContext(
      () =>
        new IssuanceConfigCreateComponent(
          service as any,
          { navigate: vi.fn() } as any,
          { snapshot: { queryParamMap: { get: () => null } } } as any,
          snackBar as any,
          {} as any,
          new FormBuilder(),
          {} as any,
          { getAll: vi.fn().mockResolvedValue([]) } as any,
          { getConfig: vi.fn().mockResolvedValue(null) } as any,
          { getTenantId: () => 'acme', hasRole: () => true } as any,
          { getBaseUrl: () => 'http://localhost:3000' } as any,
          { get: () => ({ destroyed: true }) } as any,
          {
            registeredEntityIds: vi.fn().mockReturnValue(undefined),
            registeredAnchors: vi.fn().mockResolvedValue([]),
          } as any
        )
    );
    component.secretPicker.init();
    await component.loadConfigForEdit();
    if (!options.keepLoading) {
      await vi.waitFor(() => expect(component.secretPicker.loading).toBe(false));
    }
    const group = component.chainedGroup(component.authorizationServers.at(0));
    return { component, service, group, getAll, snackBar };
  }

  const saved = (service: { saveConfiguration: ReturnType<typeof vi.fn> }) =>
    service.saveConfiguration.mock.calls.at(-1)?.[0].authorizationServers[0].upstream.clientSecret;

  it('offers the secrets the field may use and saves the chosen one by its ID', async () => {
    const { component, service, group } = await setup(chained('<redacted>'));
    expect(component.keepsStoredClientSecret(component.authorizationServers.at(0))).toBe(true);
    expect(component.secretPicker.options.map((secret) => secret.id)).toEqual(['idp-secret']);

    group.get('clientSecretSource')!.setValue('secret');
    expect(group.get('clientSecretRef')!.hasError('required')).toBe(true);
    group.get('clientSecretRef')!.setValue('idp-secret');
    component.onSubmit();

    await vi.waitFor(() => expect(service.saveConfiguration).toHaveBeenCalled());
    expect(saved(service)).toEqual({ secretRef: 'idp-secret' });
  });

  it('refuses a secret whose origins leave out the upstream issuer, or another field', async () => {
    const { component, service, group } = await setup(chained('<redacted>'));
    const ref = group.get('clientSecretRef')!;
    group.get('clientSecretSource')!.setValue('secret');
    ref.setValue('idp-secret');
    group.get('issuer')!.setValue('https://other.example/realms/a');

    expect(ref.touched).toBe(true);
    expect(component.clientSecretRefError(component.authorizationServers.at(0))).toBe(
      'Secret "idp-secret" may be sent only to https://idp.example, not to https://other.example.'
    );
    component.onSubmit();
    expect(service.saveConfiguration).not.toHaveBeenCalled();

    group.get('issuer')!.setValue('https://idp.example/realms/a');
    ref.setValue('hook-key');
    expect(component.clientSecretRefError(component.authorizationServers.at(0))).toBe(
      'Secret "hook-key" may not be used by this field: its uses do not list it. Edit the secret first.'
    );
    ref.setValue('gone');
    expect(component.clientSecretRefError(component.authorizationServers.at(0))).toBe(
      'Secret "gone" does not exist in this tenant'
    );
  });

  it('opens a server that names a secret with it chosen, even when the list fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { component, service, group } = await setup(chained({ secretRef: 'idp-secret' }), {
      getAll: () => Promise.reject({ statusCode: 500, message: 'down' }),
    });

    expect(component.secretPicker.error).toBe('Failed to load the secrets: down');
    expect(group.get('clientSecretSource')!.value).toBe('secret');
    expect(group.get('clientSecretRef')!.value).toBe('idp-secret');
    expect(component.keepsStoredClientSecret(component.authorizationServers.at(0))).toBe(false);

    component.onSubmit();
    await vi.waitFor(() => expect(service.saveConfiguration).toHaveBeenCalled());
    expect(saved(service)).toEqual({ secretRef: 'idp-secret' });
  });

  it('takes the ID as text without secrets:manage', async () => {
    const { component, service, group, getAll } = await setup(chained(undefined), {
      roles: ['issuance:manage'],
    });
    expect(getAll).not.toHaveBeenCalled();
    group.get('clientSecretSource')!.setValue('secret');
    group.get('clientSecretRef')!.setValue('Not An ID');
    expect(component.clientSecretRefError(component.authorizationServers.at(0))).toBe(
      'Use lowercase letters, digits, _ and -, starting with a letter or digit'
    );
    group.get('clientSecretRef')!.setValue('idp-secret');
    component.onSubmit();
    await vi.waitFor(() => expect(service.saveConfiguration).toHaveBeenCalled());
    expect(saved(service)).toEqual({ secretRef: 'idp-secret' });
  });

  it('switches a named secret back to a value, or to a public client', async () => {
    const { component, service, group } = await setup(chained({ secretRef: 'idp-secret' }));

    group.get('clientSecretSource')!.setValue('value');
    component.onSubmit();
    await vi.waitFor(() => expect(service.saveConfiguration).toHaveBeenCalledTimes(1));
    // Empty is a public client.
    expect(saved(service)).toBeUndefined();
    await vi.waitFor(() => expect(component.loading).toBe(false));

    group.get('clientSecret')!.setValue('n3w');
    component.onSubmit();
    await vi.waitFor(() => expect(service.saveConfiguration).toHaveBeenCalledTimes(2));
    expect(saved(service)).toBe('n3w');
  });

  it('says the secrets are still loading when saved meanwhile', async () => {
    const { component, service } = await setup(chained({ secretRef: 'idp-secret' }), {
      getAll: () => new Promise(() => undefined),
      keepLoading: true,
    });

    component.onSubmit();

    expect(service.saveConfiguration).not.toHaveBeenCalled();
    expect(component.stepError).toBe(
      'The secrets are still loading. Try again once they are there.'
    );
  });

  it('loads the secrets again when the user returns from creating one', async () => {
    let secrets: unknown[] = [webhookOnly];
    const { component, getAll } = await setup(chained(undefined), {
      getAll: async () => secrets,
    });
    expect(component.secretPicker.options).toEqual([]);
    component.onWindowFocus();
    expect(getAll).toHaveBeenCalledTimes(1);

    component.secretPicker.creating = true;
    secrets = [webhookOnly, idp];
    component.onWindowFocus();
    await vi.waitFor(() =>
      expect(component.secretPicker.options.map((secret) => secret.id)).toEqual(['idp-secret'])
    );
  });
  const far = { ...idp, id: 'far-secret', destinations: ['https://other.example'] };

  describe.each([
    ['the secrets load first', false],
    ['the settings load first', true],
  ])('a stored reference the list refuses, when %s', (_, configFirst) => {
    it.each([
      ['gone', 'Secret "gone" does not exist in this tenant'],
      [
        'hook-key',
        'Secret "hook-key" may not be used by this field: its uses do not list it. Edit the secret first.',
      ],
      [
        'far-secret',
        'Secret "far-secret" may be sent only to https://other.example, not to https://idp.example.',
      ],
    ])('shows the error of %s on opening and blocks Save', async (id, message) => {
      let release!: (secrets: unknown[]) => void;
      const list = new Promise<unknown[]>((resolve) => (release = resolve));
      if (!configFirst) release([idp, webhookOnly, far]);
      const pending = setup(chained({ secretRef: id }), {
        getAll: () => list,
        keepLoading: configFirst,
      });
      const { component, service } = await pending;
      if (configFirst) {
        release([idp, webhookOnly, far]);
        await vi.waitFor(() => expect(component.secretPicker.loading).toBe(false));
      }
      const server = component.authorizationServers.at(0);
      const ref = component.chainedGroup(server).get('clientSecretRef')!;

      expect(ref.hasError('refused')).toBe(true);
      expect(ref.touched).toBe(true);
      expect(component.expandedServers.has(server)).toBe(true);
      expect(component.clientSecretRefError(server)).toBe(message);
      component.onSubmit();
      expect(service.saveConfiguration).not.toHaveBeenCalled();
    });
  });

  it('keeps the secret choice and its check when the type changes away and back', async () => {
    const { component } = await setup(chained({ secretRef: 'gone' }));
    component.authorizationServers.at(0).get('type')!.setValue('oid4vp');
    component.onAuthorizationServerTypeChange(0, 'oid4vp');
    // Another type sends no client secret, so nothing is refused.
    expect(component.authorizationServers.at(0).valid).toBe(true);

    component.authorizationServers.at(0).get('type')!.setValue('chained');
    component.onAuthorizationServerTypeChange(0, 'chained');
    const server = component.authorizationServers.at(0);
    const group = component.chainedGroup(server);
    expect(group.get('clientSecretSource')!.value).toBe('secret');
    expect(group.get('clientSecretRef')!.value).toBe('gone');
    expect(group.get('clientSecretRef')!.hasError('refused')).toBe(true);
    expect(component.clientSecretRefError(server)).toBe(
      'Secret "gone" does not exist in this tenant'
    );
  });
});

describe('issuer settings chained server panel', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  /** Renders the Wallet access tab with one chained server that names `secretRef`. */
  async function render(roles: string[]) {
    vi.spyOn(client, 'get').mockResolvedValue({ data: [] } as any);
    const stored = {
      ...config,
      authorizationServers: [
        {
          type: 'chained',
          id: 'idp',
          label: 'IdP',
          upstream: {
            issuer: 'https://idp.example/realms/a',
            clientId: 'eudiplo',
            clientSecret: { secretRef: 'gone' },
          },
        },
      ],
    };
    await TestBed.configureTestingModule({
      imports: [IssuanceConfigCreateComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => null } } } },
        {
          provide: IssuanceConfigService,
          useValue: { getConfig: vi.fn().mockResolvedValue(stored), saveConfiguration: vi.fn() },
        },
        { provide: MatSnackBar, useValue: { open: vi.fn() } },
        { provide: MatDialog, useValue: { open: vi.fn() } },
        {
          provide: PresentationManagementService,
          useValue: { loadConfigurations: vi.fn().mockResolvedValue([]) },
        },
        { provide: KeyChainService, useValue: { getAll: vi.fn().mockResolvedValue([]) } },
        {
          provide: FrontendConfigService,
          useValue: { getConfig: vi.fn().mockResolvedValue(null) },
        },
        {
          provide: JwtService,
          useValue: {
            getTenantId: () => 'acme',
            canUseConfigPortability: () => false,
            hasRole: (role: string | string[]) => [role].flat().some((r) => roles.includes(r)),
          },
        },
        { provide: ApiService, useValue: { getBaseUrl: () => 'http://localhost:3000' } },
        {
          provide: FederationTrustAnchorService,
          useValue: {
            registeredEntityIds: vi.fn().mockReturnValue(undefined),
            registeredAnchors: vi.fn().mockResolvedValue([]),
          },
        },
        {
          provide: ConfigOwnershipService,
          useValue: { get: vi.fn().mockResolvedValue(undefined) },
        },
        {
          provide: SecretService,
          useValue: {
            getAll: vi.fn().mockResolvedValue([
              {
                id: 'idp-secret',
                source: { type: 'stored' },
                uses: ['IssuanceConfig:authorizationServers.*.upstream.clientSecret'],
                destinations: ['https://idp.example'],
                allowAnyDestination: false,
              },
            ]),
          },
        },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(IssuanceConfigCreateComponent);
    const component = fixture.componentInstance;
    fixture.detectChanges();
    await vi.waitFor(() => expect(component.loadingConfig).toBe(false));
    await vi.waitFor(() => expect(component.secretPicker.loading).toBe(false));
    component.activeStep = 1;
    component.expandedServers.add(component.authorizationServers.at(0));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const fields = (fixture.nativeElement as HTMLElement).querySelector(
      'app-api-key-value-fields'
    ) as HTMLElement;
    return { fixture, fields };
  }

  it('warns who can request credentials once redirect URIs are listed', async () => {
    const { fixture } = await render(['issuance:manage']);
    const page = fixture.nativeElement as HTMLElement;
    const server = fixture.componentInstance.authorizationServers.at(0);
    expect(page.textContent).not.toContain("passes this server's");

    server.get('walletInitiatedRedirectUris')!.setValue('https://wallet.example/cb');
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    expect(page.textContent).toMatch(/passes this server's\s+login/);
  });

  it('offers the secrets in a select with a stored ID that is not found', async () => {
    const { fixture, fields } = await render(['issuance:manage', 'secrets:manage']);

    const group = fields.querySelector('mat-radio-group')!;
    expect(group.getAttribute('aria-label')).toBe('How the client secret is given');
    expect(group.querySelector<HTMLInputElement>('input[value="secret"]')?.checked).toBe(true);
    expect(fields.querySelector('mat-error')?.textContent?.trim()).toBe(
      'Secret "gone" does not exist in this tenant'
    );
    fields.querySelector<HTMLElement>('mat-select .mat-mdc-select-trigger')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    const options = [...document.querySelectorAll('mat-option')].map((option) =>
      option.textContent?.replace(/\s+/g, ' ').trim()
    );
    expect(options).toEqual(['idp-secret', 'gone (not found)']);
    expect(fields.textContent).not.toContain('API key');
  });

  it('takes the ID as text without secrets:manage', async () => {
    const { fields } = await render(['issuance:manage']);

    expect(fields.querySelector('mat-select')).toBeNull();
    const input = fields.querySelector<HTMLInputElement>('input[placeholder="idp-client-secret"]');
    expect(input?.value).toBe('gone');
    expect(fields.textContent).toContain('Someone with the secrets:manage role defines secrets.');
  });

  it('does not mark the optional upstream client secret as required when entered as a value', async () => {
    const { fixture, fields } = await render(['issuance:manage', 'secrets:manage']);
    const component = fixture.componentInstance;
    component
      .chainedGroup(component.authorizationServers.at(0))
      .get('clientSecretSource')!
      .setValue('value');
    fixture.detectChanges();

    const value = fields.querySelector('input[type="password"]');
    expect(value).not.toBeNull();
    expect(value?.closest('mat-form-field')?.querySelector('.required-marker')).toBeNull();
  });
});
