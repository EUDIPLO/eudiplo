import { Injectable } from '@angular/core';
import {
  type DeferredTransactionDetailDto,
  type DeferredTransactionDto,
  type DeferredTransactionPageDto,
  type RejectDeferredDto,
  deferredControllerApprove,
  deferredControllerGet,
  deferredControllerList,
  deferredControllerReject,
} from '@eudiplo/sdk-core';

type DeferredStatus = DeferredTransactionDto['status'];
export type RejectionReason = RejectDeferredDto['reason'];

/** Which transactions the list shows. */
export type DeferredFilter = 'awaiting' | DeferredStatus | 'all';

/** The coded reasons of a rejection, as the reject form offers them. */
export const REJECTION_REASONS: { value: RejectionReason; label: string }[] = [
  { value: 'identity_not_verified', label: 'Identity not verified' },
  { value: 'attributes_not_verified', label: 'Attributes not verified' },
  { value: 'subject_mismatch', label: 'Attributes belong to another person' },
  { value: 'policy_violation', label: 'Does not meet the issuance policy' },
  { value: 'suspected_fraud', label: 'Suspected fraud' },
  { value: 'other', label: 'Other' },
];

export function rejectionReasonLabel(reason: string | null | undefined): string {
  return REJECTION_REASONS.find((entry) => entry.value === reason)?.label ?? reason ?? '';
}

/** Status of a transaction in words, with "Waiting for approval" for those an approver decides. */
export function deferredStatusLabel(transaction: DeferredTransactionDto): string {
  if (transaction.awaitingApproval) return 'Waiting for approval';
  switch (transaction.status) {
    case 'pending':
      return 'Waiting for claims';
    case 'ready':
      return 'Issued, not yet fetched';
    case 'retrieved':
      return 'Fetched by the wallet';
    case 'expired':
      return 'Expired';
    case 'failed':
      return 'Failed';
    case 'rejected':
      return 'Rejected';
  }
}

/**
 * An approver or decider as people read it: the user's subject with the client it used, or the
 * client ID. The backend keys them as `user:<subject>` or `client:<client ID>`.
 */
export function deciderLabel(key: string | null | undefined, display?: string | null): string {
  if (!key) return '';
  const [type, ...rest] = key.split(':');
  const id = rest.join(':');
  if (type === 'user') return display && display !== id ? `${id} (via ${display})` : id;
  if (type === 'client') return `API client ${id}`;
  return key;
}

/** The query parameters that select the transactions of a filter. */
function listQuery(
  filter: DeferredFilter
): { awaitingApproval: true } | { status: DeferredStatus } | Record<string, never> {
  if (filter === 'awaiting') return { awaitingApproval: true };
  if (filter === 'all') return {};
  return { status: filter };
}

/** Deferred issuance transactions and their approval (`/api/issuer/deferred`). */
@Injectable({ providedIn: 'root' })
export class DeferredIssuanceService {
  /** Filter and page of the list, so a transaction's Back link returns to them. */
  listQuery: Record<string, string> = {};

  /** One page (from 1) of the transactions the filter selects, newest first. */
  async list(filter: DeferredFilter, page = 1, pageSize = 25): Promise<DeferredTransactionPageDto> {
    const response = await deferredControllerList({
      query: { ...listQuery(filter), page, pageSize },
    });
    return response.data as DeferredTransactionPageDto;
  }

  async get(transactionId: string): Promise<DeferredTransactionDetailDto> {
    const response = await deferredControllerGet({ path: { transactionId } });
    return response.data as DeferredTransactionDetailDto;
  }

  async approve(transactionId: string, datasetDigest: string): Promise<DeferredTransactionDto> {
    const response = await deferredControllerApprove({
      path: { transactionId },
      body: { datasetDigest },
    });
    return response.data as DeferredTransactionDto;
  }

  async reject(
    transactionId: string,
    reason: RejectionReason,
    text?: string
  ): Promise<DeferredTransactionDto> {
    const response = await deferredControllerReject({
      path: { transactionId },
      body: { reason, ...(text ? { text } : {}) },
    });
    return response.data as DeferredTransactionDto;
  }
}
