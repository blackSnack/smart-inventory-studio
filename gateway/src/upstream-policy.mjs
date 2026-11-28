import {isIP} from 'node:net';
import {isPrivateOrLoopbackAddress} from './network-address.mjs';

export const TRANSPORT_HTTPS='https';
export const TRANSPORT_PRIVATE_HTTP='http-private-lan';
export const POLICY_ERROR='upstream must use HTTPS, or HTTP to a private or loopback destination with explicit per-upstream opt-in';

const literal=hostname=>hostname.startsWith('[')&&hostname.endsWith(']')?hostname.slice(1,-1):hostname;

/** Literal IP of a URL hostname, or '' when the hostname is a DNS name. */
export function hostnameAddress(hostname) {
  const value=literal(hostname);
  return isIP(value)?value:'';
}

/**
 * Validates and normalizes an operator-configured upstream base URL.
 * HTTPS is always permitted (certificate validation is never disabled).
 * HTTP requires an explicit opt-in and an IP literal that is private/loopback,
 * or a DNS name whose every answer is validated again at request time.
 */
export function normalizeUpstreamBase(value,{allowInsecureHttpOnPrivateNetwork=false}={}) {
  if(typeof value!=='string'||!value.trim()||value.length>2048)throw Error('invalid upstream URL');
  if(typeof allowInsecureHttpOnPrivateNetwork!=='boolean')throw Error('invalid upstream configuration');
  let url;
  try {url=new URL(value)} catch {throw Error('invalid upstream URL')}
  if(url.username||url.password||url.search||url.hash||!url.hostname)throw Error(POLICY_ERROR);
  if(url.protocol==='http:') {
    if(!allowInsecureHttpOnPrivateNetwork)throw Error(POLICY_ERROR);
    const address=hostnameAddress(url.hostname);
    if(address&&!isPrivateOrLoopbackAddress(address))throw Error(POLICY_ERROR);
  } else if(url.protocol!=='https:') throw Error(POLICY_ERROR);
  url.pathname=url.pathname.replace(/\/+$/,'')+'/';
  return {
    baseUrl:url.href,
    transport:url.protocol==='https:'?TRANSPORT_HTTPS:TRANSPORT_PRIVATE_HTTP,
    allowInsecureHttpOnPrivateNetwork:url.protocol==='http:'
  };
}

/** Every DNS answer must be private/loopback; one bad answer rejects the whole set. */
export function validateResolvedAddresses(answers) {
  if(!Array.isArray(answers)||answers.length===0)return false;
  return answers.every(answer=>answer&&typeof answer.address==='string'&&
    (answer.family===4||answer.family===6)&&isIP(answer.address)===answer.family&&
    isPrivateOrLoopbackAddress(answer.address));
}
