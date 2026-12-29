import { URL } from 'node:url';
import { retryRead, HttpError } from './github-api.mjs';

// Discard both credentials after proving that the repository/workflow maps
// to this package. Never print a response body from a token endpoint.
export async function verifyIdentity(name, env = process.env, request = fetch) {
  const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  url.searchParams.set('audience', 'npm:registry.npmjs.org');
  const token = async (method, path, bearer, key) => {
    const response = await request(path, {
      method,
      redirect: 'error',
      headers: { authorization: `Bearer ${bearer}` },
      signal: globalThis.AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      throw new HttpError(response.status, response.statusText);
    }
    const secret = (await response.json())[key];
    if (typeof secret !== 'string' || !secret.trim()) {
      throw new Error('Invalid credential response');
    }
    return secret;
  };
  await retryRead(async () => {
    const jwt = await token(
      'GET',
      url,
      env.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
      'value'
    );
    await token(
      'POST',
      `https://registry.npmjs.org/-/npm/v1/oidc/token/exchange/package/${encodeURIComponent(
        name
      )}`,
      jwt,
      'token'
    );
  });
}
