import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import { ethers } from 'ethers';
import { deriveAddress } from '../src/lib/hdWallet';

// 派生同源对拍(2026-09-03,随 Tron 归集实现装):**平台侧(xpub → hdWallet)与
// 签名器侧(种子私钥树)必须对每个序号算出同一个地址** —— 这是归集正确性的命门:
// 对不上时签名器会把手续费花出去、再发现签到了不相干的地址(EVM 侧用户真机撞过一次,
// 靠「回头核对」拦下;TRON 侧在真机之前只有这条对拍在验)。
//
// 签名器侧的派生逻辑是**复刻**(sweep-signer.mjs 顶层会 main(),不可 import)。
// ⚠️ **覆盖边界(装守卫时证伪出来的,别高估它)**:对拍两侧共用 ACCOUNT_PATH 常量,
// 所以**路径维度不在覆盖内**(改路径两侧同步变,恒绿 —— 纪律 ②ˣ 的同源抵消,当场撞到);
// 它真正钉的是 **neuter 一致性 + 地址编码**(把 0x41 改 0x42 会红,证伪过)。
// 路径错配的真实防线是运行时那两道:后台「派生地址校验(0 号)」+ 签名器「回头核对」;
// 静态面由下面第二条源码锚钉签名器原件的路径字面量。
// 助记词是 BIP39 标准测试词,零敏感。

const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ACCOUNT_PATH = { EVM: "m/44'/60'/0'", TRON: "m/44'/195'/0'" } as const;
const sha256 = (b: Uint8Array) => crypto.createHash('sha256').update(Buffer.from(b)).digest();
function signerTronAddressOf(node: ethers.HDNodeWallet | ethers.HDNodeVoidWallet): string {
  const uncompressed = ethers.SigningKey.computePublicKey(node.publicKey, false);
  const body = ethers.getBytes(ethers.keccak256(ethers.getBytes(uncompressed).slice(1))).slice(-20);
  const payload = new Uint8Array(21); payload[0] = 0x41; payload.set(body, 1);
  const full = new Uint8Array(25); full.set(payload, 0); full.set(sha256(sha256(payload)).subarray(0, 4), 21);
  return ethers.encodeBase58(full);
}

test('平台 xpub 派生 = 签名器种子派生,EVM 与 TRON 各对 5 个序号', () => {
  for (const family of ['EVM', 'TRON'] as const) {
    const acct = ethers.HDNodeWallet.fromPhrase(MNEMONIC, '', ACCOUNT_PATH[family]);
    const xpub = acct.neuter().extendedKey; // 租户在后台配的就是这个
    for (let i = 0; i < 5; i++) {
      const platform = deriveAddress(family, xpub, i);
      const node = acct.deriveChild(0).deriveChild(i);
      const signer = family === 'TRON' ? signerTronAddressOf(node) : node.address;
      assert.equal(platform, signer,
        `${family}/${i} 两侧派生对不上:平台 ${platform} vs 签名器 ${signer} —— 路径或编码有一侧改了`);
    }
  }
});

test('签名器原件的派生约定没被偷偷换(复刻对拍的配套锚)', () => {
  const signer = readFileSync('scripts/sweep-signer.mjs', 'utf8');
  assert.match(signer, /EVM: "m\/44'\/60'\/0'", TRON: "m\/44'\/195'\/0'"/, '签名器账户路径变了 —— 上面的对拍验的就不再是原件的约定');
  assert.match(signer, /accountNode\(family\)\.deriveChild\(0\)\.deriveChild\(index\)/, '签名器外部链派生 /0/{index} 变了');
});
