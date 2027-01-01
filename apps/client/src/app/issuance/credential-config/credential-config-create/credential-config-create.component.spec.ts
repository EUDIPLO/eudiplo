import { credentialSettingsNotInForm } from '../../../config-portability/settings-not-in-form';
import { LANGUAGE_OPTIONS } from '../../../utils/language-options';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { EMPTY, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClaimFieldDefinitionDto, client } from '@eudiplo/sdk-core';
import { CredentialConfigCreateComponent } from './credential-config-create.component';
import { configs } from './pre-config';
import { claimSchemaError } from '../../../utils/claim-schema-check';
import { expectHeadingFocusOnlyAfterRetry } from '../../../common/retry-focus.testing';
import { expectAvailable, expectUnavailable } from '../../../common/unavailable-action.testing';
import { ConfigOwnershipService } from '../../../config-portability/config-ownership.service';
import { PresentationManagementService } from '../../../presentation/presentation-config/presentation-management.service';
import { FrontendConfigService } from '../../../services/frontend-config.service';
import { JwtService } from '../../../services/jwt.service';
import { EditorComponent } from '../../../utils/editor/editor.component';
import { CredentialConfigService } from '../credential-config.service';

describe('CredentialConfigCreateComponent', () => {
  let component: CredentialConfigCreateComponent;
  let save: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    save = vi.fn().mockResolvedValue({});
    component = new CredentialConfigCreateComponent(
      { saveConfiguration: save, updateConfiguration: save } as any,
      { navigate: vi.fn() } as any,
      { snapshot: { params: {}, queryParamMap: convertToParamMap({}) } } as any,
      { open: vi.fn() } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { get: () => ({ destroyed: true }) } as any,
      { getAll: vi.fn().mockResolvedValue([]) } as any
    );
  });

  function basics() {
    component.form.patchValue({ id: 'member', description: 'Membership', vctString: 'urn:member' });
  }

  it('warns when the chosen webhook endpoint leaves out the revocation webhook', () => {
    component.webhookEndpoints = [
      { id: 'all', name: 'All', url: 'https://a', events: null },
      { id: 'revoked', name: 'Revoked', url: 'https://r', events: ['credentials.revoked'] },
      { id: 'status', name: 'Status', url: 'https://s', events: ['session.fetched'] },
    ] as never;

    for (const [id, warns] of [
      ['', false],
      ['all', false],
      ['revoked', false],
      ['status', true],
    ] as const) {
      component.form.get('webhookEndpointId')?.setValue(id);
      expect(component.webhookEndpointWithoutRevocation, id).toBe(warns);
    }
  });

  it('adds an authentic source sign-in step that needs the ID of the authentic source', () => {
    component.addIaeAction('authentic_source_authorization');
    const step = component.iaeActions.at(0);
    expect(component.iaeActionTypeLabel(step.get('type')!.value)).toBe('Authentic Source Sign-in');
    expect(step.valid).toBe(false);
    step.get('authenticSourceId')!.setValue('civil-registry');
    expect(step.valid).toBe(true);
    expect(step.getRawValue()).toEqual({
      type: 'authentic_source_authorization',
      label: '',
      authenticSourceId: 'civil-registry',
      description: '',
    });
    expect((component as any).buildConfigurationPayload().iaeActions).toEqual([
      {
        type: 'authentic_source_authorization',
        label: undefined,
        authenticSourceId: 'civil-registry',
        description: undefined,
      },
    ]);

    step.get('label')!.setValue('Registry');
    component.onIaeActionTypeChange(0, 'redirect_to_web');
    expect(component.iaeActions.at(0).get('type')!.value).toBe('redirect_to_web');
    expect(component.iaeActions.at(0).get('label')!.value).toBe('Registry');
  });

  it('warns when no step presents a credential for an authentic source sign-in', () => {
    component.addIaeAction('authentic_source_authorization');
    component.addIaeAction('redirect_to_web');
    expect(component.presentationMissingFor(0)).toBe(true);
    expect(component.presentationMissingFor(1)).toBe(false);

    // The holder binding runs at the credential request, so a presentation
    // after the sign-in counts as well.
    component.addIaeAction('openid4vp_presentation');
    expect(component.presentationMissingFor(0)).toBe(false);

    component.removeIaeAction(2);
    expect(component.presentationMissingFor(0)).toBe(true);

    // A second sign-in step does not repeat the warning.
    component.addIaeAction('authentic_source_authorization');
    expect(component.presentationMissingFor(2)).toBe(false);
  });

  it('counts a dragged step and a chosen lifetime or document type preset as unsaved changes', () => {
    component.addIaeAction();
    component.addIaeAction('redirect_to_web');
    const first = component.iaeActions.at(0);

    component.form.markAsPristine();
    // A step dropped where it was changes nothing.
    component.dropIaeAction({ previousIndex: 0, currentIndex: 0 } as any);
    expect(component.hasUnsavedChanges()).toBe(false);
    component.dropIaeAction({ previousIndex: 0, currentIndex: 1 } as any);
    expect(component.iaeActions.at(1)).toBe(first);
    expect(component.hasUnsavedChanges()).toBe(true);

    component.form.markAsPristine();
    // Custom only opens the field for a lifetime to type.
    component.onLifetimePresetChange(null);
    expect(component.hasUnsavedChanges()).toBe(false);
    component.onLifetimePresetChange(86400);
    expect(component.form.get('lifeTime')!.value).toBe(86400);
    expect(component.hasUnsavedChanges()).toBe(true);

    component.form.markAsPristine();
    component.onDocTypePresetChange({ value: 'eu.europa.ec.eudi.pid.1' });
    expect(component.form.get('docType')!.value).toBe('eu.europa.ec.eudi.pid.1');
    expect(component.hasUnsavedChanges()).toBe(true);
  });

  it('counts a changed Host VCT Metadata choice as unsaved changes', () => {
    const other = component.vctMode === 'string' ? 'object' : 'string';

    component.form.markAsPristine();
    // The choice it already has changes nothing.
    component.onVctModeChange(component.vctMode);
    expect(component.hasUnsavedChanges()).toBe(false);
    component.onVctModeChange(other);
    expect(component.hasUnsavedChanges()).toBe(true);
  });

  it('validates the current step and does not save on Continue', () => {
    component.submitCredential();
    expect(component.activeStep).toBe(0);
    expect(component.stepError).toContain('Basics');
    expect(component.form.get('id')?.touched).toBe(true);
    basics();
    component.submitCredential();
    expect(component.activeStep).toBe(1);
    expect(save).not.toHaveBeenCalled();
    component.submitCredential();
    component.submitCredential();
    expect(component.activeStep).toBe(2);
    expect(component.stepError).toContain('Appearance');
  });

  it('preserves values when switching modes and saves only after review', () => {
    basics();
    component.displayConfigs.at(0).patchValue({ name: 'Membership', description: 'Member card' });
    component.form.patchValue({ scope: 'membership', keyBinding: false });
    const before = component.form.getRawValue();
    component.toggleGuidedMode();
    component.toggleGuidedMode();
    expect(component.form.getRawValue()).toEqual(before);
    for (let i = 0; i < 4; i++) component.submitCredential();
    expect(component.activeStep).toBe(4);
    expect(save).not.toHaveBeenCalled();
    component.submitCredential();
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0][0]).toMatchObject({
      id: 'member',
      keyBinding: false,
      vct: 'urn:member',
      config: { scope: 'membership' },
    });
    component.submitCredential();
    expect(save).toHaveBeenCalledOnce();
  });

  it('omits display images without a URI and keeps set ones', () => {
    basics();
    component.displayConfigs.at(0).patchValue({
      name: 'Membership',
      description: 'Member card',
      logo: { uri: 'https://example.com/logo.png' },
    });
    const [display] = (component as any).buildConfigurationPayload().config.display;
    expect(display.logo).toEqual({ uri: 'https://example.com/logo.png' });
    expect(display).not.toHaveProperty('background_image');
  });

  function openedWith(
    query: Record<string, string>,
    params: Record<string, string> = {},
    destroyed = false
  ) {
    const router = { navigate: vi.fn() };
    const snackBar = { open: vi.fn() };
    const page = new CredentialConfigCreateComponent(
      { saveConfiguration: save, updateConfiguration: save } as any,
      router as any,
      { snapshot: { params, queryParamMap: convertToParamMap(query) } } as any,
      snackBar as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { get: () => ({ destroyed }) } as any,
      { getAll: vi.fn().mockResolvedValue([]) } as any
    );
    page.form.patchValue({ id: 'member', description: 'Membership', vctString: 'urn:member' });
    page.displayConfigs.at(0).patchValue({ name: 'Membership', description: 'Member card' });
    if (page.guidedMode) page.toggleGuidedMode();
    return { page, router, snackBar };
  }

  it('says to return to the form that opened it in another tab instead of leaving', async () => {
    const { page, router } = openedWith({ from: 'form' });

    page.submitCredential();

    await vi.waitFor(() =>
      expect(page.createdForForm).toEqual({
        id: 'member',
        heading: 'Credential config "member" created',
      })
    );
    expect(save).toHaveBeenCalledOnce();
    expect(router.navigate).not.toHaveBeenCalled();
    expect(page.form.pristine).toBe(true);
  });

  it("opens the new config's page after creating when no form opened it", async () => {
    const { page, router } = openedWith({});

    page.submitCredential();

    await vi.waitFor(() => expect(router.navigate).toHaveBeenCalled());
    expect(router.navigate.mock.lastCall?.[0]).toEqual(['../', 'member']);
    expect(page.createdForForm).toBeNull();
  });

  it("returns to the config's page after editing, even when a form opened it", async () => {
    const { page, router } = openedWith({ from: 'form' }, { id: 'member' });

    page.submitCredential();

    await vi.waitFor(() => expect(router.navigate).toHaveBeenCalled());
    expect(router.navigate.mock.lastCall?.[0]).toEqual(['../']);
    expect(page.createdForForm).toBeNull();
  });

  it('reports the created config in a snackbar when the page was left during the save', async () => {
    const { page, router, snackBar } = openedWith({ from: 'form' }, {}, true);

    page.submitCredential();

    await vi.waitFor(() =>
      expect(snackBar.open).toHaveBeenCalledWith('Credential config "member" created.', 'Close', {
        duration: 5000,
      })
    );
    expect(page.createdForForm).toBeNull();
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('keeps status management on while Single Active Credential is enabled', () => {
    basics();
    component.displayConfigs.at(0).patchValue({ name: 'Membership', description: 'Member card' });
    const statusManagement = component.form.get('statusManagement')!;
    statusManagement.setValue(false);
    component.form.get('activeCredentialsEnabled')!.setValue(true);
    expect(statusManagement.value).toBe(true);
    expect(statusManagement.disabled).toBe(true);
    expect(component.settingsSummary).toContain('Status management: On');

    for (let i = 0; i < 5; i++) component.submitCredential();
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0][0]).toMatchObject({
      statusManagement: true,
      activeCredentials: { enabled: true },
    });

    component.form.get('activeCredentialsEnabled')!.setValue(false);
    expect(statusManagement.enabled).toBe(true);
    statusManagement.setValue(false);
    expect((component as any).buildConfigurationPayload()).toMatchObject({
      statusManagement: false,
      activeCredentials: { enabled: false },
    });
  });

  it('keeps the claim source rules of a loaded configuration in the payload', () => {
    const claimSources = {
      claims: [{ path: ['address'], sources: [{ type: 'attributeProvider', id: 'cases' }] }],
    };
    (component as any).patchFormFromConfig({
      id: 'residence',
      description: 'Residence',
      vct: 'urn:residence',
      config: { format: 'dc+sd-jwt', display: [{ name: 'Residence', locale: 'en' }] },
      fields: [],
      claimSources,
    });
    expect((component as any).buildConfigurationPayload().claimSources).toEqual(claimSources);
    expect(component.claimSourceRuleCount).toBe(1);
  });

  it('knows which authentic sources the issuance configuration defines', () => {
    component.authenticSources = [{ id: 'registry', issuer: 'https://as.example' } as any];
    expect(component.hasAuthenticSource('registry')).toBe(true);
    expect(component.hasAuthenticSource('other')).toBe(false);
    expect(component.claimSourceRuleCount).toBe(0);
  });

  it('loads Single Active Credential without status management as a valid combination', () => {
    const statusManagement = component.form.get('statusManagement')!;
    (component as any).patchFormFromConfig({
      id: 'member',
      description: 'Membership',
      vct: 'urn:member',
      statusManagement: false,
      activeCredentials: { enabled: true },
      config: { format: 'dc+sd-jwt', display: [{ name: 'Membership', locale: 'en' }] },
      fields: [],
    });
    expect(statusManagement.value).toBe(true);
    expect(statusManagement.disabled).toBe(true);
    expect((component as any).buildConfigurationPayload()).toMatchObject({
      statusManagement: true,
      activeCredentials: { enabled: true },
    });

    (component as any).patchFormFromConfig({
      id: 'member',
      description: 'Membership',
      vct: 'urn:member',
      statusManagement: false,
      config: { format: 'dc+sd-jwt', display: [{ name: 'Membership', locale: 'en' }] },
      fields: [],
    });
    expect(statusManagement.value).toBe(false);
    expect(statusManagement.enabled).toBe(true);
  });

  it('keeps only status management on while Revoke with Wallet Unit is enabled', () => {
    basics();
    const statusManagement = component.form.get('statusManagement')!;
    const keyAttestation = component.form.get('keyAttestationEnabled')!;
    statusManagement.setValue(false);
    component.form.get('revokeWithWalletUnit')!.setValue(true);
    expect(statusManagement.value).toBe(true);
    expect(statusManagement.disabled).toBe(true);
    expect(keyAttestation.value).toBe(false);
    expect(keyAttestation.enabled).toBe(true);
    expect(component.statusManagementRequiredBy).toBe('Revoke with Wallet Unit');
    expect(component.settingsSummary).toContain('Revoke with wallet unit: On');
    const enabled = (component as any).buildConfigurationPayload();
    expect(enabled).toMatchObject({ statusManagement: true, revokeWithWalletUnit: true });
    expect(enabled.config).not.toHaveProperty('keyAttestationsRequired');

    component.form.get('activeCredentialsEnabled')!.setValue(true);
    expect(component.statusManagementRequiredBy).toBe(
      'Single Active Credential and Revoke with Wallet Unit'
    );
    component.form.get('activeCredentialsEnabled')!.setValue(false);
    expect(statusManagement.disabled).toBe(true);

    component.form.get('revokeWithWalletUnit')!.setValue(false);
    expect(statusManagement.enabled).toBe(true);
    expect((component as any).buildConfigurationPayload().revokeWithWalletUnit).toBe(false);
  });

  it('warns while no required attestation names the wallet unit', () => {
    component.loadState.authenticSources = 'loaded';
    expect(component.walletUnitSourceMissing).toBe(false);
    component.form.get('revokeWithWalletUnit')!.setValue(true);
    expect(component.walletUnitSourceMissing).toBe(true);

    component.form.get('keyAttestationEnabled')!.setValue(true);
    expect(component.walletUnitSourceMissing).toBe(false);

    component.form.get('keyAttestationEnabled')!.setValue(false);
    component.builtInRequiresWalletAttestation = true;
    expect(component.walletUnitSourceMissing).toBe(false);
  });

  it('claims no missing attestation while the issuer settings are unknown', () => {
    component.form.get('revokeWithWalletUnit')!.setValue(true);
    component.loadState.authenticSources = 'loading';
    expect(component.walletUnitSourceMissing).toBe(false);
    expect(component.walletUnitSourceUnknown).toBe(false);

    component.loadState.authenticSources = 'failed';
    expect(component.walletUnitSourceMissing).toBe(false);
    expect(component.walletUnitSourceUnknown).toBe(true);

    component.form.get('keyAttestationEnabled')!.setValue(true);
    expect(component.walletUnitSourceUnknown).toBe(false);
  });

  it('keeps the warning while the issuer settings are checked again', async () => {
    component.form.get('revokeWithWalletUnit')!.setValue(true);
    component.loadState.authenticSources = 'loaded';
    let answer!: (value: unknown) => void;
    vi.spyOn(client, 'get').mockReturnValue(new Promise((resolve) => (answer = resolve)) as any);

    vi.spyOn(component as any, 'focusWalletUnitToggle').mockImplementation(() => undefined);
    const check = component.checkWalletUnitSource();
    expect(component.checkingWalletUnitSource).toBe(true);
    expect(component.walletUnitSourceMissing).toBe(true);

    answer({
      data: { authorizationServers: [{ type: 'built-in', walletAttestationRequired: true }] },
    });
    await check;
    expect(component.checkingWalletUnitSource).toBe(false);
    expect(component.walletUnitSourceMissing).toBe(false);
  });

  it.each([
    ['the inherited default', true, { type: 'built-in' }, false],
    ['its own value', false, { type: 'built-in', walletAttestationRequired: true }, false],
    ['an override', true, { type: 'built-in', walletAttestationRequired: false }, true],
    ['a disabled server', true, { type: 'built-in', enabled: false }, true],
    ['another server type', true, { type: 'chained' }, true],
  ])(
    'reads from the issuer settings whether the wallet attestation is required: %s',
    async (_case, walletAttestationRequired, server, missing) => {
      vi.spyOn(client, 'get').mockResolvedValue({
        data: { walletAttestationRequired, authorizationServers: [server] },
      } as any);
      component.form.get('revokeWithWalletUnit')!.setValue(true);
      await component.retrySource('authenticSources');
      expect(component.loadState.authenticSources).toBe('loaded');
      expect(component.walletUnitSourceMissing).toBe(missing);
    }
  );

  it('saves the approval rule from its toggles and loads it back', () => {
    basics();
    const payload = () => (component as any).buildConfigurationPayload();
    // Off clears a stored rule on update.
    expect(payload().approval).toBeNull();
    expect(payload()).not.toHaveProperty('approvalRequired');
    expect(payload()).not.toHaveProperty('approvalFourEyes');

    component.form.get('approvalRequired')!.setValue(true);
    expect(payload().approval).toEqual({ fourEyes: false });
    component.form.get('approvalFourEyes')!.setValue(true);
    expect(payload().approval).toEqual({ fourEyes: true });

    (component as any).patchFormFromConfig({
      id: 'pid',
      description: 'PID',
      vct: 'urn:pid',
      approval: { fourEyes: true },
      config: { format: 'dc+sd-jwt', display: [{ name: 'PID', locale: 'en' }] },
      fields: [],
    });
    expect(component.form.get('approvalRequired')!.value).toBe(true);
    expect(component.form.get('approvalFourEyes')!.value).toBe(true);
  });

  it('loads Revoke with Wallet Unit with its key attestation requirements', () => {
    (component as any).patchFormFromConfig({
      id: 'pid',
      description: 'PID',
      vct: 'urn:pid',
      statusManagement: true,
      revokeWithWalletUnit: true,
      config: {
        format: 'dc+sd-jwt',
        display: [{ name: 'PID', locale: 'en' }],
        keyAttestationsRequired: { key_storage: ['iso_18045_high'] },
      },
      fields: [],
    });
    expect(component.form.get('revokeWithWalletUnit')!.value).toBe(true);
    expect(component.form.get('keyAttestationEnabled')!.value).toBe(true);
    expect((component as any).buildConfigurationPayload()).toMatchObject({
      revokeWithWalletUnit: true,
      statusManagement: true,
      config: { keyAttestationsRequired: { key_storage: ['iso_18045_high'] } },
    });

    (component as any).patchFormFromConfig({
      id: 'pid',
      description: 'PID',
      vct: 'urn:pid',
      config: { format: 'dc+sd-jwt', display: [{ name: 'PID', locale: 'en' }] },
      fields: [],
    });
    expect(component.form.get('revokeWithWalletUnit')!.value).toBe(false);
    expect(component.form.get('keyAttestationEnabled')!.value).toBe(false);
  });

  it('loads every display entry and saves them back unchanged', () => {
    const display = [
      {
        name: 'Membership',
        description: 'Member card',
        locale: 'en',
        background_color: '#112233',
        text_color: '#FFFFFF',
        logo: { uri: 'https://example.com/logo.png' },
      },
      {
        name: 'Mitgliedschaft',
        description: 'Mitgliedskarte',
        locale: 'de',
        background_color: '#445566',
        text_color: '#000000',
      },
    ];
    const config = {
      id: 'member',
      description: 'Membership',
      vct: 'urn:member',
      config: { format: 'dc+sd-jwt', display },
      fields: [],
    };
    (component as any).patchFormFromConfig(config);
    expect(component.displayConfigs.length).toBe(2);
    expect((component as any).buildConfigurationPayload().config.display).toEqual(display);

    // Loading a configuration with fewer entries drops the extra ones.
    (component as any).patchFormFromConfig({
      ...config,
      config: { format: 'dc+sd-jwt', display: [display[1]] },
    });
    expect((component as any).buildConfigurationPayload().config.display).toEqual([display[1]]);

    // Without any display the form keeps one empty entry to fill in.
    const empty = component.createDisplayConfigGroup().value;
    for (const withoutDisplay of [{ format: 'dc+sd-jwt', display: [] }, { format: 'dc+sd-jwt' }]) {
      (component as any).patchFormFromConfig({ ...config, config: withoutDisplay });
      expect(component.displayConfigs.length).toBe(1);
      expect(component.displayConfigs.at(0).value).toEqual(empty);
    }
  });

  it('keeps display entries without description or colors as they are', () => {
    const display = [
      { name: 'Membership', locale: 'en' },
      { name: 'Mitgliedschaft', locale: 'de', background_color: 'rgb(18, 16, 124)' },
      { name: 'Adhésion', description: 'Carte de membre', locale: 'fr', text_color: '#fff' },
    ];
    (component as any).patchFormFromConfig({
      id: 'member',
      description: 'Membership',
      vct: 'urn:member',
      config: { format: 'dc+sd-jwt', display },
      fields: [],
    });

    // Valid in the API, so the Appearance step accepts them as loaded.
    expect(component.form.get('displayConfigs')?.valid).toBe(true);
    expect((component as any).buildConfigurationPayload().config.display).toEqual(display);

    // A cleared color or description is left out, not sent as an empty string.
    component.displayConfigs.at(2).patchValue({ description: ' ', text_color: '' });
    expect((component as any).buildConfigurationPayload().config.display[2]).toEqual({
      name: 'Adhésion',
      locale: 'fr',
    });

    // Set values are sent trimmed.
    component.displayConfigs
      .at(2)
      .patchValue({ description: ' Carte ', background_color: ' #12107C ' });
    expect((component as any).buildConfigurationPayload().config.display[2]).toEqual({
      name: 'Adhésion',
      description: 'Carte',
      locale: 'fr',
      background_color: '#12107C',
    });
  });

  it('shows loaded entries the API would refuse with their errors, expanded', () => {
    (component as any).patchFormFromConfig({
      id: 'member',
      description: 'Membership',
      vct: 'urn:member',
      config: {
        format: 'dc+sd-jwt',
        display: [
          { name: 'Membership', locale: 'en', background_color: '#12107C' },
          { name: 'Mitgliedschaft', locale: 'de', text_color: 'navy' },
          { name: 'Membership (copy)', locale: 'EN' },
        ],
      },
      fields: [],
    });
    const [valid, badColor, duplicate] = component.displayConfigs.controls;

    expect(valid.valid).toBe(true);
    expect(component.expandedAppearance.has(valid)).toBe(false);
    expect(badColor.get('text_color')?.errors).toEqual({ displayColor: true });
    expect(duplicate.get('locale')?.errors).toEqual({ duplicateLocale: { firstIndex: 0 } });
    for (const entry of [badColor, duplicate]) {
      expect(component.expandedAppearance.has(entry)).toBe(true);
      expect(entry.touched).toBe(true);
    }

    // Fixing the first entry's locale clears the error on the later one.
    valid.patchValue({ locale: 'fr' });
    expect(duplicate.get('locale')?.errors).toBeNull();
  });

  it('keeps a stored claim label tag and starts a new label in an unused language', () => {
    component.fields.push(
      component.createFieldGroup({
        path: ['given_name'],
        type: 'string',
        display: [{ locale: 'de-DE', name: 'Vorname' }],
      } as never)
    );
    const index = component.fields.length - 1;

    component.addFieldDisplay(index);

    const labels = component.getFieldDisplayArray(index).value;
    expect(labels.map((label: { locale: string }) => label.locale)).toEqual(['de-DE', 'en']);
  });

  it('does not offer a language a stored regional tag already uses', () => {
    (component as any).patchFormFromConfig({
      id: 'member',
      description: 'Membership',
      vct: 'urn:member',
      config: { format: 'dc+sd-jwt', display: [{ name: 'Membership', locale: 'en-US' }] },
      fields: [],
    });

    expect(component.unusedDisplayLocale).toBe('de');
    const options = component.displayLocaleOptions(component.displayConfigs.at(0));
    expect(options.find(({ value }) => value === 'en-US')?.label).toBe('English (en-US)');
  });

  it('starts new display entries without colors, with an optional description and an unused locale', () => {
    component.addDisplayConfig();
    const added = component.displayConfigs.at(1);
    expect(added.value).toMatchObject({
      description: '',
      locale: 'de',
      background_color: '',
      text_color: '',
    });
    added.patchValue({ name: 'Mitgliedschaft' });
    expect(added.valid).toBe(true);
    expect((component as any).buildConfigurationPayload().config.display[1]).toEqual({
      name: 'Mitgliedschaft',
      locale: 'de',
    });

    // Choosing a locale another entry uses marks the later entry, shown before it is touched.
    added.patchValue({ locale: 'en' });
    expect(added.get('locale')?.errors).toEqual({ duplicateLocale: { firstIndex: 0 } });
    expect(added.get('locale')?.touched).toBe(false);
    expect(component.localeErrorState.isErrorState(added.get('locale') as any, null)).toBe(true);
    expect(
      component.localeErrorState.isErrorState(
        component.displayConfigs.at(0).get('locale') as any,
        null
      )
    ).toBe(false);
  });

  it('recomputes repeated locales when an entry is removed', () => {
    (component as any).patchFormFromConfig({
      id: 'member',
      vct: 'urn:member',
      config: {
        format: 'dc+sd-jwt',
        display: [
          { name: 'A', locale: 'en' },
          { name: 'B', locale: 'de' },
          { name: 'C', locale: 'en' },
        ],
      },
      fields: [],
    });
    const last = component.displayConfigs.at(2);
    expect(last.get('locale')?.errors).toEqual({ duplicateLocale: { firstIndex: 0 } });

    component.removeDisplayConfig(0);
    expect(last.get('locale')?.errors).toBeNull();
  });

  it('adds entries only while a listed locale is unused', () => {
    for (let i = 1; i < LANGUAGE_OPTIONS.length; i++) component.addDisplayConfig();
    expect(component.displayConfigs).toHaveLength(LANGUAGE_OPTIONS.length);
    expect(component.unusedDisplayLocale).toBeUndefined();

    component.addDisplayConfig();
    expect(component.displayConfigs).toHaveLength(LANGUAGE_OPTIONS.length);
  });

  it('offers a loaded locale that is not listed and previews only accepted colors', () => {
    (component as any).patchFormFromConfig({
      id: 'member',
      vct: 'urn:member',
      config: {
        format: 'dc+sd-jwt',
        display: [{ name: 'Lid', locale: 'nl-NL', background_color: '#fff', text_color: 'navy' }],
      },
      fields: [],
    });
    const entry = component.displayConfigs.at(0);
    expect(component.displayLocaleOptions(entry).at(-1)).toEqual({
      value: 'nl-NL',
      label: 'Dutch (nl-NL)',
      disabled: false,
    });
    expect(component.swatchColor(entry.get('background_color'))).toBe('#fff');
    expect(component.swatchColor(entry.get('text_color'))).toBeNull();
  });

  it('disables the locales other entries use in each select', () => {
    component.addDisplayConfig();
    const [first, second] = component.displayConfigs.controls;
    const disabled = (entry: typeof first) =>
      component
        .displayLocaleOptions(entry)
        .filter((option) => option.disabled)
        .map((option) => option.value);

    expect(disabled(first)).toEqual(['de']);
    expect(disabled(second)).toEqual(['en']);
  });

  it('saves a configuration without its optional description', () => {
    basics();
    component.form.patchValue({ description: ' ' });
    component.displayConfigs.at(0).patchValue({ name: 'Membership' });
    expect(component.form.get('description')?.valid).toBe(true);
    expect((component as any).buildConfigurationPayload().description).toBeNull();
  });

  it('saves the chosen issuance policy, and null to clear it', () => {
    basics();
    component.displayConfigs.at(0).patchValue({ name: 'Membership' });
    component.form.patchValue({ policyId: 'qeaa' });
    expect((component as any).buildConfigurationPayload().policyId).toBe('qeaa');

    component.form.patchValue({ policyId: '' });
    expect((component as any).buildConfigurationPayload().policyId).toBeNull();
  });

  it('saves the allowed authorization servers, and null for every server', () => {
    basics();
    component.displayConfigs.at(0).patchValue({ name: 'Membership' });
    component.form.patchValue({ authorizationServers: ['keycloak', 'pid-login'] });
    expect((component as any).buildConfigurationPayload().authorizationServers).toEqual([
      'keycloak',
      'pid-login',
    ]);

    component.form.patchValue({ authorizationServers: [] });
    expect((component as any).buildConfigurationPayload().authorizationServers).toBeNull();
  });

  it('offers the authorization servers of the issuer settings and names the ones that cannot authorize', async () => {
    vi.spyOn(client, 'get').mockResolvedValue({
      data: {
        authorizationServers: [
          { type: 'built-in', id: 'issuer-built-in' },
          { type: 'chained', id: 'keycloak', label: 'Staff login' },
          { type: 'oid4vp', id: 'pid-login', enabled: false },
        ],
      },
    } as any);
    await component.retrySource('authenticSources');
    component.form.patchValue({ authorizationServers: ['keycloak'] });
    expect(component.authorizationServerOptions).toEqual([
      { id: 'issuer-built-in', label: 'issuer-built-in · built-in' },
      { id: 'keycloak', label: 'Staff login (keycloak) · chained' },
      { id: 'pid-login', label: 'pid-login · oid4vp (disabled)' },
    ]);
    expect(component.unusableAuthorizationServers).toEqual([]);

    component.form.patchValue({ authorizationServers: ['keycloak', 'pid-login', 'gone'] });
    // The stored server stays an option while the issuer settings miss it.
    expect(component.authorizationServerOptions.at(-1)).toEqual({
      id: 'gone',
      label: 'gone (not in the issuer settings)',
    });
    expect(component.unusableAuthorizationServers).toEqual(['pid-login', 'gone']);
  });

  it('saves the granularity of the times, and null for the default', () => {
    basics();
    component.displayConfigs.at(0).patchValue({ name: 'Loyalty' });
    const payload = () => (component as any).buildConfigurationPayload();
    expect(payload().timeGranularity).toBeNull();
    expect(component.settingsSummary).toContain('Times rounded to: 1 hour (default)');

    component.form.patchValue({ timeGranularity: 1 });
    expect(payload().timeGranularity).toBe(1);
    expect(component.settingsSummary).toContain('Times rounded to: 1 second ·');

    component.form.patchValue({ timeGranularity: null });
    expect(payload().timeGranularity).toBeNull();
  });

  it('reads a stored granularity into the form and refuses values the API refuses', () => {
    const pid = configs.find((template) => template.name.startsWith('PID'))!;
    component.loadPredefinedConfig({
      ...pid,
      config: { ...pid.config, lifeTime: 300, timeGranularity: 60 },
    } as any);
    const control = component.form.get('timeGranularity')!;
    expect(control.value).toBe(60);

    for (const [value, valid] of [
      [1, true],
      [3600, true],
      [null, true],
      [0, false],
      [3601, false],
      [1.5, false],
    ] as const) {
      control.setValue(value);
      expect(control.valid, String(value)).toBe(valid);
    }
  });

  it('names each issuance policy with its OID and marks those in approval mode', () => {
    component.issuancePolicies = [
      { id: 'qeaa', tenantId: 't', oid: '1.3.6.1.4.1.99999.1', rules: {}, version: 2 },
      {
        id: 'approved',
        tenantId: 't',
        oid: '1.3.6.1.4.1.99999.2',
        description: 'Approved issuance',
        rules: { issuanceMode: 'deferred-with-approval' },
        version: 1,
      },
    ];
    component.form.patchValue({ policyId: 'gone' });

    expect(component.issuancePolicyOptions).toEqual([
      { id: 'qeaa', label: 'qeaa · OID 1.3.6.1.4.1.99999.1', disabled: false },
      {
        id: 'approved',
        label: 'Approved issuance (approved) · OID 1.3.6.1.4.1.99999.2 (requires approval)',
        disabled: false,
      },
      // The stored policy stays an option while the list misses it.
      { id: 'gone', label: 'gone', disabled: false },
    ]);
  });

  it('returns to an invalid earlier step before review or save', () => {
    basics();
    component.displayConfigs.at(0).patchValue({ name: 'Membership', description: 'Member card' });
    component.activeStep = 3;
    component.form.get('id')?.setValue('');
    component.nextStep();
    expect(component.activeStep).toBe(0);
    component.onSubmit();
    expect(save).not.toHaveBeenCalled();
  });

  it('validates collapsed JSON settings and mDOC type independently of mounted editors', () => {
    basics();
    component.form.get('format')?.setValue('mso_mdoc');
    component.nextStep();
    expect(component.activeStep).toBe(0);
    component.form.get('docType')?.setValue('org.example.member');
    component.nextStep();
    expect(component.activeStep).toBe(1);
    component.form.get('embeddedDisclosurePolicy')?.setValue('{broken');
    component.activeStep = 3;
    component.nextStep();
    expect(component.activeStep).toBe(3);
    expect(component.settingsExpanded).toBe(true);
    expect(component.stepError).toContain('Settings');
  });

  it('advances on Enter without submitting twice and ignores IME composition', () => {
    basics();
    const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
    component.onInputEnter(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(component.activeStep).toBe(1);
    component.onInputEnter(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }));
    expect(component.activeStep).toBe(1);
    expect(save).not.toHaveBeenCalled();
  });

  it('opens existing configurations with direct navigation', () => {
    const edit = new CredentialConfigCreateComponent(
      {} as any,
      {} as any,
      { snapshot: { params: { id: 'existing' }, queryParamMap: convertToParamMap({}) } } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { get: () => ({ destroyed: true }) } as any,
      { getAll: vi.fn().mockResolvedValue([]) } as any
    );
    expect(edit.create).toBe(false);
    expect(edit.guidedMode).toBe(false);
  });

  it('shows the hosted VCT URI under the public URL of the backend', async () => {
    const hosted = new CredentialConfigCreateComponent(
      {} as any,
      {} as any,
      { snapshot: { params: {}, queryParamMap: convertToParamMap({}) } } as any,
      { open: vi.fn() } as any,
      {} as any,
      { loadConfigurations: vi.fn().mockResolvedValue([]) } as any,
      {
        getConfig: vi.fn().mockResolvedValue({
          configImportMode: 'disabled',
          publicUrl: 'https://eudiplo.example.com',
        }),
      } as any,
      { getTenantId: () => 'membership-demo' } as any,
      { get: () => ({ destroyed: true }) } as any,
      { getAll: vi.fn().mockResolvedValue([]) } as any
    );
    hosted.form.patchValue({ id: 'membership' });
    expect(hosted.getVctUri()).toBe(
      '<PUBLIC_URL>/issuers/<tenantId>/credentials-metadata/vct/membership'
    );

    hosted.ngOnInit();

    await vi.waitFor(() =>
      expect(hosted.getVctUri()).toBe(
        'https://eudiplo.example.com/issuers/membership-demo/credentials-metadata/vct/membership'
      )
    );
  });

  it.each([
    ['string', 'Max', 'Max'],
    ['string', '  Max  ', '  Max  '],
    ['string', '"Max"', '"Max"'],
    ['boolean', 'true', true],
    ['boolean', 'false', false],
    ['number', '0', 0],
    ['number', '-3.14', -3.14],
    ['integer', '42', 42],
    ['object', '{"city":"Berlin"}', { city: 'Berlin' }],
    ['array', '["one",2]', ['one', 2]],
  ])('validates and serializes a %s default %s', (type, input, expected) => {
    const field = component.createFieldGroup({ path: ['value'], type } as any);
    field.get('defaultValue')!.setValue(input);
    expect(field.valid).toBe(true);
    const [payload] = (component as any).buildFieldsPayload([field.value]);
    expect(payload.defaultValue).toEqual(expected);
    const restored = component.createFieldGroup(payload);
    expect(restored.valid).toBe(true);
    expect((component as any).buildFieldsPayload([restored.value])[0].defaultValue).toEqual(
      expected
    );
  });

  it.each([
    ['boolean', 'yes'],
    ['boolean', '"true"'],
    ['boolean', '1'],
    ['integer', '1.5'],
    ['number', 'Max'],
    ['number', '1e999'],
    ['object', '[]'],
    ['object', 'null'],
    ['object', '{broken'],
    ['array', '{}'],
    ['array', 'false'],
  ])('rejects %s default %s before continuing', (type, input) => {
    const field = component.createFieldGroup({ path: ['value'], type } as any);
    field.get('defaultValue')!.setValue(input);
    component.fields.push(field);
    component.activeStep = 1;
    component.nextStep();
    expect(field.get('defaultValue')!.hasError('defaultValueType')).toBe(true);
    expect(field.get('defaultValue')!.touched).toBe(true);
    expect(component.activeStep).toBe(1);
    expect(component.stepError).toContain('Claims');
    expect(save).not.toHaveBeenCalled();
  });

  it('revalidates defaults on type changes and allows an omitted default', () => {
    const field = component.createFieldGroup({
      path: ['value'],
      type: 'string',
      defaultValue: 'Max',
    });
    expect(field.valid).toBe(true);
    field.get('type')!.setValue('boolean');
    expect(field.get('defaultValue')!.invalid).toBe(true);
    field.get('defaultValue')!.setValue('false');
    expect(field.valid).toBe(true);
    field.get('defaultValue')!.setValue('');
    expect(field.valid).toBe(true);
    expect((component as any).buildFieldsPayload([field.value])[0]).not.toHaveProperty(
      'defaultValue'
    );
  });

  it('asks before a template replaces settings the user changed, and keeps the ID', () => {
    const pid = configs.find((template) => template.name.startsWith('PID'))!;
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    component.form.get('id')!.setValue('my-pid');
    component.form.get('id')!.markAsDirty();

    // Only the ID was entered, which the template keeps: no question.
    component.loadPredefinedConfig(pid);
    expect(confirm).not.toHaveBeenCalled();
    expect(component.form.get('id')!.value).toBe('my-pid');
    expect(component.fields.length).toBeGreaterThan(0);

    component.form.get('lifeTime')!.setValue(60);
    component.form.get('lifeTime')!.markAsDirty();
    component.loadPredefinedConfig(pid);
    expect(confirm).toHaveBeenCalledWith(
      `Load the template "${pid.name}"? It replaces all settings except ID and Description.`
    );
    // Declined: the user's lifetime stays.
    expect(component.form.get('lifeTime')!.value).toBe(60);
    confirm.mockRestore();
  });

  it('keeps the ID and description when the user accepts the template', () => {
    const pid = configs.find((template) => template.name.startsWith('PID'))!;
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    component.form.get('id')!.setValue('my-pid');
    component.form.get('description')!.setValue('Our PID');
    component.form.get('description')!.markAsDirty();
    component.form.get('lifeTime')!.setValue(60);
    component.form.get('lifeTime')!.markAsDirty();

    component.loadPredefinedConfig(pid);

    expect(confirm).toHaveBeenCalledOnce();
    expect(component.form.get('id')!.value).toBe('my-pid');
    expect(component.form.get('description')!.value).toBe('Our PID');
    expect(component.form.get('lifeTime')!.value).not.toBe(60);
    expect(component.fields.length).toBeGreaterThan(0);
    confirm.mockRestore();
  });

  it('asks before a template replaces a document applied in JSON View', () => {
    const pid = configs.find((template) => template.name.startsWith('PID'))!;
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    (component as any).dialog = {
      open: () => ({ afterClosed: () => of({ ...pid.config, id: 'from-json', lifeTime: 120 }) }),
    };

    component.viewAsJson();
    expect(component.form.get('lifeTime')!.value).toBe(120);
    component.loadPredefinedConfig(pid);

    expect(confirm).toHaveBeenCalledOnce();
    expect(component.form.get('lifeTime')!.value).toBe(120);
    confirm.mockRestore();
  });

  it('keeps a date format through the form and checks the default against it', () => {
    const field = component.createFieldGroup({
      path: ['birth_date'],
      type: 'string',
      format: 'date',
      defaultValue: '1964-08-12',
    });
    expect(field.valid).toBe(true);
    expect((component as any).buildFieldsPayload([field.value])[0].format).toBe('date');

    field.get('defaultValue')!.setValue('1964-02-30');
    expect(field.get('defaultValue')!.getError('defaultValueType')).toContain('YYYY-MM-DD');
    field.get('format')!.setValue('');
    expect(field.valid).toBe(true);
    expect((component as any).buildFieldsPayload([field.value])[0]).not.toHaveProperty('format');
  });

  it('drops the format when the claim is no longer a string', () => {
    const field = component.createFieldGroup({
      path: ['issued'],
      type: 'string',
      format: 'date-time',
    });
    field.get('type')!.setValue('integer');
    expect(field.get('format')!.value).toBe('');
    expect((component as any).buildFieldsPayload([field.value])[0]).not.toHaveProperty('format');
  });

  it('keeps the constraints of the PID template through the form', () => {
    const pid = configs.find((template) => template.name.startsWith('PID'))!;
    component.loadPredefinedConfig(pid);
    const fields: ClaimFieldDefinitionDto[] = (component as any).buildConfigurationPayload().fields;
    const byPath = (path: string) => fields.find((field) => field.path.join('.') === path);

    expect(byPath('birthdate')?.constraints).toEqual({ pattern: String.raw`^\d{4}-\d{2}-\d{2}$` });
    expect(byPath('nationalities')?.constraints).toEqual({
      items: { type: 'string', title: 'Nationality' },
    });
    expect(byPath('family_name')).not.toHaveProperty('constraints');
  });

  it('says in the claim header whether the claim has a default value', () => {
    const field = component.createFieldGroup({ path: ['country'], type: 'string' });
    expect(component.hasDefaultValue(field)).toBe(false);

    field.get('defaultValue')!.setValue('NL');
    expect(component.hasDefaultValue(field)).toBe(true);

    field.get('defaultValue')!.setValue('  ');
    expect(component.hasDefaultValue(field)).toBe(false);
  });

  it('saves edited constraints, omits cleared ones and refuses ones that are not an object', () => {
    const field = component.createFieldGroup({
      path: ['code'],
      type: 'string',
      constraints: { pattern: '^[A-Z]+$' },
    });
    expect(component.hasConstraints(field)).toBe(true);
    const constraints = field.get('constraints')!;

    constraints.setValue('{ "pattern": "^[A-Z]{2}$", "maxLength": 2 }');
    expect(field.valid).toBe(true);
    expect((component as any).buildFieldsPayload([field.value])[0].constraints).toEqual({
      pattern: '^[A-Z]{2}$',
      maxLength: 2,
    });

    constraints.setValue('{ "pattern": ');
    expect(constraints.getError('constraints')).toContain('Enter valid JSON: ');
    constraints.setValue('["pattern"]');
    expect(constraints.getError('constraints')).toContain('Enter a JSON object');

    constraints.setValue('  ');
    expect(field.valid).toBe(true);
    expect(component.hasConstraints(field)).toBe(false);
    expect((component as any).buildFieldsPayload([field.value])[0]).not.toHaveProperty(
      'constraints'
    );
  });

  it('every template loads with valid claim fields that issuance can compile', () => {
    for (const template of configs) {
      component.loadPredefinedConfig(template);
      expect(component.fields.valid, template.name).toBe(true);
      const { fields } = (component as any).buildConfigurationPayload();
      expect(claimSchemaError(fields), template.name).toBeUndefined();
    }
  });

  it('refuses a constraint keyword outside the allow-list at the field', () => {
    basics();
    component.displayConfigs.at(0).patchValue({ name: 'Membership', description: 'Member card' });
    const field = component.createFieldGroup({
      path: ['code'],
      type: 'string',
      constraints: JSON.parse('{ "patern": "^[A-Z]+$" }'),
    });
    component.fields.push(field);
    component.toggleGuidedMode();

    component.submitCredential();
    expect(save).not.toHaveBeenCalled();
    expect(component.activeStep).toBe(1);
    expect(field.get('constraints')?.getError('constraints')).toContain(
      'Not a supported JSON Schema keyword: patern.'
    );
    field.get('constraints')?.setValue('{ "items": { "type": "string", "widget": {} } }');
    expect(field.get('constraints')?.getError('constraints')).toContain(
      'Not a supported JSON Schema keyword: items › widget.'
    );
  });

  it('does not save constraints that issuance could not compile', () => {
    const snackBar = (component as any).snackBar;
    basics();
    component.displayConfigs.at(0).patchValue({ name: 'Membership', description: 'Member card' });
    component.fields.push(
      component.createFieldGroup({
        path: ['code'],
        type: 'string',
        constraints: { pattern: '^[' },
      })
    );
    component.toggleGuidedMode();

    component.submitCredential();
    expect(save).not.toHaveBeenCalled();
    expect(component.activeStep).toBe(1);
    expect(snackBar.open).toHaveBeenCalledWith(
      expect.stringMatching(
        /^Issuance could not use the claim constraints: Invalid regular expression/
      ),
      'Close',
      expect.anything()
    );
    expect(component.loading).toBe(false);
  });

  it('opens the claim whose constraints do not parse instead of the JSON view', () => {
    const open = vi.fn();
    (component as any).dialog = { open };
    basics();
    component.submitCredential();
    const field = component.createFieldGroup({ path: ['code'], type: 'string' });
    component.fields.push(field);
    field.get('constraints')!.setValue('{ "pattern": ');

    expect(() => component.viewAsJson()).not.toThrow();
    expect(open).not.toHaveBeenCalled();
    expect(component.activeStep).toBe(1);
    expect(component.expandedFields.has(field)).toBe(true);
    expect(field.get('constraints')!.touched).toBe(true);
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('keeps relative mDOC field paths and stores namespace separately', () => {
    component.form.get('format')?.setValue('mso_mdoc');
    component.form.get('docType')?.setValue('eu.europa.ec.eudi.pid.1');

    const fieldGroup = component.createFieldGroup({
      path: ['given_name'],
      namespace: 'eu.europa.ec.eudi.pid.1',
      type: 'string',
      defaultValue: 'ERIKA',
    } as any);

    expect(fieldGroup.get('path')?.value).toBe('given_name');
    expect(fieldGroup.get('namespace')?.value).toBe('eu.europa.ec.eudi.pid.1');

    const payload = (component as any).buildFieldsPayload([
      {
        path: 'given_name',
        namespace: 'eu.europa.ec.eudi.pid.1',
        type: 'string',
        defaultValue: 'ERIKA',
        mandatory: true,
      },
    ]);

    expect(payload).toEqual([
      {
        path: ['given_name'],
        namespace: 'eu.europa.ec.eudi.pid.1',
        type: 'string',
        mandatory: true,
        disclosable: false,
        defaultValue: 'ERIKA',
      },
    ]);
  });

  it('supports nested mDOC paths using the shared field model', () => {
    component.form.get('format')?.setValue('mso_mdoc');

    const payload = (component as any).buildFieldsPayload([
      {
        path: 'org.iso.18013.5.1.given_name',
        namespace: 'eu.europa.ec.eudi.mdl.1',
        type: 'string',
      },
    ]);

    expect(payload).toEqual([
      {
        path: ['org', 'iso', 18013, 5, 1, 'given_name'],
        namespace: 'eu.europa.ec.eudi.mdl.1',
        type: 'string',
        mandatory: false,
        disclosable: false,
      },
    ]);
  });

  it('does not auto-fill mDOC namespace from docType', () => {
    component.form.get('format')?.setValue('mso_mdoc');
    component.form.get('docType')?.setValue('eu.europa.ec.eudi.mdl.1');

    const fieldGroup = component.createFieldGroup({
      path: ['given_name'],
      type: 'string',
    } as any);

    expect(fieldGroup.get('namespace')?.value).toBe('');
  });

  it('preserves array child wildcard paths when nesting and flattening field definitions', () => {
    const payload = (component as any).buildFieldsPayload([
      {
        path: 'nationalities',
        type: 'array',
        mandatory: true,
      },
      {
        path: 'nationalities.*',
        type: 'string',
        defaultValue: 'DE',
      },
    ]);

    expect(payload).toEqual([
      {
        path: ['nationalities'],
        type: 'array',
        mandatory: true,
        disclosable: false,
        children: [
          {
            path: [null],
            type: 'string',
            defaultValue: 'DE',
            mandatory: false,
            disclosable: false,
          },
        ],
      },
    ]);

    const flat = (component as any).flattenFieldDefinitionsForForm(payload);
    expect(flat).toHaveLength(2);
    expect(flat[0].path).toEqual(['nationalities']);
    expect(flat[1].path).toEqual(['nationalities', null]);
  });
});

