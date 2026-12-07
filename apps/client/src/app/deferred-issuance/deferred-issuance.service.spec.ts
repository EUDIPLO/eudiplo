import { TestBed } from '@angular/core/testing';
import type { DeferredTransactionDto } from '@eudiplo/sdk-core';
import { client } from '@eudiplo/sdk-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeferredIssuanceService, deferredStatusLabel } from './deferred-issuance.service';

describe('DeferredIssuanceService', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['awaiting', 'awaitingApproval=true'],
    ['rejected', 'status=rejected'],
  ] as const)('asks for %s with %s', async (filter, expected) => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ items: [], total: 0 }), {
        headers: { 'Content-Type': 'application/json' },
      })
    );
    client.setConfig({ baseUrl: 'http://localhost', fetch });
    await TestBed.inject(DeferredIssuanceService).list(filter, 2, 25);
    const url = String((fetch.mock.calls[0][0] as Request).url);
    expect(url).toContain(expected);
    expect(url).toContain('page=2');
  });

  it('asks for every transaction with "all"', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ items: [], total: 0 }), {
        headers: { 'Content-Type': 'application/json' },
      })
    );
    client.setConfig({ baseUrl: 'http://localhost', fetch });
    await TestBed.inject(DeferredIssuanceService).list('all');
    const url = String((fetch.mock.calls[0][0] as Request).url);
    expect(url).not.toContain('status=');
    expect(url).not.toContain('awaitingApproval');
  });
});

describe('deferredStatusLabel', () => {
  const base = { status: 'pending', awaitingApproval: false } as DeferredTransactionDto;
  it('tells waiting for approval from waiting for claims', () => {
    expect(deferredStatusLabel({ ...base, awaitingApproval: true })).toBe('Waiting for approval');
    expect(deferredStatusLabel(base)).toBe('Waiting for claims');
    expect(deferredStatusLabel({ ...base, status: 'rejected' })).toBe('Rejected');
  });
});
