// Generate account-level xpubs (read-only public keys) for the deposit custody
// config. Run OFFLINE. The mnemonic/private keys stay with the tenant — only the
// printed xpubs go to the platform. Matches the platform's derivation:
//   EVM  account = m/44'/60'/0'  → receiving address i = /0/{i}
//   TRON account = m/44'/195'/0' → receiving address i = /0/{i}
//
//   node scripts/gen-xpub.mjs                 # generate a brand-new wallet
//   node scripts/gen-xpub.mjs "word1 ... word12"   # from your existing mnemonic
import { ethers } from 'ethers';
import crypto from 'node:crypto';

const arg = process.argv.slice(2).join(' ').trim();
const mnemonic = arg.split(/\s+/).length >= 12 ? arg : ethers.Mnemonic.fromEntropy(ethers.randomBytes(16)).phrase;

const evm = ethers.HDNodeWallet.fromPhrase(mnemonic, undefined, "m/44'/60'/0'");
const tron = ethers.HDNodeWallet.fromPhrase(mnemonic, undefined, "m/44'/195'/0'");

function tronAddr(node) {
  const u = ethers.SigningKey.computePublicKey(node.publicKey, false);
  const pub = ethers.getBytes(u).slice(1);
  const a = ethers.getBytes(ethers.keccak256(pub)).slice(-20);
  const p = new Uint8Array(21); p[0] = 0x41; p.set(a, 1);
  const sha = (d) => crypto.createHash('sha256').update(Buffer.from(d)).digest();
  const cs = sha(sha(p)).subarray(0, 4);
  const full = new Uint8Array(25); full.set(p, 0); full.set(cs, 21);
  return ethers.encodeBase58(full);
}

console.log('\n=== 助记词(离线冷保管,切勿交给平台/任何人)===');
console.log(mnemonic);
console.log('\n=== 交给平台的 xpub(只读公钥,不能花钱)===');
console.log('EVM  xpub:', evm.neuter().extendedKey);
console.log('TRON xpub:', tron.neuter().extendedKey);
console.log('\n=== 0 号地址(用于平台「派生地址校验握手」核对)===');
console.log('EVM  #0:', evm.deriveChild(0).deriveChild(0).address);
console.log('TRON #0:', tronAddr(tron.deriveChild(0).deriveChild(0)));
console.log('');
