import { FormControl } from '@angular/forms';
import { describe, expect, it } from 'vitest';
import {
  presentationRedirectUriProblem,
  presentationRedirectUriValidator,
} from './presentation-redirect-uri';

// The same values as the backend's domain/presentation-redirect.spec.ts refuses and accepts.
describe('presentationRedirectUriProblem', () => {
  it.each(['javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'about:'])(
    'refuses the scheme %s',
    (scheme) => {
      expect(presentationRedirectUriProblem(`${scheme}x`)).toContain(
        `The scheme ${scheme} is not allowed.`
      );
    }
  );

  it.each(['JavaScript:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)'])(
    'refuses the scheme however %j writes it',
    (value) => {
      expect(presentationRedirectUriProblem(value)).toContain(
        'The scheme javascript: is not allowed.'
      );
    }
  );

  it.each(['/done', 'shop.example/done', 'https://', '  ', '{sessionId}://done'])(
    'refuses %j, which is no absolute URI',
    (value) => {
      expect(presentationRedirectUriProblem(value)).toContain('Not an absolute URI.');
    }
  );

  it.each([
    'https://shop.example/done?s={sessionId}#step',
    'https://{sessionId}.shop.example/',
    'https://%7BsessionId%7D.shop.example/',
    'http://localhost:4200/done',
    'com.example.shop://done',
    'https://shop.example/done?promo=100%',
  ])('accepts %s', (value) => {
    expect(presentationRedirectUriProblem(value)).toBeNull();
  });

  it.each(['', null, undefined, 42])('takes %j as no redirect', (value) => {
    expect(presentationRedirectUriProblem(value)).toBeNull();
  });

  it('reports the problem as the control error', () => {
    expect(presentationRedirectUriValidator(new FormControl('/done'))).toEqual({
      redirectUri: expect.stringContaining('Not an absolute URI.'),
    });
    expect(presentationRedirectUriValidator(new FormControl('myapp://done'))).toBeNull();
  });
});
