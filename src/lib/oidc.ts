import * as oidc from 'openid-client';
import { env } from './env';
import type { SessionUser } from './models';

const { issuer, clientId, clientSecret, scopes, redirectPath } = env.auth;
const callback = env.siteUrl + redirectPath;
let cached: oidc.Configuration | undefined;
let expires = 0;

async function provider() {
  if (cached && Date.now() < expires) return cached;
  const config = await oidc.discovery(new URL(issuer), clientId,
    { id_token_signed_response_alg: 'RS256' }, oidc.ClientSecretBasic(clientSecret),
    { execute: [oidc.enableNonRepudiationChecks], timeout: 10 });
  if (config.serverMetadata().issuer !== issuer) throw new Error('Emisor incorrecto');
  cached = config;
  expires = Date.now() + 600_000;
  return config;
}

export function newFlow(next: string) {
  return {
    state: oidc.randomState(), nonce: oidc.randomNonce(),
    verifier: oidc.randomPKCECodeVerifier(),
    next: /^\/(?:mis-subidas|codigo|d\/[\w-]+)?$/.test(next) ? next : '/',
  };
}

export type Flow = ReturnType<typeof newFlow>;

export async function authorizeUrl(flow: Flow) {
  return oidc.buildAuthorizationUrl(await provider(), {
    redirect_uri: callback, scope: scopes, state: flow.state, nonce: flow.nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(flow.verifier),
    code_challenge_method: 'S256',
  }).href;
}

export async function resolveUser(url: URL, flow: Flow): Promise<SessionUser> {
  const target = new URL(callback);
  if (url.pathname !== target.pathname) throw new Error('Retorno incorrecto');
  target.search = url.search;
  const tokens = await oidc.authorizationCodeGrant(await provider(), target, {
    pkceCodeVerifier: flow.verifier, expectedState: flow.state,
    expectedNonce: flow.nonce, idTokenExpected: true,
  });
  const claims = tokens.claims();
  if (!claims?.sub) throw new Error('Falta el identificador de usuario');
  const picture = claims.picture;
  return {
    sub: claims.sub,
    name: String(claims.preferred_username || claims.name || 'Mi cuenta').slice(0, 100),
    picture: typeof picture === 'string' && picture.startsWith(issuer + '/') ? picture : undefined,
  };
}
