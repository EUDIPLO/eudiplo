import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { grantEveryRole } from '../../../common/role-lock.testing';
import { ConfigDocumentService } from '../../../config-portability/config-document.service';
import { ConfigOwnershipService } from '../../../config-portability/config-ownership.service';
import { JwtService } from '../../../services/jwt.service';
import { CredentialConfigService } from '../../credential-config/credential-config.service';
import { IssuancePolicyService } from '../issuance-policy.service';
import { IssuancePolicyShowComponent } from './issuance-policy-show.component';

// The tests are about what the actions do; role locks have their own tests.
beforeEach(() => grantEveryRole());

const policy = {
  id: 'qeaa',
  tenantId: 'tenant',
  oid: '1.3.6.1.4.1.99999.2',
  description: 'Qualified attestations',
  rules: { keyAttestationRequired: true, maxCredentialLifetimeSeconds: 3600 },
  version: 2,
};

const versions = [
  { ...policy, policyId: 'qeaa', createdAt: '2026-11-30T10:00:00.000Z' },
  {
    policyId: 'qeaa',
    tenantId: 'tenant',
    version: 1,
    oid: '1.3.6.1.4.1.99999.1',
    rules: { statusManagementRequired: true },
    createdAt: '2026-11-29T10:00:00.000Z',
  },
];

