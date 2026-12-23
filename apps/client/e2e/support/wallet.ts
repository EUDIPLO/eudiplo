// A headless wallet for specs that need a wallet to accept an offer or answer
// a presentation request, like the phone in the cookbooks. It supports what the
// cookbooks use: pre-authorized SD-JWT VC offers with a JWT proof, signed
// OpenID4VP requests answered by direct_post.jwt, and authorization code offers
// of an oid4vp authorization server.
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import {
  type CallbackContext,
  clientAuthenticationAnonymous,
  getAuthorizationServerMetadataFromList,
  Oauth2Client,
  setGlobalConfig,
} from '@openid4vc/oauth2';
import { type Jwk, type JwsSignerJwk } from '@owf/jose';
import { Openid4vciClient, Openid4vciRetrieveCredentialsError } from '@openid4vc/openid4vci';
import { Openid4vpClient } from '@openid4vc/openid4vp';
import { SdJwtVcInstance } from '@sd-jwt/sd-jwt-vc';
import {
  type CryptoKey,
  EncryptJWT,
  exportJWK,
  generateKeyPair,
  importJWK,
  importX509,
  type JWK,
  compactVerify,
} from 'jose';

// The E2E backend's PUBLIC_URL is plain HTTP on localhost.
setGlobalConfig({ allowInsecureUrls: true });

export interface HolderCredential {
  /** The issued SD-JWT VC in compact form. */
  credential: string;
  /** The disclosed claims of the credential. */
  claims: Record<string, unknown>;
  holderPrivateKey: CryptoKey;
}

const sha256 = (data: string | ArrayBuffer | Uint8Array) =>
  createHash('sha256')
    .update(typeof data === 'string' ? data : new Uint8Array(data))
    .digest();

const unsupported = (): never => {
  throw new Error('Not supported by the E2E wallet');
};

const callbacks: Omit<CallbackContext, 'signJws'> = {
  hash: (data, alg) =>
    createHash(alg.replace('-', '').toLowerCase())
      .update(typeof data === 'string' ? data : new Uint8Array(data))
      .digest(),
  generateRandom: (bytes) => randomBytes(bytes),
  verifyJws: async (signer, { signingInput, signature }) => {
    let key: CryptoKey;
    let signerJwk: Jwk;
    if (signer.method === 'jwk') {
      signerJwk = signer.publicJwk;
      key = (await importJWK(signer.publicJwk as JWK, signer.alg)) as CryptoKey;
    } else if (signer.method === 'x5c') {
      const pem = `-----BEGIN CERTIFICATE-----\n${signer.x5c[0]}\n-----END CERTIFICATE-----`;
      key = await importX509(pem, signer.alg);
      signerJwk = (await exportJWK(key)) as Jwk;
    } else {
      return { verified: false };
    }
    try {
      await compactVerify(`${signingInput}.${signature}`, key, { algorithms: [signer.alg] });
      return { verified: true, signerJwk };
    } catch {
      return { verified: false };
    }
  },
  getX509CertificateMetadata: (certificate) => {
    const altNames = new X509Certificate(Buffer.from(certificate, 'base64')).subjectAltName ?? '';
    const names = altNames.split(',').map((name) => name.trim());
    return {
      sanDnsNames: names.filter((n) => n.startsWith('DNS:')).map((n) => n.slice(4)),
      sanUriNames: names.filter((n) => n.startsWith('URI:')).map((n) => n.slice(4)),
    };
  },
  clientAuthentication: clientAuthenticationAnonymous(),
  encryptJwe: unsupported,
  decryptJwe: unsupported,
};

/**
 * Accepts a pre-authorized credential offer as a wallet would after scanning
 * its QR code, and confirms the credential through the notification endpoint.
 * With `beforeRetry`, a refused credential request is sent once more after it.
 */
