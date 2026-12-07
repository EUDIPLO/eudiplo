import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { provideRouter } from '@angular/router';
import { client, type StatusListPublicationTargetDto } from '@eudiplo/sdk-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { grantEveryRole, grantRoles } from '../../common/role-lock.testing';
import { findButton as button } from '../../common/settings-screen.testing';
import { expectUnavailable } from '../../common/unavailable-action.testing';
import { ConfigOwnershipService } from '../../config-portability/config-ownership.service';
import { countServed, StatusListPublicationComponent } from './status-list-publication.component';

// The tests are about what the actions do; role locks have their own tests.
beforeEach(() => grantEveryRole());

type StubResponse = { status: number; body?: unknown } | 'empty';

const stored: StatusListPublicationTargetDto = {
  type: 's3',
  endpoint: 'https://s3.example.com',
  region: 'eu-central-1',
  bucket: 'status',
  prefix: 'lists/',
  forcePathStyle: true,
  accessKeyId: 'AKIA',
  secretAccessKey: '<redacted>',
};

/** A list served by this instance: one URI for both formats. */
const pushed = { pending: false, attempts: 0 };
const ownList = {
  id: 'a',
  uri: 'https://eudiplo/x/a',
  cwtUri: 'https://eudiplo/x/a',
  publication: pushed,
};
/** A list served from the target: a JWT and a CWT object. */
const servedList = {
  id: 'b',
  uri: 'https://status.example.com/lists/b.jwt',
  cwtUri: 'https://status.example.com/lists/b.cwt',
  publication: pushed,
};