describe('CredentialConfigCreateComponent editing', () => {
  it('hides the form and saves nothing when the configuration to edit cannot be loaded', async () => {
    const update = vi.fn();
    const component = new CredentialConfigCreateComponent(
      {
        getConfig: vi.fn().mockRejectedValue({ statusCode: 403, message: 'Forbidden resource' }),
        updateConfiguration: update,
        saveConfiguration: update,
      } as any,
      { navigate: vi.fn() } as any,
      { snapshot: { params: { id: 'pid' }, queryParamMap: convertToParamMap({}) } } as any,
      { open: vi.fn() } as any,
      {} as any,
      { loadConfigurations: vi.fn().mockResolvedValue([]) } as any,
      { getConfig: vi.fn().mockResolvedValue(null) } as any,
      { getTenantId: () => 'tenant' } as any,
      { get: () => ({ destroyed: true }) } as any,
      { getAll: vi.fn().mockResolvedValue([]) } as any
    );

    component.ngOnInit();
    await vi.waitFor(() => expect(component.loadingConfig).toBe(false));

    expect(component.create).toBe(false);
    expect(component.loadError).toBe('Failed to load credential config: Forbidden resource');
    component.onSubmit();
    expect(update).not.toHaveBeenCalled();
  });
});

describe('CredentialConfigCreateComponent copying', () => {
  afterEach(() => vi.restoreAllMocks());

  const source = {
    id: 'pid',
    description: 'Person identification',
    keyChainId: 'issuer-key',
    vct: 'urn:eudi:pid:1',
    config: { format: 'dc+sd-jwt', display: [{ name: 'PID', locale: 'en-US' }] },
    fields: [],
  };

  function opened(
    route: { params: Record<string, string>; data?: Record<string, unknown> },
    getConfig: () => Promise<unknown> = vi.fn().mockResolvedValue(source),
    existing: string[] = [],
    loadConfigurations?: () => Promise<unknown>
  ) {
    const saveConfiguration = vi.fn().mockResolvedValue({});
    const updateConfiguration = vi.fn().mockResolvedValue({});
    const router = { navigate: vi.fn() };
    const component = new CredentialConfigCreateComponent(
      {
        getConfig,
        loadConfigurations:
          loadConfigurations ?? vi.fn().mockResolvedValue(existing.map((id) => ({ id }))),
        saveConfiguration,
        updateConfiguration,
      } as any,
      router as any,
      {
        snapshot: { ...route, queryParamMap: convertToParamMap({}) },
      } as any,
      { open: vi.fn() } as any,
      {} as any,
      { loadConfigurations: vi.fn().mockResolvedValue([]) } as any,
      { getConfig: vi.fn().mockResolvedValue(null) } as any,
      { getTenantId: () => 'tenant' } as any,
      { get: () => ({ destroyed: true }) } as any,
      { getAll: vi.fn().mockResolvedValue([]) } as any
    );
    return { component, router, saveConfiguration, updateConfiguration };
  }

  const copying = (existing: string[] = [], loadConfigurations?: () => Promise<unknown>) =>
    opened(
      { params: { id: 'pid' }, data: { copy: true } },
      undefined,
      existing,
      loadConfigurations
    );

  it('starts from the source config with an editable ID ending in -copy', async () => {
    const { component } = copying();

    component.ngOnInit();
    await vi.waitFor(() => expect(component.loadingConfig).toBe(false));

    expect(component.copyMode).toBe(true);
    expect(component.create).toBe(true);
    expect(component.form.get('id')?.enabled).toBe(true);
    expect(component.form.get('id')?.value).toBe('pid-copy');
    expect(component.form.get('description')?.value).toBe('Person identification');
    expect(component.form.get('vctString')?.value).toBe('urn:eudi:pid:1');
  });

  it('picks the next free ID, since creating with a taken ID replaces that config', async () => {
    const { component } = copying(['pid', 'pid-copy', 'pid-copy-2']);

    component.ngOnInit();
    await vi.waitFor(() => expect(component.loadingConfig).toBe(false));

    expect(component.form.get('id')?.value).toBe('pid-copy-3');
    expect(component.copySourceId).toBe('pid');
  });

  it('refuses an ID that is taken, since the backend refuses to create it', async () => {
    const { component, saveConfiguration } = copying(['pid', 'pid-v2']);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    component.ngOnInit();
    await vi.waitFor(() => expect(component.loadingConfig).toBe(false));

    component.form.get('id')?.setValue('pid-v2');
    expect(component.form.get('id')?.hasError('taken')).toBe(true);
    component.onSubmit();
    expect(saveConfiguration).not.toHaveBeenCalled();

    component.form.get('id')?.setValue('pid-v3');
    expect(component.form.get('id')?.valid).toBe(true);
  });

  it('suggests <id>-copy when the list of configs cannot be loaded', async () => {
    const { component } = copying([], vi.fn().mockRejectedValue(new Error('offline')));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    component.ngOnInit();
    await vi.waitFor(() => expect(component.loadingConfig).toBe(false));

    expect(component.form.get('id')?.value).toBe('pid-copy');
    expect(component.takenIdsUnknown).toBe(true);
  });

  it("creates a new config under the form's ID and opens its page", async () => {
    const { component, router, saveConfiguration, updateConfiguration } = copying();
    component.ngOnInit();
    await vi.waitFor(() => expect(component.loadingConfig).toBe(false));
    component.form.get('id')?.setValue('pid-v2');

    component.onSubmit();

    await vi.waitFor(() => expect(router.navigate).toHaveBeenCalled());
    expect(updateConfiguration).not.toHaveBeenCalled();
    expect(saveConfiguration).toHaveBeenCalledOnce();
    expect(saveConfiguration.mock.lastCall?.[0]).toMatchObject({
      id: 'pid-v2',
      description: 'Person identification',
      keyChainId: 'issuer-key',
      vct: 'urn:eudi:pid:1',
    });
    expect(router.navigate.mock.lastCall?.[0]).toEqual(['../../', 'pid-v2']);
  });

  it('edits, not copies, a config whose ID is "copy"', async () => {
    const { component, saveConfiguration, updateConfiguration } = opened(
      { params: { id: 'copy' } },
      vi.fn().mockResolvedValue({ ...source, id: 'copy' })
    );

    component.ngOnInit();
    await vi.waitFor(() => expect(component.loadingConfig).toBe(false));

    expect(component.copyMode).toBe(false);
    expect(component.create).toBe(false);
    expect(component.form.get('id')?.disabled).toBe(true);
    component.onSubmit();
    await vi.waitFor(() => expect(updateConfiguration).toHaveBeenCalledOnce());
    expect(updateConfiguration.mock.lastCall?.[0]).toBe('copy');
    expect(saveConfiguration).not.toHaveBeenCalled();
  });

  for (const data of [{ copy: true }, {}]) {
    it(`goes to the list when the config is missing (${data.copy ? 'copy' : 'edit'})`, async () => {
      const { component, router, saveConfiguration } = opened(
        { params: { id: 'gone' }, data },
        vi.fn().mockResolvedValue(null)
      );

      component.ngOnInit();
      await vi.waitFor(() => expect(router.navigate).toHaveBeenCalled());

      expect(router.navigate.mock.lastCall?.[0]).toEqual(['../../']);
      expect(saveConfiguration).not.toHaveBeenCalled();
    });
  }

  it('hides the form and creates nothing when the config to copy cannot be loaded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { component, saveConfiguration } = opened(
      { params: { id: 'pid' }, data: { copy: true } },
      vi.fn().mockRejectedValue({ statusCode: 403, message: 'Forbidden resource' })
    );

    component.ngOnInit();
    await vi.waitFor(() => expect(component.loadingConfig).toBe(false));

    expect(component.loadError).toBe('Failed to load credential config: Forbidden resource');
    expect(component.copySourceId).toBe('');
    component.onSubmit();
    expect(saveConfiguration).not.toHaveBeenCalled();
  });

  it('starts the copy once a retry loads the source', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const getConfig = vi
      .fn()
      .mockRejectedValueOnce({ statusCode: 500, message: 'Internal server error' })
      .mockResolvedValue(source);
    const { component } = opened({ params: { id: 'pid' }, data: { copy: true } }, getConfig);
    component.ngOnInit();
    await vi.waitFor(() => expect(component.loadError).not.toBe(''));

    component.loadConfigForEdit();
    await vi.waitFor(() => expect(component.loadingConfig).toBe(false));

    expect(component.loadError).toBe('');
    expect(component.form.get('id')?.value).toBe('pid-copy');
    expect(component.form.get('id')?.enabled).toBe(true);
  });
});

