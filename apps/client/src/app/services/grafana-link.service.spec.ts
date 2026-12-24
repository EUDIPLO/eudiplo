import { TestBed } from '@angular/core/testing';
import { client } from '@eudiplo/sdk-core';
import { vi } from 'vitest';

import { GrafanaLinkService } from './grafana-link.service';

describe('GrafanaLinkService', () => {
  let service: GrafanaLinkService;

  beforeEach(async () => {
    client.setConfig({
      baseUrl: 'http://localhost:3000',
      fetch: vi.fn<typeof fetch>(
        async () =>
          new Response(
            JSON.stringify({
              grafana: { url: 'https://grafana.example', tempoUid: 'tempo', lokiUid: 'loki' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
      ),
    });
    service = TestBed.inject(GrafanaLinkService);
    await service.getConfig();
  });

  /** What Grafana Explore opens with. */
  function explore(url: string | null) {
    return JSON.parse(new URL(url!).searchParams.get('panes')!).x;
  }

  it('finds the log lines of a session by their sessionId field', () => {
    const pane = explore(service.buildSessionLogsUrl('session-1'));

    // The ID is not in the text of a line, so a line filter (|=) misses it.
    expect(pane.queries[0].expr).toBe('{service_name="eudiplo-backend"} | sessionId="session-1"');
    expect(pane.range).toEqual({ from: 'now-1h', to: 'now' });
  });

  it('covers the time since the session was created', () => {
    const createdAt = new Date('2026-11-26T15:49:25Z');
    const range = { from: String(createdAt.getTime()), to: 'now' };

    expect(explore(service.buildSessionLogsUrl('session-1', createdAt)).range).toEqual(range);
    expect(explore(service.buildSessionTracesUrl('session-1', createdAt)).range).toEqual(range);
    expect(explore(service.buildTraceUrl('0af76519', createdAt)).range).toEqual(range);
  });

  it('ends at the given time', () => {
    const from = new Date('2026-11-26T15:49:25Z');
    const to = new Date('2026-11-26T16:49:25Z');
    const range = { from: String(from.getTime()), to: String(to.getTime()) };

    expect(explore(service.buildSessionLogsUrl('session-1', from, to)).range).toEqual(range);
    expect(explore(service.buildSessionTracesUrl('session-1', from, to)).range).toEqual(range);
    expect(explore(service.buildTraceUrl('0af76519', from, to)).range).toEqual(range);
  });
});
