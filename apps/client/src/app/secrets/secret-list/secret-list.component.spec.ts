import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { provideRouter } from '@angular/router';
import type { SecretResponseDto } from '@eudiplo/sdk-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { describeListStates } from '../../common/base-async-list.testing';
import { grantEveryRole } from '../../common/role-lock.testing';
import { ConfigOwnershipService } from '../../config-portability/config-ownership.service';
import { SecretService } from '../secret.service';
import { SecretListComponent } from './secret-list.component';

// The tests are about what the actions do; role locks have their own tests.
beforeEach(() => grantEveryRole());

const crm: SecretResponseDto = {
  id: 'crm-key',
  description: 'API key of the CRM',
  source: { type: 'stored' },
  uses: ['WebhookEndpoint:auth.config.value'],
  destinations: ['https://crm.example'],
  allowAnyDestination: false,
  valueUpdatedAt: '2026-12-01T00:00:00.000Z',
};

const vault = {
  id: 'billing',
  source: { type: 'vault', mount: 'kv', path: 'eudiplo/billing', key: 'token' },
  uses: ['AttributeProvider:auth.config.value', 'Client:secret'],
  destinations: null,
  allowAnyDestination: true,
} as SecretResponseDto;

describe('SecretListComponent', () => {
  describeListStates({
    component: SecretListComponent,
    service: SecretService,
    fetchMethod: 'getAll',
    item: crm as never,
    loading: 'Loading secrets',
    empty: 'No secrets yet.',
    create: 'Create secret',
    heading: 'h1',
    firstCell: 'crm-key',
    failure: 'Failed to load secrets',
  });

  describe('with secrets', () => {
    afterEach(() => {
      vi.restoreAllMocks();
      TestBed.resetTestingModule();
    });

    async function render(
      service: Partial<SecretService>,
      ownership?: Partial<ConfigOwnershipService>
    ) {
      const snackBar = { open: vi.fn() };
      TestBed.configureTestingModule({
        imports: [SecretListComponent],
        providers: [
          provideRouter([]),
          {
            provide: SecretService,
            useValue: {
              getAll: async () => [crm, vault],
              // A single secret comes with what names it: nothing, unless a test says so.
              getById: async (id: string) => ({ ...(id === crm.id ? crm : vault), usedBy: [] }),
              ...service,
            },
          },
          { provide: MatSnackBar, useValue: snackBar },
          ...(ownership ? [{ provide: ConfigOwnershipService, useValue: ownership }] : []),
        ],
      });
      const fixture = TestBed.createComponent(SecretListComponent);
      fixture.detectChanges();
      const page = fixture.nativeElement as HTMLElement;
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(page.querySelectorAll('a.item-link')).toHaveLength(2);
      });
      return { fixture, page, component: fixture.componentInstance, snackBar };
    }

    const ids = (page: HTMLElement) =>
      [...page.querySelectorAll('a.item-link')].map((link) => link.textContent?.trim());

    it('locks Edit and Delete of a file-managed secret and says why', async () => {
      const get = vi.fn(async (_kind: string, id: string) =>
        id === 'crm-key'
          ? ({ ownership: 'file-managed', source: 'folder:acme' } as never)
          : undefined
      );
      const getById = vi.fn();
      const remove = vi.fn();
      const { fixture, page, component } = await render({ getById, delete: remove }, { get });
      const action = (label: string) => page.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;

      await vi.waitFor(() => {
        fixture.detectChanges();
        for (const label of ['Edit secret crm-key', 'Delete secret crm-key']) {
          expect(action(label).getAttribute('aria-disabled'), label).toBe('true');
          expect(action(label).classList, label).toContain('config-managed-action');
        }
      });
      // The other secret is not managed.
      for (const label of ['Edit secret billing', 'Delete secret billing']) {
        expect(action(label).classList, label).not.toContain('config-managed-action');
      }
      expect(action('Delete secret crm-key').getAttribute('aria-description')).toBe(
        'Managed by folder:acme, read-only'
      );

      const deleteSecret = vi.spyOn(component, 'deleteSecret');
      action('Delete secret crm-key').click();
      expect(deleteSecret).not.toHaveBeenCalled();
      expect(getById).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
    });

    it('lists the secrets by ID with source, fields and origins, and never a value', async () => {
      const { page } = await render({});
      const rows = [...page.querySelectorAll('tr.mat-mdc-row')];

      expect(ids(page)).toEqual(['billing', 'crm-key']);
      expect(rows[1].querySelector('a.item-link')?.getAttribute('href')).toBe('/crm-key');
      expect(rows[1].textContent).toContain('API key of the CRM');
      expect(rows.map((row) => row.querySelector('.badge')?.textContent?.trim())).toEqual([
        'Vault',
        'Stored value',
      ]);
      expect(
        [...rows[0].querySelectorAll('.role-badge')].map((badge) => badge.textContent?.trim())
        // A field that cannot name a secret yet says so, as its group in the form does.
      ).toEqual([
        'Attribute provider: API key',
        'API client: client secret (cannot name a secret yet)',
      ]);
      expect(
        rows[0].querySelector('.destinations .badge.status-warning')?.textContent?.trim()
      ).toBe('Any address');
      expect(rows[1].querySelector('.destinations')?.textContent?.trim()).toBe(
        'https://crm.example'
      );
      expect(page.querySelector('.table-title output')?.textContent?.trim()).toBe('2 secrets');
      expect(page.querySelector('.info-box[role="note"]')?.textContent).toContain(
        'Webhook endpoints and attribute providers can name a secret'
      );
    });

    it('finds secrets by field name or origin', async () => {
      const { fixture, page } = await render({});
      const field = page.querySelector<HTMLInputElement>('input[type="search"]')!;
      const type = (value: string) => {
        field.value = value;
        field.dispatchEvent(new Event('input'));
        fixture.detectChanges();
      };

      type('webhook');
      expect(ids(page)).toEqual(['crm-key']);
      type('client secret');
      expect(ids(page)).toEqual(['billing']);
      type('nothing');
      expect(page.querySelector('.no-match')?.textContent).toContain(
        'No secret matches "nothing".'
      );
    });

    it('deletes a secret once after confirmation and removes its row', async () => {
      let finish!: () => void;
      const remove = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
      const { fixture, page, component, snackBar } = await render({ delete: remove as never });
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);

      const deleting = component.deleteSecret(crm);
      await vi.waitFor(() => expect(remove).toHaveBeenCalled());
      fixture.detectChanges();
      expect(confirm).toHaveBeenCalledWith(
        'Delete secret "crm-key"? Its stored value is deleted with it. This cannot be undone.'
      );
      expect(page.querySelectorAll('button.delete-action')[1].getAttribute('aria-disabled')).toBe(
        'true'
      );
      await component.deleteSecret(crm);
      expect(remove).toHaveBeenCalledTimes(1);

      finish();
      await deleting;
      fixture.detectChanges();
      expect(remove).toHaveBeenCalledWith('crm-key');
      expect(snackBar.open).toHaveBeenCalledWith('Secret deleted', 'Close', { duration: 3000 });
      expect(ids(page)).toEqual(['billing']);
    });

    it('keeps the secret and says why when the delete fails', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { fixture, page, component, snackBar } = await render({
        delete: vi.fn().mockRejectedValue({ statusCode: 500, message: 'x' }),
      });
      vi.spyOn(window, 'confirm').mockReturnValue(true);

      await component.deleteSecret(crm);
      fixture.detectChanges();

      expect(snackBar.open.mock.calls.at(-1)?.[0]).toBe('Failed to delete secret: x');
      expect(ids(page)).toEqual(['billing', 'crm-key']);
    });

    it('keeps the secret and lists what still names it when the delete is refused', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const message =
        "Secret 'crm-key' is used by webhook endpoint 'shop'. Change these first, then delete the secret.";
      const { fixture, page, component, snackBar } = await render({
        delete: vi.fn().mockRejectedValue({ statusCode: 409, message }),
      });
      vi.spyOn(window, 'confirm').mockReturnValue(true);

      await component.deleteSecret(crm);
      fixture.detectChanges();

      expect(snackBar.open.mock.calls.at(-1)?.[0]).toBe(`Failed to delete secret: ${message}`);
      expect(ids(page)).toEqual(['billing', 'crm-key']);
    });

    it('does not ask to delete a secret that is in use, and says what names it', async () => {
      const remove = vi.fn();
      const getById = vi.fn().mockResolvedValue({
        ...crm,
        usedBy: [
          { kind: 'WebhookEndpoint', id: 'shop', description: "webhook endpoint 'shop'" },
          { kind: 'IssuanceConfig', id: 'login', description: "authorization server 'login'" },
        ],
      });
      const { fixture, page, component, snackBar } = await render({ getById, delete: remove });
      const confirm = vi.spyOn(window, 'confirm');

      expect(await component.deleteSecret(crm)).toBe(false);
      fixture.detectChanges();

      expect(getById).toHaveBeenCalledWith('crm-key');
      expect(confirm).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      expect(snackBar.open.mock.calls.at(-1)?.[0]).toBe(
        `Secret "crm-key" is used by webhook endpoint 'shop', authorization server 'login'. Change these first, then delete the secret.`
      );
      expect(ids(page)).toEqual(['billing', 'crm-key']);
      // Delete can be used again, for example once the entries were changed.
      const button = page.querySelectorAll<HTMLButtonElement>('button.delete-action')[1];
      expect(button.disabled).toBe(false);
      expect(button.getAttribute('aria-disabled')).not.toBe('true');
    });

    it('keeps every Delete focusable while it looks up what names the secret', async () => {
      let answer!: (secret: SecretResponseDto) => void;
      const getById = vi.fn(() => new Promise<SecretResponseDto>((resolve) => (answer = resolve)));
      const { fixture, page, component } = await render({ getById });
      vi.spyOn(window, 'confirm').mockReturnValue(false);

      const deleting = component.deleteSecret(crm);
      fixture.detectChanges();
      for (const button of page.querySelectorAll<HTMLButtonElement>('button.delete-action')) {
        expect(button.disabled).toBe(false);
        expect(button.getAttribute('aria-disabled')).toBe('true');
      }
      expect(component.deleteSecretTooltip('crm-key')).toBe('Checking what names the secret…');
      expect(component.deleteSecretTooltip('billing')).toBe(
        'Wait until the other delete has finished'
      );
      // A second click while the lookup runs asks nothing.
      await component.deleteSecret(vault);
      expect(getById).toHaveBeenCalledTimes(1);

      answer({ ...crm, usedBy: [] });
      await deleting;
      expect(component.deleteSecretTooltip('crm-key')).toBe('Delete secret');
    });

    it('does not ask when the secret could not be looked up, and says why', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const remove = vi.fn();
      const { component, snackBar } = await render({
        getById: vi
          .fn()
          .mockRejectedValue({ statusCode: 404, message: "Secret 'crm-key' not found" }),
        delete: remove,
      });
      const confirm = vi.spyOn(window, 'confirm');

      expect(await component.deleteSecret(crm)).toBe(false);

      expect(confirm).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      expect(snackBar.open.mock.calls.at(-1)?.[0]).toBe(
        "Failed to delete secret: Secret 'crm-key' not found"
      );
      expect(component.checkingId).toBeUndefined();
    });

    it('deletes nothing when the confirmation is declined', async () => {
      const remove = vi.fn(async () => undefined);
      const { component } = await render({ delete: remove as never });
      vi.spyOn(window, 'confirm').mockReturnValue(false);

      await component.deleteSecret(crm);

      expect(remove).not.toHaveBeenCalled();
    });
  });
});
