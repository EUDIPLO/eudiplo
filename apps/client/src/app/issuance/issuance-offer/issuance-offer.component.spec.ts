import { ApplicationRef } from '@angular/core';
import { JwtService } from '../../services/jwt.service';
import { effectiveRoles } from '../../services/role-grants';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { MatAutocompleteTrigger } from '@angular/material/autocomplete';
import { MatDialog } from '@angular/material/dialog';
import { By } from '@angular/platform-browser';
import { MatSnackBar } from '@angular/material/snack-bar';
import { provideRouter, Router } from '@angular/router';
import { provideFormlyCore } from '@ngx-formly/core';
import { withFormlyMaterial } from '@ngx-formly/material';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { IssuanceOfferComponent } from './issuance-offer.component';
import { AttributeProviderService } from '../attribute-provider/attribute-provider.service';
import { CredentialConfigService } from '../credential-config/credential-config.service';
import { IssuanceConfigService } from '../issuance-config/issuance-config.service';
import { ArrayTypeComponent } from '../../types/array.type';
import { ObjectTypeComponent } from '../../types/object.type';
import { expectAvailable, expectUnavailable } from '../../common/unavailable-action.testing';

function buildMdocConfig() {
  return {
    id: 'pid',
    config: {
      format: 'mso_mdoc',
      docType: 'eu.europa.ec.eudi.pid.1',
    },
    fields: [
      {
        path: ['eu.europa.ec.eudi.pid.1', 'given_name'],
        type: 'string',
        mandatory: true,
        defaultValue: 'Ada',
      },
      {
        path: ['eu.europa.ec.eudi.pid.1', 'family_name'],
        type: 'string',
        mandatory: true,
      },
    ],
  };
}