describe('CredentialConfigCreateComponent retry', () => {
  afterEach(() => vi.restoreAllMocks());

  it('moves focus to the heading only after a retry loads the configuration', async () => {
    const stored = { id: 'pid', description: 'PID', vct: 'urn:pid' };
    const getConfig = vi
      .fn()
      .mockResolvedValueOnce(stored)
      .mockRejectedValueOnce({ statusCode: 500, message: 'Unavailable' })
      .mockResolvedValue(stored);
    vi.spyOn(client, 'get').mockResolvedValue({ data: [] } as any);
    await TestBed.configureTestingModule({
      imports: [CredentialConfigCreateComponent],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { params: { id: 'pid' }, queryParamMap: convertToParamMap({}) } },
        },
        { provide: CredentialConfigService, useValue: { getConfig } },
        { provide: MatSnackBar, useValue: { open: vi.fn() } },
        { provide: MatDialog, useValue: { open: vi.fn() } },
        {
          provide: PresentationManagementService,
          useValue: { loadConfigurations: vi.fn().mockResolvedValue([]) },
        },
        {
          provide: FrontendConfigService,
          useValue: { getConfig: vi.fn().mockResolvedValue(null) },
        },
        {
          provide: JwtService,
          useValue: { getTenantId: () => 'tenant', canUseConfigPortability: () => false },
        },
        {
          provide: ConfigOwnershipService,
          useValue: { get: vi.fn().mockResolvedValue(undefined) },
        },
      ],
    })
      .overrideComponent(EditorComponent, { set: { template: '' } })
      .compileComponents();
    const fixture = TestBed.createComponent(CredentialConfigCreateComponent);
    const component = fixture.componentInstance;

    await expectHeadingFocusOnlyAfterRetry(
      fixture,
      () => component.loadConfigForEdit(),
      () => !component.loadingConfig,
      'h1'
    );
  });
});

