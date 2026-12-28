import { describe, expect, it } from 'vitest';

import { clientDeleteConfirmation } from './client-delete-confirmation';

describe('clientDeleteConfirmation', () => {
  it('names the client and the consequence', () => {
    expect(clientDeleteConfirmation('offer-client', 'admin')).toBe(
      'Are you sure you want to delete client "offer-client"?\n\n' +
        'Services can no longer sign in with this client, and tokens already issued to it stop working, also if a client with this ID is created again.\n\n' +
        'If your instance offers single sign-on (Keycloak), those tokens can stay valid until they expire. If the tenant_id attribute of the client in Keycloak does not name this tenant, only the record in EUDIPLO is deleted and the client can still sign in to Keycloak. If no other application uses it, have it disabled there.\n\n' +
        'This cannot be undone.'
    );
  });

  it('warns when the caller is signed in with the client', () => {
    expect(clientDeleteConfirmation('admin', 'admin')).toContain(
      'You are signed in with this client. Deleting it signs you out, and you cannot sign in with it again.'
    );
  });

  it('does not warn when the signed-in client is unknown', () => {
    expect(clientDeleteConfirmation('admin', undefined)).not.toContain('You are signed in');
  });
});
