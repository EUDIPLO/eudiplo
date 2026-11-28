import '@angular/compiler';
import { effectiveRoles } from '../../services/role-grants';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigOwnershipService } from '../../config-portability/config-ownership.service';
import { expectAvailable, expectUnavailable } from '../../common/unavailable-action.testing';
import { JwtService } from '../../services/jwt.service';
import { KeyChainService } from '../key-chain.service';
import { KeyManagementProvidersComponent } from './key-management-providers.component';

describe('KeyManagementProvidersComponent tenant KMS configuration', () => {
  let keyChainService: Record<string, ReturnType<typeof vi.fn>>;
  let snackBar: { open: ReturnType<typeof vi.fn> };
  let roles: string[];

  let dialog: { open: ReturnType<typeof vi.fn> };
  /** Ownership of `KmsConfig/kms`; undefined while no bundle manages it. */
  let kmsOwnership: { ownership: string; source?: string } | undefined;
  /** Whether the caller may use Config Portability (`tenant:admin`). */
  let portability: boolean;
  const defaultOwnershipGet = async (kind: string): Promise<unknown> =>
    kind === 'KmsConfig' ? kmsOwnership : undefined;
  const ownershipService = { get: defaultOwnershipGet };

  function create(): KeyManagementProvidersComponent {
    return new KeyManagementProvidersComponent(
      keyChainService as never,
      snackBar as never,
      dialog as never,
      {
        hasRole: (role: string | string[]) =>
          [role].flat().some((r) => effectiveRoles(roles).includes(r)),
      } as never,
      ownershipService as never
    );
  }

  /** The save the editor runs on Apply Changes before it closes. */
  function editorSave(): (json: unknown) => Promise<boolean> {
    return dialog.open.mock.lastCall?.[1]?.data.save;
  }

  const tenantProviders = { providers: [{ id: 'vault', type: 'vault' }] };

  beforeEach(() => {
    keyChainService = {
      getProviders: vi.fn().mockResolvedValue({ default: 'db', providers: [] }),
      getProvidersHealth: vi.fn().mockResolvedValue([]),
      getStoredTenantKmsConfig: vi.fn().mockResolvedValue({ stored: false, tenantConfig: null }),
      updateTenantKmsConfig: vi.fn(),
      deleteTenantKmsConfig: vi.fn(),
    };
    snackBar = { open: vi.fn() };
    dialog = { open: vi.fn() };
    roles = [];
    kmsOwnership = undefined;
    portability = false;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lists providers without loading the tenant configuration for key managers', async () => {
    roles = ['issuance:manage'];
    const component = create();

    await component.refresh();

    expect(component.canManageTenantConfig).toBe(false);
    expect(keyChainService['getProviders']).toHaveBeenCalled();
    expect(keyChainService['getStoredTenantKmsConfig']).not.toHaveBeenCalled();
    expect(snackBar.open).not.toHaveBeenCalled();
  });

  it.each(['tenant:admin', 'tenants:manage'])(
    'loads the tenant configuration with %s',
    async (role) => {
      roles = [role];
      const component = create();

      await component.refresh();

      expect(component.canManageTenantConfig).toBe(true);
      expect(keyChainService['getStoredTenantKmsConfig']).toHaveBeenCalled();
    }
  );

  it("keeps each provider's algorithms and default", async () => {
    keyChainService['getProviders'].mockResolvedValue({
      default: 'db',
      providers: [
        {
          name: 'db',
          type: 'db',
          capabilities: {
            canCreate: true,
            canImport: true,
            canDelete: true,
            supportedAlgs: ['ES256', 'ES384'],
            defaultAlg: 'ES384',
          },
        },
      ],
    });
    const component = create();

    await component.refresh();

    expect(component.rows[0]).toMatchObject({
      supportedAlgs: ['ES256', 'ES384'],
      defaultAlg: 'ES384',
    });
  });

  it('explains a rejected save', async () => {
    roles = ['tenant:admin'];
    keyChainService['updateTenantKmsConfig'].mockRejectedValue({ statusCode: 403 });

    expect(await create().saveTenantConfig({ providers: [] } as never)).toBe(false);

    expect(snackBar.open.mock.lastCall?.[0]).toContain('keys:export');
  });

  it('saves from the editor and keeps the edit there when the save fails', async () => {
    roles = ['tenant:admin'];
    keyChainService['getStoredTenantKmsConfig'].mockResolvedValue({
      stored: true,
      tenantConfig: tenantProviders,
    });
    keyChainService['updateTenantKmsConfig'].mockRejectedValue({
      statusCode: 400,
      message: 'providers.0.type must be one of db, vault',
    });
    const component = create();
    await component.refresh();

    await component.openTenantConfigEditor();
    const edited = { providers: [{ id: 'vault', type: 'nope' }] };

    // false keeps the editor open with the edited JSON.
    expect(await editorSave()(edited)).toBe(false);
    expect(keyChainService['updateTenantKmsConfig']).toHaveBeenCalledWith(edited);
    expect(snackBar.open.mock.lastCall?.[0]).toBe(
      'Failed to save tenant KMS configuration: providers.0.type must be one of db, vault'
    );
    expect(component.tenantConfig).toEqual(tenantProviders);
    expect(component.isSavingConfig).toBe(false);
  });

  it('closes the editor once the configuration is saved and reloads the providers', async () => {
    roles = ['tenant:admin'];
    keyChainService['updateTenantKmsConfig'].mockResolvedValue({
      tenantConfig: tenantProviders,
      effectiveConfig: tenantProviders,
    });
    const component = create();
    await component.refresh();
    await component.openTenantConfigEditor();
    keyChainService['getProviders'].mockClear();
    // The reload reads what the save stored.
    keyChainService['getStoredTenantKmsConfig'].mockResolvedValue({
      stored: true,
      tenantConfig: tenantProviders,
    });

    expect(await editorSave()(tenantProviders)).toBe(true);

    expect(component.hasTenantConfig).toBe(true);
    expect(component.tenantConfig).toEqual(tenantProviders);
    expect(snackBar.open.mock.lastCall?.[0]).toBe('Tenant KMS configuration saved');
    expect(keyChainService['getProviders']).toHaveBeenCalledOnce();
  });

  it('asks before resetting to the global configuration and resets only when confirmed', async () => {
    roles = ['tenant:admin'];
    keyChainService['getStoredTenantKmsConfig'].mockResolvedValue({
      stored: true,
      tenantConfig: tenantProviders,
    });
    keyChainService['deleteTenantKmsConfig'].mockResolvedValue(undefined);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const component = create();
    await component.refresh();

    await component.resetTenantConfig();

    expect(confirm.mock.lastCall?.[0]).toContain(
      "Delete the tenant KMS configuration and use the global configuration? The tenant's providers and their stored credentials are removed."
    );
    expect(confirm.mock.lastCall?.[0]).toContain('This cannot be undone.');
    expect(keyChainService['deleteTenantKmsConfig']).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    await component.resetTenantConfig();

    expect(keyChainService['deleteTenantKmsConfig']).toHaveBeenCalledOnce();
    expect(snackBar.open.mock.lastCall?.[0]).toBe(
      'Tenant KMS configuration reset to global defaults'
    );
  });

  it("shows the backend's reason when saving or resetting fails for another reason", async () => {
    roles = ['tenant:admin'];
    const conflict = { statusCode: 409, message: 'The KMS configuration is file-managed.' };
    keyChainService['updateTenantKmsConfig'].mockRejectedValue(conflict);
    keyChainService['deleteTenantKmsConfig'].mockRejectedValue(conflict);
    keyChainService['getStoredTenantKmsConfig'].mockResolvedValue({
      stored: true,
      tenantConfig: tenantProviders,
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const component = create();
    await component.refresh();

    await component.saveTenantConfig({ providers: [] } as never);
    expect(snackBar.open.mock.lastCall?.[0]).toBe(
      'Failed to save tenant KMS configuration: The KMS configuration is file-managed.'
    );

    await component.resetTenantConfig();
    expect(snackBar.open.mock.lastCall?.[0]).toBe(
      'Failed to reset tenant KMS configuration: The KMS configuration is file-managed.'
    );
  });

  it('names the request that failed when the page loads', async () => {
    roles = ['tenant:admin'];
    keyChainService['getStoredTenantKmsConfig'].mockRejectedValue({
      statusCode: 500,
      message: 'offline',
    });
    const component = create();

    await component.refresh();
    expect(snackBar.open.mock.lastCall?.[0]).toBe(
      'Failed to load the tenant KMS configuration: offline'
    );

    keyChainService['getStoredTenantKmsConfig'].mockResolvedValue({
      stored: false,
      tenantConfig: null,
    });
    keyChainService['getProviders'].mockRejectedValue({ statusCode: 500, message: 'offline' });
    await component.refresh();
    expect(snackBar.open.mock.lastCall?.[0]).toBe('Failed to load KMS providers: offline');
  });

  it('edits only the tenant providers, never the global ones', async () => {
    roles = ['tenant:admin'];
    keyChainService['getStoredTenantKmsConfig'].mockResolvedValue({
      stored: false,
      tenantConfig: null,
    });
    const component = create();

    await component.refresh();

    expect(component.tenantConfig).toEqual({ providers: [] });
  });

  function render() {
    TestBed.configureTestingModule({
      imports: [KeyManagementProvidersComponent],
      providers: [
        provideRouter([]),
        { provide: KeyChainService, useValue: keyChainService },
        { provide: MatSnackBar, useValue: snackBar },
        {
          provide: JwtService,
          useValue: {
            hasRole: (role: string | string[]) =>
              [role].flat().some((r) => effectiveRoles(roles).includes(r)),
            canUseConfigPortability: () => portability,
          },
        },
        { provide: ConfigOwnershipService, useValue: ownershipService },
      ],
    });
    const fixture = TestBed.createComponent(KeyManagementProvidersComponent);
    // MatDialogModule in the component's imports provides its own MatDialog.
    // Stands in for Apply Changes: the editor saves before it closes.
    const openDialog = vi
      .spyOn(fixture.debugElement.injector.get(MatDialog), 'open')
      .mockImplementation((_component, config) => {
        // A read-only dialog has no save.
        void (config?.data as { save?: (json: unknown) => Promise<boolean> }).save?.({
          providers: [],
        });
        return {} as never;
      });
    fixture.detectChanges();
    const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      'button[aria-label="Show tenant config JSON"]'
    )!;
    return { fixture, openDialog, button };
  }

  /** Clicks are held back until the ownership lookup of the managed resource has answered. */
  async function ownershipAnswered(
    fixture: ReturnType<typeof render>['fixture'],
    button: HTMLButtonElement
  ): Promise<void> {
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(button.getAttribute('aria-busy')).toBeNull();
    });
  }

  it('keeps the tenant config button focusable while the configuration saves', async () => {
    roles = ['tenant:admin'];
    keyChainService['updateTenantKmsConfig'].mockReturnValue(new Promise(() => undefined));
    const { fixture, openDialog, button } = render();
    await ownershipAnswered(fixture, button);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.componentInstance.tenantConfigLoaded).toBe(true);
    });
    expectAvailable(fixture, button, 'Show tenant config JSON');

    button.click();
    fixture.detectChanges();
    button.click();
    fixture.detectChanges();

    expect(openDialog).toHaveBeenCalledOnce();
    expect(keyChainService['updateTenantKmsConfig']).toHaveBeenCalledOnce();
    expectUnavailable(fixture, button, 'Wait until the tenant KMS configuration has been saved');
  });

  it('opens no editor while the tenant configuration loads', async () => {
    roles = ['tenant:admin'];
    keyChainService['getStoredTenantKmsConfig'].mockReturnValue(new Promise(() => undefined));
    const { fixture, openDialog, button } = render();
    await ownershipAnswered(fixture, button);

    expectUnavailable(fixture, button, 'Wait until the tenant KMS configuration has loaded');
    button.click();
    expect(openDialog).not.toHaveBeenCalled();
  });

  it('opens no editor, and so saves no empty provider list, after a failed load', async () => {
    roles = ['tenant:admin'];
    keyChainService['getStoredTenantKmsConfig'].mockRejectedValue(new Error('offline'));
    const { fixture, openDialog, button } = render();
    await ownershipAnswered(fixture, button);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.componentInstance.isLoading).toBe(false);
    });
    fixture.detectChanges();

    expectUnavailable(
      fixture,
      button,
      'The tenant KMS configuration could not be loaded. Refresh the providers to try again'
    );
    // Whether tenant providers are set is unknown, so the card does not claim either.
    expect(fixture.nativeElement.querySelector('.tenant-config .badge')).toBeNull();
    button.click();
    expect(openDialog).not.toHaveBeenCalled();
    expect(keyChainService['updateTenantKmsConfig']).not.toHaveBeenCalled();

    keyChainService['getStoredTenantKmsConfig'].mockResolvedValue({
      stored: true,
      tenantConfig: { providers: [{ id: 'vault', type: 'vault' }] },
    });
    await fixture.componentInstance.refresh();
    fixture.detectChanges();

    expectAvailable(fixture, button, 'Show tenant config JSON');
    expect(fixture.nativeElement.querySelector('.tenant-config .badge')?.textContent).toContain(
      'Tenant providers set'
    );
    button.click();
    expect(openDialog).toHaveBeenCalledOnce();
    expect(openDialog.mock.lastCall?.[1]?.data).toMatchObject({
      jsonData: { providers: [{ id: 'vault', type: 'vault' }] },
    });
  });

  it('clears the providers of an earlier load when the provider list fails', async () => {
    keyChainService['getProviders'].mockResolvedValue({
      default: 'db',
      providers: [
        {
          name: 'db',
          type: 'db',
          capabilities: {
            canCreate: true,
            canImport: true,
            canDelete: true,
            supportedAlgs: ['ES256'],
            defaultAlg: 'ES256',
          },
        },
      ],
    });
    const component = create();
    await component.refresh();
    expect(component.rows).toHaveLength(1);

    keyChainService['getProviders'].mockRejectedValue({ statusCode: 500, message: 'offline' });
    await component.refresh();

    expect(component.rows).toEqual([]);
  });

  it('names both requests in one snackbar when both fail', async () => {
    roles = ['tenant:admin'];
    keyChainService['getProviders'].mockRejectedValue({ statusCode: 500, message: 'offline' });
    keyChainService['getStoredTenantKmsConfig'].mockRejectedValue({
      statusCode: 500,
      message: 'down',
    });

    await create().refresh();

    expect(snackBar.open).toHaveBeenCalledOnce();
    expect(snackBar.open.mock.lastCall?.[0]).toBe(
      'Failed to load KMS providers: offline; Failed to load the tenant KMS configuration: down'
    );
  });

  it('keeps the reason a provider list failed in the empty state', async () => {
    roles = ['tenant:admin'];
    keyChainService['getProviders'].mockRejectedValue({ statusCode: 500, message: 'offline' });
    const { fixture, button } = render();
    await ownershipAnswered(fixture, button);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.componentInstance.isLoading).toBe(false);
    });
    fixture.detectChanges();
    const empty = (fixture.nativeElement as HTMLElement).querySelector('.list-state.empty');

    expect(empty?.textContent).toContain('offline');
    // A caller with keys:export has the card above; the hint is for the others.
    expect(empty?.textContent).not.toContain('keys:export');
    expect(empty?.textContent).not.toContain('listed once its KMS configuration loads again');
  });

  it('tells a caller without keys:export who can correct a refused configuration', async () => {
    roles = ['issuance:manage'];
    const reason = "tenant 'kms-e2e' kms.json: names MASTER_SECRET";
    keyChainService['getProviders'].mockRejectedValue({ statusCode: 400, message: reason });
    TestBed.configureTestingModule({
      imports: [KeyManagementProvidersComponent],
      providers: [
        provideRouter([]),
        { provide: KeyChainService, useValue: keyChainService },
        { provide: MatSnackBar, useValue: snackBar },
        {
          provide: JwtService,
          useValue: {
            hasRole: (role: string | string[]) =>
              [role].flat().some((r) => effectiveRoles(roles).includes(r)),
            canUseConfigPortability: () => portability,
          },
        },
        { provide: ConfigOwnershipService, useValue: ownershipService },
      ],
    });
    const fixture = TestBed.createComponent(KeyManagementProvidersComponent);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.componentInstance.isLoading).toBe(false);
    });
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    const empty = page.querySelector('.list-state.empty');

    expect(page.querySelector('.tenant-config')).toBeNull();
    expect(empty?.textContent).toContain(reason);
    expect(empty?.textContent).toContain(
      'someone with the keys:export role can correct it on this page'
    );

    // Another failure is no refused configuration: no one can help on this page.
    keyChainService['getProviders'].mockRejectedValue({ statusCode: 500, message: 'offline' });
    await fixture.componentInstance.refresh();
    fixture.detectChanges();
    expect(page.querySelector('.list-state.empty')?.textContent).toContain('offline');
    expect(page.querySelector('.list-state.empty')?.textContent).not.toContain('keys:export');
  });

  it('opens the tenant configuration also when the provider list fails', async () => {
    roles = ['tenant:admin'];
    keyChainService['getProviders'].mockRejectedValue(new Error('offline'));
    keyChainService['getStoredTenantKmsConfig'].mockResolvedValue({
      stored: true,
      tenantConfig: tenantProviders,
    });
    const { fixture, openDialog, button } = render();
    await ownershipAnswered(fixture, button);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.componentInstance.isLoading).toBe(false);
    });
    fixture.detectChanges();

    expect(fixture.componentInstance.rows).toEqual([]);
    expectAvailable(fixture, button, 'Show tenant config JSON');
    button.click();
    expect(openDialog.mock.lastCall?.[1]?.data).toMatchObject({ jsonData: tenantProviders });
  });

  describe('a stored configuration the backend refuses', () => {
    const reason =
      "tenant 'kms-e2e' kms.json: providers[0] ('vault').vaultToken names TENANT_TOKEN, which is not listed in KMS_TENANT_VARIABLES";
    const refused = { stored: true, tenantConfig: tenantProviders, refusedReason: reason };
    const fixed = { providers: [{ id: 'db', type: 'db' }] };

    beforeEach(() => {
      roles = ['tenant:admin'];
      // The provider list fails for the same reason.
      keyChainService['getProviders'].mockRejectedValue({ statusCode: 400, message: reason });
      keyChainService['getStoredTenantKmsConfig'].mockResolvedValue(refused);
    });

    async function renderRefused() {
      const rendered = render();
      await ownershipAnswered(rendered.fixture, rendered.button);
      await vi.waitFor(() => {
        rendered.fixture.detectChanges();
        expect(rendered.fixture.componentInstance.tenantConfigLoaded).toBe(true);
      });
      rendered.fixture.detectChanges();
      const page = rendered.fixture.nativeElement as HTMLElement;
      return {
        ...rendered,
        page,
        alert: () => page.querySelector('.tenant-config [role="alert"]'),
        badge: () => page.querySelector('.tenant-config .badge')?.textContent?.trim(),
        reset: () =>
          [...page.querySelectorAll('button')].find((b) =>
            b.textContent?.includes('Use global configuration')
          ),
      };
    }

    /** The backend loads the stored configuration again, or there is none. */
    function backendLoads(stored: unknown) {
      keyChainService['getProviders'].mockResolvedValue({ default: 'db', providers: [] });
      keyChainService['getStoredTenantKmsConfig'].mockResolvedValue(stored);
    }

    it('says why and opens the stored configuration in the editor', async () => {
      const { fixture, openDialog, button, alert, badge, reset, page } = await renderRefused();

      // The card says why; the provider list failing for the same reason adds no snackbar.
      expect(snackBar.open).not.toHaveBeenCalled();
      expect(page.querySelector('.list-state.empty')?.textContent).toContain(
        "The tenant's providers are listed once its KMS configuration loads again."
      );
      expect(page.querySelector('.list-state.empty')?.textContent).not.toContain(reason);
      expect(alert()?.textContent).toContain(
        'Correct it with Show tenant config JSON, or remove it with Use global configuration.'
      );
      expect(openDialog).not.toHaveBeenCalled();

      // A refresh keeps the notice while it reloads, and adds no snackbar either.
      let answer!: (value: unknown) => void;
      keyChainService['getStoredTenantKmsConfig'].mockReturnValueOnce(
        new Promise((resolve) => (answer = resolve))
      );
      const reloading = fixture.componentInstance.refresh();
      fixture.detectChanges();
      expect(alert()?.textContent).toContain(reason);
      expectUnavailable(fixture, button, 'Wait until the tenant KMS configuration has loaded');
      answer(refused);
      await reloading;
      fixture.detectChanges();
      expect(alert()?.textContent).toContain(reason);
      expect(snackBar.open).not.toHaveBeenCalled();

      expect(alert()?.textContent).toContain(
        "The stored tenant KMS configuration is not loaded, so the tenant's key operations fail."
      );
      expect(alert()?.textContent).toContain(reason);
      expect(badge()).toBe('Tenant configuration not loaded');
      expect(reset()).toBeDefined();
      expectAvailable(fixture, button, 'Show tenant config JSON');

      keyChainService['updateTenantKmsConfig'].mockResolvedValue({
        tenantConfig: fixed,
        effectiveConfig: fixed,
      });
      backendLoads({ stored: true, tenantConfig: fixed });
      button.click();

      expect(openDialog.mock.lastCall?.[1]?.data).toMatchObject({ jsonData: tenantProviders });
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(fixture.componentInstance.isLoading).toBe(false);
        expect(alert()).toBeNull();
      });
      expect(keyChainService['updateTenantKmsConfig']).toHaveBeenCalledOnce();
      expect(badge()).toBe('Tenant providers set');
    });

    it('resets to the global configuration', async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      keyChainService['deleteTenantKmsConfig'].mockResolvedValue(undefined);
      const { fixture, alert, badge, reset } = await renderRefused();

      backendLoads({ stored: false, tenantConfig: null });
      reset()!.click();

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(keyChainService['deleteTenantKmsConfig']).toHaveBeenCalledOnce();
        expect(fixture.componentInstance.isSavingConfig).toBe(false);
        expect(alert()).toBeNull();
      });
      expect(badge()).toBe('Global configuration');
      expect(reset()).toBeUndefined();
    });

    it('offers to reset a stored file that is not JSON, with an empty editor', async () => {
      keyChainService['getStoredTenantKmsConfig'].mockResolvedValue({
        stored: true,
        tenantConfig: null,
        refusedReason: "tenant 'kms-e2e' kms.json: the file is not valid JSON",
      });
      const { button, openDialog, alert, reset } = await renderRefused();

      expect(alert()?.textContent).toContain('the file is not valid JSON');
      expect(alert()?.textContent).toContain('Its content cannot be shown');
      expect(alert()?.textContent).toContain(
        'A configuration saved with Show tenant config JSON replaces the file; Use global configuration removes it.'
      );
      expect(alert()?.textContent).not.toContain('Correct it with');
      expect(reset()).toBeDefined();
      button.click();
      expect(openDialog.mock.lastCall?.[1]?.data).toMatchObject({
        jsonData: { providers: [] },
        title:
          'Tenant KMS Configuration JSON (the stored file cannot be shown; saving replaces it)',
      });
    });

    it('keeps the editor usable when the ownership lookup fails', async () => {
      ownershipService.get = async () => {
        throw { statusCode: 500, message: 'down' };
      };
      try {
        const { fixture, button, alert, page } = await renderRefused();

        expect(alert()?.textContent).toContain('Correct it with Show tenant config JSON');
        expect(alert()?.textContent).not.toContain('It is managed by');
        expect(page.textContent).not.toContain('View stored file');
        expectAvailable(fixture, button, 'Show tenant config JSON');
        expect(snackBar.open).not.toHaveBeenCalled();
      } finally {
        ownershipService.get = defaultOwnershipGet;
      }
    });

    it('offers no view of an unreadable file-managed configuration', async () => {
      kmsOwnership = { ownership: 'file-managed', source: 'folder:kms-e2e' };
      keyChainService['getStoredTenantKmsConfig'].mockResolvedValue({
        stored: true,
        tenantConfig: null,
        refusedReason: "tenant 'kms-e2e' kms.json: the file is not valid JSON",
      });
      const { alert, page } = await renderRefused();

      expect(alert()?.textContent).toContain('It is managed by folder:kms-e2e');
      expect(alert()?.textContent).not.toContain('Its content cannot be shown');
      expect(page.textContent).not.toContain('View stored file');
    });

    it('names a configuration bundle when the file-managed source is unknown', async () => {
      kmsOwnership = { ownership: 'file-managed' };
      const { alert } = await renderRefused();

      expect(alert()?.textContent).toContain('It is managed by a configuration bundle.');
    });

    it('names tenant:admin instead of Config Portability for a caller who cannot use it', async () => {
      kmsOwnership = { ownership: 'file-managed', source: 'folder:kms-e2e' };
      const { alert } = await renderRefused();

      expect(alert()?.textContent).toContain(
        'Ask someone with the tenant:admin role to correct the file or detach KmsConfig/kms.'
      );
      expect(alert()?.textContent).not.toContain('Config Portability');
    });

    it('names the file and Config Portability for a file-managed configuration and shows it read-only', async () => {
      kmsOwnership = { ownership: 'file-managed', source: 'folder:kms-e2e' };
      portability = true;
      const { fixture, openDialog, button, alert, page } = await renderRefused();
      await ownershipAnswered(fixture, button);
      fixture.detectChanges();

      expect(alert()?.textContent).toContain('It is managed by folder:kms-e2e');
      expect(alert()?.textContent).toContain(
        'detach KmsConfig/kms under Settings > Config Portability'
      );
      expect(alert()?.textContent).not.toContain('Correct it with');
      // The editor is locked by appConfigManaged.
      button.click();
      expect(openDialog).not.toHaveBeenCalled();

      const view = [...page.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('View stored file')
      );
      view!.click();
      expect(openDialog.mock.lastCall?.[1]?.data).toMatchObject({
        readonly: true,
        jsonData: tenantProviders,
      });
      expect((openDialog.mock.lastCall?.[1]?.data as { save?: unknown }).save).toBeUndefined();
    });
  });

  it('offers to use the global configuration only while tenant providers are set', async () => {
    roles = ['tenant:admin'];
    const { fixture, button } = render();
    await ownershipAnswered(fixture, button);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.componentInstance.tenantConfigLoaded).toBe(true);
    });
    const page = fixture.nativeElement as HTMLElement;
    const reset = () =>
      [...page.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('Use global configuration')
      );
    expect(reset()).toBeUndefined();

    keyChainService['getStoredTenantKmsConfig'].mockResolvedValue({
      stored: true,
      tenantConfig: tenantProviders,
    });
    await fixture.componentInstance.refresh();
    fixture.detectChanges();

    expect(reset()).toBeDefined();
  });

  it('locks the editor again when a refresh fails after a successful load', async () => {
    roles = ['tenant:admin'];
    const { fixture, openDialog, button } = render();
    await ownershipAnswered(fixture, button);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.componentInstance.tenantConfigLoaded).toBe(true);
    });
    expectAvailable(fixture, button, 'Show tenant config JSON');

    keyChainService['getStoredTenantKmsConfig'].mockRejectedValue(new Error('offline'));
    await fixture.componentInstance.refresh();
    fixture.detectChanges();

    expectUnavailable(
      fixture,
      button,
      'The tenant KMS configuration could not be loaded. Refresh the providers to try again'
    );
    button.click();
    expect(openDialog).not.toHaveBeenCalled();
  });
});