describe('CredentialConfigCreateComponent JSON View', () => {
  function editor(params: Record<string, string>, service: Record<string, unknown>) {
    const open = vi.fn(() => ({ afterClosed: () => EMPTY }));
    const component = new CredentialConfigCreateComponent(
      service as any,
      { navigate: vi.fn() } as any,
      { snapshot: { params, queryParamMap: convertToParamMap({}) } } as any,
      { open: vi.fn() } as any,
      { open } as any,
      { loadConfigurations: vi.fn().mockResolvedValue([]) } as any,
      { getConfig: vi.fn().mockResolvedValue(null) } as any,
      { getTenantId: () => 'tenant' } as any,
      { get: () => ({ destroyed: true }) } as any,
      { getAll: vi.fn().mockResolvedValue([]) } as any
    );
    return { component, open };
  }

  it('takes a configuration file, which keeps the ID of an edited config', () => {
    const dialogConfig = (create: boolean) => {
      const { component, open } = editor({ id: 'pid' }, {});
      component.create = create;
      component.viewAsJson();
      return (open.mock.calls[0] as unknown[])[1];
    };

    expect(dialogConfig(false)).toMatchObject({
      data: {
        resource: { kind: 'CredentialConfig', id: 'pid' },
        settingsNotInForm: credentialSettingsNotInForm,
      },
    });
    // A copy takes the ID of the file, as a new config does.
    expect(dialogConfig(true)).toMatchObject({
      data: { resource: { kind: 'CredentialConfig', id: undefined } },
    });
  });

  it('keeps the allowed authorization servers of an edited config', async () => {
    const getConfig = vi.fn().mockResolvedValue({
      id: 'pid',
      vct: 'urn:pid',
      config: { format: 'dc+sd-jwt', display: [{ name: 'PID', locale: 'en-US' }] },
      authorizationServers: ['keycloak'],
    });
    const { component } = editor({ id: 'pid' }, { getConfig });

    component.loadConfigForEdit();
    await vi.waitFor(() => expect(component.loadingConfig).toBe(false));

    // An empty control would be saved as null and remove the list unnoticed.
    expect(component.form.get('authorizationServers')?.value).toEqual(['keycloak']);
    expect((component as any).buildConfigurationPayload().authorizationServers).toEqual([
      'keycloak',
    ]);
  });

  it('opens only with the loaded configuration and says why it waits', async () => {
    const getConfig = vi
      .fn()
      .mockRejectedValueOnce({ statusCode: 500, message: 'Unavailable' })
      .mockResolvedValue({ id: 'pid', description: 'PID', vct: 'urn:pid' });
    const { component, open } = editor({ id: 'pid' }, { getConfig });

    component.loadConfigForEdit();
    expect(component.jsonViewUnavailableReason).toBe('Wait until the credential config has loaded');
    // The button stays clickable while it cannot be used, so the handler checks again.
    component.viewAsJson();
    await vi.waitFor(() => expect(component.loadingConfig).toBe(false));
    expect(component.jsonViewUnavailableReason).toBe(
      'Retry loading the credential config before opening JSON View'
    );
    component.viewAsJson();
    expect(open).not.toHaveBeenCalled();

    component.loadConfigForEdit();
    await vi.waitFor(() => expect(component.loadingConfig).toBe(false));
    expect(component.jsonViewUnavailableReason).toBe('');
    component.viewAsJson();
    expect(open).toHaveBeenCalledOnce();
  });

  it('opens right away when creating a configuration, but not while it saves', async () => {
    let rejectSave!: (error: unknown) => void;
    const saveConfiguration = vi.fn(() => new Promise((_, reject) => (rejectSave = reject)));
    const getConfig = vi.fn();
    const { component, open } = editor({}, { getConfig, saveConfiguration });

    component.ngOnInit();
    expect(getConfig).not.toHaveBeenCalled();
    expect(component.loadingConfig).toBe(false);
    expect(component.jsonViewUnavailableReason).toBe('');
    component.viewAsJson();
    expect(open).toHaveBeenCalledOnce();

    // A successful save leaves the screen, so the dialog would stay open over the next one.
    component.form.patchValue({ id: 'member', description: 'Membership', vctString: 'urn:member' });
    component.displayConfigs.at(0).patchValue({ name: 'Membership', description: 'Member card' });
    for (let i = 0; i < 5; i++) component.submitCredential();
    expect(saveConfiguration).toHaveBeenCalledOnce();
    expect(component.jsonViewUnavailableReason).toBe(
      'Wait until the credential config has been saved'
    );
    component.viewAsJson();
    expect(open).toHaveBeenCalledOnce();
    rejectSave({ statusCode: 500, message: 'Unavailable' });
    await vi.waitFor(() => expect(component.loading).toBe(false));
    expect(component.jsonViewUnavailableReason).toBe('');
  });
});

