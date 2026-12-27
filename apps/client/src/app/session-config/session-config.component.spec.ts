import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { MatSelect } from '@angular/material/select';
import { MatSnackBar } from '@angular/material/snack-bar';
import { By } from '@angular/platform-browser';
import { client } from '@eudiplo/sdk-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  expectResetAvailable,
  expectResetUnavailable,
  expectSaveWaiting,
  findButton as button,
  loseFocus,
  NOTHING_TO_RESET,
  RESET_WHILE_SAVING,
} from '../common/settings-screen.testing';
import { ConfigOwnershipService } from '../config-portability/config-ownership.service';
import { SessionConfigComponent } from './session-config.component';
import { grantEveryRole, grantRoles } from '../common/role-lock.testing';

// The tests are about what the actions do; role locks have their own tests.
beforeEach(() => grantEveryRole());

/** A response, or `'unreachable'` for a backend that does not answer. */
type StubResponse = { status: number; body?: unknown } | 'unreachable';

describe('SessionConfigComponent', () => {
  let responses: Record<string, StubResponse>;
  let requests: string[];
  let putBodies: unknown[];
  let snackBar: { open: ReturnType<typeof vi.fn> };
  let fixture: ComponentFixture<SessionConfigComponent>;

  async function render(): Promise<HTMLElement> {
    fixture = TestBed.createComponent(SessionConfigComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.isLoading).toBe(false));
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  /** Clicks a button and waits for the snackbar that reports the outcome. */
  async function clickAndWait(element: HTMLElement, label: string): Promise<void> {
    snackBar.open.mockClear();
    button(element, label).click();
    await vi.waitFor(() => expect(snackBar.open).toHaveBeenCalled());
    fixture.detectChanges();
  }

  function settingsTitle(element: HTMLElement): HTMLElement | null {
    return element.querySelector('h1');
  }

  /** Opens the cleanup mode select and returns its "Use global default" option. */
  function globalDefaultOption(): HTMLElement {
    const select = fixture.debugElement.query(By.directive(MatSelect))
      .componentInstance as MatSelect;
    select.open();
    fixture.detectChanges();
    const option = document.querySelector<HTMLElement>('.cdk-overlay-container mat-option');
    if (!option?.textContent?.includes('Use global default')) {
      throw new Error('No "Use global default" option');
    }
    return option;
  }

  /** Picks a cleanup mode option through the opened select, as a user would. */
  function pickCleanupMode(label: string): void {
    const select = fixture.debugElement.query(By.directive(MatSelect))
      .componentInstance as MatSelect;
    select.open();
    fixture.detectChanges();
    const option = [
      ...document.querySelectorAll<HTMLElement>('.cdk-overlay-container mat-option'),
    ].find((o) => o.textContent?.includes(label));
    if (!option) throw new Error(`No option "${label}"`);
    option.click();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    responses = {};
    requests = [];
    putBodies = [];
    snackBar = { open: vi.fn() };
    client.setConfig({
      fetch: vi.fn<typeof fetch>(async (input) => {
        const request = input as Request;
        const key = `${request.method} ${new URL(request.url).pathname}`;
        requests.push(key);
        if (request.method === 'PUT') putBodies.push(await request.json());
        const stub = responses[key] ?? { status: 404, body: {} };
        if (stub === 'unreachable') throw new TypeError('Failed to fetch');
        return new Response(stub.status === 204 ? null : JSON.stringify(stub.body ?? {}), {
          status: stub.status,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    });
    await TestBed.configureTestingModule({
      imports: [SessionConfigComponent],
      providers: [
        {
          provide: ConfigOwnershipService,
          useValue: { get: async () => undefined },
        },
      ],
    })
      // The component imports MatSnackBarModule, whose provider wins over a root provider.
      .overrideProvider(MatSnackBar, { useValue: snackBar })
      .compileComponents();
  });

  afterEach(() => {
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined) });
    vi.unstubAllGlobals();
  });

  const loadFailure: StubResponse = {
    status: 500,
    body: { statusCode: 500, message: 'Internal server error' },
  };
  const conflict = {
    statusCode: 409,
    error: 'Conflict',
    message:
      "Tenant 'tenant' is file-managed by provisioning. Detach it before changing it through the API or UI.",
  };

  it('shows the settings to a reader in a disabled form that sends nothing', async () => {
    grantRoles(['presentation:read']);
    responses['GET /api/session-config'] = { status: 200, body: { ttlSeconds: 3600 } };

    const element = await render();

    expect(element.querySelector('app-read-only-notice')?.textContent).toContain(
      'Read-only: changing these settings needs the issuance:manage or presentation:manage role.'
    );
    const ttl = element.querySelector<HTMLInputElement>('input[formcontrolname="ttlSeconds"]')!;
    expect(ttl.disabled).toBe(true);
    expect(ttl.value).toBe('3600');
    expect(element.querySelector<HTMLButtonElement>('.ttl-presets button')!.disabled).toBe(true);
    const save = button(element, 'Save Configuration');
    expect(save.getAttribute('aria-disabled')).toBe('true');
    save.click();
    element.querySelector('form')!.dispatchEvent(new Event('submit'));
    await fixture.whenStable();

    expect(requests).toEqual(['GET /api/session-config']);
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(false);
  });

  it('shows an error with a retry instead of an editable form when loading fails', async () => {
    responses['GET /api/session-config'] = loadFailure;

    const element = await render();

    expect(element.querySelector('[role="alert"]')?.textContent).toContain(
      'Failed to load the session settings: Internal server error'
    );
    expect(element.querySelector('form')).toBeNull();
    expect(element.textContent).not.toContain('Save Configuration');
    expect(button(element, 'Retry')).toBeTruthy();
  });

  it('says so when the backend cannot be reached', async () => {
    responses['GET /api/session-config'] = 'unreachable';

    const element = await render();

    expect(element.querySelector('[role="alert"]')?.textContent).toContain(
      'Failed to load the session settings: the backend could not be reached. ' +
        'Check the connection and try again.'
    );
    expect(element.querySelector('form')).toBeNull();
  });

  it('shows the form once a retry after a failed load succeeds', async () => {
    responses['GET /api/session-config'] = loadFailure;
    const element = await render();

    responses['GET /api/session-config'] = { status: 200, body: { ttlSeconds: 3600 } };
    button(element, 'Retry').click();
    await vi.waitFor(() => expect(fixture.componentInstance.loadError).toBe(''));
    await vi.waitFor(() => expect(fixture.componentInstance.isLoading).toBe(false));
    fixture.detectChanges();

    expect(element.querySelector('form')).not.toBeNull();
    expect(fixture.componentInstance.configForm.value.ttlSeconds).toBe(3600);
    const summary = element.querySelector('.summary-card')?.textContent;
    expect(summary).toContain('1 hour');
    expect(summary).toContain('Global default (SESSION_CLEANUP_MODE of this instance)');
    expect(summary).not.toContain('Full Delete');
  });

  it('shows the backend message when saving is rejected', async () => {
    responses['GET /api/session-config'] = { status: 200, body: {} };
    responses['PUT /api/session-config'] = { status: 409, body: conflict };
    // A first TTL may be shorter than SESSION_TTL, so the save asks first.
    vi.stubGlobal('confirm', () => true);
    const element = await render();
    fixture.componentInstance.configForm.patchValue({ ttlSeconds: 3600 });
    fixture.detectChanges();

    loseFocus();
    await clickAndWait(element, 'Save Configuration');

    expect(snackBar.open.mock.lastCall?.[0]).toBe(
      "Failed to save configuration: Tenant 'tenant' is file-managed by provisioning. Detach it before changing it through the API or UI."
    );
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(document.activeElement).toBe(button(element, 'Save Configuration'));
    });
  });

  it('leaves the cleanup mode out of the update while it follows the global default', async () => {
    responses['GET /api/session-config'] = { status: 200, body: {} };
    responses['PUT /api/session-config'] = { status: 200, body: { ttlSeconds: 3600 } };
    const element = await render();

    expect(fixture.componentInstance.configForm.value.cleanupMode).toBeNull();
    expect(globalDefaultOption().getAttribute('aria-disabled')).toBe('false');
    // Nothing is stored, so there is nothing to reset.
    expectResetUnavailable(fixture, NOTHING_TO_RESET);
    const confirm = vi.fn<(message?: string) => boolean>(() => true);
    vi.stubGlobal('confirm', confirm);
    // disabledInteractive does not stop the click on a <button>.
    button(element, 'Reset to Defaults').click();
    await new Promise((resolve) => setTimeout(resolve));
    expect(confirm).not.toHaveBeenCalled();
    expect(requests).not.toContain('DELETE /api/session-config');
    expect(element.textContent).toContain('This tenant already follows the global defaults.');
    pickCleanupMode('Anonymize');
    pickCleanupMode('Use global default');
    expect(fixture.componentInstance.configForm.value.cleanupMode).toBeNull();
    fixture.componentInstance.configForm.patchValue({ ttlSeconds: 3600 });
    fixture.detectChanges();
    await clickAndWait(element, 'Save Configuration');

    expect(putBodies).toEqual([{ ttlSeconds: 3600 }]);
  });

  it('asks before a save switches to Full Delete, and saves nothing when declined', async () => {
    responses['GET /api/session-config'] = { status: 200, body: { ttlSeconds: 86400 } };
    responses['PUT /api/session-config'] = {
      status: 200,
      body: { ttlSeconds: 86400, cleanupMode: 'full' },
    };
    const confirm = vi.fn<(message?: string) => boolean>(() => false);
    vi.stubGlobal('confirm', confirm);
    const element = await render();

    fixture.componentInstance.configForm.patchValue({ cleanupMode: 'full' });
    fixture.detectChanges();
    expect(element.querySelector('.info-box.warning')?.textContent).toContain(
      'the Web Client can no longer revoke, suspend or reinstate them'
    );
    button(element, 'Save Configuration').click();
    await new Promise((resolve) => setTimeout(resolve));

    expect(confirm.mock.lastCall?.[0]).toContain(
      'From the next cleanup run, sessions older than 1 day are deleted completely.'
    );
    expect(confirm.mock.lastCall?.[0]).toContain(
      'only POST /api/session/revoke with the session ID'
    );
    expect(confirm.mock.lastCall?.[0]).toContain('This cannot be undone.');
    expect(putBodies).toEqual([]);

    confirm.mockReturnValue(true);
    await clickAndWait(element, 'Save Configuration');

    expect(putBodies).toEqual([{ ttlSeconds: 86400, cleanupMode: 'full' }]);
  });

  it('asks before a shorter TTL while cleanup deletes, but not for a longer one', async () => {
    responses['GET /api/session-config'] = {
      status: 200,
      body: { ttlSeconds: 86400, cleanupMode: 'full' },
    };
    responses['PUT /api/session-config'] = {
      status: 200,
      body: { ttlSeconds: 3600, cleanupMode: 'full' },
    };
    const confirm = vi.fn<(message?: string) => boolean>(() => true);
    vi.stubGlobal('confirm', confirm);
    const element = await render();

    fixture.componentInstance.configForm.patchValue({ ttlSeconds: 3600 });
    fixture.detectChanges();
    await clickAndWait(element, 'Save Configuration');

    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.lastCall?.[0]).toContain(
      'sessions older than 1 hour are deleted completely'
    );

    responses['PUT /api/session-config'] = {
      status: 200,
      body: { ttlSeconds: 604800, cleanupMode: 'full' },
    };
    fixture.componentInstance.configForm.patchValue({ ttlSeconds: 604800 });
    fixture.detectChanges();
    await clickAndWait(element, 'Save Configuration');

    expect(confirm).toHaveBeenCalledOnce();
    expect(putBodies).toHaveLength(2);
  });

  it('does not ask when cleanup anonymizes, which keeps the sessions', async () => {
    responses['GET /api/session-config'] = {
      status: 200,
      body: { ttlSeconds: 86400, cleanupMode: 'anonymize' },
    };
    responses['PUT /api/session-config'] = {
      status: 200,
      body: { ttlSeconds: 3600, cleanupMode: 'anonymize' },
    };
    const confirm = vi.fn<(message?: string) => boolean>(() => true);
    vi.stubGlobal('confirm', confirm);
    const element = await render();

    fixture.componentInstance.configForm.patchValue({ ttlSeconds: 3600 });
    fixture.detectChanges();
    await clickAndWait(element, 'Save Configuration');

    expect(confirm).not.toHaveBeenCalled();
    expect(putBodies).toHaveLength(1);
  });

  /** Renders the stored settings, applies the form change and clicks Save with the question declined. */
  async function declinedSave(
    stored: Record<string, unknown>,
    change: Record<string, unknown>
  ): Promise<{ element: HTMLElement; confirm: ReturnType<typeof vi.fn<(m?: string) => boolean>> }> {
    responses['GET /api/session-config'] = { status: 200, body: stored };
    responses['PUT /api/session-config'] = { status: 200, body: {} };
    const confirm = vi.fn<(m?: string) => boolean>(() => false);
    vi.stubGlobal('confirm', confirm);
    const element = await render();
    fixture.componentInstance.configForm.patchValue(change);
    fixture.detectChanges();
    button(element, 'Save Configuration').click();
    // The SDK awaits before it calls fetch; let a save that was not stopped reach it.
    await new Promise((resolve) => setTimeout(resolve));
    return { element, confirm };
  }

  it('asks before a stored TTL is cleared while cleanup deletes: SESSION_TTL may be shorter', async () => {
    const { confirm } = await declinedSave(
      { ttlSeconds: 2592000, cleanupMode: 'full' },
      { ttlSeconds: null }
    );

    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.lastCall?.[0]).toContain(
      'sessions older than SESSION_TTL are deleted completely'
    );
    expect(confirm.mock.lastCall?.[0]).not.toContain('30 days');
    expect(putBodies).toEqual([]);
  });

  it('asks before a stored TTL is cleared while the global cleanup mode applies', async () => {
    const { element, confirm } = await declinedSave({ ttlSeconds: 2592000 }, { ttlSeconds: '' });

    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.lastCall?.[0]).toContain(
      'sessions older than SESSION_TTL are cleaned up with SESSION_CLEANUP_MODE, which can delete them completely'
    );
    expect(confirm.mock.lastCall?.[0]).toContain(
      'only POST /api/session/revoke with the session ID'
    );
    expect(putBodies).toEqual([]);

    // Accepted, the save clears the TTL.
    confirm.mockReturnValue(true);
    await clickAndWait(element, 'Save Configuration');
    expect(putBodies).toEqual([{ ttlSeconds: null }]);
  });

  it('names SESSION_TTL, not the cleared TTL, when the same save switches to Full Delete', async () => {
    const { confirm } = await declinedSave(
      { ttlSeconds: 604800, cleanupMode: 'anonymize' },
      { ttlSeconds: null, cleanupMode: 'full' }
    );

    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.lastCall?.[0]).toContain(
      'sessions older than SESSION_TTL are deleted completely'
    );
    expect(confirm.mock.lastCall?.[0]).not.toContain('7 days');
    expect(putBodies).toEqual([]);
  });

  it('asks before a first TTL while the global cleanup mode applies', async () => {
    const { confirm } = await declinedSave({}, { ttlSeconds: 3600 });

    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.lastCall?.[0]).toContain(
      'sessions older than 1 hour are cleaned up with SESSION_CLEANUP_MODE, which can delete them completely'
    );
    expect(putBodies).toEqual([]);
  });

  it('saves evidence, log and issuance record settings, and null clears a stored one', async () => {
    const stored = { ttlSeconds: 86400, cleanupMode: 'anonymize', logRetentionSeconds: 600 };
    responses['GET /api/session-config'] = { status: 200, body: stored };
    responses['PUT /api/session-config'] = { status: 200, body: stored };
    vi.stubGlobal('confirm', () => true);
    const element = await render();

    fixture.componentInstance.configForm.patchValue({
      evidenceRetentionSeconds: 31536000,
      logRetentionSeconds: null,
      keepIssuanceRecords: false,
    });
    fixture.detectChanges();
    expect(fixture.componentInstance.hasChanges).toBe(true);
    await clickAndWait(element, 'Save Configuration');

    expect(putBodies).toEqual([
      {
        ttlSeconds: 86400,
        cleanupMode: 'anonymize',
        evidenceRetentionSeconds: 31536000,
        logRetentionSeconds: null,
        keepIssuanceRecords: false,
      },
    ]);
  });

  it('asks before issuance records are no longer kept or evidence is removed sooner', async () => {
    const stored = { cleanupMode: 'anonymize', evidenceRetentionSeconds: 86400 };
    responses['GET /api/session-config'] = { status: 200, body: stored };
    responses['PUT /api/session-config'] = { status: 200, body: stored };
    const confirm = vi.fn<(message?: string) => boolean>(() => false);
    vi.stubGlobal('confirm', confirm);
    const element = await render();

    fixture.componentInstance.configForm.patchValue({
      keepIssuanceRecords: false,
      evidenceRetentionSeconds: 3600,
    });
    button(element, 'Save Configuration').click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalled());

    expect(confirm.mock.lastCall?.[0]).toContain(
      'Presented credentials and their verification results may be removed sooner.'
    );
    expect(confirm.mock.lastCall?.[0]).toContain(
      'Issuance sessions whose credentials carry a status are no longer kept'
    );
    expect(putBodies).toEqual([]);
  });

  it('leaves the issuance record setting and its Reset to tenant administrators', async () => {
    grantRoles(['issuance:manage']);
    const confirm = vi.fn<(message?: string) => boolean>(() => true);
    vi.stubGlobal('confirm', confirm);
    responses['GET /api/session-config'] = {
      status: 200,
      body: { ttlSeconds: 3600, keepIssuanceRecords: true },
    };
    const element = await render();

    expect(fixture.componentInstance.configForm.get('keepIssuanceRecords')?.disabled).toBe(true);
    expect(fixture.componentInstance.configForm.get('ttlSeconds')?.disabled).toBe(false);
    expect(element.textContent).toContain('Only a tenant administrator (tenant:admin)');
    expect(fixture.componentInstance.resetTooltip).toContain('tenant:admin');
    await fixture.componentInstance.onReset();
    expect(confirm).not.toHaveBeenCalled();
    expect(requests).not.toContain('DELETE /api/session-config');
  });

  describe('without tenant:admin', () => {
    const inEffect = {
      ttlSeconds: 604800,
      cleanupMode: 'anonymize',
      evidenceRetentionSeconds: 1209600,
      logRetentionSeconds: null as number | null,
      keepIssuanceRecords: true,
    };

    function fullDeleteOption(): HTMLElement {
      const select = fixture.debugElement.query(By.directive(MatSelect))
        .componentInstance as MatSelect;
      select.open();
      fixture.detectChanges();
      return [...document.querySelectorAll<HTMLElement>('.cdk-overlay-container mat-option')].find(
        (option) => option.textContent?.includes('Full Delete')
      )!;
    }

    function control(field: string) {
      return fixture.componentInstance.configForm.get(field)!;
    }

    /** Renders, and waits for the retention in effect, which the form does not wait for. */
    async function renderSettled(): Promise<HTMLElement> {
      const element = await render();
      await settle();
      return element;
    }

    async function settle(): Promise<void> {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }

    beforeEach(() => {
      grantRoles(['presentation:manage']);
      vi.stubGlobal('confirm', () => true);
      responses['GET /api/session-config'] = { status: 200, body: {} };
      responses['GET /api/session/stats'] = { status: 200, body: { retention: inEffect } };
    });

    it('compares with the retention in effect, also where the tenant stores nothing', async () => {
      const element = await renderSettled();
      expect(element.querySelector('.admin-only')?.textContent).toContain('tenant:admin');

      button(element, '1 hour').click();
      control('evidenceRetentionSeconds').setValue(1209599);
      control('logRetentionSeconds').setValue(3153600000);
      button(element, 'Save Configuration').click();
      fixture.detectChanges();

      const errors = [...element.querySelectorAll('mat-error')].map((e) => e.textContent?.trim());
      expect(errors).toEqual([
        'Now kept for 7 days. Only a tenant administrator (tenant:admin) can shorten this',
        'Now kept for 14 days. Only a tenant administrator (tenant:admin) can shorten this',
        'Now kept as long as their session. Only a tenant administrator (tenant:admin) can shorten this',
      ]);
      expect(putBodies).toEqual([]);
    });

    it('explains a refused TTL preset at once', async () => {
      const element = await renderSettled();
      button(element, '24 hours').click();
      fixture.detectChanges();
      expect(element.querySelector('mat-error')?.textContent).toContain('Now kept for 7 days.');
    });

    it('locks Full Delete with the reason while sessions are anonymized', async () => {
      await renderSettled();
      const option = fullDeleteOption();
      expect(option.getAttribute('aria-disabled')).toBe('true');
      expect(option.textContent).toContain('Only a tenant administrator (tenant:admin)');
    });

    it('offers Full Delete while it is already in effect', async () => {
      responses['GET /api/session/stats'] = {
        status: 200,
        body: { retention: { ...inEffect, cleanupMode: 'full' } },
      };
      await renderSettled();
      expect(fullDeleteOption().getAttribute('aria-disabled')).toBe('false');
    });

    it('does not ask when Full Delete is stored while it is in effect already', async () => {
      const confirm = vi.fn<(message?: string) => boolean>(() => false);
      vi.stubGlobal('confirm', confirm);
      responses['GET /api/session/stats'] = {
        status: 200,
        body: { retention: { ...inEffect, cleanupMode: 'full' } },
      };
      responses['PUT /api/session-config'] = { status: 200, body: { cleanupMode: 'full' } };
      const element = await renderSettled();
      control('cleanupMode').setValue('full');
      await clickAndWait(element, 'Save Configuration');
      expect(confirm).not.toHaveBeenCalled();
      expect(putBodies).toEqual([{ cleanupMode: 'full' }]);
    });

    it('saves longer periods and then compares with the new ones', async () => {
      responses['PUT /api/session-config'] = { status: 200, body: { ttlSeconds: 2592000 } };
      const element = await renderSettled();
      control('ttlSeconds').setValue(2592000);
      responses['GET /api/session/stats'] = {
        status: 200,
        body: { retention: { ...inEffect, ttlSeconds: 2592000 } },
      };
      await clickAndWait(element, 'Save Configuration');
      await settle();
      expect(putBodies).toEqual([{ ttlSeconds: 2592000 }]);

      control('ttlSeconds').setValue(604800);
      expect(control('ttlSeconds').hasError('shortened')).toBe(true);
    });

    it('compares with the stored settings when the retention in effect cannot be loaded', async () => {
      responses['GET /api/session/stats'] = { status: 500 };
      responses['GET /api/session-config'] = { status: 200, body: { ttlSeconds: 3600 } };
      await renderSettled();
      control('ttlSeconds').setValue(600);
      expect(control('ttlSeconds').hasError('shortened')).toBe(true);
      control('evidenceRetentionSeconds').setValue(600);
      expect(control('evidenceRetentionSeconds').valid).toBe(true);
    });

    it('does not wait for the retention in effect and checks what was entered meanwhile', async () => {
      responses['GET /api/session/stats'] = { status: 200, body: { retention: inEffect } };
      const element = await render();
      button(element, '1 hour').click();
      await settle();
      expect(element.querySelector('mat-error')?.textContent).toContain('Now kept for 7 days.');
    });

    it('does not warn about data removed sooner for a first, longer period', async () => {
      const confirm = vi.fn<(message?: string) => boolean>(() => false);
      vi.stubGlobal('confirm', confirm);
      responses['GET /api/session/stats'] = {
        status: 200,
        body: { retention: { ...inEffect, cleanupMode: 'full' } },
      };
      responses['PUT /api/session-config'] = { status: 200, body: {} };
      const element = await renderSettled();
      control('ttlSeconds').setValue(2592000);
      control('evidenceRetentionSeconds').setValue(2592000);
      await clickAndWait(element, 'Save Configuration');
      expect(confirm).not.toHaveBeenCalled();
      expect(putBodies).toHaveLength(1);
    });

    it('forgets the retention before a save until the new one has arrived', async () => {
      responses['GET /api/session-config'] = { status: 200, body: { ttlSeconds: 604800 } };
      responses['PUT /api/session-config'] = { status: 200, body: {} };
      const element = await renderSettled();
      control('ttlSeconds').setValue(null);
      responses['GET /api/session/stats'] = { status: 500 };
      await clickAndWait(element, 'Save Configuration');
      await settle();
      expect(element.querySelector('.summary')?.textContent).not.toContain('now 7 days');
    });

    it('does not warn about Full Delete while the global default anonymizes', async () => {
      const element = await renderSettled();
      expect(element.querySelector('.info-box.warning')).toBeNull();
    });

    it('names the global defaults in effect, as the field errors do', async () => {
      const element = await renderSettled();
      const summary = element.querySelector('.summary')?.textContent;
      expect(summary).toContain('SESSION_TTL of this instance): now 7 days');
      expect(summary).toContain('SESSION_CLEANUP_MODE of this instance): now Anonymize');
    });

    it('compares with the global defaults after a reset', async () => {
      responses['GET /api/session-config'] = { status: 200, body: { ttlSeconds: 604800 } };
      responses['DELETE /api/session-config'] = { status: 204 };
      const element = await renderSettled();
      responses['GET /api/session/stats'] = {
        status: 200,
        body: { retention: { ...inEffect, ttlSeconds: 2592000 } },
      };
      await clickAndWait(element, 'Reset to Defaults');
      await settle();
      control('ttlSeconds').setValue(604800);
      expect(control('ttlSeconds').hasError('shortened')).toBe(true);
    });

    it('keeps the stored settings when the backend refuses a reset', async () => {
      const message = 'Shortening a retention period requires the tenant:admin role';
      responses['GET /api/session-config'] = { status: 200, body: { ttlSeconds: 604800 } };
      responses['DELETE /api/session-config'] = {
        status: 403,
        body: { statusCode: 403, message },
      };
      const element = await renderSettled();
      await clickAndWait(element, 'Reset to Defaults');
      expect(snackBar.open.mock.lastCall?.[0]).toContain(message);
      expect(control('ttlSeconds').value).toBe(604800);
      expect(fixture.componentInstance.hasStoredOverride).toBe(true);
    });

    it('shows why the backend refuses to empty a field', async () => {
      const message = 'Shortening a retention period requires the tenant:admin role';
      responses['GET /api/session-config'] = { status: 200, body: { ttlSeconds: 604800 } };
      responses['PUT /api/session-config'] = { status: 403, body: { statusCode: 403, message } };
      const element = await renderSettled();
      button(element, 'Use default').click();
      await clickAndWait(element, 'Save Configuration');
      expect(snackBar.open.mock.lastCall?.[0]).toContain(message);
      expect(fixture.componentInstance.hasUnsavedChanges()).toBe(true);
    });
  });

  it('lets a tenant administrator shorten retention', async () => {
    responses['GET /api/session-config'] = {
      status: 200,
      body: { ttlSeconds: 604800, cleanupMode: 'anonymize' },
    };
    const element = await render();
    expect(element.querySelector('.admin-only')).toBeNull();
    expect(requests).toEqual(['GET /api/session-config']);
    fixture.componentInstance.configForm.patchValue({ ttlSeconds: 3600, cleanupMode: 'full' });
    expect(fixture.componentInstance.configForm.valid).toBe(true);
    expect(fixture.componentInstance.fullDeleteLocked).toBe(false);
  });

  it('offers Reset when only a retention setting is stored and lists everything it removes', async () => {
    const confirm = vi.fn<(message?: string) => boolean>(() => false);
    vi.stubGlobal('confirm', confirm);
    responses['GET /api/session-config'] = {
      status: 200,
      body: { ttlSeconds: 3600, cleanupMode: 'anonymize', logRetentionSeconds: 600 },
    };
    await render();
    expect(fixture.componentInstance.hasStoredOverride).toBe(true);
    await fixture.componentInstance.onReset();
    expect(confirm.mock.lastCall?.[0]).toContain(
      'the TTL of 1 hour, the evidence, log and issuance record settings and the cleanup mode "Anonymize"'
    );
  });

  it('refuses retention periods above 100 years', async () => {
    responses['GET /api/session-config'] = { status: 200, body: {} };
    await render();
    const control = fixture.componentInstance.configForm.get('evidenceRetentionSeconds');
    control?.setValue(3153600001);
    expect(control?.hasError('max')).toBe(true);
  });

  it('does not ask for a save that leaves the TTL as it is while cleanup deletes', async () => {
    const stored = { ttlSeconds: 86400, cleanupMode: 'full' };
    responses['GET /api/session-config'] = { status: 200, body: stored };
    responses['PUT /api/session-config'] = { status: 200, body: stored };
    const confirm = vi.fn<(message?: string) => boolean>(() => false);
    vi.stubGlobal('confirm', confirm);
    const element = await render();

    await clickAndWait(element, 'Save Configuration');

    expect(confirm).not.toHaveBeenCalled();
    expect(putBodies).toEqual([stored]);
  });

  it('does not ask for a save without a TTL, stored or set, while cleanup deletes', async () => {
    const stored = { cleanupMode: 'full' };
    responses['GET /api/session-config'] = { status: 200, body: stored };
    responses['PUT /api/session-config'] = { status: 200, body: stored };
    const confirm = vi.fn<(message?: string) => boolean>(() => false);
    vi.stubGlobal('confirm', confirm);
    const element = await render();

    await clickAndWait(element, 'Save Configuration');

    expect(confirm).not.toHaveBeenCalled();
    expect(putBodies).toEqual([stored]);
  });

  it('asks before a shorter TTL while the global cleanup mode applies, but not for a longer one', async () => {
    responses['GET /api/session-config'] = { status: 200, body: { ttlSeconds: 86400 } };
    responses['PUT /api/session-config'] = { status: 200, body: { ttlSeconds: 3600 } };
    const confirm = vi.fn<(message?: string) => boolean>(() => true);
    vi.stubGlobal('confirm', confirm);
    const element = await render();

    fixture.componentInstance.configForm.patchValue({ ttlSeconds: 3600 });
    fixture.detectChanges();
    await clickAndWait(element, 'Save Configuration');

    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.lastCall?.[0]).toContain(
      'sessions older than 1 hour are cleaned up with SESSION_CLEANUP_MODE'
    );

    responses['PUT /api/session-config'] = { status: 200, body: { ttlSeconds: 604800 } };
    fixture.componentInstance.configForm.patchValue({ ttlSeconds: 604800 });
    fixture.detectChanges();
    await clickAndWait(element, 'Save Configuration');

    expect(confirm).toHaveBeenCalledOnce();
    expect(putBodies).toEqual([{ ttlSeconds: 3600 }, { ttlSeconds: 604800 }]);
  });

  it('does not ask when a stored TTL is cleared while cleanup anonymizes', async () => {
    responses['GET /api/session-config'] = {
      status: 200,
      body: { ttlSeconds: 604800, cleanupMode: 'anonymize' },
    };
    responses['PUT /api/session-config'] = { status: 200, body: { cleanupMode: 'anonymize' } };
    const confirm = vi.fn<(message?: string) => boolean>(() => true);
    vi.stubGlobal('confirm', confirm);
    const element = await render();

    button(element, 'Use default').click();
    fixture.detectChanges();
    await clickAndWait(element, 'Save Configuration');

    expect(confirm).not.toHaveBeenCalled();
    expect(putBodies).toEqual([{ ttlSeconds: null, cleanupMode: 'anonymize' }]);
  });

  it('gives focus back to Save when the question is declined with focus lost', async () => {
    responses['GET /api/session-config'] = { status: 200, body: {} };
    vi.stubGlobal('confirm', () => {
      // Safari, for one, does not focus a clicked button, so the dialog returns focus nowhere.
      loseFocus();
      return false;
    });
    const element = await render();
    fixture.componentInstance.configForm.patchValue({ cleanupMode: 'full' });
    fixture.detectChanges();

    button(element, 'Save Configuration').click();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(document.activeElement).toBe(button(element, 'Save Configuration'));
    });
    expect(putBodies).toEqual([]);
  });

  it('warns that the global default may be Full Delete while no mode is chosen', async () => {
    responses['GET /api/session-config'] = { status: 200, body: {} };
    const element = await render();
    const warning = () => element.querySelector('.info-box.warning');

    expect(warning()?.textContent).toContain('global default may be Full Delete');
    expect(warning()?.textContent).toContain(
      'the Web Client can no longer revoke, suspend or reinstate them'
    );
    expect(warning()?.querySelector('mat-icon')?.getAttribute('aria-hidden')).toBe('true');

    fixture.componentInstance.configForm.patchValue({ cleanupMode: 'full' });
    fixture.detectChanges();
    expect(element.querySelectorAll('.info-box.warning')).toHaveLength(1);
    expect(warning()?.textContent).toContain(
      'Full Delete removes the whole session record, except issuance records while they are kept.'
    );
    expect(warning()?.textContent).not.toContain('global default');

    fixture.componentInstance.configForm.patchValue({ cleanupMode: 'anonymize' });
    fixture.detectChanges();
    expect(warning()).toBeNull();
  });

  it('sends a chosen cleanup mode and leaves an empty TTL out', async () => {
    responses['GET /api/session-config'] = { status: 200, body: {} };
    responses['PUT /api/session-config'] = { status: 200, body: { cleanupMode: 'anonymize' } };
    const element = await render();

    fixture.componentInstance.configForm.patchValue({ cleanupMode: 'anonymize' });
    fixture.detectChanges();
    expect(element.textContent).toContain('Once saved, only Reset to Defaults');
    await clickAndWait(element, 'Save Configuration');

    expect(putBodies).toEqual([{ cleanupMode: 'anonymize' }]);
    expect(snackBar.open.mock.lastCall?.[0]).toBe('Session configuration saved successfully');
    expect(element.querySelector('.summary-card')?.textContent).toContain('Anonymize');
    expect(globalDefaultOption().getAttribute('aria-disabled')).toBe('true');
  });

  it('removes a stored TTL with null and keeps the stored cleanup mode', async () => {
    responses['GET /api/session-config'] = {
      status: 200,
      body: { ttlSeconds: 3600, cleanupMode: 'anonymize' },
    };
    responses['PUT /api/session-config'] = { status: 200, body: { cleanupMode: 'anonymize' } };
    const element = await render();

    // The API cannot clear a stored mode, so the option must not pretend to.
    expect(globalDefaultOption().getAttribute('aria-disabled')).toBe('true');
    fixture.componentInstance.configForm.patchValue({ ttlSeconds: null });
    fixture.detectChanges();
    await clickAndWait(element, 'Save Configuration');

    expect(putBodies).toEqual([{ ttlSeconds: null, cleanupMode: 'anonymize' }]);
  });

  it('resets only after confirmation and then follows the global defaults again', async () => {
    const confirm = vi.fn<(message?: string) => boolean>(() => false);
    vi.stubGlobal('confirm', confirm);
    responses['GET /api/session-config'] = {
      status: 200,
      body: { ttlSeconds: 3600, cleanupMode: 'anonymize' },
    };
    responses['DELETE /api/session-config'] = { status: 204 };
    responses['PUT /api/session-config'] = { status: 200, body: { ttlSeconds: 3600 } };
    const element = await render();

    button(element, 'Reset to Defaults').click();
    expect(confirm.mock.lastCall?.[0]).toContain(
      'the TTL of 1 hour and the cleanup mode "Anonymize"'
    );
    expect(confirm.mock.lastCall?.[0]).toContain(
      'From the next cleanup run, sessions older than SESSION_TTL are cleaned up with ' +
        'SESSION_CLEANUP_MODE, which can delete them completely. Issuance sessions whose ' +
        'credentials carry a status are kept and only anonymized unless ' +
        'SESSION_KEEP_ISSUANCE_RECORDS is off. Credentials issued in a deleted session keep their status'
    );
    expect(confirm.mock.lastCall?.[0]).toContain(
      'only POST /api/session/revoke with the session ID still can. This cannot be undone.'
    );
    expect(fixture.componentInstance.isSaving).toBe(false);
    // The SDK awaits before it calls fetch; let a cancelled reset run to completion.
    await new Promise((resolve) => setTimeout(resolve));
    expect(requests).not.toContain('DELETE /api/session-config');
    expect(snackBar.open).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    expectResetAvailable(fixture);
    await clickAndWait(element, 'Reset to Defaults');
    expect(requests).toContain('DELETE /api/session-config');
    expect(fixture.componentInstance.configForm.value).toEqual({
      ttlSeconds: null,
      cleanupMode: null,
      evidenceRetentionSeconds: null,
      logRetentionSeconds: null,
      keepIssuanceRecords: null,
    });
    expect(fixture.componentInstance.hasStoredCleanupMode).toBe(false);
    expect(element.querySelector('.summary-card')?.textContent).toContain(
      'Global default (SESSION_CLEANUP_MODE of this instance)'
    );
    expectResetUnavailable(fixture, NOTHING_TO_RESET);
    expect(element.textContent).toContain('This tenant already follows the global defaults.');

    fixture.componentInstance.configForm.patchValue({ ttlSeconds: 3600 });
    fixture.detectChanges();
    await clickAndWait(element, 'Save Configuration');
    expect(putBodies).toEqual([{ ttlSeconds: 3600 }]);
  });

  it('refuses a reset while a change is being saved', async () => {
    const confirm = vi.fn<(message?: string) => boolean>(() => true);
    vi.stubGlobal('confirm', confirm);
    responses['GET /api/session-config'] = { status: 200, body: { cleanupMode: 'anonymize' } };
    const element = await render();

    fixture.componentInstance.isSaving = true;
    fixture.detectChanges();
    expectResetUnavailable(fixture, RESET_WHILE_SAVING);
    // disabledInteractive does not stop the click on a <button>.
    button(element, 'Reset to Defaults').click();
    await new Promise((resolve) => setTimeout(resolve));

    expect(confirm).not.toHaveBeenCalled();
    expect(requests).not.toContain('DELETE /api/session-config');
  });

  it('moves focus to the settings title when a retry succeeds', async () => {
    responses['GET /api/session-config'] = loadFailure;
    const element = await render();

    responses['GET /api/session-config'] = { status: 200, body: {} };
    const retry = button(element, 'Retry');
    retry.focus();
    retry.click();

    // The retry removed the error card with its focused Retry button.
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(document.activeElement).toBe(settingsTitle(element));
    });
    expect(settingsTitle(element)?.textContent).toContain('Session Settings');
  });

  it('keeps Save focusable while saving and gives focus back to it once saving has finished', async () => {
    responses['GET /api/session-config'] = { status: 200, body: {} };
    responses['PUT /api/session-config'] = { status: 200, body: { ttlSeconds: 3600 } };
    vi.stubGlobal('confirm', () => true);
    const element = await render();
    fixture.componentInstance.configForm.patchValue({ ttlSeconds: 3600 });
    fixture.detectChanges();

    const save = button(element, 'Save Configuration');
    save.focus();
    save.click();
    fixture.detectChanges();
    expectSaveWaiting(fixture, 'Save Configuration');
    // A second click while the first save runs sends nothing.
    save.click();
    loseFocus();
    expect(document.activeElement).toBe(document.body);

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(document.activeElement).toBe(save);
    });
    expect(putBodies).toHaveLength(1);
  });

  it('moves focus to the settings title when a reset ends with focus lost', async () => {
    vi.stubGlobal('confirm', () => true);
    responses['GET /api/session-config'] = { status: 200, body: { ttlSeconds: 3600 } };
    responses['DELETE /api/session-config'] = { status: 204 };
    const element = await render();

    // Safari, for one, does not focus a button on click.
    loseFocus();
    await clickAndWait(element, 'Reset to Defaults');

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(document.activeElement).toBe(settingsTitle(element));
    });
  });

  it('shows the backend message when resetting is rejected', async () => {
    vi.stubGlobal('confirm', () => true);
    responses['GET /api/session-config'] = { status: 200, body: { cleanupMode: 'anonymize' } };
    responses['DELETE /api/session-config'] = { status: 409, body: conflict };
    const element = await render();

    loseFocus();
    await clickAndWait(element, 'Reset to Defaults');

    expect(snackBar.open.mock.lastCall?.[0]).toContain(
      "Failed to reset configuration: Tenant 'tenant' is file-managed"
    );
    expect(fixture.componentInstance.hasStoredCleanupMode).toBe(true);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(document.activeElement).toBe(settingsTitle(element));
    });
  });

  it('rejects a TTL that is not a whole number of seconds', async () => {
    responses['GET /api/session-config'] = { status: 200, body: {} };
    const element = await render();
    const ttl = fixture.componentInstance.configForm.get('ttlSeconds')!;

    ttl.setValue(90.5);
    ttl.markAsTouched();
    fixture.detectChanges();

    expect(ttl.hasError('integer')).toBe(true);
    expect(element.querySelector('mat-error')?.textContent).toContain(
      'Enter a whole number of seconds'
    );

    ttl.setValue(30);
    fixture.detectChanges();
    expect(element.querySelector('mat-error')?.textContent).toContain(
      'TTL must be at least 60 seconds'
    );
  });

  it('says which field keeps the settings from saving and focuses it', async () => {
    responses['GET /api/session-config'] = { status: 200, body: {} };
    const element = await render();
    fixture.componentInstance.configForm.patchValue({ ttlSeconds: 30 });
    fixture.detectChanges();
    const save = button(element, 'Save Configuration');
    expect(save.getAttribute('aria-disabled')).toBeNull();

    snackBar.open.mockClear();
    save.focus();
    save.click();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(document.activeElement?.getAttribute('formcontrolname')).toBe('ttlSeconds');
    });
    expect(element.querySelector('mat-error')?.textContent).toContain(
      'TTL must be at least 60 seconds'
    );
    expect(snackBar.open).toHaveBeenCalledWith(
      'Check the highlighted fields in Session Time-to-Live (TTL).',
      'Close',
      expect.anything()
    );
    expect(requests).not.toContain('PUT /api/session-config');
  });

  it('validates on submit when the form is submitted from a field', async () => {
    responses['GET /api/session-config'] = { status: 200, body: {} };
    const element = await render();
    fixture.componentInstance.configForm.patchValue({ ttlSeconds: 30 });
    fixture.detectChanges();

    snackBar.open.mockClear();
    // Enter in the TTL field submits the form, as Save does.
    element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));

    await vi.waitFor(() => expect(snackBar.open).toHaveBeenCalled());
    expect(snackBar.open.mock.lastCall?.[0]).toBe(
      'Check the highlighted fields in Session Time-to-Live (TTL).'
    );
    expect(requests).not.toContain('PUT /api/session-config');
  });

  it('marks the TTL preset in use and says when the form differs from the stored settings', async () => {
    responses['GET /api/session-config'] = { status: 200, body: { ttlSeconds: 86400 } };
    const element = await render();
    const presets = () =>
      [...element.querySelectorAll<HTMLButtonElement>('.ttl-presets button')].map((preset) => [
        preset.textContent!.trim(),
        preset.getAttribute('aria-pressed'),
      ]);
    const changeState = () => element.querySelector('.change-state')!.textContent!.trim();

    expect(presets()).toEqual([
      ['1 hour', 'false'],
      ['24 hours', 'true'],
      ['7 days', 'false'],
      ['30 days', 'false'],
      ['Use default', 'false'],
    ]);
    expect(changeState()).toBe('No changes');

    button(element, '7 days').click();
    fixture.detectChanges();
    expect(presets()[2]).toEqual(['7 days', 'true']);
    expect(changeState()).toBe('Unsaved changes');

    button(element, 'Use default').click();
    fixture.detectChanges();
    expect(presets()[4]).toEqual(['Use default', 'true']);
    expect(changeState()).toBe('Unsaved changes');

    button(element, '24 hours').click();
    fixture.detectChanges();
    expect(changeState()).toBe('No changes');
  });

  it('says the form has unsaved changes when only the cleanup mode changes', async () => {
    responses['GET /api/session-config'] = { status: 200, body: {} };
    const element = await render();
    const changeState = () => element.querySelector('.change-state')!.textContent!.trim();
    expect(changeState()).toBe('This tenant already follows the global defaults.');

    pickCleanupMode('Anonymize');

    expect(changeState()).toBe('Unsaved changes');
  });

  it('spells out the TTL exactly', () => {
    const component = TestBed.createComponent(SessionConfigComponent).componentInstance;

    expect(component.formatTtl(null)).toBe('Global default (SESSION_TTL of this instance)');
    expect(component.formatTtl(60)).toBe('1 minute');
    expect(component.formatTtl(5400)).toBe('1 hour 30 minutes');
    expect(component.formatTtl(129600)).toBe('1 day 12 hours');
    expect(component.formatTtl(2592000)).toBe('30 days');
  });
});
