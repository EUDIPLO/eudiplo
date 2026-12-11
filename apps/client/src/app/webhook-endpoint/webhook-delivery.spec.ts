import type { WebhookEventDto } from '@eudiplo/sdk-core';
import { describe, expect, it } from 'vitest';

import { pendingDeliveries } from './webhook-delivery';

const now = Date.parse('2026-12-01T10:00:00.000Z');

function event(
  sequence: number,
  status: WebhookEventDto['delivery']['status'],
  nextAttemptAt: string | null
): WebhookEventDto {
  return {
    event_id: `evt-${sequence}`,
    sequence,
    type: 'session.cancelled',
    occurredAt: '2026-12-01T09:00:00.000Z',
    session: 's1',
    body: {},
    delivery: {
      status,
      attempts: 0,
      nextAttemptAt,
      lastAttemptAt: null,
      lastError: null,
      deliveredAt: null,
      webhookEndpointId: 'hook',
    },
  };
}

describe('pendingDeliveries', () => {
  it('lets later pending events wait for the first one', () => {
    const reasons = pendingDeliveries(
      [
        event(1, 'delivered', null),
        event(2, 'pending', '2026-12-01T10:01:00.000Z'),
        event(3, 'pending', '2026-12-01T09:59:00.000Z'),
        event(5, 'pending', '2026-12-01T09:59:00.000Z'),
      ],
      now
    );

    expect(reasons.has('evt-1')).toBe(false);
    expect(reasons.get('evt-2')).toEqual({ kind: 'retry', at: '2026-12-01T10:01:00.000Z' });
    expect(reasons.get('evt-3')).toEqual({ kind: 'waits', sequence: 2 });
    expect(reasons.get('evt-5')).toEqual({ kind: 'waits', sequence: 2 });
  });

  it('marks the first pending event that is due as going out on the next run', () => {
    const reasons = pendingDeliveries([event(4, 'pending', '2026-12-01T09:59:00.000Z')], now);

    expect(reasons.get('evt-4')).toEqual({ kind: 'due', maybeBehind: false });
  });

  it('says that the first listed event may wait for pending events the caller cannot list', () => {
    const events = [event(4, 'pending', '2026-12-01T09:59:00.000Z')];

    expect(pendingDeliveries(events, now, 3).get('evt-4')).toEqual({
      kind: 'due',
      maybeBehind: true,
    });
    expect(pendingDeliveries(events, now, 1).get('evt-4')).toEqual({
      kind: 'due',
      maybeBehind: false,
    });
  });

  it('marks events of a paused endpoint as held', () => {
    const reasons = pendingDeliveries([event(1, 'failed', null), event(2, 'pending', null)], now);

    expect(reasons.has('evt-1')).toBe(false);
    expect(reasons.get('evt-2')).toEqual({ kind: 'held' });
  });
});