describe('CredentialConfigCreateComponent Save', () => {
  afterEach(() => vi.restoreAllMocks());

  /** Renders the create form with a configuration that can be saved; the save never answers. */
  async function render(
    query: Record<string, string> = {},
    save: ReturnType<typeof vi.fn> = vi.fn(() => new Promise(() => undefined))
  ) {
    vi.spyOn(client, 'get').mockResolvedValue({ data: [] } as any);
    await TestBed.configureTestingModule({
      imports: [CredentialConfigCreateComponent],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { params: {}, queryParamMap: convertToParamMap(query) } },
        },
        { provide: CredentialConfigService, useValue: { saveConfiguration: save } },
        { provide: MatSnackBar, useValue: { open: vi.fn() } },
        { provide: MatDialog, useValue: { open: vi.fn() } },
        {
          provide: PresentationManagementService,
          useValue: { loadConfigurations: vi.fn().mockResolvedValue([]) },
        },
        {
          provide: FrontendConfigService,
          useValue: { getConfig: vi.fn().mockResolvedValue(null) },
        },
        { provide: JwtService, useValue: { getTenantId: () => 'tenant' } },
        {
          provide: ConfigOwnershipService,
          useValue: { get: vi.fn().mockResolvedValue(undefined) },
        },
      ],
    })
      .overrideComponent(EditorComponent, { set: { template: '' } })
      .compileComponents();
    const fixture = TestBed.createComponent(CredentialConfigCreateComponent);
    const component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    component.form.patchValue({ id: 'member', description: 'Membership', vctString: 'urn:member' });
    component.displayConfigs.at(0).patchValue({ name: 'Membership', description: 'Member card' });
    return { fixture, component, save };
  }

  it('shows only the return card once the config was created for a form in another tab', async () => {
    const { fixture, component } = await render({ from: 'form' }, vi.fn().mockResolvedValue({}));
    component.toggleGuidedMode();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;

    element.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await vi.waitFor(() => expect(component.createdForForm).not.toBeNull());
    fixture.detectChanges();

    expect(element.querySelector('h3')?.textContent).toBe('Credential config "member" created');
    expect(element.querySelector('a[href="/credential-config/member"]')?.textContent).toContain(
      'Open credential config'
    );
    expect(element.querySelector('button[type="submit"]')).toBeNull();
    expect(element.textContent).not.toContain('JSON View');
    expect(element.textContent).not.toContain('Show all settings');
  });

  it('waits while the configuration is saved: a second click sends nothing', async () => {
    const { fixture, component, save } = await render();
    component.toggleGuidedMode();
    fixture.detectChanges();
    const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      'button[type="submit"]'
    )!;
    expectAvailable(fixture, button);

    button.click();
    fixture.detectChanges();
    button.click();
    fixture.detectChanges();

    expect(save).toHaveBeenCalledOnce();
    expectUnavailable(fixture, button, 'Saving the credential config…');
  });

  it('steps back while idle and keeps Back focusable while the configuration is saved', async () => {
    const { fixture, component, save } = await render();
    component.activeStep = 4;
    component.furthestStep = 4;
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const back = [...element.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent?.trim() === 'Back'
    )!;
    expectAvailable(fixture, back);
    back.click();
    expect(component.activeStep).toBe(3);
    component.activeStep = 4;
    fixture.detectChanges();

    element.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    fixture.detectChanges();
    back.click();
    fixture.detectChanges();

    expect(save).toHaveBeenCalledOnce();
    expect(component.activeStep).toBe(4);
    expectUnavailable(fixture, back, 'Saving the credential config…');
  });
});