describe('StatusListPublicationComponent', () => {
  let responses: Record<string, StubResponse>;
  let requests: string[];
  let bodies: Record<string, unknown>;
  let snackBar: { open: ReturnType<typeof vi.fn> };
  let fixture: ComponentFixture<StatusListPublicationComponent>;

  async function render(): Promise<HTMLElement> {
    fixture = TestBed.createComponent(StatusListPublicationComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.isLoading).toBe(false));
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  function input(element: HTMLElement, name: string): HTMLInputElement {
    return element.querySelector<HTMLInputElement>(`input[formcontrolname="${name}"]`)!;
  }

  function type(element: HTMLElement, name: string, value: string): void {
    const field = input(element, name);
    field.value = value;
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  async function submit(element: HTMLElement): Promise<string> {
    snackBar.open.mockClear();
    element.querySelector('form')!.dispatchEvent(new Event('submit'));
    await vi.waitFor(() => expect(snackBar.open).toHaveBeenCalled());
    fixture.detectChanges();
    return snackBar.open.mock.calls[0][0] as string;
  }

  beforeEach(async () => {
    responses = {
      'GET /api/status-list-config/publication': 'empty',
      'GET /api/status-lists': { status: 200, body: [ownList] },
    };
    requests = [];
    bodies = {};
    snackBar = { open: vi.fn() };
    client.setConfig({
      fetch: vi.fn<typeof fetch>(async (input) => {
        const request = input as Request;
        const key = `${request.method} ${new URL(request.url).pathname}`;
        requests.push(key);
        const text = await request.clone().text();
        if (text) bodies[key] = JSON.parse(text);
        const stub = responses[key] ?? { status: 404, body: {} };
        if (stub === 'empty') {
          return new Response(null, { status: 200, headers: { 'Content-Length': '0' } });
        }
        return new Response(stub.status === 204 ? null : JSON.stringify(stub.body ?? {}), {
          status: stub.status,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    });
    await TestBed.configureTestingModule({
      imports: [StatusListPublicationComponent],
      providers: [
        provideRouter([]),
        { provide: ConfigOwnershipService, useValue: { get: async () => undefined } },
      ],
    })
      .overrideProvider(MatSnackBar, { useValue: snackBar })
      .compileComponents();
  });

  afterEach(() => {
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined) });
    vi.restoreAllMocks();
  });

  it('counts the lists whose JWT and CWT have their own URI as served from the target', () => {
    expect(countServed([ownList, servedList] as never)).toBe(1);
  });

  it('sets up a new target and sends what the form holds', async () => {
    const element = await render();
    expect(element.textContent).toContain('No publication target');
    expect(element.textContent).not.toContain('Remove Target');

    type(element, 'endpoint', 'https://s3.example.com');
    type(element, 'region', 'eu-central-1');
    type(element, 'bucket', 'status');
    type(element, 'accessKeyId', 'AKIA');
    type(element, 'secretAccessKey', 's3cr3t');
    type(element, 'publicBaseUrl', 'https://status.example.com');
    responses['PUT /api/status-list-config/publication'] = {
      status: 200,
      body: { ...stored, prefix: undefined, forcePathStyle: undefined },
    };

    expect(await submit(element)).toContain('Publication target saved');
    expect(bodies['PUT /api/status-list-config/publication']).toEqual({
      type: 's3',
      endpoint: 'https://s3.example.com',
      region: 'eu-central-1',
      bucket: 'status',
      accessKeyId: 'AKIA',
      secretAccessKey: 's3cr3t',
      publicBaseUrl: 'https://status.example.com',
    });
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(false);
    expect(element.textContent).toContain('Remove Target');
  });

  it('asks for the fields to fix instead of sending an incomplete target', async () => {
    const element = await render();
    type(element, 'bucket', 'Not_A_Bucket');

    expect(await submit(element)).toBe('Check the highlighted fields in Storage, Credentials.');
    expect(element.textContent).toContain(
      'Enter 3 to 63 lowercase letters, digits, dots and hyphens'
    );
    expect(requests).not.toContain('PUT /api/status-list-config/publication');
  });

  it('keeps a stored secret by sending <redacted> while endpoint and bucket stay the same', async () => {
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    const element = await render();
    expect(input(element, 'secretAccessKey').value).toBe('');
    expect(element.textContent).toContain('Stored. Leave empty to keep it');

    type(element, 'region', 'eu-west-1');
    responses['PUT /api/status-list-config/publication'] = { status: 200, body: stored };
    await submit(element);

    expect(bodies['PUT /api/status-list-config/publication']).toMatchObject({
      region: 'eu-west-1',
      prefix: 'lists/',
      forcePathStyle: true,
      secretAccessKey: '<redacted>',
    });
  });

  it('asks for the secret again once the endpoint changes', async () => {
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    const element = await render();

    type(element, 'endpoint', 'https://minio.example.com');

    expect(await submit(element)).toBe('Check the highlighted fields in Credentials.');
    expect(element.textContent).toContain('Enter the secret again');
    expect(requests).not.toContain('PUT /api/status-list-config/publication');
  });

  it('shows a secret reference as written and sends it back unchanged', async () => {
    const reference = '${vault:kv/eudiplo/acme/s3#secret}';
    responses['GET /api/status-list-config/publication'] = {
      status: 200,
      body: { ...stored, secretAccessKey: reference },
    };
    const element = await render();
    expect(input(element, 'secretAccessKey').value).toBe(reference);
    expect(input(element, 'secretAccessKey').type).toBe('text');

    type(element, 'endpoint', 'https://minio.example.com');
    responses['PUT /api/status-list-config/publication'] = { status: 200, body: stored };
    await submit(element);

    expect(bodies['PUT /api/status-list-config/publication']).toMatchObject({
      secretAccessKey: reference,
    });
  });

  it('puts the issues of a rejected target under their fields', async () => {
    const element = await render();
    type(element, 'endpoint', 'https://s3.example.com');
    type(element, 'region', 'eu-central-1');
    type(element, 'bucket', 'status');
    type(element, 'accessKeyId', 'AKIA');
    type(element, 'secretAccessKey', 's3cr3t');
    responses['PUT /api/status-list-config/publication'] = {
      status: 400,
      body: {
        statusCode: 400,
        message: 'Validation failed',
        errors: [{ path: ['endpoint'], message: 'blocked by the outbound URL policy' }],
      },
    };

    const message = await submit(element);

    expect(message).toContain('Failed to save the publication target');
    expect(element.textContent).toContain('blocked by the outbound URL policy');
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(true);
  });

  it('shows the reason of a refused save', async () => {
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    const element = await render();
    type(element, 'region', 'eu-west-1');
    responses['PUT /api/status-list-config/publication'] = {
      status: 403,
      body: { statusCode: 403, message: 'Changing the endpoint needs the tenant:admin role' },
    };

    expect(await submit(element)).toContain('Changing the endpoint needs the tenant:admin role');
  });

  it('locks publicBaseUrl for a caller without tenant:admin and sends the stored one', async () => {
    grantRoles(['issuance:manage']);
    responses['GET /api/status-list-config/publication'] = {
      status: 200,
      body: { ...stored, publicBaseUrl: 'https://status.example.com' },
    };
    const element = await render();

    expect(input(element, 'publicBaseUrl').disabled).toBe(true);
    expect(element.textContent).toContain('Needs the tenant:admin role');
    expect(input(element, 'endpoint').disabled).toBe(false);

    type(element, 'region', 'eu-west-1');
    responses['PUT /api/status-list-config/publication'] = { status: 200, body: stored };
    await submit(element);
    expect(bodies['PUT /api/status-list-config/publication']).toMatchObject({
      publicBaseUrl: 'https://status.example.com',
    });
  });

  it('locks endpoint and bucket while lists are served from the target, unless tenant:admin', async () => {
    grantRoles(['issuance:manage']);
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    responses['GET /api/status-lists'] = { status: 200, body: [ownList, servedList] };
    const element = await render();

    expect(input(element, 'endpoint').disabled).toBe(true);
    expect(input(element, 'bucket').disabled).toBe(true);
    expect(element.textContent).toContain('1 status list is served from this target');
  });

  it('keeps endpoint and bucket editable for tenant:admin while lists are served', async () => {
    grantRoles(['tenant:admin']);
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    responses['GET /api/status-lists'] = { status: 200, body: [servedList] };
    const element = await render();

    expect(input(element, 'endpoint').disabled).toBe(false);
    expect(input(element, 'bucket').disabled).toBe(false);
  });

  it('does not offer Remove while lists are served from the target, and says why', async () => {
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    responses['GET /api/status-lists'] = { status: 200, body: [servedList] };
    const confirm = vi.spyOn(window, 'confirm');
    const element = await render();

    const remove = button(element, 'Remove Target');
    expectUnavailable(
      fixture,
      remove,
      '1 status list is served from this target: credentials reference its URLs. Delete those lists once their credentials have expired.'
    );
    remove.click();
    expect(confirm).not.toHaveBeenCalled();
    expect(requests).not.toContain('DELETE /api/status-list-config/publication');
  });

  it('removes the target after confirmation', async () => {
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    responses['DELETE /api/status-list-config/publication'] = { status: 204 };
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const element = await render();

    button(element, 'Remove Target').click();
    await vi.waitFor(() => expect(snackBar.open).toHaveBeenCalled());
    fixture.detectChanges();

    expect(snackBar.open.mock.calls[0][0]).toBe('Publication target removed');
    expect(element.textContent).toContain('No publication target');
    expect(input(element, 'endpoint').value).toBe('');
  });

  it('shows the backend reason when Remove is refused', async () => {
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    responses['GET /api/status-lists'] = { status: 500, body: {} };
    responses['DELETE /api/status-list-config/publication'] = {
      status: 409,
      body: { statusCode: 409, message: '1 status list is served from the publication target' },
    };
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const element = await render();

    button(element, 'Remove Target').click();
    await vi.waitFor(() => expect(snackBar.open).toHaveBeenCalled());

    expect(snackBar.open.mock.calls[0][0]).toContain(
      '1 status list is served from the publication target'
    );
    fixture.detectChanges();
    expect(element.textContent).toContain('pushed to bucket');
    expect(input(element, 'endpoint').value).toBe('https://s3.example.com');
  });

  it('shows the target to a reader in a disabled form that sends nothing', async () => {
    grantRoles(['issuance:read']);
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    const element = await render();

    expect(element.querySelector('app-read-only-notice')?.textContent).toContain(
      'changing the publication target needs the issuance:manage role'
    );
    expect(input(element, 'endpoint').disabled).toBe(true);
    expect(input(element, 'endpoint').value).toBe('https://s3.example.com');
    element.querySelector('form')!.dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    expect(snackBar.open).not.toHaveBeenCalled();
    expect(requests).not.toContain('PUT /api/status-list-config/publication');
  });

  it('shows an error with a retry instead of the form when loading fails', async () => {
    responses['GET /api/status-list-config/publication'] = {
      status: 500,
      body: { statusCode: 500, message: 'Database unavailable' },
    };
    const element = await render();

    expect(element.querySelector('form')).toBeNull();
    expect(element.querySelector('app-load-error')?.textContent).toContain('Database unavailable');

    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    button(element, 'Retry').click();
    await vi.waitFor(() => expect(fixture.componentInstance.isLoading).toBe(false));
    fixture.detectChanges();
    expect(input(element, 'endpoint').value).toBe('https://s3.example.com');
  });

  it('asks for the secret again once the bucket changes', async () => {
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    const element = await render();

    type(element, 'bucket', 'other-bucket');

    expect(await submit(element)).toBe('Check the highlighted fields in Credentials.');
    expect(element.textContent).toContain('Enter the secret again');
    expect(requests).not.toContain('PUT /api/status-list-config/publication');
  });

  it('sends the locked endpoint and bucket unchanged with the stored secret', async () => {
    grantRoles(['issuance:manage']);
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    responses['GET /api/status-lists'] = { status: 200, body: [servedList] };
    const element = await render();

    type(element, 'region', 'eu-west-1');
    responses['PUT /api/status-list-config/publication'] = { status: 200, body: stored };
    await submit(element);

    expect(bodies['PUT /api/status-list-config/publication']).toMatchObject({
      endpoint: 'https://s3.example.com',
      bucket: 'status',
      prefix: 'lists/',
      region: 'eu-west-1',
      secretAccessKey: '<redacted>',
    });
  });

  it('locks prefix and public base URL for everyone while lists are served from the target', async () => {
    grantRoles(['tenant:admin']);
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    responses['GET /api/status-lists'] = { status: 200, body: [servedList] };
    const element = await render();

    expect(input(element, 'prefix').disabled).toBe(true);
    expect(input(element, 'publicBaseUrl').disabled).toBe(true);
    expect(element.textContent).toContain(
      '1 status list is served from this target: credentials contain URIs that depend on it.'
    );
  });

  for (const [field, value, section, message] of [
    // Another endpoint also needs the secret again.
    ['endpoint', 'ftp://s3.example.com', 'Storage, Credentials', 'Enter an http or https URL'],
    ['prefix', 'a/../', 'Storage', 'Leave empty or enter path segments'],
    ['prefix', 'lists', 'Storage', 'Leave empty or enter path segments'],
    [
      'publicBaseUrl',
      'https://status.example.com/',
      'Public URL',
      'without query, fragment, credentials or trailing slash',
    ],
    ['publicBaseUrl', 'http://status.example.com', 'Public URL', 'Enter an https URL'],
    ['region', '   ', 'Storage', 'Required'],
    ['accessKeyId', '   ', 'Credentials', 'Required'],
  ] as const) {
    it(`refuses ${field} ${value} before sending`, async () => {
      responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
      const element = await render();

      type(element, field, value);

      expect(await submit(element)).toBe(`Check the highlighted fields in ${section}.`);
      expect(element.textContent).toContain(message);
      expect(requests).not.toContain('PUT /api/status-list-config/publication');
    });
  }

  it('sends nothing when Remove is not confirmed', async () => {
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const element = await render();

    button(element, 'Remove Target').click();

    expect(confirm).toHaveBeenCalled();
    expect(requests).not.toContain('DELETE /api/status-list-config/publication');
    expect(input(element, 'endpoint').value).toBe('https://s3.example.com');
  });

  it('says that Remove discards unsaved changes', async () => {
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const element = await render();

    type(element, 'region', 'eu-west-1');
    button(element, 'Remove Target').click();

    expect(confirm.mock.calls[0][0]).toContain('Your unsaved changes are discarded.');
  });

  it('sends one request when Save is clicked again while it runs', async () => {
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    const element = await render();
    type(element, 'region', 'eu-west-1');
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const fetchStub = client.getConfig().fetch!;
    client.setConfig({
      fetch: async (input) => {
        if ((input as Request).method === 'PUT') await held;
        return fetchStub(input);
      },
    });
    responses['PUT /api/status-list-config/publication'] = { status: 200, body: stored };

    button(element, 'Save Target').click();
    await vi.waitFor(() => expect(fixture.componentInstance.isSaving).toBe(true));
    fixture.detectChanges();
    button(element, 'Save Target').click();
    release();
    await vi.waitFor(() => expect(fixture.componentInstance.isSaving).toBe(false));

    expect(requests.filter((r) => r === 'PUT /api/status-list-config/publication')).toHaveLength(1);
  });

  it('keeps every field editable when the status lists cannot be loaded', async () => {
    grantRoles(['issuance:manage']);
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    responses['GET /api/status-lists'] = { status: 500, body: {} };
    const element = await render();

    expect(element.querySelector('app-load-error')).toBeNull();
    expect(input(element, 'endpoint').disabled).toBe(false);
    expect(input(element, 'bucket').disabled).toBe(false);
    expect(input(element, 'prefix').disabled).toBe(false);
  });

  it('says when pushes to the target failed', async () => {
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    responses['GET /api/status-lists'] = {
      status: 200,
      body: [
        { ...ownList, publication: { pending: true, attempts: 2, error: 'Access Denied' } },
        { ...servedList, publication: { pending: false, attempts: 0 } },
      ],
    };
    const element = await render();

    expect(element.querySelector('[role="alert"]')?.textContent).toContain(
      'The last push of 1 status list failed: Access Denied.'
    );
  });

  it('does not ask a reader to fill in the form', async () => {
    grantRoles(['issuance:read']);
    const element = await render();

    expect(element.textContent).toContain('No publication target.');
    expect(element.textContent).not.toContain('Fill in the form');
  });
});
