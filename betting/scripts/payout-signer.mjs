// M2 payout signer (reference). Runs on the TENANT's host, holds the treasury
// wallet private key, and pays out approved withdrawals on-chain. The platform
// never sees the key. Single instance per wallet (sequential = correct nonce).
//
//   npm run payout:signer
//
// Env (from .env or shell):
//   PAYOUT_BASE_URL   platform URL (default http://localhost:3000)
//   PAYOUT_TENANT     tenant slug
//   PAYOUT_SECRET     matches the tenant's「加密托管 · signer 密钥」
//   PAYOUT_PRIVATE_KEY  treasury EVM wallet private key (KEEP SECRET, off-platform)
//   RPC_URL_ETH / RPC_URL_ARB / RPC_URL_ARBSEPOLIA  per-network RPC to broadcast.
//     可省:平台会把租户后台「资金托管」配的该链 RPC 随待打款单下发,本机配置优先。
//   PAYOUT_INTERVAL_MS  poll interval (default 15000)
//  Tron (TRC20) — only if the tenant offers Tron payout:
//   PAYOUT_TRON_PRIVATE_KEY  treasury TRON wallet private key (64-hex, KEEP SECRET)
//   TRONGRID_URL_TRON / TRONGRID_URL_NILE  TronGrid base (default api./nile.trongrid.io)
//   TRONGRID_API_KEY  optional TronGrid pro key
//   PAYOUT_TRON_FEE_LIMIT_SUN  max TRX (sun) burned for energy per tx (default 100 TRX).
//     Energy 手段①: stake TRX on the treasury for Energy out-of-band → each tx consumes
//     staked energy first, burning ~0; fee_limit only caps the fallback burn. No per-tx code.

import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import { ethers } from 'ethers';

try {
  for (const line of readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env — rely on shell */ }

const BASE = process.env.PAYOUT_BASE_URL || 'http://localhost:3000';
const TENANT = process.env.PAYOUT_TENANT;
const SECRET = process.env.PAYOUT_SECRET;
const PK = process.env.PAYOUT_PRIVATE_KEY;
const INTERVAL = Number(process.env.PAYOUT_INTERVAL_MS || 15000);
const RPC = { ETHEREUM: process.env.RPC_URL_ETH, ARBITRUM: process.env.RPC_URL_ARB, ARBITRUM_SEPOLIA: process.env.RPC_URL_ARBSEPOLIA };
const ERC20 = ['function transfer(address to, uint256 amount) returns (bool)'];
const TRON_PK = process.env.PAYOUT_TRON_PRIVATE_KEY;
// TronGrid base:本机 env 优先 → 平台随单下发(p.rpcUrl)→ 公共默认。
const TRON_ENV = { TRON: process.env.TRONGRID_URL_TRON, NILE: process.env.TRONGRID_URL_NILE };
const TRON_DEFAULT = { TRON: 'https://api.trongrid.io', NILE: 'https://nile.trongrid.io' };
const tronBase = (p) => TRON_ENV[p.network] || p.rpcUrl || TRON_DEFAULT[p.network];
const TRON_FEE_LIMIT = Number(process.env.PAYOUT_TRON_FEE_LIMIT_SUN || 100_000_000); // 100 TRX
const isTron = (network) => network === 'TRON' || network === 'NILE';

if (!TENANT || !SECRET || !PK) {
  console.error('[signer] 需配置 PAYOUT_TENANT / PAYOUT_SECRET / PAYOUT_PRIVATE_KEY');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- Tron helpers (raw TronGrid + ethers signing; no tronweb dep) ---------------
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest(); }
// base58check Tron address → 21-byte payload (0x41 ‖ 20-byte body); throws if invalid.
function tronDecode(addr) {
  let bytes = ethers.getBytes('0x' + (() => { let h = ethers.decodeBase58(addr).toString(16); return h.length % 2 ? '0' + h : h; })());
  if (bytes.length < 25) { const p = new Uint8Array(25); p.set(bytes, 25 - bytes.length); bytes = p; }
  const payload = bytes.slice(0, 21);
  const good = sha256(Buffer.from(sha256(Buffer.from(payload)))).subarray(0, 4);
  for (let i = 0; i < 4; i++) if (bytes[21 + i] !== good[i]) throw new Error(`坏的 Tron 地址 ${addr}`);
  if (payload[0] !== 0x41) throw new Error(`非 Tron 地址 ${addr}`);
  return payload;
}
const tronHex41 = (addr) => Buffer.from(tronDecode(addr)).toString('hex'); // 41 + 20-byte body
const tronHex20 = (addr) => Buffer.from(tronDecode(addr).slice(1)).toString('hex'); // 20-byte body (ABI)
// treasury private key → owner address hex (41 ‖ keccak(pubkey)[-20:])
function tronOwnerHex(pk) {
  const pub = ethers.getBytes(ethers.SigningKey.computePublicKey('0x' + pk.replace(/^0x/, ''), false)).slice(1); // drop 0x04
  const body = ethers.getBytes(ethers.keccak256(pub)).slice(-20);
  return '41' + Buffer.from(body).toString('hex');
}
// base58check 编码(Tron 地址显示形态)。自报国库地址用 —— 私钥在本机,推导也在本机,
// 上报的只是地址(公开信息,链上本来就看得见)。
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58check(payloadHex) {
  const payload = Buffer.from(payloadHex, 'hex');
  const chk = sha256(Buffer.from(sha256(payload))).subarray(0, 4);
  let n = BigInt('0x' + Buffer.concat([payload, chk]).toString('hex'));
  let out = '';
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of payload) { if (b === 0) out = '1' + out; else break; }
  return out;
}
// 本签名器的国库地址(自报给平台,偿付能力核对的资产侧用;批五 2026-08-25)。
const SELF_EVM = PK ? new ethers.Wallet(PK).address : null;
const SELF_TRON = TRON_PK ? base58check(tronOwnerHex(TRON_PK)) : null;

