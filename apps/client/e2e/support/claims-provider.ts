import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/** What the claims provider answers a request with. */
export interface ClaimsAnswer {
  status: number;
  body?: Record<string, unknown>;
}

/**
 * A claims webhook that runs in the test process. The backend has to call it on plain HTTP, which
 * only the build-mode backend (start-backend.mjs) allows, so its specs need `E2E_USE_BUILD=true`.
 */
export async function startClaimsProvider(answer: () => ClaimsAnswer) {
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const { status, body } = answer();
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/claims`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
