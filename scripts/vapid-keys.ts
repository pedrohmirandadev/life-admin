// Prints a new VAPID key pair (base64url) and the wrangler commands to store it.
//   node scripts/vapid-keys.ts
const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
const b64u = (b: Uint8Array): string => Buffer.from(b).toString('base64url');

console.log('Run these once (wrangler asks for the value; paste the line shown):\n');
console.log('wrangler secret put VAPID_PUBLIC_KEY');
console.log(`  ${b64u(pub)}`);
console.log('wrangler secret put VAPID_PRIVATE_KEY');
console.log(`  ${jwk.d}`);
console.log('wrangler secret put VAPID_SUBJECT');
console.log('  mailto:you@example.com');
console.log('\nKeep the private key secret. Changing the key later invalidates every registered device.');
export {};
