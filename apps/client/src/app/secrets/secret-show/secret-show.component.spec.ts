import { ConfigOwnershipService } from '../../config-portability/config-ownership.service';
import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltip } from '@angular/material/tooltip';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import type { SecretResponseDto } from '@eudiplo/sdk-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { grantEveryRole, grantRoles } from '../../common/role-lock.testing';
import { ConfigDocumentService } from '../../config-portability/config-document.service';
import { JwtService } from '../../services/jwt.service';
import { SecretService } from '../secret.service';
import { SecretShowComponent } from './secret-show.component';

// The tests are about what the actions do; role locks have their own tests.
beforeEach(() => grantEveryRole());

const crm: SecretResponseDto = {
  id: 'crm-key',
  description: 'API key of the CRM',
  source: { type: 'stored' },
  uses: ['WebhookEndpoint:auth.config.value'],
  destinations: ['https://crm.example'],
  allowAnyDestination: false,
  valueUpdatedAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};

const shop = {
  kind: 'WebhookEndpoint',
  id: 'shop',
  description: "webhook endpoint 'shop'",
} as const;
const registry = {
  kind: 'AttributeProvider',
  id: 'registry',
  description: "attribute provider 'registry'",
} as const;
const upstream = {
  kind: 'IssuanceConfig',
  id: 'login',
  description: "authorization server 'login'",
} as const;
const kms = {
  kind: 'KmsConfig',
  id: 'vault',
  description: "KMS provider 'vault'",
} as const;
const apiClient = {
  kind: 'Client',
  id: 'billing',
  description: "client 'billing'",
} as const;
const publication = {
  kind: 'Tenant',
  id: 'acme',
  description: 'the status list publication target',
} as const;

async function render(
  service: Partial<SecretService>,
  ownership: Partial<ConfigOwnershipService> = { get: async () => undefined }
) {
  const snackBar = { open: vi.fn() };
  const navigate = vi.fn().mockResolvedValue(true);
  await TestBed.configureTestingModule({
    imports: [SecretShowComponent],
    providers: [
      provideRouter([]),
      { provide: SecretService, useValue: service },
      {
        provide: ActivatedRoute,
        useValue: { snapshot: { paramMap: convertToParamMap({ id: 'crm-key' }) } },
      },
      { provide: MatSnackBar, useValue: snackBar },
      { provide: ConfigOwnershipService, useValue: ownership },
    ],
  }).compileComponents();
  TestBed.inject(Router).navigate = navigate;
  const fixture = TestBed.createComponent(SecretShowComponent);
  fixture.detectChanges();
  await vi.waitFor(() =>
    expect(fixture.componentInstance.secret ?? fixture.componentInstance.loadError).toBeTruthy()
  );
  fixture.detectChanges();
  const page = fixture.nativeElement as HTMLElement;
  return { fixture, page, component: fixture.componentInstance, snackBar, navigate };
}