async function tronPost(base, path, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (process.env.TRONGRID_API_KEY) headers['TRON-PRO-API-KEY'] = process.env.TRONGRID_API_KEY;
  const res = await fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${path} HTTP ${res.status}`);
  return res.json();
}
// Build TRC20 transfer(to,amount), sign the txID with secp256k1, broadcast. Returns txid.
async function sendTron(p) {
  const base = tronBase(p);
  if (!base || !TRON_PK) throw new Error('Tron 出款需配置 PAYOUT_TRON_PRIVATE_KEY / TronGrid base');
  const owner = tronOwnerHex(TRON_PK);
  const param = tronHex20(p.toAddress).padStart(64, '0') + BigInt(p.amountBaseUnits).toString(16).padStart(64, '0');
  const built = await tronPost(base, '/wallet/triggersmartcontract', {
    owner_address: owner, contract_address: tronHex41(p.tokenContract),
    function_selector: 'transfer(address,uint256)', parameter: param,
    fee_limit: TRON_FEE_LIMIT, call_value: 0, visible: false,
  });
  const tx = built.transaction;
  if (!tx || !tx.txID) throw new Error(`triggersmartcontract 失败: ${JSON.stringify(built.result || built).slice(0, 200)}`);
  const sig = new ethers.SigningKey('0x' + TRON_PK.replace(/^0x/, '')).sign('0x' + tx.txID);
  tx.signature = [sig.r.slice(2) + sig.s.slice(2) + (sig.yParity ? '01' : '00')];
  const res = await tronPost(base, '/wallet/broadcasttransaction', tx);
  if (!res.result) throw new Error(`广播被拒: ${res.code || ''} ${res.message ? Buffer.from(res.message, 'hex').toString() : JSON.stringify(res).slice(0, 200)}`);
  return tx.txID;
}

async function pull() {
  const res = await fetch(`${BASE}/api/internal/payouts?tenant=${encodeURIComponent(TENANT)}`, { headers: { 'x-payout-secret': SECRET, 'x-supervisor': process.env.SUPERVISOR || 'unmanaged',
        // 自报国库地址(值恒定,平台侧只在变化时写库)
        ...(SELF_EVM ? { 'x-signer-addr-evm': SELF_EVM } : {}),
        ...(SELF_TRON ? { 'x-signer-addr-tron': SELF_TRON } : {}),
      } });
  if (!res.ok) throw new Error(`pull HTTP ${res.status}`);
  return (await res.json()).data?.payouts ?? [];
}
async function report(id, body) {
  const res = await fetch(`${BASE}/api/internal/payouts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-payout-secret': SECRET },
    body: JSON.stringify({ tenant: TENANT, id, ...body }),
  });
  if (!res.ok) throw new Error(`report HTTP ${res.status}`); // must throw so the caller can retry (never re-broadcast)
}