describe('IssuanceOfferComponent', () => {
  let component: IssuanceOfferComponent;
  let fixture: ComponentFixture<IssuanceOfferComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [IssuanceOfferComponent],
      providers: [
        provideFormlyCore([
          ...withFormlyMaterial(),
          {
            types: [
              { name: 'array', component: ArrayTypeComponent },
              { name: 'object', component: ObjectTypeComponent },
            ],
          },
        ]),
        {
          provide: IssuanceConfigService,
          useValue: {
            getConfig: vi.fn().mockResolvedValue({
              authorizationServers: [{ type: 'built-in', id: 'issuer-built-in' }],
            }),
            getOffer: vi.fn().mockResolvedValue({ session: 'session-id', uri: 'uri' }),
          },
        },
        {
          provide: CredentialConfigService,
          useValue: {
            loadConfigurations: vi.fn().mockResolvedValue([]),
          },
        },
        {
          provide: AttributeProviderService,
          useValue: {
            getAll: vi.fn().mockResolvedValue([]),
          },
        },
        { provide: MatSnackBar, useValue: { open: vi.fn() } },
        provideRouter([]),
        { provide: MatDialog, useValue: { open: vi.fn() } },
      ],
    }).compileComponents();

    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    // A caller who can use the form and every other issuance page.
    vi.spyOn(TestBed.inject(JwtService), 'hasRole').mockReturnValue(true);
    fixture = TestBed.createComponent(IssuanceOfferComponent);
    component = fixture.componentInstance;
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  describe('disabled credential configs', () => {
    const config = (id: string, disabled = false) =>
      ({ id, config: { format: 'dc+sd-jwt', display: [] }, fields: [], disabled }) as any;

    async function render(configs: any[]): Promise<HTMLElement> {
      vi.mocked(TestBed.inject(CredentialConfigService).loadConfigurations).mockResolvedValue(
        configs
      );
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      return fixture.nativeElement as HTMLElement;
    }

    it('leaves disabled configs out of the form', async () => {
      await render([config('pid'), config('mdl', true)]);
      expect(component.credentialConfigs.map((c) => c.id)).toEqual(['pid']);
      expect(component.disabledCredentialConfigIds).toEqual(['mdl']);
    });

    it('says that every config is disabled instead of offering to create one', async () => {
      const page = await render([config('pid', true)]);
      expect(page.textContent).toContain('All credential configs are disabled');
      expect(page.textContent).not.toContain('No credential configs available');
    });

    it('leaves disabled or deleted configs out of a recreated offer and names them', async () => {
      history.replaceState(
        {
          offerRequest: {
            flow: 'pre_authorized_code',
            credentialConfigurationIds: ['pid', 'mdl', 'gone'],
          },
        },
        ''
      );
      try {
        const page = await render([config('pid'), config('mdl', true)]);
        await vi.waitFor(() =>
          expect(component.unavailableOfferConfigIds).toEqual(['mdl', 'gone'])
        );
        expect(component.credentialStepForm.value.credentialConfigurationIds).toEqual(['pid']);
        fixture.detectChanges();
        expect(page.querySelector('[role="note"]')?.textContent).toContain(
          'Not offered again: mdl, gone'
        );
      } finally {
        history.replaceState(null, '');
      }
    });
  });

  describe('load failure', () => {
    async function render(): Promise<HTMLElement> {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      return fixture.nativeElement;
    }

    it('shows why the form could not be loaded instead of a form without credential configs, and loads it on Retry', async () => {
      const load = vi.mocked(TestBed.inject(CredentialConfigService).loadConfigurations);
      load.mockRejectedValue({ statusCode: 403, message: 'Forbidden resource' });
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const page = await render();

      const error = page.querySelector('app-load-error')!;
      expect(error.textContent).toContain(
        'Failed to load the credential configs and issuer settings: Forbidden resource'
      );
      expect(page.querySelector('mat-stepper')).toBeNull();
      expect(page.textContent).not.toContain('No credential configs available');

      load.mockResolvedValue([]);
      const retry = page.querySelector<HTMLButtonElement>('app-load-error button')!;
      retry.focus();
      retry.click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        TestBed.inject(ApplicationRef).tick();
        expect(page.querySelector('app-load-error')).toBeNull();
        // The focused Retry is gone with its card, so the page heading takes the focus.
        expect(document.activeElement).toBe(page.querySelector('h1'));
      });
      expect(page.querySelector('mat-stepper')).not.toBeNull();
    });

    it('opens a recreated offer on its last step once the data is loaded', async () => {
      history.replaceState(
        { offerRequest: { flow: 'pre_authorized_code', credentialConfigurationIds: [] } },
        ''
      );
      try {
        await render();
        // The stepper is not rendered while the data loads; the prefill must still find it.
        await vi.waitFor(() =>
          expect(component.stepper?.selectedIndex).toBe(component.stepper.steps.length - 1)
        );
      } finally {
        history.replaceState(null, '');
      }
    });

    it('loads the form for issuance:offer alone, which includes issuance:read', async () => {
      vi.mocked(TestBed.inject(JwtService).hasRole).mockImplementation((role) =>
        [role].flat().some((r) => effectiveRoles(['issuance:offer']).includes(r))
      );

      const page = await render();

      expect(page.querySelector('mat-stepper')).not.toBeNull();
      expect(TestBed.inject(CredentialConfigService).loadConfigurations).toHaveBeenCalled();
      expect(TestBed.inject(IssuanceConfigService).getConfig).toHaveBeenCalled();
    });
  });

  describe('flow tiles', () => {
    async function render(): Promise<HTMLElement> {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      return fixture.nativeElement;
    }

    const flows = [
      ['pre_authorized_code', 'Pre-Authorized Code', 'Claims are provided upfront.'],
      [
        'authorization_code_external',
        'Authorization Code (External AS)',
        'User authentication is handled by an external Authorization Server.',
      ],
      [
        'authorization_code_iae',
        'Authorization Code (IAE)',
        'User authentication is handled by the built-in Interactive Authorization Endpoint.',
      ],
    ] as const;

    it.each(flows)(
      'makes the %s tile the label of its radio, named by the title',
      async (value, title, description) => {
        const element = await render();
        const input = element.querySelector<HTMLInputElement>(`#flow-${value}-input`);
        expect(input).not.toBeNull();
        expect(input!.closest('label.option-card')!.getAttribute('for')).toBe(
          `flow-${value}-input`
        );

        const text = (attribute: string) =>
          (input!.getAttribute(attribute) ?? '')
            .split(' ')
            .map((id) => element.querySelector(`#${id}`)?.textContent?.trim());
        expect(text('aria-labelledby')).toEqual([title]);
        expect(text('aria-describedby')[0]).toContain(description);
      }
    );

    it('selects the flow when the tile text is clicked', async () => {
      const element = await render();
      element.querySelector<HTMLElement>('#flow-authorization_code_external-description')!.click();
      fixture.detectChanges();

      expect(component.flowStepForm.value.flow).toBe('authorization_code_external');
      expect(
        element.querySelector<HTMLInputElement>('#flow-authorization_code_external-input')!.checked
      ).toBe(true);
    });

    it('highlights only the tile of the selected flow, also after a reset', async () => {
      const element = await render();
      const selected = () =>
        Array.from(element.querySelectorAll('.option-card.selected')).map((tile) =>
          tile.querySelector('.option-label')!.textContent!.trim()
        );
      expect(selected()).toEqual(['Pre-Authorized Code']);

      component.flowStepForm.patchValue({ flow: 'authorization_code_iae' });
      fixture.detectChanges();
      expect(selected()).toEqual(['Authorization Code (IAE)']);

      component.flowStepForm.reset();
      fixture.detectChanges();
      expect(selected()).toEqual([]);
    });
  });

  it('renders mdoc fields without the namespace wrapper and wraps them on submit', async () => {
    const config = buildMdocConfig() as any;
    component.credentialConfigs = [config];

    component.issuanceConfig = {
      authorizationServers: [{ type: 'built-in', id: 'issuer-built-in' }],
    } as any;
    await component.setClaimFormFields(['pid']);

    expect(component.fields).toHaveLength(1);
    expect(component.fields[0].fieldGroup?.some((field) => field.key === 'given_name')).toBe(true);
    expect(
      component.fields[0].fieldGroup?.some((field) => field.key === 'eu.europa.ec.eudi.pid.1')
    ).toBe(false);

    expect(component.elements[0].defaultClaims).toEqual({ given_name: 'Ada' });

    component.flowStepForm.patchValue({ flow: 'pre_authorized_code' });
    component.credentialStepForm.patchValue({ credentialConfigurationIds: ['pid'] });
    component.configStepForm
      .get('claims')
      ?.patchValue({ pid: { given_name: 'Ada', family_name: 'Lovelace' } });
    component.elements[0].claimSource = 'form';

    await component.onSubmit();

    const issuanceConfigService = TestBed.inject(IssuanceConfigService) as any;
    const offerRequest = issuanceConfigService.getOffer.mock.lastCall[0];

    expect(offerRequest.credentialClaims.pid.claims).toEqual({
      'eu.europa.ec.eudi.pid.1': { given_name: 'Ada', family_name: 'Lovelace' },
    });
  });

  it('labels claim inputs with the claim name when the claim has no display label', async () => {
    component.credentialConfigs = [
      {
        id: 'membership',
        config: { format: 'dc+sd-jwt' },
        fields: [
          { path: ['name'], type: 'string', mandatory: true },
          { path: ['member_id'], type: 'string', mandatory: true },
          {
            path: ['level'],
            type: 'string',
            display: [{ locale: 'en-US', name: 'Membership level' }],
          },
          { path: ['address', 'street'], type: 'string' },
        ],
      } as any,
    ];

    await component.setClaimFormFields(['membership']);

    const fieldGroup = component.fields[0].fieldGroup ?? [];
    const labelOf = (key: string) => fieldGroup.find((field) => field.key === key)?.props?.label;
    expect(labelOf('name')).toBe('name');
    expect(labelOf('member_id')).toBe('member_id');
    expect(labelOf('level')).toBe('Membership level');

    // The object keeps its group header and no extra label; its leaves get their own name.
    const address = fieldGroup.find((field) => field.key === 'address');
    expect(address?.props?.label).toBeFalsy();
    expect(address?.fieldGroup?.find((field) => field.key === 'street')?.props?.label).toBe(
      'street'
    );
  });

  it('hints and checks date claims as issuance does', async () => {
    component.credentialConfigs = [
      {
        id: 'pid',
        config: { format: 'dc+sd-jwt' },
        fields: [
          { path: ['birth_date'], type: 'string', format: 'date' },
          { path: ['name'], type: 'string' },
        ],
      } as any,
    ];

    await component.setClaimFormFields(['pid']);

    const fieldGroup = component.fields[0].fieldGroup ?? [];
    const birthDate = fieldGroup.find((field) => field.key === 'birth_date')!;
    expect(birthDate.props?.description).toContain('YYYY-MM-DD');
    const check = (birthDate.validators as any).claimFormat.expression;
    expect(check({ value: '1964-08-12' })).toBe(true);
    expect(check({ value: '12.08.1964' })).toBe(false);
    expect(check({ value: '' })).toBe(true);
    const name = fieldGroup.find((field) => field.key === 'name')!;
    expect(name.validators?.['claimFormat']).toBeUndefined();
  });

  it('offers only the built-in server for the pre-authorized flow', () => {
    component.issuanceConfig = {
      authorizationServers: [
        { type: 'oid4vp', id: 'pid-auth', label: 'PID Auth Server', enabled: true },
        {
          type: 'external',
          id: 'ext-auth',
          issuer: 'https://auth.example.com',
          enabled: true,
        },
        {
          type: 'chained',
          id: 'chained-auth',
          enabled: true,
          upstream: { issuer: 'https://upstream.example.com' },
        },
        { type: 'built-in', id: 'issuer-built-in', enabled: true, label: 'Issuer Local AS' },
      ],
    } as any;

    expect(component.preAuthAuthorizationServerOptions).toEqual([
      { value: 'issuer-built-in', label: 'Issuer Local AS' },
    ]);
    expect(component.authCodeAuthorizationServerOptions).toEqual([
      { value: 'pid-auth', label: 'PID Auth Server' },
      { value: 'ext-auth', label: 'ext-auth' },
      { value: 'chained-auth', label: 'Chained Authorization Server' },
    ]);
  });

  it('offers only the first enabled chained server, the one the API accepts', () => {
    const chained = (id: string, enabled = true) => ({ type: 'chained', id, label: id, enabled });
    component.issuanceConfig = {
      authorizationServers: [chained('off', false), chained('first'), chained('second')],
    } as any;

    expect(component.authCodeAuthorizationServerOptions).toEqual([
      { value: 'first', label: 'first' },
    ]);
  });

  it('defaults pre-authorized flow to the built-in server when another is listed first', () => {
    component.issuanceConfig = {
      authorizationServers: [
        { type: 'external', id: 'ext-auth', issuer: 'https://auth.example.com', enabled: true },
        { type: 'built-in', id: 'issuer-built-in', enabled: true },
      ],
    } as any;

    const defaultServer = (component as any).getDefaultAuthServerForFlow('pre_authorized_code');

    expect(defaultServer).toBe('issuer-built-in');
  });

  it('does not expose authorization servers when none are configured', () => {
    component.issuanceConfig = { authorizationServers: [] } as any;

    expect(component.preAuthAuthorizationServerOptions).toEqual([]);
    expect(component.authCodeAuthorizationServerOptions).toEqual([]);
  });

  it('says why a credential bound to other authorization servers cannot be offered', () => {
    component.issuanceConfig = {
      authorizationServers: [
        { type: 'built-in', id: 'issuer-built-in' },
        { type: 'oid4vp', id: 'pid-login', presentationConfigId: 'pid' },
        { type: 'chained', id: 'keycloak', upstream: {} },
      ],
    } as any;
    component.credentialConfigs = [
      { ...buildMdocConfig(), authorizationServers: ['keycloak'] } as any,
    ];
    component.credentialStepForm.patchValue({ credentialConfigurationIds: ['pid'] });

    // Pre-authorized codes are redeemed by the built-in server only.
    component.flowStepForm.patchValue({ flow: 'pre_authorized_code' });
    const reason =
      '"pid" can only be offered with the authorization server keycloak: choose a flow and server it allows.';
    expect(component.authorizationServerNotAllowedReason).toBe(reason);
    expect(component.generateUnavailableReason).toBe(reason);

    // Without a choice, some server of the flow is allowed; the API uses it.
    component.flowStepForm.patchValue({ flow: 'authorization_code_external' });
    component.configStepForm.patchValue({ authorization_server: '' });
    expect(component.authorizationServerNotAllowedReason).toBe('');
    component.configStepForm.patchValue({ authorization_server: 'pid-login' });
    expect(component.authorizationServerNotAllowedReason).toBe(reason);
    component.configStepForm.patchValue({ authorization_server: 'keycloak' });
    expect(component.authorizationServerNotAllowedReason).toBe('');

    // No flow helps while the only allowed server is disabled or gone.
    component.credentialConfigs = [
      { ...buildMdocConfig(), authorizationServers: ['removed'] } as any,
    ];
    expect(component.authorizationServerNotAllowedReason).toBe(
      '"pid" can only be offered with the authorization server removed, which is disabled or missing in the Issuer Settings.'
    );

    // A configuration without the list can be offered with every server.
    component.credentialConfigs = [buildMdocConfig() as any];
    component.configStepForm.patchValue({ authorization_server: 'pid-login' });
    expect(component.authorizationServerNotAllowedReason).toBe('');
  });

  it('selects the only available attribute provider automatically', async () => {
    component.credentialConfigs = [buildMdocConfig() as any];
    component.availableAttributeProviders = [{ id: 'provider-one' } as any];

    await component.setClaimFormFields(['pid']);

    expect(component.getWebhookFormGroup('pid')?.get('attributeProviderId')?.value).toBe(
      'provider-one'
    );
  });

  it('leaves attribute provider selection empty when multiple providers are available', async () => {
    component.credentialConfigs = [buildMdocConfig() as any];
    component.availableAttributeProviders = [
      { id: 'provider-one' } as any,
      { id: 'provider-two' } as any,
    ];

    await component.setClaimFormFields(['pid']);

    expect(component.getWebhookFormGroup('pid')?.get('attributeProviderId')?.value).toBe('');
  });

  it('auto-selects the only authorization server and excludes built-in for auth code', () => {
    component.issuanceConfig = {
      authorizationServers: [
        { type: 'external', id: 'external-auth', issuer: 'https://auth.example.com' },
        { type: 'built-in', id: 'issuer-built-in' },
      ],
    } as any;

    (component as any).syncAuthorizationServerControl('authorization_code_external');

    expect(component.authCodeAuthorizationServerOptions).toEqual([
      { value: 'external-auth', label: 'external-auth' },
    ]);
    expect(component.configStepForm.get('authorization_server')?.value).toBe('external-auth');
    expect(component.configStepForm.get('authorization_server')?.valid).toBe(true);
  });

  it('requires a valid explicit selection when multiple servers are available', () => {
    component.issuanceConfig = {
      authorizationServers: [
        { type: 'external', id: 'first-auth', issuer: 'https://first.example.com' },
        { type: 'oid4vp', id: 'second-auth' },
      ],
    } as any;

    (component as any).syncAuthorizationServerControl('authorization_code_external');

    expect(component.configStepForm.get('authorization_server')?.value).toBe('');
    expect(component.configStepForm.get('authorization_server')?.invalid).toBe(true);

    component.configStepForm.patchValue({ authorization_server: 'second-auth' });
    expect(component.configStepForm.get('authorization_server')?.valid).toBe(true);
  });

  it('clears a stale authorization server when the flow changes', () => {
    component.issuanceConfig = {
      authorizationServers: [
        { type: 'external', id: 'external-auth', issuer: 'https://auth.example.com' },
        { type: 'built-in', id: 'issuer-built-in' },
      ],
    } as any;
    component.configStepForm.patchValue({ authorization_server: 'issuer-built-in' });

    (component as any).syncAuthorizationServerControl('authorization_code_external');

    expect(component.configStepForm.get('authorization_server')?.value).toBe('external-auth');
  });

  it('submits the built-in server for a pre-authorized offer', async () => {
    component.issuanceConfig = {
      authorizationServers: [
        { type: 'oid4vp', id: 'pid-login' },
        { type: 'built-in', id: 'issuer-built-in' },
      ],
    } as any;
    component.credentialConfigs = [buildMdocConfig() as any];
    await component.setClaimFormFields(['pid']);
    component.credentialStepForm.patchValue({ credentialConfigurationIds: ['pid'] });
    (component as any).syncAuthorizationServerControl('pre_authorized_code');
    component.configStepForm.patchValue({
      claims: { pid: { given_name: 'Ada', family_name: 'Lovelace' } },
    });

    await component.onSubmit();

    const issuanceConfigService = TestBed.inject(IssuanceConfigService) as any;
    expect(issuanceConfigService.getOffer.mock.lastCall[0].authorization_server).toBe(
      'issuer-built-in'
    );
  });

  it.each([
    ['only for the flows that need it', [{ type: 'oid4vp', id: 'pid-login' }], true],
    ['for a disabled one', [{ type: 'built-in', id: 'b', enabled: false }], true],
    ['not with an enabled one', [{ type: 'built-in', id: 'b' }], false],
  ])('says that the built-in server is missing: %s', async (_, authorizationServers, missing) => {
    vi.mocked(TestBed.inject(IssuanceConfigService).getConfig).mockResolvedValue({
      authorizationServers,
    } as any);
    fixture.detectChanges();
    await fixture.whenStable();

    for (const [flow, needed] of [
      ['pre_authorized_code', true],
      ['authorization_code_iae', true],
      ['authorization_code_external', false],
    ] as const) {
      component.flowStepForm.patchValue({ flow });
      fixture.detectChanges();
      expect(
        fixture.nativeElement.textContent.includes('needs the built-in authorization server'),
        flow
      ).toBe(missing && needed);
    }
  });

  it.each([
    ['issuance:manage', true],
    ['issuance:offer', false],
  ])('warns %s about a selected external server without a binding claim', async (_, manages) => {
    vi.mocked(TestBed.inject(JwtService).hasRole).mockReturnValue(manages);
    const external = { type: 'external', issuer: 'https://auth.example.com' };
    vi.mocked(TestBed.inject(IssuanceConfigService).getConfig).mockResolvedValue({
      authorizationServers: [
        { ...external, id: 'unbound' },
        {
          ...external,
          id: 'bound',
          sessionBinding: { method: 'access_token_claim', claim: 'issuer_state' },
        },
        { type: 'chained', id: 'chained' },
      ],
    } as any);
    fixture.detectChanges();
    await fixture.whenStable();
    component.flowStepForm.patchValue({ flow: 'authorization_code_external' });

    const warning = () => {
      fixture.detectChanges();
      return (fixture.nativeElement as HTMLElement).querySelector('.server-warning')!;
    };
    expect(component.configStepForm.value.authorization_server).toBe('unbound');
    expect(warning().textContent).toContain('No session binding claim');
    // In a new tab, as leaving the page loses the offer that is being filled in.
    expect(!!warning().querySelector('a[href="/issuance-config"][target="_blank"]')).toBe(manages);
    expect(warning().textContent!.includes('Someone with the issuance:manage role')).toBe(!manages);

    for (const [id, authenticates] of [
      ['bound', 'The external AS will authenticate'],
      ['chained', 'The chained AS will authenticate'],
    ]) {
      component.configStepForm.patchValue({ authorization_server: id });
      expect(warning().textContent!.trim(), id).toBe('');
      expect(fixture.nativeElement.textContent).toContain(authenticates);
    }
  });

  it.each([
    ['issuance:manage', true],
    ['issuance:offer', false],
  ])('tells %s how to get the missing built-in server', async (role, manages) => {
    vi.mocked(TestBed.inject(JwtService).hasRole).mockReturnValue(manages);
    vi.mocked(TestBed.inject(IssuanceConfigService).getConfig).mockResolvedValue({
      authorizationServers: [{ type: 'oid4vp', id: 'pid-login' }],
    } as any);
    fixture.detectChanges();
    await fixture.whenStable();
    component.flowStepForm.patchValue({ flow: 'authorization_code_iae' });
    fixture.detectChanges();

    const page = fixture.nativeElement as HTMLElement;
    expect(!!page.querySelector('[role="note"] a[href="/issuance-config"]')).toBe(manages);
    expect(page.textContent!.includes('Someone with the issuance:manage role has to enable')).toBe(
      !manages
    );
    expect(page.textContent).not.toContain('To issue without it');
    expect(page.textContent).not.toContain('Ready to create offer');
  });

  it('submits the chosen server of several in the external flow', async () => {
    vi.mocked(TestBed.inject(IssuanceConfigService).getConfig).mockResolvedValue({
      authorizationServers: [
        { type: 'external', id: 'first-auth', issuer: 'https://first.example.com' },
        { type: 'oid4vp', id: 'second-auth' },
      ],
    } as any);
    vi.mocked(TestBed.inject(AttributeProviderService).getAll).mockResolvedValue([
      { id: 'provider-one' },
    ] as any);
    vi.mocked(TestBed.inject(CredentialConfigService).loadConfigurations).mockResolvedValue([
      { ...buildMdocConfig(), attributeProviderId: 'provider-one' },
    ] as any);
    fixture.detectChanges();
    await fixture.whenStable();
    component.flowStepForm.patchValue({ flow: 'authorization_code_external' });
    component.credentialStepForm.patchValue({ credentialConfigurationIds: ['pid'] });
    await fixture.whenStable();
    component.configStepForm.patchValue({ authorization_server: 'second-auth' });

    await component.onSubmit();

    const service = TestBed.inject(IssuanceConfigService) as any;
    expect(service.getOffer.mock.lastCall[0]).toMatchObject({
      flow: 'authorization_code',
      authorization_server: 'second-auth',
    });
  });

  describe('credential config picker', () => {
    beforeEach(() => {
      component.credentialConfigs = [
        { id: 'pid', description: 'Person identification data' },
        { id: 'pid-mdoc', description: 'PID in ISO mdoc format' },
        { id: 'membership', description: null },
        { id: 'login', description: 'Login with IAE', iaeActions: [{}] },
      ] as any;
      vi.mocked(TestBed.inject(CredentialConfigService).loadConfigurations).mockResolvedValue(
        component.credentialConfigs
      );
    });

    it('suggests only configs of the selected flow', () => {
      expect(component.filteredCredentialConfigs.map((c) => c.id)).toEqual([
        'pid',
        'pid-mdoc',
        'membership',
      ]);
    });

    it('filters by ID or description, ignoring case', () => {
      component.credentialConfigFilter = 'MDOC';
      expect(component.filteredCredentialConfigs.map((c) => c.id)).toEqual(['pid-mdoc']);

      component.credentialConfigFilter = 'identification';
      expect(component.filteredCredentialConfigs.map((c) => c.id)).toEqual(['pid']);
    });

    it('adds a picked config, clears the filter and stops suggesting it', () => {
      const input = document.createElement('input');
      input.value = 'mdoc';
      component.credentialConfigFilter = 'mdoc';

      component.selectCredentialConfig('pid-mdoc', input);

      expect(component.selectedCredentialConfigIds).toEqual(['pid-mdoc']);
      expect(component.credentialConfigFilter).toBe('');
      expect(input.value).toBe('');
      expect(component.filteredCredentialConfigs.map((c) => c.id)).toEqual(['pid', 'membership']);
    });

    it('clears the filter and suggests IAE configs only after switching to the IAE flow', async () => {
      await component.ngOnInit();
      component.credentialConfigFilter = 'mdoc';

      component.flowStepForm.patchValue({ flow: 'authorization_code_iae' });

      expect(component.credentialConfigFilter).toBe('');
      expect(component.filteredCredentialConfigs.map((c) => c.id)).toEqual(['login']);
    });

    describe('rendered', () => {
      async function render(selected: string[] = []): Promise<void> {
        fixture.detectChanges();
        await fixture.whenStable();
        component.credentialStepForm.patchValue({ credentialConfigurationIds: selected });
        fixture.detectChanges();
      }

      function openSuggestions(filter: string): string[] {
        component.credentialConfigFilter = filter;
        fixture.detectChanges();
        fixture.debugElement
          .query(By.directive(MatAutocompleteTrigger))
          .injector.get(MatAutocompleteTrigger)
          .openPanel();
        fixture.detectChanges();
        return Array.from(document.querySelectorAll('mat-option')).map((option) =>
          option.textContent!.replace(/\s+/g, ' ').trim()
        );
      }

      /** Renders the claim cards of two credential configs that both have a `name` claim. */
      async function renderSameNamedClaims(): Promise<void> {
        await render();
        // ngOnInit loaded the (empty) configs of the service; these replace them.
        component.credentialConfigs = ['alpha', 'beta'].map((id) => ({
          id,
          config: { format: 'dc+sd-jwt' },
          fields: [{ path: ['name'], type: 'string' }],
        })) as any;
        component.credentialStepForm.patchValue(
          { credentialConfigurationIds: ['alpha', 'beta'] },
          { emitEvent: false }
        );
        await component.setClaimFormFields(['alpha', 'beta']);
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
      }

      const cards = () =>
        Array.from(
          fixture.nativeElement.querySelectorAll('.credential-claims-card')
        ) as HTMLElement[];

      it('keeps same-named claims of two credential configs apart', async () => {
        await renderSameNamedClaims();

        const [alpha, beta] = cards().map(
          (card) => card.querySelector('formly-form input') as HTMLInputElement
        );
        alpha.value = 'Ada';
        alpha.dispatchEvent(new Event('input'));
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(beta.value).toBe('');

        // The forms are built again when the selection changes, from their models.
        await component.setClaimFormFields(['alpha', 'beta']);
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        const rebuilt = cards().map(
          (card) => card.querySelector('formly-form input') as HTMLInputElement
        );
        expect(rebuilt[1].value).toBe('');
        expect(component.configStepForm.get('claims')?.value).toEqual({
          alpha: { name: 'Ada' },
          beta: { name: undefined },
        });
        expect(component.models['alpha']).not.toBe(component.models['beta']);
      });

      it('imports claims JSON into the credential config whose card it was opened from', async () => {
        await renderSameNamedClaims();
        component.configStepForm.get('claims')?.patchValue({ alpha: { name: 'Ada' } });
        const dialog = fixture.debugElement.injector.get(MatDialog);
        const open = vi
          .spyOn(dialog, 'open')
          .mockReturnValue({ afterClosed: () => of({ name: 'Bob' }) } as never);

        const imports = cards().map((card) =>
          card.querySelector<HTMLButtonElement>('button[aria-label^="Import claims JSON for"]')
        );
        expect(imports.map((button) => button?.getAttribute('aria-label'))).toEqual([
          'Import claims JSON for alpha',
          'Import claims JSON for beta',
        ]);
        imports[1]!.click();

        expect(open.mock.lastCall?.[1]?.data).toMatchObject({
          title: 'Claims JSON: beta',
          jsonData: {},
        });
        expect(component.configStepForm.get('claims')?.value).toEqual({
          alpha: { name: 'Ada' },
          beta: { name: 'Bob' },
        });
      });

      it('offers no claims import for a credential config that uses its attribute provider', async () => {
        await renderSameNamedClaims();
        component.elements[0].attributeProviderId = 'hr';
        component.onClaimSourceChange('alpha', 'attributeProvider');
        component.elements[0].claimSource = 'attributeProvider';
        fixture.detectChanges();

        expect(cards()[0].querySelector('button[aria-label^="Import claims JSON"]')).toBeNull();
        expect(cards()[1].querySelector('button[aria-label^="Import claims JSON"]')).not.toBeNull();
      });

      it('removes a chip with its remove button and shows the required error', async () => {
        await render(['pid']);
        const remove = fixture.nativeElement.querySelector(
          'button[aria-label="Remove pid"]'
        ) as HTMLButtonElement;

        remove.click();
        fixture.detectChanges();

        expect(component.selectedCredentialConfigIds).toEqual([]);
        expect(fixture.nativeElement.textContent).toContain(
          'At least one credential config is required'
        );
      });

      it('keeps the claim step when focus leaves the picker without a change', async () => {
        await render(['pid']);
        await fixture.whenStable();
        component.elements[0].claimSource = 'attributeProvider';
        const input = fixture.nativeElement.querySelector(
          'input[placeholder="Type to filter by ID or description"]'
        ) as HTMLInputElement;

        input.focus();
        input.value = 'mem';
        input.dispatchEvent(new Event('input'));
        input.blur();
        await new Promise((resolve) => setTimeout(resolve));
        fixture.detectChanges();

        expect(component.selectedCredentialConfigIds).toEqual(['pid']);
        expect(component.elements[0].claimSource).toBe('attributeProvider');
      });

      it('keeps the claim step of a preselected config when focus leaves the picker', async () => {
        component.credentialConfigs = [{ id: 'pid', description: null }] as any;
        vi.mocked(TestBed.inject(CredentialConfigService).loadConfigurations).mockResolvedValue(
          component.credentialConfigs
        );
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(component.selectedCredentialConfigIds).toEqual(['pid']);
        component.elements[0].claimSource = 'attributeProvider';
        const input = fixture.nativeElement.querySelector(
          'input[placeholder="Type to filter by ID or description"]'
        ) as HTMLInputElement;

        input.focus();
        input.blur();
        await new Promise((resolve) => setTimeout(resolve));

        expect(component.elements[0].claimSource).toBe('attributeProvider');
      });

      it('drops typed text that was not picked when the suggestions close', async () => {
        await render();
        const input = fixture.nativeElement.querySelector(
          'input[placeholder="Type to filter by ID or description"]'
        ) as HTMLInputElement;
        input.value = 'mem';
        openSuggestions('mem');

        fixture.debugElement
          .query(By.directive(MatAutocompleteTrigger))
          .injector.get(MatAutocompleteTrigger)
          .closePanel();
        fixture.detectChanges();

        expect(component.credentialConfigFilter).toBe('');
        expect(input.value).toBe('');
        expect(component.selectedCredentialConfigIds).toEqual([]);
      });

      it('lists ID and description and says when nothing matches', async () => {
        await render();

        expect(openSuggestions('mdoc')).toEqual(['pid-mdoc PID in ISO mdoc format']);
        expect(openSuggestions('zzz')).toEqual(['No credential config matches "zzz"']);
      });

      it('says when every config is selected', async () => {
        await render(['pid', 'pid-mdoc', 'membership']);

        expect(openSuggestions('')).toEqual(['All credential configs are selected']);
      });
    });
  });

  it('does not render a formly template injected through claim constraints', async () => {
    const config = {
      id: 'pid',
      description: null,
      config: { format: 'dc+sd-jwt' },
      fields: [
        {
          path: ['birth_date'],
          type: 'string',
          display: [{ locale: 'en-US', name: 'Date of Birth' }],
          constraints: {
            pattern: String.raw`^\d{4}-\d{2}-\d{2}$`,
            widget: {
              formlyConfig: {
                template: '<img id="injected" src="x" onerror="window.__injected = true">',
                props: { safeHtml: true },
              },
            },
          },
        },
      ],
    } as any;
    component.credentialConfigs = [config];
    vi.mocked(TestBed.inject(CredentialConfigService).loadConfigurations).mockResolvedValue([
      config,
    ]);

    fixture.detectChanges();
    await fixture.whenStable();
    component.credentialStepForm.patchValue({ credentialConfigurationIds: ['pid'] });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const element: HTMLElement = fixture.nativeElement;
    const input = element.querySelector('formly-form input') as HTMLInputElement | null;
    expect(input).not.toBeNull();
    expect(input?.closest('mat-form-field')?.textContent).toContain('Date of Birth');
    expect(element.querySelector('formly-template')).toBeNull();
    expect(element.querySelector('#injected')).toBeNull();
  });

  it('passes formly the same fields array on every check', async () => {
    const config = { ...buildMdocConfig(), description: null } as any;
    component.credentialConfigs = [config];
    vi.mocked(TestBed.inject(CredentialConfigService).loadConfigurations).mockResolvedValue([
      config,
    ]);
    fixture.detectChanges();
    await fixture.whenStable();
    component.credentialStepForm.patchValue({ credentialConfigurationIds: ['pid'] });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const formly = fixture.debugElement.query(By.css('formly-form')).componentInstance;
    const fields = formly.fields;
    fixture.detectChanges();

    // A new array on every check made formly 11 rebuild the form and schedule
    // another check, so the offer page hung once a config was selected
    expect(formly.fields).toBe(fields);
    expect(fixture.nativeElement.querySelectorAll('formly-form input').length).toBe(2);
  });

  it('names the built-in server in an IAE offer when another is listed first', async () => {
    component.issuanceConfig = {
      authorizationServers: [
        { type: 'external', id: 'first-auth', issuer: 'https://first.example.com' },
        { type: 'built-in', id: 'issuer-built-in' },
      ],
    } as any;
    component.credentialConfigs = [{ id: 'login', iaeActions: [{}] } as any];
    component.flowStepForm.patchValue({ flow: 'authorization_code_iae' });
    component.credentialStepForm.patchValue({ credentialConfigurationIds: ['login'] });
    await component.setClaimFormFields(['login']);

    (component as any).syncAuthorizationServerControl('authorization_code_iae');
    expect(component.configStepForm.get('authorization_server')?.valid).toBe(true);
    await component.onSubmit();

    const offerRequest = vi.mocked(TestBed.inject(IssuanceConfigService).getOffer).mock
      .lastCall![0];
    expect(offerRequest).toMatchObject({
      flow: 'authorization_code',
      credentialConfigurationIds: ['login'],
    });
    expect(offerRequest.authorization_server).toBe('issuer-built-in');
  });

  it.each([
    ['issuer-built-in', 'authorization_code', 'authorization_code_iae', 'issuer-built-in'],
    ['renamed-since', 'authorization_code', 'authorization_code_iae', 'issuer-built-in'],
    ['first-auth', 'authorization_code', 'authorization_code_external', 'first-auth'],
    ['first-auth', 'pre_authorized_code', 'pre_authorized_code', 'issuer-built-in'],
    // Not selectable: the login is left to the user.
    ['second-chained', 'authorization_code', 'authorization_code_external', ''],
  ])('recreates an offer that names %s (%s) as %s at %s', async (named, stored, flow, server) => {
    component.issuanceConfig = {
      authorizationServers: [
        { type: 'external', id: 'first-auth', issuer: 'https://first.example.com' },
        { type: 'built-in', id: 'issuer-built-in' },
        { type: 'chained', id: 'first-chained' },
        { type: 'chained', id: 'second-chained' },
      ],
    } as any;
    component.credentialConfigs = [{ id: 'login', iaeActions: [{}] } as any];

    await (component as any).prefillFromOffer({
      flow: stored,
      credentialConfigurationIds: ['login'],
      authorization_server: named,
    });

    expect(component.selectedFlow).toBe(flow);
    expect(component.configStepForm.value.authorization_server).toBe(server);
  });

  describe('Next and Generate Offer', () => {
    let open: ReturnType<typeof vi.spyOn>;

    async function render(
      setup: {
        configs?: unknown[];
        servers?: unknown[];
        /** The attribute providers, or `'failed'` when loading them fails. */
        providers?: unknown[] | 'failed';
      } = {}
    ): Promise<void> {
      vi.mocked(TestBed.inject(CredentialConfigService).loadConfigurations).mockResolvedValue(
        (setup.configs ?? [{ id: 'pid' }, { id: 'mdl' }]) as any
      );
      vi.mocked(TestBed.inject(IssuanceConfigService).getConfig).mockResolvedValue({
        authorizationServers: setup.servers ?? [{ type: 'built-in', id: 'issuer-built-in' }],
      } as any);
      const getAll = vi.mocked(TestBed.inject(AttributeProviderService).getAll);
      if (setup.providers === 'failed') getAll.mockRejectedValue(new Error('offline'));
      else getAll.mockResolvedValue((setup.providers ?? []) as any);
      // The component's own injector provides the snack bar it uses.
      open = vi.spyOn(fixture.debugElement.injector.get(MatSnackBar), 'open');
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    }

    /** Takes the steps before the last one as completed, as a prefilled offer does. */
    function openLastStep(): void {
      component.stepper.steps.forEach((step, index) => {
        if (index < 2) {
          step.interacted = true;
          step.completed = true;
        }
      });
      component.stepper.selectedIndex = 2;
      fixture.detectChanges();
      expect(component.stepper.selectedIndex).toBe(2);
    }

    const buttons = (label: string) =>
      [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].filter((button) =>
        button.textContent?.includes(label)
      );
    const credentialStepNext = () => buttons('Next')[1];
    const generate = () => buttons('Generate Offer')[0];
    const getOffer = () => vi.mocked(TestBed.inject(IssuanceConfigService).getOffer);

    /** Waits until the field that `matches` holds the focus. */
    async function expectFocus(matches: (focused: Element) => boolean): Promise<void> {
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(document.activeElement && matches(document.activeElement)).toBe(true);
      });
    }

    it('says on Next that a credential config is missing and focuses the picker', async () => {
      await render();
      component.stepper.next();
      fixture.detectChanges();
      const next = credentialStepNext();
      expectAvailable(fixture, next);

      next.focus();
      next.click();

      const picker = fixture.nativeElement.querySelector(
        'mat-chip-grid[formcontrolname="credentialConfigurationIds"]'
      ) as HTMLElement;
      await expectFocus((focused) => picker.contains(focused));
      expect(open).toHaveBeenLastCalledWith(
        'Check the highlighted fields.',
        'Close',
        expect.anything()
      );
      expect(fixture.nativeElement.textContent).toContain(
        'At least one credential config is required'
      );
      expect(component.stepper.selectedIndex).toBe(1);
    });

    it('moves on from the credential step once a configuration is selected', async () => {
      await render();
      component.stepper.next();
      component.credentialStepForm.patchValue({ credentialConfigurationIds: ['pid'] });
      fixture.detectChanges();

      credentialStepNext().click();

      expect(component.stepper.selectedIndex).toBe(2);
      expect(open).not.toHaveBeenCalled();
    });

    it('says why Next cannot be used when no credential config fits the flow', async () => {
      await render({ configs: [] });
      component.stepper.next();
      fixture.detectChanges();
      const next = credentialStepNext();
      expectUnavailable(fixture, next, 'No credential config can be selected for this flow.');

      next.click();
      fixture.detectChanges();

      expect(component.stepper.selectedIndex).toBe(1);
      expect(open).not.toHaveBeenCalled();
    });

    it('goes back to the credential step when a prefilled offer names no credential', async () => {
      await render();
      openLastStep();

      generate().click();

      const picker = fixture.nativeElement.querySelector(
        'mat-chip-grid[formcontrolname="credentialConfigurationIds"]'
      ) as HTMLElement;
      await expectFocus((focused) => picker.contains(focused));
      expect(component.stepper.selectedIndex).toBe(1);
      expect(open).toHaveBeenLastCalledWith(
        'Check the highlighted fields.',
        'Close',
        expect.anything()
      );
      expect(getOffer()).not.toHaveBeenCalled();
    });

    it('focuses the Add button of a claim list that must not be empty', async () => {
      await render({
        configs: [
          {
            id: 'pid',
            config: { format: 'dc+sd-jwt' },
            fields: [{ path: ['nationalities'], type: 'array', mandatory: true }],
          },
        ],
      });
      await fixture.whenStable();
      openLastStep();

      generate().click();

      await expectFocus(
        (focused) =>
          focused.tagName === 'BUTTON' &&
          !!focused.closest('app-array-type')?.querySelector('[role="alert"]')
      );
      expect(open).toHaveBeenLastCalledWith(
        'Check the highlighted fields in pid.',
        'Close',
        expect.anything()
      );
    });

    describe('claims with lists and objects', () => {
      const claims = { nationality: ['DE', 'FR'], place: { country: 'DE', city: 'Berlin' } };
      const configs = [
        {
          id: 'pid',
          config: { format: 'mso_mdoc', docType: 'eu.europa.ec.eudi.pid.1' },
          fields: [
            {
              path: ['nationality'],
              type: 'array',
              mandatory: true,
              defaultValue: ['DE', 'FR'],
              constraints: { items: { type: 'string' } },
              children: [{ path: [null], type: 'string' }],
            },
            {
              path: ['place'],
              type: 'object',
              mandatory: true,
              children: [
                { path: ['country'], type: 'string', defaultValue: 'DE' },
                { path: ['city'], type: 'string', defaultValue: 'Berlin', mandatory: true },
              ],
            },
          ].map((field) => ({ ...field, namespace: 'eu.europa.ec.eudi.pid.1' })),
        },
      ];
      const claimsForm = () => component.getForm('pid');

      /** Opens the wizard with an earlier offer, as Recreate Offer does. */
      async function recreate(offered: Record<string, unknown>): Promise<void> {
        history.replaceState(
          {
            offerRequest: {
              flow: 'pre_authorized_code',
              credentialConfigurationIds: ['pid'],
              credentialClaims: {
                pid: { type: 'inline', claims: offered },
              },
            },
          },
          ''
        );
        try {
          await render({ configs });
          await vi.waitFor(() => expect(component.stepper?.selectedIndex).toBe(2));
          fixture.detectChanges();
        } finally {
          history.replaceState(null, '');
        }
      }

      it('fills them with the default values', async () => {
        await render({ configs });
        await component.setClaimFormFields(['pid']);
        fixture.detectChanges();
        expect(claimsForm()?.valid).toBe(false);

        component.addPreConfigured(component.elements[0]);

        expect(claimsForm()?.value).toEqual(claims);
        expect(claimsForm()?.valid).toBe(true);
        // A second click does not add the entries again.
        component.addPreConfigured(component.elements[0]);
        expect(claimsForm()?.value).toEqual(claims);
      });

      it('fills them from imported JSON and keeps the claims the JSON leaves out', async () => {
        await render({ configs });
        await component.setClaimFormFields(['pid']);
        fixture.detectChanges();
        component.addPreConfigured(component.elements[0]);
        vi.spyOn(fixture.debugElement.injector.get(MatDialog), 'open').mockReturnValue({
          afterClosed: () => of({ nationality: ['IT'] }),
        } as never);

        component.importClaims({ id: 'pid' });

        expect(claimsForm()?.value).toEqual({ ...claims, nationality: ['IT'] });
      });

      it('keeps the entered claims when the JSON has null or another type for them', async () => {
        await render({ configs });
        await component.setClaimFormFields(['pid']);
        fixture.detectChanges();
        component.addPreConfigured(component.elements[0]);
        const open = vi.spyOn(fixture.debugElement.injector.get(MatDialog), 'open');

        for (const imported of [{ nationality: null, place: null }, { place: 'Berlin' }, ['DE']]) {
          open.mockReturnValue({ afterClosed: () => of(imported) } as never);
          component.importClaims({ id: 'pid' });
          expect(claimsForm()?.value).toEqual(claims);
        }
      });

      it('fills them from a recreated offer', async () => {
        await recreate(claims);

        expect(claimsForm()?.value).toEqual(claims);
        expect(claimsForm()?.valid).toBe(true);
      });

      it('takes a single value of an earlier offer as the only entry of a list', async () => {
        await recreate({ ...claims, nationality: 'DE' });

        expect(claimsForm()?.value).toEqual({ ...claims, nationality: ['DE'] });
      });
    });

    it('focuses a missing claim and names its credential config', async () => {
      await render({ configs: [buildMdocConfig()] });
      await fixture.whenStable();
      openLastStep();
      expectAvailable(fixture, generate());

      generate().click();

      // family_name has no default value, and formly binds its input with [formControl].
      await expectFocus(
        (focused) =>
          focused.tagName === 'INPUT' &&
          !!focused.closest('formly-form') &&
          focused.classList.contains('ng-invalid')
      );
      expect(open).toHaveBeenLastCalledWith(
        'Check the highlighted fields in pid.',
        'Close',
        expect.anything()
      );
      expect(getOffer()).not.toHaveBeenCalled();
    });

    it('says which authorization server and attribute provider are missing, one after the other', async () => {
      await render({
        configs: [{ id: 'pid' }],
        servers: [
          { type: 'external', id: 'ext-1', issuer: 'https://as.example' },
          { type: 'oid4vp', id: 'vp-1' },
        ],
        providers: [{ id: 'provider-one' }, { id: 'provider-two' }],
      });
      component.flowStepForm.patchValue({ flow: 'authorization_code_external' });
      component.credentialStepForm.patchValue({ credentialConfigurationIds: ['pid'] });
      await fixture.whenStable();
      component.configStepForm.patchValue({ authorization_server: '' });
      openLastStep();
      expectAvailable(fixture, generate());

      generate().click();

      await expectFocus(
        (focused) => focused.getAttribute('formcontrolname') === 'authorization_server'
      );
      expect(open).toHaveBeenLastCalledWith(
        'Check the highlighted fields in Authorization Server, pid.',
        'Close',
        expect.anything()
      );

      component.configStepForm.patchValue({ authorization_server: 'vp-1' });
      fixture.detectChanges();
      generate().click();

      await expectFocus(
        (focused) =>
          focused.closest('mat-form-field')?.querySelector('mat-label')?.textContent ===
          'Attribute Provider'
      );
      expect(open).toHaveBeenLastCalledWith(
        'Check the highlighted fields in pid.',
        'Close',
        expect.anything()
      );
      expect(fixture.nativeElement.textContent).toContain(
        'Select the attribute provider that resolves the claims.'
      );
      expect(getOffer()).not.toHaveBeenCalled();
    });

    /** Opens the last step of the External AS flow with `pid` selected. */
    async function openExternalFlow(): Promise<void> {
      component.flowStepForm.patchValue({ flow: 'authorization_code_external' });
      component.credentialStepForm.patchValue({ credentialConfigurationIds: ['pid'] });
      await fixture.whenStable();
      openLastStep();
    }

    it.each([
      ['no authorization server is configured', []],
      ['only the built-in authorization server is configured', [{ type: 'built-in', id: 'b' }]],
    ])('says why Generate Offer cannot be used when %s', async (_, servers) => {
      await render({ configs: [{ id: 'pid' }], servers, providers: [{ id: 'provider-one' }] });
      await openExternalFlow();

      expectUnavailable(
        fixture,
        generate(),
        'No authorization server is configured for this flow.'
      );
      expect(component.configStepForm.value.authorization_server).toBe('');
      generate().click();
      fixture.detectChanges();

      expect(open).not.toHaveBeenCalled();
      expect(component.stepper.selectedIndex).toBe(2);
      expect(getOffer()).not.toHaveBeenCalled();
    });

    it.each(['pre_authorized_code', 'authorization_code_iae'])(
      'says why Generate Offer cannot be used for %s without the built-in server',
      async (flow) => {
        await render({ servers: [{ type: 'oid4vp', id: 'pid-login' }] });
        component.flowStepForm.patchValue({ flow });
        await fixture.whenStable();
        openLastStep();

        expectUnavailable(fixture, generate(), 'The built-in authorization server is not enabled.');
        generate().click();
        fixture.detectChanges();

        expect(getOffer()).not.toHaveBeenCalled();
      }
    );

    it('says why Generate Offer cannot be used when no attribute provider exists', async () => {
      await render({
        configs: [{ id: 'pid' }],
        servers: [{ type: 'external', id: 'ext-1', issuer: 'https://as.example' }],
      });
      await openExternalFlow();

      expectUnavailable(fixture, generate(), 'No attribute provider is configured.');
    });

    it('says that the attribute providers could not be loaded instead of that none exists', async () => {
      await render({
        configs: [{ id: 'pid' }],
        servers: [{ type: 'external', id: 'ext-1', issuer: 'https://as.example' }],
        providers: 'failed',
      });
      await openExternalFlow();

      expectUnavailable(fixture, generate(), 'The attribute providers could not be loaded.');
      expect(
        fixture.nativeElement.querySelector('.webhook-config-card mat-hint')?.textContent
      ).toBe('The attribute providers could not be loaded.');
    });

    it('needs no attribute provider choice for a configuration that names its provider', async () => {
      await render({
        configs: [{ id: 'pid', attributeProviderId: 'provider-one' }],
        servers: [{ type: 'external', id: 'ext-1', issuer: 'https://as.example' }],
      });
      await openExternalFlow();

      expectAvailable(fixture, generate());
    });

    it('waits while the offer is generated: a second click sends nothing', async () => {
      getOffer().mockReturnValue(new Promise(() => undefined));
      await render({ configs: [{ id: 'pid' }] });
      openLastStep();

      generate().click();
      fixture.detectChanges();
      generate().click();
      fixture.detectChanges();

      expect(getOffer()).toHaveBeenCalledOnce();
      expectUnavailable(fixture, generate(), 'Generating the offer…');
    });
  });
});
