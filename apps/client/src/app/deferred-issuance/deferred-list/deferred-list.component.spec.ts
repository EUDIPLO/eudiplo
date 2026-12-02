import { TestBed } from '@angular/core/testing';
import { MATERIAL_ANIMATIONS } from '@angular/material/core';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import type { DeferredTransactionDto } from '@eudiplo/sdk-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeferredIssuanceService } from '../deferred-issuance.service';
import { DeferredListComponent } from './deferred-list.component';

const transaction: DeferredTransactionDto = {
  transactionId: 't-1',
  sessionId: 's-1',
  credentialConfigurationId: 'membership',
  status: 'pending',
  awaitingApproval: true,
  datasetDigest: 'digest',
  approvalsRequired: 1,
  approvals: [],
  createdAt: '2026-12-01T10:00:00Z',
  expiresAt: '2026-12-02T10:00:00Z',
};

function render(list: DeferredIssuanceService['list'], query: Record<string, string> = {}) {
  TestBed.configureTestingModule({
    imports: [DeferredListComponent],
    providers: [
      provideRouter([]),
      { provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } },
      { provide: DeferredIssuanceService, useValue: { list } },
      {
        provide: ActivatedRoute,
        useValue: { snapshot: { queryParamMap: convertToParamMap(query) } },
      },
    ],
  });
  vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  const fixture = TestBed.createComponent(DeferredListComponent);
  fixture.detectChanges();
  return { fixture, element: fixture.nativeElement as HTMLElement };
}

async function settled(fixture: ReturnType<typeof render>['fixture']) {
  await vi.waitFor(() => {
    fixture.detectChanges();
    expect(fixture.componentInstance.loading).toBe(false);
  });
  fixture.detectChanges();
}

describe('DeferredListComponent', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows the loading state, then the waiting transactions', async () => {
    const list = vi.fn().mockResolvedValue({ items: [transaction], total: 1 });
    const { fixture, element } = render(list);
    expect(element.querySelector('[aria-label="Loading deferred transactions"]')).not.toBeNull();
    await settled(fixture);
    expect(list).toHaveBeenCalledWith('awaiting', 1, 25);
    expect(element.textContent).toContain('t-1');
    expect(element.textContent).toContain('Waiting for approval');
    expect(element.textContent).toContain('0 of 1');
  });

  it('says nothing waits for approval when the list is empty', async () => {
    const { fixture, element } = render(vi.fn().mockResolvedValue({ items: [], total: 0 }));
    await settled(fixture);
    expect(element.textContent).toContain('Nothing waits for approval.');
  });

  it('shows the error with Retry when loading fails, and loads again on Retry', async () => {
    const list = vi
      .fn()
      .mockRejectedValueOnce(new Error('Database unavailable'))
      .mockResolvedValue({ items: [transaction], total: 1 });
    const { fixture, element } = render(list);
    await settled(fixture);
    expect(element.querySelector('[role="alert"]')?.textContent).toContain(
      'Failed to load deferred transactions'
    );
    Array.from(element.querySelectorAll<HTMLButtonElement>('app-load-error button'))
      .find((button) => button.textContent?.includes('Retry'))!
      .click();
    await settled(fixture);
    expect(element.textContent).toContain('t-1');
  });

  it('restores the filter and page from the URL', async () => {
    const list = vi.fn().mockResolvedValue({ items: [], total: 0 });
    const { fixture } = render(list, { filter: 'rejected', page: '2' });
    await settled(fixture);
    expect(list).toHaveBeenCalledWith('rejected', 2, 25);
  });

  it('shows the last page when the page in the URL no longer exists', async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({ items: [], total: 3 })
      .mockResolvedValueOnce({ items: [transaction], total: 3 });
    const { fixture, element } = render(list, { page: '2' });
    await settled(fixture);
    expect(list).toHaveBeenNthCalledWith(1, 'awaiting', 2, 25);
    expect(list).toHaveBeenNthCalledWith(2, 'awaiting', 1, 25);
    expect(element.textContent).toContain('t-1');
    expect(element.textContent).not.toContain('Nothing waits for approval');
  });

  it('keeps the items of the latest filter when an earlier load answers last', async () => {
    let answerFirst!: (value: unknown) => void;
    const list = vi
      .fn()
      .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce({
        items: [
          {
            ...transaction,
            transactionId: 'rejected-1',
            status: 'rejected',
            awaitingApproval: false,
          },
        ],
        total: 1,
      });
    const { fixture, element } = render(list);
    fixture.componentInstance.changeFilter('rejected');
    await settled(fixture);
    answerFirst({ items: [transaction], total: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    fixture.detectChanges();
    expect(element.textContent).toContain('rejected-1');
    expect(element.textContent).not.toContain('t-1');
  });
});