// ---- Phase 0 广播前预检(§3.3)。返回 null = 够;返回字符串 = 差额说明(release 原因)。
const ERC20_READ = ['function balanceOf(address) view returns (uint256)'];
async function precheckEvm(p, rpcUrl) {
  // 只读预检:不建签名钱包(金库地址就是 SELF_EVM),用 provider 直连查两种余额。
  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const token = new ethers.Contract(p.tokenContract, ERC20_READ, provider);
  const need = BigInt(p.amountBaseUnits);
  const bal = await token.balanceOf(SELF_EVM);
  if (bal < need) return `金库出款币不足:有 ${bal},本单需 ${need}(token 最小单位)—— 请向金库 ${SELF_EVM} 补币`;
  // 手续费:estimateGas 失败退化 120k 保守值(与归集同口径),×1.2 余量。
  let gas = 120000n;
  try { gas = await token.transfer.estimateGas(p.toAddress, need, { from: SELF_EVM }); } catch { /* 用保守值 */ }
  const fee = await provider.getFeeData();
  const price = fee.maxFeePerGas ?? fee.gasPrice ?? 0n;
  const needNative = gas * price * 12n / 10n;
  const native = await provider.getBalance(SELF_EVM);
  if (price > 0n && native < needNative) return `金库原生币不足(付不起手续费):有 ${native},本单预计需约 ${needNative}(wei)—— 请向金库 ${SELF_EVM} 补原生币`;
  return null;
}
async function precheckTron(p) {
  const base = tronBase(p);
  if (!base || !TRON_PK) return null; // 缺配置在上面那两道已拦
  const ownerHex = tronOwnerHex(TRON_PK);
  const need = BigInt(p.amountBaseUnits);
  // 出款币:triggerconstantcontract 的 balanceOf(不签名、不耗资源)
  const j = await tronPost(base, '/wallet/triggerconstantcontract', {
    owner_address: ownerHex, contract_address: tronHex41(p.tokenContract),
    function_selector: 'balanceOf(address)', parameter: ownerHex.slice(2).padStart(64, '0'), visible: false,
  });
  const hex = j.constant_result && j.constant_result[0];
  if (typeof hex === 'string') {
    const bal = BigInt('0x' + (hex || '0'));
    if (bal < need) return `金库出款币不足:有 ${bal},本单需 ${need}(token 最小单位)—— 请向金库 ${base58check(ownerHex)} 补币`;
  }
  // 原生币:getaccount 的 balance(sun)≥ fee_limit(兜底燃烧上限;质押了 Energy 时实际消耗接近 0,
  // 但 fee_limit 是链上真正的扣费上限,余额低于它的形态正是这次 Nile 实撞的无限循环)
  const acct = await tronPost(base, '/wallet/getaccount', { address: ownerHex, visible: false });
  const trx = BigInt(acct.balance ?? 0);
  if (trx < BigInt(TRON_FEE_LIMIT)) return `金库 TRX 不足(付不起手续费):有 ${trx} sun,需 ≥ fee_limit ${TRON_FEE_LIMIT} sun —— 请向金库 ${base58check(ownerHex)} 补 TRX(或质押获取 Energy)`;
  return null;
}