describe('IssuancePolicyShowComponent', () => {
  function render(
    options: {
      service?: Record<string, unknown>;
      configs?: () => Promise<unknown[]>;
      query?: Record<string, string>;
    } = {}
  ) {
    const service = options.service ?? {
      getById: vi.fn().mockResolvedValue(policy),
      getVersions: vi.fn().mockResolvedValue(versions),
      delete: vi.fn().mockResolvedValue(undefined),
    };
    TestBed.configureTestingModule({
      imports: [IssuancePolicyShowComponent],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              paramMap: convertToParamMap({ id: 'qeaa' }),
              queryParamMap: convertToParamMap(options.query ?? {}),
            },
          },
        },
        { provide: IssuancePolicyService, useValue: service },
        {
          provide: CredentialConfigService,
          useValue: {
            loadConfigurations:
              options.configs ??
              (async () => [
                { id: 'pid', description: 'PID', policyId: 'qeaa' },
                { id: 'other', policyId: null },
              ]),
          },
        },
        {
          provide: JwtService,
          useValue: { hasRole: () => true, canUseConfigPortability: () => false },
        },
        { provide: ConfigDocumentService, useValue: { isDownloading: () => false } },
        { provide: ConfigOwnershipService, useValue: { get: async () => undefined } },
      ],
    });
    const fixture = TestBed.createComponent(IssuancePolicyShowComponent);
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance, service };
  }

  async function loaded(fixture: ReturnType<typeof render>['fixture']): Promise<HTMLElement> {
    const component = fixture.componentInstance;
    await vi.waitFor(() =>
      expect(!!component.policy && !component.referencesLoading && !component.versionsLoading).toBe(
        true
      )
    );
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the OID, the version, the rules and the credential configs naming the policy', async () => {
    const { fixture } = render();
    const element = await loaded(fixture);

    expect(element.textContent).toContain('1.3.6.1.4.1.99999.2');
    const rules = [...element.querySelectorAll('.rule')].map((rule) =>
      [rule.querySelector('dt'), rule.querySelector('dd')].map((cell) => cell?.textContent?.trim())
    );
    expect(rules).toEqual([
      ['Key attestation', 'Required'],
      ['Longest credential lifetime', '1 hour'],
    ]);
    expect(element.querySelector('[aria-label="Open credential config pid"]')).not.toBeNull();
    expect(element.querySelector('[aria-label="Open credential config other"]')).toBeNull();
  });

  it('opens the rules of an earlier version from the history table', async () => {
    const { fixture } = render();
    const element = await loaded(fixture);

    const rows = [...element.querySelectorAll('tr[mat-row]')];
    expect(rows.map((row) => row.querySelector('td')?.textContent?.trim())).toEqual([
      '2 Current',
      '1',
    ]);
    const show = [...element.querySelectorAll<HTMLButtonElement>('tr[mat-row] button')].find(
      (button) => button.textContent?.includes('Show rules of version 1')
    )!;
    expect(show.getAttribute('aria-expanded')).toBe('false');
    show.click();
    fixture.detectChanges();

    expect(show.getAttribute('aria-expanded')).toBe('true');
    const panel = element.querySelector('#version-rules')!;
    expect(panel.textContent).toContain('Version 1');
    expect(panel.textContent).toContain('1.3.6.1.4.1.99999.1');
    expect(panel.querySelector('dt')?.textContent?.trim()).toBe('Status management');
    expect(panel.querySelector('dd')?.textContent?.trim()).toBe('Required');
  });

  it('shows the rules of the version a session recorded in place of the current ones', async () => {
    const { fixture, component } = render({ query: { version: '1' } });
    const element = await loaded(fixture);

    expect(element.querySelector('.recorded-note')?.textContent?.replace(/\s+/g, ' ')).toContain(
      'Showing version 1, which a session recorded; the current version is 2.'
    );
    const rulesCard = element.querySelector('mat-card.recorded')!;
    expect(rulesCard.querySelector('[mat-card-title]')?.textContent).toContain(
      'Rules of version 1'
    );
    expect([...rulesCard.querySelectorAll('.rule dt')].map((dt) => dt.textContent)).toEqual([
      'Status management',
    ]);
    // The history opens the same version.
    expect(component.openVersion?.version).toBe(1);

    [...element.querySelectorAll<HTMLButtonElement>('.recorded-note button')][0].click();
    fixture.detectChanges();
    expect(element.querySelector('.recorded-note')).toBeNull();
    expect(element.querySelector('mat-card.recorded')).toBeNull();
    expect(
      [...element.querySelectorAll('.content-grid .rule dt')].map((dt) => dt.textContent)
    ).toEqual(['Key attestation', 'Longest credential lifetime']);
  });

  it('shows the current rules without a notice when the link names the current version', async () => {
    const { fixture } = render({ query: { version: '2' } });
    const element = await loaded(fixture);

    expect(element.querySelector('.recorded-note')).toBeNull();
    expect(element.querySelector('mat-card.recorded')).toBeNull();
  });

  it('says when the version a link names is not stored', async () => {
    const { fixture } = render({ query: { version: '9' } });
    const element = await loaded(fixture);

    expect(element.querySelector('.recorded-note')?.textContent).toContain(
      'Version 9 is not stored'
    );
    expect(element.querySelector('mat-card.recorded')).toBeNull();
  });

  it('shows the stored versions of a deleted policy', async () => {
    const { fixture, component } = render({
      query: { version: '1' },
      service: {
        getById: vi.fn().mockRejectedValue({ statusCode: 404, message: 'Not found' }),
        getVersions: vi.fn().mockResolvedValue(versions),
      },
    });
    await vi.waitFor(() => expect(component.deleted).toBe(true));
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;

    expect(component.loadError).toBe('');
    expect(element.textContent).toContain('This issuance policy was deleted.');
    expect(element.querySelectorAll('tr[mat-row]')).toHaveLength(2);
    expect(element.querySelector('#version-rules h4')?.textContent).toContain('Version 1');
    expect(element.querySelector('[aria-label="Delete issuance policy"]')).toBeNull();
  });

  it('refuses up front to delete a policy that credential configs name', async () => {
    const { fixture, service } = render();
    await loaded(fixture);
    const confirm = vi.spyOn(window, 'confirm');
    const open = vi.spyOn(fixture.debugElement.injector.get(MatSnackBar), 'open');

    await fixture.componentInstance.delete();

    expect(open.mock.calls[0][0]).toBe(
      'Issuance policy "Qualified attestations" (qeaa) is still named by credential config pid.' +
        ' Remove the policy from them before deleting it.'
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(service['delete']).not.toHaveBeenCalled();
  });

  it('deletes a policy no credential config names and returns to the list', async () => {
    const { fixture, service } = render({ configs: async () => [] });
    await loaded(fixture);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

    await fixture.componentInstance.delete();

    expect(service['delete']).toHaveBeenCalledWith('qeaa');
    expect(navigate).toHaveBeenCalledWith(['/issuance-policies']);
  });

  it("shows the backend's reason and reloads the references when it refuses the delete", async () => {
    const service = {
      getById: vi.fn().mockResolvedValue(policy),
      getVersions: vi.fn().mockResolvedValue(versions),
      delete: vi.fn().mockRejectedValue({ statusCode: 409, message: 'Named by config pid' }),
    };
    const configs = vi.fn().mockResolvedValue([]);
    const { fixture } = render({ service, configs });
    await loaded(fixture);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const open = vi.spyOn(fixture.debugElement.injector.get(MatSnackBar), 'open');

    await fixture.componentInstance.delete();

    expect(open.mock.calls[0][0]).toContain('Named by config pid');
    expect(fixture.componentInstance.deleting).toBe(false);
    expect(configs).toHaveBeenCalledTimes(2);
  });

  it('does not delete when the question is declined', async () => {
    const { fixture, service } = render({ configs: async () => [] });
    await loaded(fixture);
    vi.spyOn(window, 'confirm').mockReturnValue(false);

    await fixture.componentInstance.delete();

    expect(service['delete']).not.toHaveBeenCalled();
  });

  it('still shows the policy when the version history cannot be loaded', async () => {
    const getVersions = vi
      .fn()
      .mockRejectedValueOnce(new Error('Database unavailable'))
      .mockResolvedValue(versions);
    const { fixture } = render({
      service: { getById: vi.fn().mockResolvedValue(policy), getVersions },
    });
    const element = await loaded(fixture);

    expect(element.textContent).toContain('Database unavailable');
    expect(element.textContent).toContain('1.3.6.1.4.1.99999.2');
    [...element.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.includes('Retry loading the version history'))!
      .click();
    await loaded(fixture);
    expect(element.querySelectorAll('tr[mat-row]')).toHaveLength(2);
  });

  it('shows a load error with Retry', async () => {
    const getById = vi
      .fn()
      .mockRejectedValueOnce(new Error('Database unavailable'))
      .mockResolvedValue(policy);
    const { fixture, component } = render({
      service: { getById, getVersions: vi.fn().mockResolvedValue(versions) },
    });
    await vi.waitFor(() => expect(component.loadError).toContain('Database unavailable'));
    fixture.detectChanges();

    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('app-load-error button:last-of-type')!
      .click();
    await loaded(fixture);

    expect(getById).toHaveBeenCalledTimes(2);
    expect(component.loadError).toBe('');
    await vi.waitFor(() => expect(document.activeElement?.tagName).toBe('H2'));
  });
});
