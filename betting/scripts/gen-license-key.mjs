// Generate the central license Ed25519 keypair (distributed self-host P3). Run ONCE
// on the platform side. Private key → CENTER's .env only; public key → every instance.
//
//   npm run gen:license-key
import crypto from 'node:crypto';

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const pub = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const priv = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

console.log('\n=== 中心 .env(私钥,签发用 —— 绝不外发/不下发实例)===');
console.log(`CENTRAL_LICENSE_PRIVATE_KEY=${Buffer.from(priv).toString('base64')}`);
console.log('\n=== 每个实例 .env(公钥,离线验签用)===');
console.log(`CENTRAL_LICENSE_PUBLIC_KEY=${Buffer.from(pub).toString('base64')}`);
console.log('');
