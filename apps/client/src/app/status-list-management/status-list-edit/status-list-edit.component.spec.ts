import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, provideRouter, Router } from '@angular/router';
import { client } from '@eudiplo/sdk-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { expectAvailable, expectUnavailable } from '../../common/unavailable-action.testing';
import { ConfigOwnershipService } from '../../config-portability/config-ownership.service';
import { CredentialConfigService } from '../../issuance/credential-config/credential-config.service';
import { KeyChainService } from '../../key-management/key-chain.service';
import { StatusListManagementService } from '../status-list-management.service';
import { StatusListEditComponent } from './status-list-edit.component';
import { grantEveryRole, grantRoles } from '../../common/role-lock.testing';

// The tests are about what the actions do; role locks have their own tests.
beforeEach(() => grantEveryRole());

describe('StatusListEditComponent', () => {
  afterEach(() => {
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined) });
  });

  it('names the source that failed, keeps the other select usable and retries it alone', async () => {
    let credentialsFail = true;
    const fetchStub = vi.fn<typeof fetch>(async (input) => {
      const path = new URL((input as Request).url).pathname;
      const failed = path === '/api/issuer/credentials' && credentialsFail;
      return new Response(
        JSON.stringify(
          failed
            ? { statusCode: 403, message: 'Forbidden resource' }
            : [{ id: 'status-keys', usageType: 'statusList' }]
        ),
        { status: failed ? 403 : 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    client.setConfig({ fetch: fetchStub });
    const snackBar = { open: vi.fn() };
    const component = TestBed.runInInjectionContext(
      () =>
        new StatusListEditComponent(
          { snapshot: { paramMap: { get: () => null } } } as never,
          { navigate: vi.fn() } as never,
          snackBar as never,
          {} as never,
          new CredentialConfigService(),
          TestBed.inject(KeyChainService)
        )
    );

    component.ngOnInit();
    await vi.waitFor(() => expect(component.isLoading).toBe(false));

    expect(component.loadState).toEqual({ credentialConfigs: 'failed', keyChains: 'loaded' });
    expect(component.keyChains.map((keyChain) => keyChain.id)).toEqual(['status-keys']);
    expect(snackBar.open.mock.lastCall?.[0]).toBe(
      'Failed to load credential configs: Forbidden resource'
    );

    credentialsFail = false;
    fetchStub.mockClear();
    await component.retrySource('credentialConfigs');

    expect(component.loadState.credentialConfigs).toBe('loaded');
    expect(fetchStub).toHaveBeenCalledOnce();
  });
});

describe('StatusListEditComponent Save', () => {
  async function render(
    createList: ReturnType<typeof vi.fn>,
    {
      listId = null,
      getList = vi.fn(),
      updateList = vi.fn(),
    }: { listId?: string | null; getList?: unknown; updateList?: unknown } = {}
  ) {
    TestBed.configureTestingModule({
      imports: [StatusListEditComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => listId } } } },
        { provide: MatSnackBar, useValue: { open: vi.fn() } },
        {
          provide: StatusListManagementService,
          useValue: { createList, getList, updateList, getPublications: async () => [] },
        },
        {
          provide: CredentialConfigService,
          useValue: { loadConfigurations: vi.fn().mockResolvedValue([]) },
        },
        { provide: KeyChainService, useValue: { getAll: vi.fn().mockResolvedValue([]) } },
        {
          provide: ConfigOwnershipService,
          useValue: { get: vi.fn().mockResolvedValue(undefined) },
        },
      ],
    });
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(StatusListEditComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.isLoading).toBe(false));
    fixture.detectChanges();
    const save = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      'button[type="submit"]'
    )!;
    return { fixture, save };
  }

  afterEach(() => vi.restoreAllMocks());

  it('returns to the list from the back link and Cancel, and marks a capacity preset as a change', async () => {
    const { fixture } = await render(vi.fn());
    const element = fixture.nativeElement as HTMLElement;

    expect(element.querySelector('h1')?.textContent).toContain('Create Status List');
    expect(element.querySelector('a.back-link')?.getAttribute('href')).toBe('/status-lists');
    expect(element.querySelector('a.back-link')?.getAttribute('aria-label')).toBe(
      'Back to Status Lists'
    );
    const cancel = [...element.querySelectorAll('.action-bar a')].find(
      (link) => link.textContent?.trim() === 'Cancel'
    );
    expect(cancel?.getAttribute('href')).toBe('/status-lists');
    // The section that showFieldsToFix names.
    expect(element.querySelector('#status-list-settings-heading')?.textContent).toBe(
      'Status List Settings'
    );
    expect(element.querySelector('.change-state')?.textContent?.trim()).toBe('');

    [...element.querySelectorAll<HTMLButtonElement>('.presets button')]
      .find((button) => button.textContent?.trim() === '100K')!
      .click();
    fixture.detectChanges();

    expect(fixture.componentInstance.form.value.capacity).toBe(100000);
    expect(element.querySelector('.change-state')?.textContent?.trim()).toBe('Unsaved changes');
  });

  it('stays on the page with Retry when the status list cannot be loaded', async () => {
    const list = { id: 'list-1', uri: 'https://issuer/status/list-1', capacity: 10000, bits: 1 };
    const getList = vi
      .fn()
      .mockRejectedValueOnce({ statusCode: 500, message: 'Database unavailable' })
      .mockResolvedValueOnce(list);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { fixture } = await render(vi.fn(), { listId: 'list-1', getList });
    const element = fixture.nativeElement as HTMLElement;
    const navigate = TestBed.inject(Router).navigate as ReturnType<typeof vi.fn>;

    expect(navigate).not.toHaveBeenCalled();
    expect(element.querySelector('form')).toBeNull();
    const error = element.querySelector('app-load-error');
    expect(error?.textContent).toContain('Failed to load status list: Database unavailable');
    expect(error?.querySelector('a')?.getAttribute('href')).toBe('/status-lists');

    const heading = element.querySelector<HTMLElement>('h1')!;
    expect(document.activeElement).not.toBe(heading);
    const retry = [...error!.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Retry')
    )!;
    retry.focus();
    retry.click();
    await vi.waitFor(() => expect(fixture.componentInstance.statusList).toEqual(list));
    fixture.detectChanges();
    TestBed.inject(ApplicationRef).tick();

    expect(getList).toHaveBeenCalledTimes(2);
    // Retry loads the status list alone and keeps the options loaded before.
    expect(TestBed.inject(CredentialConfigService).loadConfigurations).toHaveBeenCalledOnce();
    expect(TestBed.inject(KeyChainService).getAll).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(heading);
    expect(element.querySelector('app-load-error')).toBeNull();
    expect(element.querySelector('form')).not.toBeNull();
  });

  it('marks the chosen capacity preset as pressed', async () => {
    const { fixture } = await render(vi.fn());
    const element = fixture.nativeElement as HTMLElement;
    const preset = (label: string) =>
      [...element.querySelectorAll<HTMLButtonElement>('.presets button')].find(
        (button) => button.textContent?.trim() === label
      )!;
    expect(preset('500K').getAttribute('aria-pressed')).toBe('false');

    preset('500K').click();
    fixture.detectChanges();

    expect(preset('500K').getAttribute('aria-pressed')).toBe('true');
    expect(preset('10K').getAttribute('aria-pressed')).toBe('false');
  });

  it('shows an existing status list in edit mode with its stats and no changes', async () => {
    const getList = vi.fn().mockResolvedValue({
      id: 'list-1',
      tenantId: 'tenant',
      capacity: 10000,
      usedEntries: 2500,
      availableEntries: 7500,
      bits: 1,
      uri: 'https://x/status/list-1',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    });
    const { fixture } = await render(vi.fn(), { listId: 'list-1', getList });
    const element = fixture.nativeElement as HTMLElement;

    expect(getList).toHaveBeenCalledWith('list-1');
    expect(element.querySelector('h1')?.textContent).toContain('Edit Status List');
    expect(element.querySelector('.stats dd')?.textContent?.trim()).toBe('10.0K');
    expect(element.querySelector('.change-state')?.textContent?.trim()).toBe('No changes');
  });

  it('shows the mDOC URI and a failing push of a list served from the publication target', async () => {
    const getList = vi.fn().mockResolvedValue({
      id: 'list-1',
      tenantId: 'tenant',
      capacity: 10000,
      usedEntries: 0,
      availableEntries: 10000,
      bits: 1,
      uri: 'https://status.example/status-lists/list-1.jwt',
      cwtUri: 'https://status.example/status-lists/list-1.cwt',
      publication: {
        pending: true,
        publishedAt: null,
        attempts: 2,
        retryAt: '2026-01-01T01:00:00Z',
        error: 'AccessDenied',
      },
      createdAt: '2026-01-01T00:00:00Z',
    });
    const { fixture } = await render(vi.fn(), { listId: 'list-1', getList });
    const element = fixture.nativeElement as HTMLElement;

    const labels = [...element.querySelectorAll('mat-label')].map((l) => l.textContent?.trim());
    expect(labels).toContain('JWT URI (SD-JWT VC)');
    expect(labels).toContain('CWT URI (mDOC)');
    expect(element.querySelector('[title="Status List CWT URI"]')).not.toBeNull();
    const details = element.querySelector('.details')?.textContent ?? '';
    expect(details).toContain('Push failing');
    expect(details).toContain('AccessDenied');
    expect(details).toContain('2 failed attempts');
  });

  it('shows a published list and whether newer tokens wait', async () => {
    const getList = vi.fn().mockResolvedValue({
      id: 'list-1',
      tenantId: 'tenant',
      capacity: 10000,
      usedEntries: 0,
      availableEntries: 10000,
      bits: 1,
      uri: 'https://x/status/list-1',
      cwtUri: 'https://x/status/list-1',
      publication: {
        pending: true,
        publishedAt: '2026-01-01T00:00:00Z',
        attempts: 0,
        retryAt: null,
        error: null,
      },
      createdAt: '2026-01-01T00:00:00Z',
    });
    const { fixture } = await render(vi.fn(), { listId: 'list-1', getList });
    const details = (fixture.nativeElement as HTMLElement).querySelector('.details')?.textContent;

    expect(details).toContain('Published');
    expect(details).toContain('newer tokens waiting');
  });

  it('shows no publication state for a list of a tenant without a target', async () => {
    const getList = vi.fn().mockResolvedValue({
      id: 'list-1',
      tenantId: 'tenant',
      capacity: 10000,
      usedEntries: 0,
      availableEntries: 10000,
      bits: 1,
      uri: 'https://x/status/list-1',
      cwtUri: 'https://x/status/list-1',
      publication: { pending: true, publishedAt: null, attempts: 0, retryAt: null, error: null },
      createdAt: '2026-01-01T00:00:00Z',
    });
    const { fixture } = await render(vi.fn(), { listId: 'list-1', getList });
    const element = fixture.nativeElement as HTMLElement;

    expect(element.querySelector('.details')?.textContent).not.toContain('Publication');
    expect(element.querySelector('[title="Status List CWT URI"]')).toBeNull();
  });

  it('shows a status list to a reader in a disabled form that sends nothing', async () => {
    grantRoles(['issuance:read']);
    const getList = vi.fn().mockResolvedValue({
      id: 'list-1',
      tenantId: 'tenant',
      capacity: 10000,
      usedEntries: 0,
      availableEntries: 10000,
      bits: 1,
      uri: 'https://x/status/list-1',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    });
    const updateList = vi.fn();
    const { fixture, save } = await render(vi.fn(), { listId: 'list-1', getList, updateList });
    const element = fixture.nativeElement as HTMLElement;

    expect(element.querySelector('app-read-only-notice')?.textContent).toContain(
      'Read-only: changing this status list needs the issuance:manage role.'
    );
    // The publication history is event register data (audit:read).
    expect(element.querySelector('app-status-list-publications')).toBeNull();
    expect(element.textContent).toContain(
      'Reading the publication history needs the audit:read role.'
    );
    expect(fixture.componentInstance.form.disabled).toBe(true);
    expect(save.getAttribute('aria-disabled')).toBe('true');
    save.click();
    element.querySelector('form')!.dispatchEvent(new Event('submit'));
    await fixture.whenStable();

    expect(updateList).not.toHaveBeenCalled();
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(false);
  });

  it('sends null for a binding changed to Shared or Default and leaves out an unchanged one', async () => {
    const stored = {
      id: 'list-1',
      tenantId: 'tenant',
      capacity: 10000,
      usedEntries: 0,
      availableEntries: 10000,
      bits: 1,
      uri: 'https://x/status/list-1',
      credentialConfigurationId: 'pid',
      keyChainId: 'status-keys',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const updateList = vi.fn().mockResolvedValue(stored);
    const { fixture, save } = await render(vi.fn(), {
      listId: 'list-1',
      getList: vi.fn().mockResolvedValue(stored),
      updateList,
    });

    fixture.componentInstance.form.patchValue({ keyChainId: null });
    save.click();
    await vi.waitFor(() => expect(updateList).toHaveBeenCalledOnce());
    expect(updateList).toHaveBeenLastCalledWith('list-1', { keyChainId: null });

    await vi.waitFor(() => expect(fixture.componentInstance.isSaving).toBe(false));
    fixture.componentInstance.form.patchValue({
      credentialConfigurationId: null,
      keyChainId: 'status-keys',
    });
    save.click();
    await vi.waitFor(() => expect(updateList).toHaveBeenCalledTimes(2));
    expect(updateList).toHaveBeenLastCalledWith('list-1', { credentialConfigurationId: null });
  });

  it('sends nothing and says so when no binding of the list was changed', async () => {
    const updateList = vi.fn().mockResolvedValue({});
    const { fixture, save } = await render(vi.fn(), {
      listId: 'list-1',
      getList: vi.fn().mockResolvedValue({
        id: 'list-1',
        tenantId: 'tenant',
        capacity: 10000,
        usedEntries: 0,
        availableEntries: 10000,
        bits: 1,
        uri: 'https://x/status/list-1',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      }),
      updateList,
    });

    // The component's MatSnackBarModule provides its own snackbar service.
    const open = vi.spyOn(fixture.debugElement.injector.get(MatSnackBar), 'open');
    save.click();
    await vi.waitFor(() =>
      expect(open).toHaveBeenCalledWith('No changes to save', 'Close', { duration: 3000 })
    );

    // An empty update would change nothing, yet report success.
    expect(updateList).not.toHaveBeenCalled();
    expect(TestBed.inject(Router).navigate).not.toHaveBeenCalled();
    expect(fixture.componentInstance.isSaving).toBe(false);
  });

  it('shows a stored binding the selects do not offer, and why', async () => {
    const list = {
      id: 'list-1',
      tenantId: 'tenant',
      capacity: 10000,
      usedEntries: 0,
      availableEntries: 10000,
      bits: 1,
      uri: 'https://x/status/list-1',
      credentialConfigurationId: 'deleted-config',
      keyChainId: 'gone-keys',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const { fixture } = await render(vi.fn(), {
      listId: 'list-1',
      getList: vi.fn().mockResolvedValue(list),
    });
    const element = fixture.nativeElement as HTMLElement;
    const shown = (control: string) =>
      element.querySelector(`mat-select[formcontrolname="${control}"]`)?.textContent?.trim();
    fixture.detectChanges();

    expect(shown('credentialConfigurationId')).toBe('deleted-config (does not exist)');
    expect(shown('keyChainId')).toBe('gone-keys (does not exist)');

    // A key chain that exists with another usage says so.
    (fixture.componentInstance as unknown as { allKeyChains: object[] }).allKeyChains = [
      { id: 'gone-keys', usageType: 'access' },
    ];
    fixture.detectChanges();
    expect(shown('keyChainId')).toBe(
      'gone-keys (not a Status List or Credential Signing key chain)'
    );
  });

  it('waits while the status list is created: a second click sends nothing', async () => {
    const createList = vi.fn(() => new Promise(() => undefined));
    const { fixture, save } = await render(createList);
    expectAvailable(fixture, save);

    save.click();
    fixture.detectChanges();
    save.click();
    fixture.detectChanges();

    expect(createList).toHaveBeenCalledOnce();
    expect(save.textContent).toContain('Saving…');
    expectUnavailable(fixture, save, 'Saving the status list…');
  });

  it.each([1000, 1_000_000])('creates a status list with a capacity of %s', async (capacity) => {
    const createList = vi.fn(() => new Promise(() => undefined));
    const { fixture, save } = await render(createList);
    fixture.componentInstance.form.patchValue({ capacity });

    save.click();
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).querySelector('mat-error')).toBeNull();
    expect(createList).toHaveBeenCalledWith(expect.objectContaining({ capacity }));
  });

  it('says that Capacity keeps it from saving, focuses Capacity and sends nothing', async () => {
    const createList = vi.fn();
    const { fixture, save } = await render(createList);
    // The component's own injector provides the snack bar it uses.
    const open = vi.spyOn(fixture.debugElement.injector.get(MatSnackBar), 'open');
    fixture.componentInstance.form.patchValue({ capacity: 500 });
    fixture.detectChanges();
    expectAvailable(fixture, save);

    save.focus();
    save.click();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(document.activeElement?.getAttribute('formcontrolname')).toBe('capacity');
    });
    expect(open).toHaveBeenLastCalledWith(
      'Check the highlighted fields in Status List Settings.',
      'Close',
      expect.anything()
    );
    expect(createList).not.toHaveBeenCalled();
  });

  it.each([
    [500, 'Capacity must be at least 1,000'],
    [2_000_000, 'Capacity must be at most 1,000,000'],
    [1000.5, 'Enter a whole number of entries'],
  ])('says why it creates no status list with a capacity of %s', async (capacity, error) => {
    const createList = vi.fn();
    const { fixture, save } = await render(createList);
    fixture.componentInstance.form.patchValue({ capacity });

    save.click();
    fixture.detectChanges();

    expect(
      (fixture.nativeElement as HTMLElement).querySelector('mat-error')?.textContent?.trim()
    ).toBe(error);
    expect(createList).not.toHaveBeenCalled();
  });
});

describe('StatusListEditComponent key chain options', () => {
  it('names the usage of a key chain as the key pages do', () => {
    const component = TestBed.runInInjectionContext(
      () =>
        new StatusListEditComponent(
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never
        )
    );

    expect(component.usageLabel({ usageType: 'statusList' } as never)).toBe('Status List');
    expect(component.usageLabel({ usageType: 'attestation' } as never)).toBe('Credential Signing');
    expect(component.usageLabel({ usageType: 'future' } as never)).toBe('future');
  });
});
