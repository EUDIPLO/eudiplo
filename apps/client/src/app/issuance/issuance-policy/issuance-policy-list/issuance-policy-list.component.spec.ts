import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { describeListStates } from '../../../common/base-async-list.testing';
import { grantEveryRole } from '../../../common/role-lock.testing';
import { ConfigDocumentService } from '../../../config-portability/config-document.service';
import { IssuancePolicyService } from '../issuance-policy.service';
import { IssuancePolicyListComponent } from './issuance-policy-list.component';

// The tests are about what the actions do; role locks have their own tests.
beforeEach(() => grantEveryRole());

describe('IssuancePolicyListComponent', () => {
  const policy = {
    id: 'qeaa',
    tenantId: 'tenant',
    oid: '1.3.6.1.4.1.99999.1',
    description: 'Qualified attestations',
    rules: { keyAttestationRequired: true, statusManagementRequired: true },
    version: 3,
  };

  async function render() {
    TestBed.configureTestingModule({
      imports: [IssuancePolicyListComponent],
      providers: [
        provideRouter([]),
        { provide: IssuancePolicyService, useValue: { getAll: async () => [policy] } },
        { provide: ConfigDocumentService, useValue: { isDownloading: () => false } },
      ],
    });
    const fixture = TestBed.createComponent(IssuancePolicyListComponent);
    const loadItems = vi.spyOn(fixture.componentInstance, 'loadItems');
    fixture.detectChanges();
    await loadItems.mock.results[0].value;
    fixture.detectChanges();
    return Object.assign(fixture.nativeElement as HTMLElement, { fixture });
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the OID, the version and the number of rules of each policy', async () => {
    const element = await render();

    const cells = [...element.querySelectorAll('tr[mat-row] td')];
    expect(cells[0].querySelector('a.item-link')?.textContent?.trim()).toBe(
      'Qualified attestations'
    );
    expect(cells[0].querySelector('code')?.textContent).toBe('qeaa');
    expect(cells.slice(1, 4).map((td) => td.textContent?.trim())).toEqual([
      '1.3.6.1.4.1.99999.1',
      '3',
      '2',
    ]);
    expect(element.querySelector('a.item-link')?.getAttribute('href')).toBe('/qeaa');
    const actions = [...element.querySelectorAll('tr[mat-row] .row-actions button')];
    expect(actions.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Edit issuance policy qeaa',
      'Download the configuration of issuance policy qeaa',
    ]);
  });

  it('finds a policy by its OID', async () => {
    const element = await render();
    element.fixture.componentInstance.search = '99999.1';
    element.fixture.detectChanges();
    expect(element.querySelectorAll('tr[mat-row]')).toHaveLength(1);

    element.fixture.componentInstance.search = '99999.2';
    element.fixture.detectChanges();
    expect(element.querySelector('.no-match')?.textContent).toContain(
      'No issuance policy matches "99999.2".'
    );
  });
});

describeListStates({
  component: IssuancePolicyListComponent,
  service: IssuancePolicyService,
  fetchMethod: 'getAll',
  item: { id: 'qeaa', oid: '1.3.6.1.4.1.99999.1', rules: {}, version: 1 },
  loading: 'Loading issuance policies',
  empty: 'No issuance policies yet.',
  create: 'Create issuance policy',
  failure: 'Failed to load issuance policies',
  heading: 'h1',
  firstCell: 'qeaa',
});
