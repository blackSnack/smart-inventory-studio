import {createUpstreamClient} from './upstream-client.mjs';

const AUTH={inventree:connection=>'Token '+connection.token,ai:connection=>'Bearer '+connection.apiKey};

/**
 * Builds the policy-enforcing client for a stored upstream. Provider adapters (#166/#167)
 * must obtain upstream access only through this function; they never receive raw URLs or secrets.
 * Returns null when the upstream is not configured.
 */
export function upstreamClientFor(store,provider,options={}) {
  if(!Object.hasOwn(AUTH,provider))throw Error('invalid provider');
  const connection=store.connection(provider);
  if(!connection)return null;
  return createUpstreamClient({
    ...options,
    baseUrl:connection.baseUrl,
    allowInsecureHttpOnPrivateNetwork:connection.allowInsecureHttpOnPrivateNetwork,
    authorization:AUTH[provider](connection)
  });
}
