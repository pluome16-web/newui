import 'server-only';
import { DomainError } from './domainError';
import crypto from 'node:crypto';
import { ethers } from 'ethers';
import type { AddressFamily } from './networks';

// HD (BIP32/44) address derivation from a TENANT-provided xpub (public key only —
// no private key ever touches the platform, scheme T). The xpub is expected at the
// account level (EVM m/44'/60'/0', TRON m/44'/195'/0'); receiving address `index`
// is derived as the external-chain child /0/{index}.

export class XpubError extends DomainError {}

function accountNode(xpub: string): ethers.HDNodeWallet | ethers.HDNodeVoidWallet {
  try {
    return ethers.HDNodeWallet.fromExtendedKey(xpub);
  } catch {
    throw new XpubError('无效的 xpub(扩展公钥)');
  }
}

// account xpub → external-chain address node at /0/{index}
function childNode(xpub: string, index: number) {
  return accountNode(xpub).deriveChild(0).deriveChild(index);
}

// EVM address (Ethereum / Arbitrum / Arb Sepolia all share it) — checksummed 0x.
function deriveEvmAddress(xpub: string, index: number): string {
  return childNode(xpub, index).address;
}

// TRON address: keccak256(uncompressed pubkey[1:])[-20:] → 0x41 prefix → base58check.
function deriveTronAddress(xpub: string, index: number): string {
  const node = childNode(xpub, index);
  const uncompressed = ethers.SigningKey.computePublicKey(node.publicKey, false); // 0x04 + 64 bytes
  const pubBytes = ethers.getBytes(uncompressed).slice(1); // drop 0x04 prefix → 64 bytes
  const hash = ethers.getBytes(ethers.keccak256(pubBytes)); // 32 bytes
  const addr20 = hash.slice(-20);
  const payload = new Uint8Array(21);
  payload[0] = 0x41; // Tron mainnet address prefix
  payload.set(addr20, 1);
  const checksum = sha256(sha256(payload)).subarray(0, 4);
  const full = new Uint8Array(25);
  full.set(payload, 0);
  full.set(checksum, 21);
  return ethers.encodeBase58(full);
}

function sha256(data: Uint8Array): Buffer {
  return crypto.createHash('sha256').update(Buffer.from(data)).digest();
}

export function deriveAddress(family: AddressFamily, xpub: string, index: number): string {
  if (index < 0 || !Number.isInteger(index)) throw new XpubError('派生序号非法');
  return family === 'TRON' ? deriveTronAddress(xpub, index) : deriveEvmAddress(xpub, index);
}

// Validate an xpub is derivable for a family (used by the config handshake).
// Returns the index-0 address so the tenant can confirm ownership in their wallet.
export function validateXpub(family: AddressFamily, xpub: string): { ok: true; address0: string } {
  const address0 = deriveAddress(family, xpub, 0);
  return { ok: true, address0 };
}
