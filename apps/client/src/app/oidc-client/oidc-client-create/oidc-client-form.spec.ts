import { FormArray, FormControl, FormGroup } from '@angular/forms';
import { describe, expect, it } from 'vitest';

import {
  anyCredentialQueryIds,
  commonCredentialQueryIds,
  redirectUriProblem,
  scopeNameProblem,
  subjectClaimPaths,
  subjectClaimsProblem,
  subjectClaimsText,
  subjectPayload,
  uniqueValuesValidator,
} from './oidc-client-form';

const config = (id: string, queries: string[]) =>
  ({
    id,
    dcql_query: { credentials: queries.map((q) => ({ id: q, format: 'dc+sd-jwt' })) },
  }) as never;

describe('redirectUriProblem', () => {
  it('accepts HTTPS and HTTP on loopback hosts', () => {
    expect(redirectUriProblem('https://app.example.com/cb')).toBe('');
    expect(redirectUriProblem('http://localhost:3000/cb')).toBe('');
    expect(redirectUriProblem('http://127.0.0.1/cb')).toBe('');
    expect(redirectUriProblem('http://[::1]/cb')).toBe('');
  });

  it('refuses HTTP elsewhere, fragments, user information and relative URIs', () => {
    expect(redirectUriProblem('http://app.example.com/cb')).toContain('HTTPS');
    expect(redirectUriProblem('https://app.example.com/cb#x')).toContain('fragment');
    expect(redirectUriProblem('https://u:p@app.example.com/cb')).toContain('user name');
    expect(redirectUriProblem('/cb')).toContain('absolute');
  });
});

describe('scopeNameProblem', () => {
  it('reserves openid and checks the characters', () => {
    expect(scopeNameProblem('pid')).toBe('');
    expect(scopeNameProblem('eu.europa:pid_1-x')).toBe('');
    expect(scopeNameProblem('openid')).toContain('reserved');
    expect(scopeNameProblem('has space')).not.toBe('');
    expect(scopeNameProblem('a'.repeat(65))).not.toBe('');
  });
});

describe('uniqueValuesValidator', () => {
  it('marks every duplicate row and clears the mark once it is unique', () => {
    const rows = new FormArray(
      [
        new FormGroup({ scope: new FormControl('pid') }),
        new FormGroup({ scope: new FormControl('pid') }),
      ],
      [uniqueValuesValidator('scope', 'twice')]
    );

    expect(rows.hasError('duplicate')).toBe(true);
    expect(rows.at(0).get('scope')?.getError('duplicate')).toBe('twice');
    expect(rows.at(1).get('scope')?.getError('duplicate')).toBe('twice');

    rows.at(1).get('scope')?.setValue('age');

    expect(rows.valid).toBe(true);
    expect(rows.at(0).get('scope')?.errors).toBeNull();
  });
});

describe('credential query IDs', () => {
  const a = config('a', ['pid', 'mdl']);
  const b = config('b', ['pid', 'age']);

  it('offers for the subject only the queries every config has', () => {
    expect(commonCredentialQueryIds([a, b])).toEqual(['pid']);
    expect(commonCredentialQueryIds([])).toEqual([]);
    expect(commonCredentialQueryIds([a, undefined])).toEqual([]);
  });

  it('offers for the top-level claims the queries of any config', () => {
    expect(anyCredentialQueryIds([a, b])).toEqual(['pid', 'mdl', 'age']);
  });
});

describe('subject claims', () => {
  it('reads paths separated by commas and sends one as claim, several as claims', () => {
    expect(subjectClaimPaths(' given_name, family_name ,, birthdate ')).toEqual([
      'given_name',
      'family_name',
      'birthdate',
    ]);
    expect(subjectPayload('pid', ' member_id ')).toEqual({
      credentialId: 'pid',
      claim: 'member_id',
    });
    expect(subjectPayload('pid', 'given_name, address.locality')).toEqual({
      credentialId: 'pid',
      claims: ['given_name', 'address.locality'],
    });
  });

  it('shows a stored subject as the text it was entered as', () => {
    expect(subjectClaimsText({ claim: 'member_id' })).toBe('member_id');
    expect(subjectClaimsText({ claims: ['given_name', 'birthdate'] })).toBe(
      'given_name, birthdate'
    );
  });

  it('refuses repeated paths, too many and too long ones', () => {
    expect(subjectClaimsProblem(['a', 'b'])).toBe('');
    expect(subjectClaimsProblem([])).toContain('at least one');
    expect(subjectClaimsProblem(['a', 'a'])).toContain('once');
    expect(subjectClaimsProblem(Array.from({ length: 11 }, (_, i) => `c${i}`))).toContain('10');
    expect(subjectClaimsProblem(['x'.repeat(201)])).toContain('200');
  });
});
