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

/** Secrets of the tenant: one for the bucket's origin, one for another origin. */
const bucketSecret = {
  id: 'bucket-key',
  source: { type: 'stored' },
  uses: ['Tenant:statusListPublication.secretAccessKey'],
  destinations: ['https://s3.example.com'],
  allowAnyDestination: false,
};
const otherSecret = { ...bucketSecret, id: 'other-key', destinations: ['https://other.example'] };
const secrets = [bucketSecret, otherSecret];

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
    // The shared secret fields bind the value with [formControl].
    const selector =
      name === 'secretAccessKey'
        ? 'app-api-key-value-fields input[autocomplete="new-password"]'
        : `input[formcontrolname="${name}"]`;
    return element.querySelector<HTMLInputElement>(selector)!;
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
      'GET /api/secrets': { status: 200, body: secrets },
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
    // An operator secret a bound grant gives the tenant; its own references need a secret.
    const reference = '${vault:kv/operator/s3#secret}';
    responses['GET /api/status-list-config/publication'] = {
      status: 200,
      body: { ...stored, secretAccessKey: reference },
    };
    const element = await render();
    const field = element.querySelector<HTMLInputElement>(
      'app-api-key-value-fields input[autocomplete="new-password"]'
    )!;
    expect(field.value).toBe(reference);
    expect(field.type).toBe('text');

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

  /** Chooses "Use a secret" and picks the secret with this ID from the select. */
  async function useSecret(element: HTMLElement, id: string): Promise<void> {
    const radio = [...element.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(
      (r) => r.value === 'secret'
    )!;
    radio.click();
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.secretPicker.secrets).toBeDefined());
    fixture.componentInstance.secretRefControl.setValue(id);
    fixture.componentInstance.secretRefControl.markAsDirty();
    fixture.detectChanges();
  }

  it('names a secret of the tenant instead of a value', async () => {
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    const element = await render();

    await useSecret(element, 'bucket-key');
    responses['PUT /api/status-list-config/publication'] = {
      status: 200,
      body: { ...stored, secretAccessKey: { secretRef: 'bucket-key' } },
    };
    await submit(element);

    expect(bodies['PUT /api/status-list-config/publication']).toMatchObject({
      secretAccessKey: { secretRef: 'bucket-key' },
    });
    expect(fixture.componentInstance.secretSourceControl.value).toBe('secret');
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(false);
  });

  it('refuses a secret that may not be sent to the endpoint', async () => {
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    const element = await render();

    await useSecret(element, 'other-key');

    expect(await submit(element)).toBe('Check the highlighted fields in Credentials.');
    expect(element.textContent).toContain(
      'Secret "other-key" may be sent only to https://other.example, not to https://s3.example.com.'
    );
    expect(requests).not.toContain('PUT /api/status-list-config/publication');
  });

  it('shows a stored secret of the tenant as the chosen secret', async () => {
    responses['GET /api/status-list-config/publication'] = {
      status: 200,
      body: { ...stored, secretAccessKey: { secretRef: 'bucket-key' } },
    };
    const element = await render();
    await vi.waitFor(() => expect(fixture.componentInstance.secretPicker.secrets).toBeDefined());
    fixture.detectChanges();

    expect(fixture.componentInstance.secretSourceControl.value).toBe('secret');
    expect(fixture.componentInstance.secretRefControl.value).toBe('bucket-key');
    expect(element.textContent).toContain('Sent to https://s3.example.com');
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(false);
  });

  /** The free-text Secret ID input, shown when the secrets are not listed. */
  function secretIdInput(element: HTMLElement): HTMLInputElement {
    return element.querySelector<HTMLInputElement>(
      'app-api-key-value-fields input[placeholder="status-bucket-secret"]'
    )!;
  }

  function chooseSource(element: HTMLElement, source: 'value' | 'secret'): void {
    [...element.querySelectorAll<HTMLInputElement>('input[type="radio"]')]
      .find((radio) => radio.value === source)!
      .click();
    fixture.detectChanges();
  }

  it('asks for a value after switching from a stored secret to Enter a value', async () => {
    responses['GET /api/status-list-config/publication'] = {
      status: 200,
      body: { ...stored, secretAccessKey: { secretRef: 'bucket-key' } },
    };
    const element = await render();

    chooseSource(element, 'value');
    expect(await submit(element)).toBe('Check the highlighted fields in Credentials.');
    expect(requests).not.toContain('PUT /api/status-list-config/publication');

    type(element, 'secretAccessKey', 'n3w-s3cret');
    responses['PUT /api/status-list-config/publication'] = { status: 200, body: stored };
    await submit(element);
    expect(bodies['PUT /api/status-list-config/publication']).toMatchObject({
      secretAccessKey: 'n3w-s3cret',
    });
  });

  it('shows a reader the named secret in a disabled field without listing secrets', async () => {
    grantRoles(['issuance:read']);
    responses['GET /api/status-list-config/publication'] = {
      status: 200,
      body: { ...stored, secretAccessKey: { secretRef: 'bucket-key' } },
    };
    const element = await render();

    expect(secretIdInput(element).value).toBe('bucket-key');
    expect(secretIdInput(element).disabled).toBe(true);
    expect(requests).not.toContain('GET /api/secrets');
  });

  it('takes the secret ID as text from a caller who may not list secrets', async () => {
    grantRoles(['issuance:manage']);
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    const element = await render();

    chooseSource(element, 'secret');
    const field = secretIdInput(element);
    field.value = 'bucket-key';
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    responses['PUT /api/status-list-config/publication'] = { status: 200, body: stored };
    await submit(element);

    expect(bodies['PUT /api/status-list-config/publication']).toMatchObject({
      secretAccessKey: { secretRef: 'bucket-key' },
    });
    expect(requests).not.toContain('GET /api/secrets');
  });

  it('says when the secrets cannot be listed and offers Retry', async () => {
    responses['GET /api/secrets'] = {
      status: 500,
      body: { statusCode: 500, message: 'Secret store unavailable' },
    };
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    const element = await render();
    await vi.waitFor(() =>
      expect(fixture.componentInstance.secretPicker.error).toContain('Secret store unavailable')
    );

    chooseSource(element, 'secret');

    expect(element.textContent).toContain('Secret store unavailable');
    expect(button(element, 'Retry')).toBeTruthy();
  });

  it('puts a refusal of the named secret under the secret field', async () => {
    responses['GET /api/status-list-config/publication'] = { status: 200, body: stored };
    const element = await render();
    await useSecret(element, 'bucket-key');
    responses['PUT /api/status-list-config/publication'] = {
      status: 400,
      body: {
        statusCode: 400,
        message: 'Validation failed',
        errors: [{ path: ['secretAccessKey'], message: 'the secret was deleted meanwhile' }],
      },
    };

    expect(await submit(element)).toContain('Check the highlighted fields.');
    expect(fixture.componentInstance.secretRefError).toBe('the secret was deleted meanwhile');
    expect(element.textContent).toContain('the secret was deleted meanwhile');
  });

  it('shows a failed list of secrets without any interaction', async () => {
    responses['GET /api/status-list-config/publication'] = {
      status: 200,
      body: { ...stored, secretAccessKey: { secretRef: 'bucket-key' } },
    };
    responses['GET /api/secrets'] = {
      status: 500,
      body: { statusCode: 500, message: 'Secret store unavailable' },
    };
    const element = await render();
    await vi.waitFor(() => expect(fixture.componentInstance.secretPicker.error).not.toBe(''));
    fixture.detectChanges();

    expect(element.textContent).toContain('Secret store unavailable');

    // Retry loads them again.
    responses['GET /api/secrets'] = { status: 200, body: secrets };
    button(element, 'Retry').click();
    await vi.waitFor(() => expect(fixture.componentInstance.secretPicker.secrets).toBeDefined());
    fixture.detectChanges();
    expect(element.textContent).not.toContain('Secret store unavailable');
  });

  it('loads the secrets again when the user returns from creating one', async () => {
    const element = await render();
    await vi.waitFor(() => expect(fixture.componentInstance.secretPicker.secrets).toBeDefined());
    const listed = () => requests.filter((r) => r === 'GET /api/secrets').length;
    expect(listed()).toBe(1);

    window.dispatchEvent(new Event('focus'));
    expect(listed()).toBe(1);

    fixture.componentInstance.secretPicker.creating = true;
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(listed()).toBe(2));
    expect(element).toBeTruthy();
  });

  it('says on load when a stored secret does not allow the endpoint', async () => {
    responses['GET /api/status-list-config/publication'] = {
      status: 200,
      body: { ...stored, secretAccessKey: { secretRef: 'other-key' } },
    };
    const element = await render();
    await vi.waitFor(() => expect(fixture.componentInstance.secretPicker.secrets).toBeDefined());
    fixture.detectChanges();

    expect(element.textContent).toContain(
      'Secret "other-key" may be sent only to https://other.example, not to https://s3.example.com.'
    );
  });
});