describe('SecretShowComponent', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('shows a stored secret with its fields and origins, and says the value is never shown', async () => {
    const { page } = await render({ getById: vi.fn().mockResolvedValue(crm) });
    const text = page.textContent ?? '';

    expect(page.querySelector('h1')?.textContent?.trim()).toBe('Secret: crm-key');
    expect(text).toContain('API key of the CRM');
    expect(text).toContain('Stored value');
    expect(text).toContain('Stored encrypted. It is never shown');
    expect(text).toContain('Webhook endpoint: API key');
    expect(text).toContain('WebhookEndpoint:auth.config.value');
    expect(text).toContain('https://crm.example');
    expect(page.querySelector('input')).toBeNull();
    expect(page.querySelector('.info-box[role="note"]')?.textContent).toContain(
      'Webhook endpoints and attribute providers can name a secret'
    );
  });

  it('shows where an environment or Vault secret is read, and that it may go to any address', async () => {
    const env = await render({
      getById: vi.fn().mockResolvedValue({
        ...crm,
        source: { type: 'env', name: 'CRM_API_KEY' },
        destinations: null,
        allowAnyDestination: true,
        valueUpdatedAt: null,
      }),
    });
    expect(env.page.textContent).toContain('CRM_API_KEY');
    expect(
      env.page.querySelector('.any-destination .badge.status-warning')?.textContent?.trim()
    ).toBe('Any address');
    expect(env.page.textContent).toContain(
      'Whoever may write a field that names this secret chooses where the value is sent.'
    );
    TestBed.resetTestingModule();

    const vault = await render({
      getById: vi.fn().mockResolvedValue({
        ...crm,
        source: { type: 'vault', mount: 'kv', path: 'eudiplo/crm', key: 'api_key' },
      }),
    });
    const text = vault.page.textContent ?? '';
    expect(text).toContain('eudiplo/crm');
    expect(text).toContain('api_key');
    expect(text).toContain('Latest');
  });

  it('says when the secret is managed by a configuration file', async () => {
    const { fixture, page } = await render(
      { getById: vi.fn().mockResolvedValue(crm) },
      {
        get: async () =>
          ({
            kind: 'Secret',
            resourceId: 'crm-key',
            ownership: 'file-managed',
            source: 'acme/secrets/crm-key.json',
            generation: 2,
          }) as never,
      }
    );
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(page.querySelector('app-config-ownership-notice')?.textContent).toContain(
        'Managed by a configuration bundle'
      );
    });
    // Edit and Delete are locked, as on every other page of a managed resource.
    await vi.waitFor(() => {
      fixture.detectChanges();
      for (const label of ['Edit secret', 'Delete secret'])
        expect(
          page
            .querySelector(`[aria-label="${label}"]`)
            ?.classList.contains('config-managed-action'),
          label
        ).toBe(true);
    });
  });

  const managed = {
    get: async () =>
      ({
        kind: 'Secret',
        resourceId: 'crm-key',
        ownership: 'file-managed',
        source: 'acme/secrets/crm-key.json',
        generation: 2,
      }) as never,
  };

  it('tells how to change the stored value of a managed secret without pointing to Edit', async () => {
    const unmanaged = await render({ getById: vi.fn().mockResolvedValue(crm) });
    expect(unmanaged.page.textContent).toContain('to change it, edit the secret and enter a new');
    TestBed.resetTestingModule();

    // The notice tells how to change the file to a caller who may apply it.
    vi.spyOn(JwtService.prototype, 'canUseConfigPortability').mockReturnValue(true);
    const { fixture, page } = await render({ getById: vi.fn().mockResolvedValue(crm) }, managed);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.componentInstance.managed).toBe(true);
    });
    expect(page.textContent).toContain('Stored encrypted. It is never shown.');
    expect(page.textContent).not.toContain('edit the secret and enter a new');
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(page.querySelector('app-config-ownership-notice')?.textContent).toContain(
        'set the environment variable the file names for it'
      );
    });
  });

  it('gives Delete of a managed secret that is in use the lock as its one reason', async () => {
    const { fixture } = await render(
      { getById: vi.fn().mockResolvedValue({ ...crm, usedBy: [shop] }) },
      managed
    );
    const tooltip = fixture.debugElement
      .query(By.css('button[aria-label="Delete secret"]'))
      .injector.get(MatTooltip);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(tooltip.message).toBe('Managed by acme/secrets/crm-key.json, read-only');
    });
    expect(fixture.componentInstance.deleteBlockedReason).toBe('');
  });

  it('downloads the configuration from the button between Edit and Delete', async () => {
    const { fixture, page } = await render({ getById: vi.fn().mockResolvedValue(crm) });
    const download = vi
      .spyOn(TestBed.inject(ConfigDocumentService), 'downloadWithFeedback')
      .mockResolvedValue();
    const actions = [...page.querySelectorAll('.hero-actions > *')].map(
      (action) => action.getAttribute('aria-label') ?? action.tagName.toLowerCase()
    );
    expect(actions).toEqual([
      'Edit secret',
      'Download configuration',
      'app-docs-link',
      'Delete secret',
    ]);

    page.querySelector<HTMLButtonElement>('button[aria-label="Download configuration"]')!.click();
    fixture.detectChanges();
    expect(download).toHaveBeenCalledWith('Secret', 'crm-key');
  });

  it('keeps Download configuration busy while the download runs', async () => {
    vi.spyOn(ConfigDocumentService.prototype, 'isDownloading').mockReturnValue(true);
    const { page } = await render({ getById: vi.fn().mockResolvedValue(crm) });
    const download = page.querySelector('[aria-label="Download configuration"]')!;
    expect(download.getAttribute('aria-disabled')).toBe('true');
    expect(download.getAttribute('aria-busy')).toBe('true');
  });

  it('shows the unmanaged view when the ownership lookup fails', async () => {
    const { fixture, page } = await render(
      { getById: vi.fn().mockResolvedValue({ ...crm, usedBy: [shop] }) },
      { get: () => Promise.reject(new Error('lookup failed')) }
    );
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.componentInstance.managed).toBe(false);
    expect(page.textContent).toContain('to change it, edit the secret and enter a new');
    expect(fixture.componentInstance.deleteBlockedReason).toBe(
      'In use. Change the entries under Used By first.'
    );
  });

  it('hides Download configuration from a caller who may not download it', async () => {
    const canDownload = vi
      .spyOn(ConfigDocumentService.prototype, 'canDownload')
      .mockReturnValue(false);
    const { page } = await render({ getById: vi.fn().mockResolvedValue(crm) });
    expect(canDownload).toHaveBeenCalledWith('Secret');
    expect(page.querySelector('[aria-label="Download configuration"]')).toBeNull();
  });

  it('marks a field that cannot name a secret yet', async () => {
    const { page } = await render({
      getById: vi.fn().mockResolvedValue({ ...crm, uses: [crm.uses[0], 'Future:field'] }),
    });
    const items = [...page.querySelectorAll('.field-list:not(.used-by) li')];
    expect(items[0].querySelector('.badge')).toBeNull();
    expect(items[1].querySelector('.badge')?.textContent?.trim()).toBe('Cannot name a secret yet');
  });

  it('keeps Delete from a secret that is in use, and says why', async () => {
    const remove = vi.fn();
    const { fixture, page } = await render({
      getById: vi.fn().mockResolvedValue({ ...crm, usedBy: [shop] }),
      delete: remove,
    });
    const button = page.querySelector<HTMLButtonElement>('button[aria-label="Delete secret"]')!;
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(fixture.componentInstance.deleteBlockedReason).toBe(
      'In use. Change the entries under Used By first.'
    );
    await fixture.componentInstance.deleteSecret();
    expect(remove).not.toHaveBeenCalled();
  });

  it('shows why the secret could not be loaded and loads it again on Retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const getById = vi
      .fn()
      .mockRejectedValueOnce({ statusCode: 404, message: "Secret 'crm-key' not found" })
      .mockResolvedValue(crm);
    const { fixture, page } = await render({ getById });

    expect(page.querySelector('[role="alert"]')?.textContent).toContain(
      "Failed to load secret: Secret 'crm-key' not found"
    );
    const retry = [...page.querySelectorAll<HTMLButtonElement>('app-load-error button')].find(
      (button) => button.textContent?.includes('Retry')
    )!;
    retry.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(page.querySelector('h1')?.textContent).toContain('crm-key');
    });
  });

  it('deletes the secret after confirmation and returns to the list', async () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    const { component, snackBar, navigate } = await render({
      getById: vi.fn().mockResolvedValue(crm),
      delete: remove,
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);

    await component.deleteSecret();

    expect(confirm).toHaveBeenCalledWith(
      'Delete secret "crm-key"? Its stored value is deleted with it. This cannot be undone.'
    );
    expect(remove).toHaveBeenCalledWith('crm-key');
    expect(snackBar.open).toHaveBeenCalledWith('Secret deleted', 'Close', { duration: 3000 });
    expect(navigate).toHaveBeenCalledWith(['../'], expect.anything());
  });

  it('stays on the page and says why when the delete fails or is declined', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const remove = vi.fn().mockRejectedValue({ statusCode: 500, message: 'x' });
    const { component, snackBar, navigate } = await render({
      getById: vi.fn().mockResolvedValue(crm),
      delete: remove,
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);

    await component.deleteSecret();
    expect(remove).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    await component.deleteSecret();
    expect(snackBar.open.mock.calls.at(-1)?.[0]).toBe('Failed to delete secret: x');
    expect(navigate).not.toHaveBeenCalled();
    expect(component.deleting).toBe(false);
  });
  it('says which resources still name the secret when the delete is refused', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const message =
      "Secret 'crm-key' is used by webhook endpoint 'shop'. Change these first, then delete the secret.";
    const { component, snackBar, navigate } = await render({
      getById: vi.fn().mockResolvedValue(crm),
      delete: vi.fn().mockRejectedValue({ statusCode: 409, message, error: 'Conflict' }),
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    await component.deleteSecret();

    expect(snackBar.open.mock.calls.at(-1)?.[0]).toBe(`Failed to delete secret: ${message}`);
    expect(navigate).not.toHaveBeenCalled();
    expect(component.secret?.id).toBe('crm-key');
  });
  it('links the entries that name the secret to their pages, or says that none does', async () => {
    const used = await render({
      getById: vi.fn().mockResolvedValue({
        ...crm,
        usedBy: [shop, registry, upstream, kms, apiClient, publication],
      }),
    });
    expect(
      [...used.page.querySelectorAll('ul.used-by li a')].map((link) => [
        link.textContent?.trim(),
        link.getAttribute('href'),
      ])
    ).toEqual([
      ["webhook endpoint 'shop'", '/webhook-endpoints/shop'],
      ["attribute provider 'registry'", '/attribute-providers/registry'],
      ["authorization server 'login'", '/issuance-config'],
      ["KMS provider 'vault'", '/kms'],
      ["client 'billing'", '/clients/billing'],
      ['the status list publication target', '/status-list-config'],
    ]);
    TestBed.resetTestingModule();

    // A kind a later backend adds is shown as text, and still keeps the secret from deletion.
    const later = await render({
      getById: vi.fn().mockResolvedValue({
        ...crm,
        usedBy: [{ kind: 'Future', id: 'x', description: "future 'x'" }],
      }),
    });
    const entry = later.page.querySelector('ul.used-by li');
    expect(entry?.textContent?.trim()).toBe("future 'x'");
    expect(entry?.querySelector('a')).toBeNull();
    expect(later.fixture.componentInstance.inUse).toBe(true);
    TestBed.resetTestingModule();

    const unused = await render({ getById: vi.fn().mockResolvedValue({ ...crm, usedBy: [] }) });
    expect(unused.page.querySelector('.used-by-empty')?.textContent?.trim()).toBe(
      'Nothing names this secret: no webhook endpoint, attribute provider, authorization server, KMS provider, API client or status list publication target.'
    );
  });

  it('shows an entry as text when the caller lacks the role its page needs', async () => {
    const entries = (page: HTMLElement) =>
      [...page.querySelectorAll('ul.used-by li')].map((li) => [
        li.textContent?.trim(),
        li.querySelector('a')?.getAttribute('href') ?? null,
      ]);
    const getById = () => vi.fn().mockResolvedValue({ ...crm, usedBy: [shop, registry, upstream] });

    // Only the secrets: no page of the entries opens.
    grantRoles(['secrets:manage']);
    const none = await render({ getById: getById() });
    expect(entries(none.page)).toEqual([
      ["webhook endpoint 'shop'", null],
      ["attribute provider 'registry'", null],
      ["authorization server 'login'", null],
    ]);
    expect(none.component.inUse).toBe(true);
    TestBed.resetTestingModule();

    // The verifier side reads webhook endpoints, not the issuer's resources.
    grantRoles(['secrets:manage', 'presentation:read']);
    const verifier = await render({ getById: getById() });
    expect(entries(verifier.page)).toEqual([
      ["webhook endpoint 'shop'", '/webhook-endpoints/shop'],
      ["attribute provider 'registry'", null],
      ["authorization server 'login'", null],
    ]);
    TestBed.resetTestingModule();

    grantRoles(['secrets:manage', 'issuance:read']);
    const issuer = await render({ getById: getById() });
    expect(entries(issuer.page).map(([, href]) => href)).toEqual([
      '/webhook-endpoints/shop',
      '/attribute-providers/registry',
      '/issuance-config',
    ]);
  });

  it('links a KMS provider that names the secret only for a caller who sees its credentials there', async () => {
    const link = (page: HTMLElement) =>
      page.querySelector('ul.used-by li a')?.getAttribute('href') ?? null;
    const getById = () => vi.fn().mockResolvedValue({ ...crm, usedBy: [kms] });

    grantRoles(['secrets:manage']);
    const plain = await render({ getById: getById() });
    expect(plain.page.querySelector('ul.used-by li')?.textContent?.trim()).toBe(
      "KMS provider 'vault'"
    );
    expect(link(plain.page)).toBeNull();
    TestBed.resetTestingModule();

    // keys:manage opens KMS Providers, but only keys:export shows the credentials there.
    grantRoles(['secrets:manage', 'keys:manage']);
    const keys = await render({ getById: getById() });
    expect(link(keys.page)).toBeNull();
    TestBed.resetTestingModule();

    grantRoles(['secrets:manage', 'keys:export']);
    const exporter = await render({ getById: getById() });
    expect(link(exporter.page)).toBe('/kms');
  });

  it('links an API client and the status list publication target only with the roles of their pages', async () => {
    const entries = (page: HTMLElement) =>
      [...page.querySelectorAll('ul.used-by li')].map((li) => [
        li.textContent?.trim(),
        li.querySelector('a')?.getAttribute('href') ?? null,
      ]);
    const getById = () => vi.fn().mockResolvedValue({ ...crm, usedBy: [apiClient, publication] });

    grantRoles(['secrets:manage']);
    const plain = await render({ getById: getById() });
    expect(entries(plain.page)).toEqual([
      ["client 'billing'", null],
      ['the status list publication target', null],
    ]);
    TestBed.resetTestingModule();

    grantRoles(['secrets:manage', 'clients:manage']);
    const clients = await render({ getById: getById() });
    expect(entries(clients.page)).toEqual([
      ["client 'billing'", '/clients/billing'],
      ['the status list publication target', null],
    ]);
    TestBed.resetTestingModule();

    grantRoles(['secrets:manage', 'issuance:read']);
    const issuer = await render({ getById: getById() });
    expect(entries(issuer.page)).toEqual([
      ["client 'billing'", null],
      ['the status list publication target', '/status-list-config'],
    ]);
  });
});
