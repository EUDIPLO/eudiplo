import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { client } from '@eudiplo/sdk-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JwtService } from '../services/jwt.service';
import { effectiveRoles } from '../services/role-grants';
import {
  ConfigDocumentService,
  type DownloadedDocument,
  PRIVATE_KEY_INCLUDED,
  PRIVATE_KEY_LEFT_OUT,
} from './config-document.service';

describe('ConfigDocumentService', () => {
  let snackBar: { open: ReturnType<typeof vi.fn> };

  function create(roles: string[], tenantId: string | null = 'acme'): ConfigDocumentService {
    snackBar = { open: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        {
          provide: JwtService,
          useValue: {
            hasRole: (role: string | string[]) =>
              [role].flat().some((r) => effectiveRoles(roles).includes(r)),
            getTenantId: () => tenantId,
          },
        },
        { provide: MatSnackBar, useValue: snackBar },
      ],
    });
    return TestBed.inject(ConfigDocumentService);
  }

  afterEach(() => {
    vi.restoreAllMocks();
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined) });
  });

  it('saves the document of a resource as <id>.json', async () => {
    const document = {
      $schema: 'https://eudiplo.dev/schemas/v2/CredentialConfigFile.schema.json',
      spec: { id: 'pid' },
    };
    const paths: string[] = [];
    client.setConfig({
      fetch: async (request: RequestInfo | URL) => {
        paths.push(new URL(request instanceof Request ? request.url : String(request)).pathname);
        return new Response(JSON.stringify(document), {
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    // jsdom has no object URLs; keep the file handed to the browser.
    const { createObjectURL, revokeObjectURL } = URL;
    const files: Blob[] = [];
    URL.createObjectURL = (blob: Blob) => (files.push(blob), 'blob:document');
    URL.revokeObjectURL = () => undefined;

    try {
      await expect(
        create(['issuance:manage']).download('CredentialConfig', 'pid')
      ).resolves.toEqual({ placeholders: [], privateKeyLeftOut: false, privateKeyIncluded: false });
    } finally {
      Object.assign(URL, { createObjectURL, revokeObjectURL });
    }

    expect(paths).toEqual(['/api/config-bundles/resources/CredentialConfig/pid/document']);
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe('pid.json');
    expect(JSON.parse(await files[0].text())).toEqual(document);
  });

  it('names the environment variables an import of the document needs', async () => {
    client.setConfig({
      fetch: async () =>
        new Response(
          JSON.stringify({
            $schema: 'https://eudiplo.dev/schemas/v1/WebhookEndpointConfigFile.schema.json',
            spec: {
              id: 'hook',
              // Stored text in its escaped form: no placeholder to set.
              name: 'Hook $${STORED_TEXT}',
              auth: {
                config: { value: '${env:EUDIPLO_ACME__WEBHOOKENDPOINT_HOOK_AUTH_CONFIG_VALUE}' },
              },
            },
          }),
          { headers: { 'Content-Type': 'application/json' } }
        ),
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const { createObjectURL, revokeObjectURL } = URL;
    URL.createObjectURL = () => 'blob:document';
    URL.revokeObjectURL = () => undefined;

    try {
      await expect(
        create(['issuance:manage']).download('WebhookEndpoint', 'hook')
      ).resolves.toEqual({
        placeholders: ['EUDIPLO_ACME__WEBHOOKENDPOINT_HOOK_AUTH_CONFIG_VALUE'],
        privateKeyLeftOut: false,
        privateKeyIncluded: false,
      });
    } finally {
      Object.assign(URL, { createObjectURL, revokeObjectURL });
    }
  });

  it('names no placeholder for stored text that is itself the escaped form', async () => {
    client.setConfig({
      fetch: async () =>
        new Response(
          JSON.stringify({
            $schema: 'https://eudiplo.dev/schemas/v1/WebhookEndpointConfigFile.schema.json',
            // The stored text `$${X}` is exported with its `${` escaped: `$$${X}`.
            spec: { id: 'hook', name: 'Hook $$${X}' },
          }),
          { headers: { 'Content-Type': 'application/json' } }
        ),
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const { createObjectURL, revokeObjectURL } = URL;
    URL.createObjectURL = () => 'blob:document';
    URL.revokeObjectURL = () => undefined;

    try {
      await expect(
        create(['issuance:manage']).download('WebhookEndpoint', 'hook')
      ).resolves.toEqual({ placeholders: [], privateKeyLeftOut: false, privateKeyIncluded: false });
    } finally {
      Object.assign(URL, { createObjectURL, revokeObjectURL });
    }
  });

  it.each([
    ['required', true, false],
    ['private-jwk', false, true],
    ['external-reference', false, false],
  ])(
    'says whether the private key of a key chain is left out or included (%s)',
    async (type, leftOut, included) => {
      client.setConfig({
        fetch: async () =>
          new Response(
            JSON.stringify({
              $schema: 'https://eudiplo.dev/schemas/v2/KeyChainConfigFile.schema.json',
              spec: { id: 'signer', keySource: { type } },
            }),
            { headers: { 'Content-Type': 'application/json' } }
          ),
      });
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
      const { createObjectURL, revokeObjectURL } = URL;
      URL.createObjectURL = () => 'blob:document';
      URL.revokeObjectURL = () => undefined;

      try {
        await expect(create(['keys:export']).download('KeyChain', 'signer')).resolves.toEqual({
          placeholders: [],
          privateKeyLeftOut: leftOut,
          privateKeyIncluded: included,
        });
      } finally {
        Object.assign(URL, { createObjectURL, revokeObjectURL });
      }
    }
  );

  describe('downloadWithFeedback', () => {
    it('says that the document was saved', async () => {
      const service = create(['issuance:manage']);
      vi.spyOn(service, 'download').mockResolvedValue({
        placeholders: [],
        privateKeyLeftOut: false,
        privateKeyIncluded: false,
      });

      await service.downloadWithFeedback('CredentialConfig', 'pid');

      expect(service.download).toHaveBeenCalledWith('CredentialConfig', 'pid');
      expect(snackBar.open).toHaveBeenCalledWith('Configuration downloaded', 'Close', {
        duration: 3000,
      });
    });

    it('names the placeholders to set before an import, until closed', async () => {
      const service = create(['issuance:manage']);
      vi.spyOn(service, 'download').mockResolvedValue({
        placeholders: ['EUDIPLO_ACME__HOOK_SECRET', 'EUDIPLO_ACME__HOOK_TOKEN'],
        privateKeyLeftOut: false,
        privateKeyIncluded: false,
      });

      await service.downloadWithFeedback('WebhookEndpoint', 'hook');

      expect(snackBar.open).toHaveBeenCalledWith(
        "Configuration downloaded. Its secrets are secret references to environment variables of this tenant (EUDIPLO_ACME__HOOK_SECRET, EUDIPLO_ACME__HOOK_TOKEN). Set them in the backend's environment, or replace them with the values. To import the file into another tenant, rename them to that tenant's prefix (EUDIPLO_<TENANT>__) or replace them with the values.",
        'Close',
        // The only place that names the variables: it stays until closed.
        { duration: 0 }
      );
    });

    it('says until closed that the private key of a key chain was left out, and why', async () => {
      const service = create(['keys:export']);
      vi.spyOn(service, 'download').mockResolvedValue({
        placeholders: [],
        privateKeyLeftOut: true,
        privateKeyIncluded: false,
      });

      await service.downloadWithFeedback('KeyChain', 'signer');

      expect(snackBar.open).toHaveBeenCalledWith(
        `Configuration downloaded. ${PRIVATE_KEY_LEFT_OUT}`,
        'Close',
        { duration: 0 }
      );
      expect(PRIVATE_KEY_LEFT_OUT).toContain('KEY_CHAIN_PRIVATE_KEY_EXPORT');
    });

    it('says until closed that the file contains the private key of a key chain', async () => {
      const service = create(['keys:export']);
      vi.spyOn(service, 'download').mockResolvedValue({
        placeholders: [],
        privateKeyLeftOut: false,
        privateKeyIncluded: true,
      });

      await service.downloadWithFeedback('KeyChain', 'signer');

      expect(snackBar.open).toHaveBeenCalledWith(
        `Configuration downloaded. ${PRIVATE_KEY_INCLUDED}`,
        'Close',
        { duration: 0 }
      );
      expect(PRIVATE_KEY_INCLUDED).toContain('private key');
    });

    it("shows the backend's reason when the download fails", async () => {
      const service = create(['issuance:manage']);
      vi.spyOn(service, 'download').mockRejectedValue({
        statusCode: 404,
        message: 'Credential configuration pid not found',
      });

      await service.downloadWithFeedback('CredentialConfig', 'pid');

      expect(snackBar.open.mock.lastCall?.[0]).toBe(
        'Failed to download configuration: Credential configuration pid not found'
      );
      expect(service.isDownloading('CredentialConfig', 'pid')).toBe(false);
    });

    it('names the roles that may download the document when the backend refuses it', async () => {
      const service = create(['tenant:admin']);
      vi.spyOn(service, 'download').mockRejectedValue({
        statusCode: 403,
        message: 'Forbidden resource',
      });

      await service.downloadWithFeedback('KeyChain', 'key');

      expect(snackBar.open.mock.lastCall?.[0]).toBe(
        'Failed to download configuration: Forbidden resource. It requires one of the roles keys:export.'
      );
    });

    it("keeps the document check's own refusal, which names the roles, as it is", async () => {
      const service = create(['issuance:manage']);
      const reason = 'A key chain document contains private keys and needs keys:export.';
      vi.spyOn(service, 'download').mockRejectedValue({ statusCode: 403, message: reason });

      await service.downloadWithFeedback('KeyChain', 'key');

      expect(snackBar.open.mock.lastCall?.[0]).toBe(`Failed to download configuration: ${reason}`);
    });

    it('downloads a resource once while its download runs', async () => {
      const service = create(['issuance:manage']);
      let finish!: (document: DownloadedDocument) => void;
      vi.spyOn(service, 'download').mockReturnValue(
        new Promise<DownloadedDocument>((resolve) => (finish = resolve))
      );

      const first = service.downloadWithFeedback('CredentialConfig', 'pid');
      await service.downloadWithFeedback('CredentialConfig', 'pid');

      expect(service.isDownloading('CredentialConfig', 'pid')).toBe(true);
      expect(service.isDownloading('CredentialConfig', 'other')).toBe(false);
      finish({ placeholders: [], privateKeyLeftOut: false, privateKeyIncluded: false });
      await first;
      expect(service.download).toHaveBeenCalledTimes(1);
      expect(service.isDownloading('CredentialConfig', 'pid')).toBe(false);
    });
  });

  it('offers a kind to the roles that manage it', () => {
    const service = create(['issuance:manage']);

    expect(service.canDownload('CredentialConfig')).toBe(true);
    expect(service.canDownload('PresentationConfig')).toBe(false);
  });

  it.each([
    ['WebhookEndpoint', 'presentation:manage', true],
    ['TrustList', 'issuance:manage', true],
    ['FederationTrustAnchor', 'presentation:manage', true],
    ['FederationTrustAnchor', 'registrar:manage', false],
    ['Tenant', 'presentation:manage', true],
    ['Tenant', 'keys:manage', false],
    ['KeyChainDefaults', 'keys:manage', true],
    ['KeyChainDefaults', 'keys:export', true],
    ['KeyChainDefaults', 'tenant:admin', true],
    ['KeyChainDefaults', 'issuance:manage', false],
    ['KeyChainDefaults', 'clients:manage', false],
    ['StatusList', 'presentation:manage', false],
    ['AttributeProvider', 'presentation:manage', false],
    ['Client', 'clients:manage', true],
    ['Client', 'issuance:manage', false],
    ['KmsConfig', 'issuance:manage', false],
    ['KmsConfig', 'keys:manage', false],
    ['KmsConfig', 'keys:export', true],
    ['KmsConfig', 'tenant:admin', true],
    ['Secret', 'secrets:manage', true],
    ['Secret', 'tenant:admin', true],
    ['Secret', 'issuance:manage', false],
  ] as const)('offers %s to %s: %s', (kind, role, offered) => {
    expect(create([role]).canDownload(kind)).toBe(offered);
  });

  it('offers key chains, which carry private keys, only to callers with keys:export', () => {
    expect(create(['keys:manage', 'issuance:manage']).canDownload('KeyChain')).toBe(false);
    TestBed.resetTestingModule();
    expect(create(['keys:export']).canDownload('KeyChain')).toBe(true);
    TestBed.resetTestingModule();
    // tenant:admin includes keys:export.
    expect(create(['tenant:admin']).canDownload('KeyChain')).toBe(true);
  });
});