async function processOne(p) {
  const tron = isTron(p.network);
  // 本机 RPC_URL_* 优先,没配则用平台随单下发的(租户后台「资金托管」里配的那份)。
  const evmRpc = RPC[p.network] || p.rpcUrl;
  if (!tron && !evmRpc) { const reason = `${p.network} 无 RPC(本机 RPC_URL_* 未配,平台也没下发 —— 在租户后台「资金托管」给该链配 RPC,或在签名器 .env 配)`; console.error(`[signer] ${reason},释放`); await report(p.id, { release: true, reason }); return; }
  if (tron && !TRON_PK) { const reason = `${p.network} 无 Tron 配置(签名器缺 PAYOUT_TRON_PRIVATE_KEY)`; console.error(`[signer] ${reason},释放`); await report(p.id, { release: true, reason }); return; }

  // Phase 0 — 广播前预检(PRD payout-reliability §3.3,全部安全失败):金库的
  // **原生币(手续费)与出款币**都够才广播;不够就 release + 具体差额 —— 差额是
  // 运营的下手线索(「缺哪种、差多少」),而此前的形态是无限静默循环。
  try {
    const lack = tron ? await precheckTron(p) : await precheckEvm(p, evmRpc);
    if (lack) { console.error(`[signer] ${p.id} 预检不过,释放: ${lack}`); await report(p.id, { release: true, reason: lack }); return; }
  } catch (e) {
    // 预检自身失败(RPC 抖动)不拦广播:预检是提前叫的优化,不是第二道闸 ——
    // 拦了的话 RPC 抖一下所有单都会白白计次。
    console.error(`[signer] ${p.id} 预检异常(不拦广播): ${e.message}`);
  }

  // Phase 1 — broadcast. Only a failure HERE (before the tx enters the mempool) is a
  // safe transient to release+retry. Once it resolves the funds are irreversibly sent.
  // Same invariant for both families.
  let txHash;
  try {
    if (tron) {
      txHash = await sendTron(p); // builds + signs + broadcasts TRC20
    } else {
      const wallet = new ethers.Wallet(PK, new ethers.JsonRpcProvider(evmRpc));
      const token = new ethers.Contract(p.tokenContract, ERC20, wallet);
      const tx = await token.transfer(p.toAddress, BigInt(p.amountBaseUnits)); // signs + broadcasts (sequential = nonce order)
      txHash = tx.hash;
    }
    console.log(`[signer] ${p.id} → ${p.toAddress} $${p.netUsdDisplayOnly} (${p.network}) 已广播 ${txHash}`);
  } catch (e) {
    console.error(`[signer] ${p.id} 广播失败,释放重试: ${e.message}`);
    await report(p.id, { release: true, reason: `广播失败: ${String(e.message).slice(0, 200)}` }); // never broadcast → safe to release (no refund)
    return;
  }

  // Phase 2 — report the txHash. The broadcast already happened, so we must NEVER
  // release here (releasing would let the payout be re-claimed and DOUBLE-BROADCAST).
  // Retry the report; if it keeps failing, leave the row claimed — the platform's
  // stale-reclaim on-chain probe will recover this txHash instead of paying again.
  for (let attempt = 1; ; attempt++) {
    try {
      await report(p.id, { txHash });
      return;
    } catch (e) {
      if (attempt >= 5) {
        console.error(`[signer] ${p.id} 已广播 ${txHash} 但上报失败 ${attempt} 次,放弃上报(不释放,平台链上探针将恢复): ${e.message}`);
        return;
      }
      console.error(`[signer] ${p.id} 上报失败第 ${attempt} 次,${attempt}s 后重试(不释放): ${e.message}`);
      await sleep(attempt * 1000);
    }
  }
}

// 停机:收到信号后不再领新单,**本轮已领到的整批**做完再退。领到的单子挂着排他锁,
// 只做完手上那笔就退 = 同批其余的锁满 10 分钟才重派;逐笔 release 又会给每笔记一次
// 失败(攒满转「打款失败·待处理」)。整批做完两头都不碰。宿主给的宽限不够时被强杀,
// 由平台「超时回收前先查链」兜底,不会重复打款。
let stopping = false;
let wake = null;
const nap = (ms) => new Promise((r) => { const t = setTimeout(r, ms); wake = () => { clearTimeout(t); r(); }; });
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    console.log(`[signer] 收到 ${sig},不再领新单,已领到的做完后退出`);
    wake?.();
  });
}

console.log(`[signer] 启动,租户 ${TENANT},目标 ${BASE},间隔 ${INTERVAL}ms`);
while (!stopping) {
  try {
    const payouts = await pull();
    if (payouts.length) console.log(`[signer] 领取 ${payouts.length} 笔待打款`);
    for (const p of payouts) await processOne(p); // sequential → single-wallet nonce ordering
  } catch (e) {
    console.error(`[signer] 轮询失败: ${e.message}`);
  }
  if (!stopping) await nap(INTERVAL);
}
console.log('[signer] 已退出');
process.exit(0);