export async function acceptCredentialOffer(
  offerUri: string,
  beforeRetry?: () => Promise<void>
): Promise<HolderCredential> {
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
  const signer: JwsSignerJwk = {
    method: 'jwk',
    alg: 'ES256',
    publicJwk: (await exportJWK(publicKey)) as Jwk,
  };
  const client = new Openid4vciClient({
    callbacks: {
      ...callbacks,
      signJws: async (jwsSigner, { signingInputBytes }) => ({
        // WebCrypto ECDSA signatures are r || s, the JWS form.
        signature: Buffer.from(
          await crypto.subtle.sign(
            { name: 'ECDSA', hash: 'SHA-256' },
            privateKey,
            signingInputBytes as Uint8Array<ArrayBuffer>
          )
        ).toString('base64url'),
        signerJwk: (jwsSigner as JwsSignerJwk).publicJwk,
      }),
    },
  });

  const credentialOffer = await client.resolveCredentialOffer(offerUri);
  const issuerMetadata = await client.resolveIssuerMetadata(credentialOffer.credential_issuer);
  const credentialConfigurationId = credentialOffer.credential_configuration_ids[0];
  const usesDpop = issuerMetadata.authorizationServers.some((server) =>
    server.dpop_signing_alg_values_supported?.includes('ES256')
  );

  const token = await client.retrievePreAuthorizedCodeAccessTokenFromOffer({
    credentialOffer,
    issuerMetadata,
    dpop: usesDpop ? { signer } : undefined,
  });
  const accessToken = token.accessTokenResponse.access_token;
  const { c_nonce } = await client.requestNonce({ issuerMetadata });
  const { jwt } = await client.createCredentialRequestJwtProof({
    issuerMetadata,
    signer,
    issuedAt: new Date(),
    credentialConfigurationId,
    nonce: c_nonce,
  });
  const requestCredential = () =>
    client.retrieveCredentials({
      issuerMetadata,
      accessToken,
      credentialConfigurationId,
      proofs: { jwt: [jwt] },
      dpop: token.dpop,
    });
  const { credentialResponse, dpop } = await requestCredential().catch(async (error: unknown) => {
    if (!beforeRetry || !(error instanceof Openid4vciRetrieveCredentialsError)) throw error;
    await beforeRetry();
    return requestCredential();
  });
  const [entry] = credentialResponse.credentials ?? [];
  const credential = typeof entry === 'object' && 'credential' in entry ? entry.credential : entry;
  if (typeof credential !== 'string') {
    throw new Error(`Expected one SD-JWT VC, got ${JSON.stringify(credentialResponse)}`);
  }

  if (credentialResponse.notification_id && issuerMetadata.credentialIssuer.notification_endpoint) {
    await client.sendNotification({
      issuerMetadata,
      accessToken,
      // The credential response only returns a DPoP nonce, if the issuer sent a new one.
      dpop: token.dpop && { ...token.dpop, ...dpop },
      notification: {
        notificationId: credentialResponse.notification_id,
        event: 'credential_accepted',
      },
    });
  }

  const claims = await new SdJwtVcInstance({ hasher: sha256 }).getClaims(credential);
  return { credential, claims, holderPrivateKey: privateKey };
}

/** The outcome of one poll of the deferred credential endpoint. */
export type DeferredPoll =
  | { status: 'pending' }
  | { status: 'issued'; credential: string; claims: Record<string, unknown> }
  | { status: 'denied'; error: string; description?: string };

export interface DeferredIssuance {
  /** The transaction ID the issuer answered the credential request with. */
  transactionId: string;
  /** Polls the deferred credential endpoint once, as a wallet does at its next interval. */
  poll(): Promise<DeferredPoll>;
}

/**
 * Requests the credential of a pre-authorized offer whose issuance is deferred, for example
 * until it is approved, and keeps the access token to poll for it.
 */
