import { TestBed } from '@angular/core/testing';
import { client } from '@eudiplo/sdk-core';
import { vi } from 'vitest';

import { GrafanaLinkService } from './grafana-link.service';

describe('GrafanaLinkService', () => {
  it('finds the log lines of a session by their sessionId field', async () => {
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
    const service = TestBed.inject(GrafanaLinkService);
    await service.getConfig();

    const url = new URL(service.buildSessionLogsUrl('session-1')!);
    const panes = JSON.parse(url.searchParams.get('panes')!);

    // The ID is not in the text of a line, so a line filter (|=) misses it.
    expect(panes.x.queries[0].expr).toBe(
      '{service_name="eudiplo-backend"} | sessionId="session-1"'
    );
  });
});