export async function startDeferredIssuance(offerUri: string): Promise<DeferredIssuance> {
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
  const signer: JwsSignerJwk = {
    method: 'jwk',
    alg: 'ES256',
    publicJwk: (await exportJWK(publicKey)) as Jwk,
  };
  const client = new Openid4vciClient({
    callbacks: {
      ...callbacks,
      signJws: async (jwsSigner, { signingInputBytes }) => ({
        signature: Buffer.from(
          await crypto.subtle.sign(
            { name: 'ECDSA', hash: 'SHA-256' },
            privateKey,
            signingInputBytes as Uint8Array<ArrayBuffer>
          )
        ).toString('base64url'),
        signerJwk: (jwsSigner as JwsSignerJwk).publicJwk,
      }),
    },
  });
  const credentialOffer = await client.resolveCredentialOffer(offerUri);
  const issuerMetadata = await client.resolveIssuerMetadata(credentialOffer.credential_issuer);
  const credentialConfigurationId = credentialOffer.credential_configuration_ids[0];
  const usesDpop = issuerMetadata.authorizationServers.some((server) =>
    server.dpop_signing_alg_values_supported?.includes('ES256')
  );
  const token = await client.retrievePreAuthorizedCodeAccessTokenFromOffer({
    credentialOffer,
    issuerMetadata,
    dpop: usesDpop ? { signer } : undefined,
  });
  const accessToken = token.accessTokenResponse.access_token;
  const { c_nonce } = await client.requestNonce({ issuerMetadata });
  const { jwt } = await client.createCredentialRequestJwtProof({
    issuerMetadata,
    signer,
    issuedAt: new Date(),
    credentialConfigurationId,
    nonce: c_nonce,
  });
  const { credentialResponse, dpop } = await client.retrieveCredentials({
    issuerMetadata,
    accessToken,
    credentialConfigurationId,
    proofs: { jwt: [jwt] },
    dpop: token.dpop,
  });
  const transactionId = credentialResponse.transaction_id;
  if (!transactionId) {
    throw new Error(`Expected a deferred response, got ${JSON.stringify(credentialResponse)}`);
  }
  // The issuer may send a new DPoP nonce with every response.
  let dpopState = token.dpop && { ...token.dpop, ...dpop };

  return {
    transactionId,
    async poll() {
      try {
        const result = await client.retrieveDeferredCredentials({
          issuerMetadata,
          accessToken,
          transactionId,
          dpop: dpopState,
        });
        dpopState = dpopState && { ...dpopState, ...result.dpop };
        const [entry] = result.deferredCredentialResponse.credentials ?? [];
        if (!entry) return { status: 'pending' };
        const credential =
          typeof entry === 'object' && 'credential' in entry ? entry.credential : entry;
        if (typeof credential !== 'string') {
          throw new Error(`Expected one SD-JWT VC, got ${JSON.stringify(entry)}`);
        }
        const claims = await new SdJwtVcInstance({ hasher: sha256 }).getClaims(credential);
        return { status: 'issued', credential, claims: claims as Record<string, unknown> };
      } catch (error) {
        // The deferred request keeps its parsed error response in its own field.
        const parsed =
          error instanceof Openid4vciRetrieveCredentialsError
            ? (
                error.response as {
                  deferredCredentialErrorResponseResult?: typeof error.response.credentialErrorResponseResult;
                }
              ).deferredCredentialErrorResponseResult
            : undefined;
        const errorResponse = parsed?.success ? parsed.data : undefined;
        if (!errorResponse) throw error;
        return {
          status: 'denied',
          error: errorResponse.error,
          description: errorResponse.error_description,
        };
      }
    },
  };
}

/**
 * Answers a presentation request with every claim its DCQL query asks for,
 * from a credential issued by {@link acceptCredentialOffer}.
 */
export async function presentCredential(
  requestUri: string,
  holder: HolderCredential
): Promise<Response> {
  const client = new Openid4vpClient({ callbacks: { ...callbacks, signJws: unsupported } });
  const parsed = client.parseOpenid4vpAuthorizationRequest({ authorizationRequest: requestUri });
  const { authorizationRequestPayload: request } =
    await client.resolveOpenid4vpAuthorizationRequest({
      authorizationRequestPayload: parsed.params,
      responseMode: { type: 'direct_post' },
    });

  const query = request.dcql_query as {
    credentials: { id: string; claims?: { path: string[] }[] }[];
  };
  const [credentialQuery] = query.credentials;
  // Top-level claims only, as in the cookbooks.
  const frame = Object.fromEntries(
    (credentialQuery.claims ?? []).map((claim) => [claim.path[0], true])
  );
  const sdjwt = new SdJwtVcInstance({
    hasher: sha256,
    kbSignAlg: 'ES256',
    kbSigner: async (data) =>
      Buffer.from(
        await crypto.subtle.sign(
          { name: 'ECDSA', hash: 'SHA-256' },
          holder.holderPrivateKey,
          new TextEncoder().encode(data)
        )
      ).toString('base64url'),
  });
  const presentation = await sdjwt.present(holder.credential, frame, {
    kb: {
      payload: {
        iat: Math.floor(Date.now() / 1000),
        aud: request.client_id as string,
        nonce: request.nonce,
      },
    },
  });

  // EUDIPLO answers QR requests by direct_post.jwt: the response is encrypted
  // to the verifier key in client_metadata.
  if (request.response_mode !== 'direct_post.jwt') {
    throw new Error(`Unsupported response_mode ${request.response_mode}`);
  }
  const metadata = request.client_metadata as {
    jwks: { keys: JWK[] };
    encrypted_response_enc_values_supported?: string[];
  };
  const verifierKey = metadata.jwks.keys[0];
  const response = await new EncryptJWT({
    vp_token: { [credentialQuery.id]: [presentation] },
    state: request.state,
  })
    .setProtectedHeader({
      alg: 'ECDH-ES',
      enc: metadata.encrypted_response_enc_values_supported?.[0] ?? 'A128GCM',
      ...(verifierKey.kid && { kid: verifierKey.kid }),
    })
    .encrypt(await importJWK(verifierKey, 'ECDH-ES'));

  return fetch(request.response_uri as string, {
    method: 'POST',
    body: new URLSearchParams({ response }),
  });
}

/**
 * Accepts an authorization code offer whose authorization server asks for a
 * presentation (type `oid4vp`), as a wallet would: a pushed authorization
 * request with PKCE and DPoP, the authorization page's "Open wallet" link
 * answered with `holder`'s credential, the redirect back with the code, then
 * the token and credential requests.
 */
export async function acceptPresentationAuthorizedOffer(
  offerUri: string,
  holder: HolderCredential
): Promise<HolderCredential> {
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
  const signer: JwsSignerJwk = {
    method: 'jwk',
    alg: 'ES256',
    publicJwk: (await exportJWK(publicKey)) as Jwk,
  };
  const walletCallbacks: CallbackContext = {
    ...callbacks,
    signJws: async (jwsSigner, { signingInputBytes }) => ({
      signature: Buffer.from(
        await crypto.subtle.sign(
          { name: 'ECDSA', hash: 'SHA-256' },
          privateKey,
          signingInputBytes as Uint8Array<ArrayBuffer>
        )
      ).toString('base64url'),
      signerJwk: (jwsSigner as JwsSignerJwk).publicJwk,
    }),
  };
  const client = new Openid4vciClient({ callbacks: walletCallbacks });
  const credentialOffer = await client.resolveCredentialOffer(offerUri);
  const issuerMetadata = await client.resolveIssuerMetadata(credentialOffer.credential_issuer);
  const credentialConfigurationId = credentialOffer.credential_configuration_ids[0];
  const redirectUri = 'https://wallet.example/callback';

  // Pushed authorization request with the offer's issuer_state. A scope
  // no configuration publishes is ignored, so the whole offer is granted.
  const authorization = await client.createAuthorizationRequestUrlFromOffer({
    credentialOffer,
    issuerMetadata,
    clientId: 'e2e-wallet',
    redirectUri,
    scope: credentialConfigurationId,
    dpop: { signer },
  });

  // The authorization page links to the presentation request.
  const page = await fetch(authorization.authorizationRequestUrl);
  const html = await page.text();
  const link = /<a href="([^"]+)">Open wallet<\/a>/.exec(html)?.[1];
  if (!page.ok || !link) throw new Error(`No wallet link on the authorization page: ${html}`);
  const presentation = await presentCredential(link.replaceAll('&amp;', '&'), holder);
  const { redirect_uri: callback } = (await presentation.json()) as { redirect_uri?: string };
  if (!callback) throw new Error('The presentation response has no redirect_uri');

  // The callback redirects to the wallet with the authorization code.
  const redirect = await fetch(callback, { redirect: 'manual' });
  const location = new URL(redirect.headers.get('location') ?? '', redirectUri);
  const code = location.searchParams.get('code');
  if (!code) throw new Error(`No authorization code in ${location.href}`);

  // Openid4vciClient.retrieveAuthorizationCodeAccessTokenFromOffer always sends
  // RFC 8707 `resource`, which the token endpoint of EUDIPLO's chained and
  // oid4vp authorization servers refuses as an unknown parameter. Request the
  // token through the OAuth client without it until the backend ignores it.
  const token = await new Oauth2Client({ callbacks: walletCallbacks })
    .retrieveAuthorizationCodeAccessToken({
      authorizationServerMetadata: getAuthorizationServerMetadataFromList(
        issuerMetadata.authorizationServers,
        authorization.authorizationServer
      ),
      authorizationCode: code,
      pkceCodeVerifier: authorization.pkce?.codeVerifier,
      redirectUri,
      dpop: authorization.dpop,
    })
    .catch((error) => {
      throw new Error(`Token request failed: ${error.textResponse ?? error}`, { cause: error });
    });
  const { c_nonce } = await client.requestNonce({ issuerMetadata });
  const { jwt } = await client.createCredentialRequestJwtProof({
    issuerMetadata,
    signer,
    issuedAt: new Date(),
    credentialConfigurationId,
    nonce: c_nonce,
  });
  const { credentialResponse } = await client.retrieveCredentials({
    issuerMetadata,
    accessToken: token.accessTokenResponse.access_token,
    credentialConfigurationId,
    proofs: { jwt: [jwt] },
    dpop: token.dpop,
  });
  const [entry] = credentialResponse.credentials ?? [];
  const credential = typeof entry === 'object' && 'credential' in entry ? entry.credential : entry;
  if (typeof credential !== 'string') {
    throw new Error(`Expected one SD-JWT VC, got ${JSON.stringify(credentialResponse)}`);
  }
  const claims = await new SdJwtVcInstance({ hasher: sha256 }).getClaims(credential);
  return { credential, claims, holderPrivateKey: privateKey };
}
