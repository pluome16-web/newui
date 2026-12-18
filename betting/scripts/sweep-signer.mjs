// 归集签名器(参考实现)。跑在**租户自己**的机器上,持有种子(助记词 / xprv),
// 把玩家充值地址上的钱收进国库。**平台永远看不到种子,也不签任何东西。**
//
//   npm run sweep:signer            # 只看不动(默认)
//   npm run sweep:signer -- --apply # 真的广播
//
// ── 为什么它比出款签名器更敏感 ──────────────────────────────────────────────
// 出款是从**国库一个地址**往外发,一把私钥就够(`payout-signer.mjs`)。
// 归集要从**每个玩家充值地址**往回收 —— 每个地址的私钥都由种子按派生序号算出来,
// 所以这台机器持有的是**整棵钱包树的根**。它只能跑在租户自己手里。
//
// ── 派生路径必须与平台算地址时一模一样 ────────────────────────────────────
// 平台用账户级 xpub(EVM `m/44'/60'/0'`,TRON `m/44'/195'/0'`)+ 外部链 `/0/{index}`
// (见 `src/lib/hdWallet.ts`)。这里从种子出发要走**完整路径**,
// 算完**必须回头核对地址与平台给的一致** —— 路径差一位就会签到一个不存在的地址上,
// 而那笔 gas 是真花出去的。
//
// Env(从 .env 或 shell):
//   SWEEP_BASE_URL      平台地址(默认 http://localhost:3000)
//   SWEEP_TENANT        租户 slug
//   SWEEP_SECRET        与租户「加密托管 · signer 密钥」一致(复用出款那把)
//   SWEEP_MNEMONIC      助记词(**极敏感**),或
//   SWEEP_XPRV          账户级 xprv(与 xpub 同一层)
//   SWEEP_MIN_USD       低于这个金额不归集(默认 20)—— gas 比钱多就是白烧
//   SWEEP_GAS_PK        EVM:给充值地址垫 gas 的钱包私钥(通常就是国库那把)
//   SWEEP_GAS_PK_TRON   TRON:给充值地址垫 TRX 的钱包私钥(2026-09-03 Tron 归集实现)
//   SWEEP_TRON_FEE_LIMIT_SUN  单笔 TRC20 转账最多烧多少 sun 换能量(默认 100 TRX,
//     与出款签名器 PAYOUT_TRON_FEE_LIMIT_SUN 同口径)。给派生地址质押委托了能量的话
//     几乎不烧,可调小;能量策略与出款一致 —— 链下手动质押,产品内零代码,fee_limit 只兜底
//   RPC_URL_ETH / RPC_URL_ARB / RPC_URL_ARBSEPOLIA
//     可省:平台会把租户后台「资金托管」配的该链 RPC 随归集清单下发,本机配置优先。
//   TRONGRID_URL_TRON / TRONGRID_URL_NILE / TRONGRID_API_KEY
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import { ethers } from 'ethers';

try {
  for (const line of readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* 没有 .env —— 全靠 shell */ }

const APPLY = process.argv.includes('--apply');
// 归集批次号(2026-09-03):每次启动一个,随每笔回报上传 —— 后台按它把同一趟归集
// 汇总成一条批次记录。**真批次不是猜测**:两趟隔得再近也分得开。
const RUN_ID = `run_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
const BASE = process.env.SWEEP_BASE_URL || 'http://localhost:3000';
const TENANT = process.env.SWEEP_TENANT;
const SECRET = process.env.SWEEP_SECRET;
const MNEMONIC = process.env.SWEEP_MNEMONIC;
const XPRV = process.env.SWEEP_XPRV;
const MIN_USD = Number(process.env.SWEEP_MIN_USD || 20);
const GAS_PK = process.env.SWEEP_GAS_PK;
const GAS_PK_TRON = process.env.SWEEP_GAS_PK_TRON;
// 单笔 TRC20 最多烧多少 sun 换能量(1 TRX = 1e6 sun)。与出款签名器同口径的兜底上限。
const TRON_FEE_LIMIT = Number(process.env.SWEEP_TRON_FEE_LIMIT_SUN || 100_000_000);
const RPC = {
  ETHEREUM: process.env.RPC_URL_ETH,
  ARBITRUM: process.env.RPC_URL_ARB,
  ARBITRUM_SEPOLIA: process.env.RPC_URL_ARBSEPOLIA,
};
const TRON_BASE = {
  TRON: process.env.TRONGRID_URL_TRON,
  NILE: process.env.TRONGRID_URL_NILE,
};
const ERC20 = [
  'function transfer(address to, uint256 amount) returns (bool)',
  'function balanceOf(address owner) view returns (uint256)',
];
const ACCOUNT_PATH = { EVM: "m/44'/60'/0'", TRON: "m/44'/195'/0'" };

if (!TENANT || !SECRET || (!MNEMONIC && !XPRV)) {
  console.error('[sweep] 需配置 SWEEP_TENANT / SWEEP_SECRET / SWEEP_MNEMONIC(或 SWEEP_XPRV)');
  process.exit(1);
}

/**
 * 账户级节点。助记词走完整路径到账户层,xprv 本身就在账户层。
 * 两条路都必须落在**与平台 xpub 同一层**,否则下面的 `/0/{index}` 算出来的地址对不上。
 */
function accountNode(family) {
  if (XPRV) return ethers.HDNodeWallet.fromExtendedKey(XPRV);
  return ethers.HDNodeWallet.fromPhrase(MNEMONIC, '', ACCOUNT_PATH[family]);
}
function childWallet(family, index) {
  return accountNode(family).deriveChild(0).deriveChild(index);
}

// ── TRON 工具(与 payout-signer / hdWallet 同一套算法,零 tronweb 依赖)──────
const sha256 = (b) => crypto.createHash('sha256').update(Buffer.from(b)).digest();
function tronAddressOf(node) {
  const uncompressed = ethers.SigningKey.computePublicKey(node.publicKey, false);
  const body = ethers.getBytes(ethers.keccak256(ethers.getBytes(uncompressed).slice(1))).slice(-20);
  const payload = new Uint8Array(21); payload[0] = 0x41; payload.set(body, 1);
  const full = new Uint8Array(25); full.set(payload, 0); full.set(sha256(sha256(payload)).subarray(0, 4), 21);
  return ethers.encodeBase58(full);
}
// base58check → 21 字节(41 ‖ 20 字节体);校验和不对直接抛(照 payout-signer)。
function tronDecode(addr) {
  let bytes = ethers.getBytes('0x' + (() => { let h = ethers.decodeBase58(addr).toString(16); return h.length % 2 ? '0' + h : h; })());
  if (bytes.length < 25) { const p = new Uint8Array(25); p.set(bytes, 25 - bytes.length); bytes = p; }
  const payload = bytes.slice(0, 21);
  const good = sha256(sha256(payload)).subarray(0, 4);
  for (let i = 0; i < 4; i++) if (bytes[21 + i] !== good[i]) throw new Error(`坏的 Tron 地址 ${addr}`);
  if (payload[0] !== 0x41) throw new Error(`非 Tron 地址 ${addr}`);
  return payload;
}
const tronHex41 = (addr) => Buffer.from(tronDecode(addr)).toString('hex');
const tronHex20 = (addr) => Buffer.from(tronDecode(addr).slice(1)).toString('hex');
function tronOwnerHexOfPk(pk) {
  const pub = ethers.getBytes(ethers.SigningKey.computePublicKey('0x' + pk.replace(/^0x/, ''), false)).slice(1);
  return '41' + Buffer.from(ethers.getBytes(ethers.keccak256(pub)).slice(-20)).toString('hex');
}
async function tronPost(base, path, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (process.env.TRONGRID_API_KEY) headers['TRON-PRO-API-KEY'] = process.env.TRONGRID_API_KEY;
  const res = await fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${path} HTTP ${res.status}`);
  return res.json();
}
// 签名 + 广播(txID 是待签摘要;secp256k1,与 payout-signer 逐字节同一口径)。
async function tronSignAndBroadcast(base, tx, pkHex) {
  const sig = new ethers.SigningKey('0x' + pkHex.replace(/^0x/, '')).sign('0x' + tx.txID);
  tx.signature = [sig.r.slice(2) + sig.s.slice(2) + (sig.yParity ? '01' : '00')];
  const res = await tronPost(base, '/wallet/broadcasttransaction', tx);
  if (!res.result) throw new Error(`广播被拒: ${res.code || ''} ${res.message ? Buffer.from(res.message, 'hex').toString() : JSON.stringify(res).slice(0, 200)}`);
  return tx.txID;
}
async function trc20BalanceOf(base, tokenContract, address) {
  const j = await tronPost(base, '/wallet/triggerconstantcontract', {
    owner_address: tronHex41(address), contract_address: tronHex41(tokenContract),
    function_selector: 'balanceOf(address)', parameter: tronHex20(address).padStart(64, '0'),
  });
  const hex = j.constant_result?.[0];
  if (typeof hex !== 'string') throw new Error('TronGrid 查余额无返回(constant_result 缺失)');
  return BigInt('0x' + (hex || '0'));
}

/**
 * 归一条 TRON 目标(2026-09-03 实现;此前显式打「尚未实现」)。
 * 与 EVM 同构:派生 → **回头核对地址** → 查余额 → 垫手续费 → TRC20 全额转国库。
 * 差异只在手续费模型:TRC20 转账消耗能量/带宽,没质押能量就按 fee_limit 烧 TRX ——
 * 所以垫的是 TRX(SWEEP_GAS_PK_TRON),垫到 fee_limit 够烧为止;
 * 给派生地址委托了能量的运营商可把 SWEEP_TRON_FEE_LIMIT_SUN 调小,几乎零烧。
 */
async function sweepTron(t) {
  const base = TRON_BASE[t.network] || t.rpcUrl;
  if (!base) return { skipped: 'no_rpc' };
  const node = childWallet('TRON', t.derivationIndex);
  const addr = tronAddressOf(node);
  // **回头核对地址** —— 与 EVM 同一条铁律:派生差一位就把手续费花在一个不相干的地址上。
  if (addr !== t.address) {
    throw new Error(`派生对不上:算出 ${addr},平台给的是 ${t.address} —— 种子或路径不对,停手`);
  }
  const bal = await trc20BalanceOf(base, t.tokenContract, t.address);
  const cents = usdCents(bal, t.tokenDecimals);
  if (cents < BigInt(Math.round(MIN_USD * 100))) return { skipped: 'below_min', cents };

  // 充值地址上通常没有 TRX 付手续费 —— 先从垫资钱包补足到 fee_limit。
  const acct = await tronPost(base, '/wallet/getaccount', { address: tronHex41(t.address), visible: false });
  const have = BigInt(acct.balance ?? 0);
  const need = BigInt(TRON_FEE_LIMIT);
  if (have < need) {
    if (!GAS_PK_TRON) throw new Error('充值地址没有 TRX 付手续费,且未配置 SWEEP_GAS_PK_TRON 垫资钱包');
    if (!APPLY) return { wouldFundGas: (need - have).toString() + ' sun', cents };
    const funder = tronOwnerHexOfPk(GAS_PK_TRON);
    const built = await tronPost(base, '/wallet/createtransaction', {
      owner_address: funder, to_address: tronHex41(t.address), amount: Number(need - have), visible: false,
    });
    if (!built.txID) throw new Error(`垫 TRX 建交易失败: ${JSON.stringify(built).slice(0, 200)}`);
    await tronSignAndBroadcast(base, built, GAS_PK_TRON);
    // TRX 到账要等一个块(约 3 秒)—— 不等的话下面的转账会因付不起手续费被拒。
    await new Promise((r) => setTimeout(r, 4500));
  }
  if (!APPLY) return { wouldSweep: bal.toString(), cents };
  const param = tronHex20(t.toAddress).padStart(64, '0') + bal.toString(16).padStart(64, '0');
  const built = await tronPost(base, '/wallet/triggersmartcontract', {
    owner_address: tronHex41(addr), contract_address: tronHex41(t.tokenContract),
    function_selector: 'transfer(address,uint256)', parameter: param,
    fee_limit: TRON_FEE_LIMIT, call_value: 0, visible: false,
  });
  const tx = built.transaction;
  if (!tx || !tx.txID) throw new Error(`triggersmartcontract 失败: ${JSON.stringify(built.result || built).slice(0, 200)}`);
  const txHash = await tronSignAndBroadcast(base, tx, node.privateKey);
  return { txHash, baseUnits: bal.toString(), cents };
}

async function pull() {
  const res = await fetch(`${BASE}/api/internal/sweep?tenant=${encodeURIComponent(TENANT)}`,
    { headers: { 'x-payout-secret': SECRET } });
  if (!res.ok) throw new Error(`pull HTTP ${res.status}`);
  const j = await res.json();
  if (!j.ok) throw new Error(`pull: ${j.error}`);
  return j.data;
}
async function report(body) {
  const res = await fetch(`${BASE}/api/internal/sweep`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-payout-secret': SECRET },
    body: JSON.stringify({ tenant: TENANT, ...body }),
  });
  // **必须抛**:回报失败要让调用方知道 —— 钱已经在链上动了,这一行不能悄悄丢。
  if (!res.ok) throw new Error(`report HTTP ${res.status}`);
}

/** 最小单位 → USD 分(稳定币 1:1,ADR-29)。**不走浮点**。 */
function usdCents(baseUnits, decimals) {
  const d = BigInt(decimals);
  if (d >= 2n) return baseUnits / (10n ** (d - 2n));
  return baseUnits * (10n ** (2n - d));
}

async function sweepEvm(t) {
  // 本机 RPC_URL_* 优先,没配则用平台随清单下发的(租户后台「资金托管」里配的那份)。
  const provider = new ethers.JsonRpcProvider(RPC[t.network] || t.rpcUrl);
  const wallet = childWallet('EVM', t.derivationIndex).connect(provider);
  // **回头核对地址** —— 派生路径差一位就会签到别的地址上,而 gas 是真花出去的。
  if (wallet.address.toLowerCase() !== t.address.toLowerCase()) {
    throw new Error(`派生对不上:算出 ${wallet.address},平台给的是 ${t.address} —— 种子或路径不对,停手`);
  }
  const token = new ethers.Contract(t.tokenContract, ERC20, wallet);
  const bal = await token.balanceOf(wallet.address);
  const cents = usdCents(bal, t.tokenDecimals);
  if (cents < BigInt(Math.round(MIN_USD * 100))) return { skipped: 'below_min', cents };

  // 充值地址上没有原生币付 gas —— 先从垫资钱包打一点过去,再归集。
  // 这一步是归集绕不开的:ERC20 转账的 gas 由**持币地址**付。
  const fee = await provider.getFeeData();
  const gasPrice = fee.maxFeePerGas ?? fee.gasPrice ?? 0n;
  const need = gasPrice * 120_000n * 12n / 10n; // 估算 + 20% 余量
  const have = await provider.getBalance(wallet.address);
  if (have < need) {
    if (!GAS_PK) throw new Error('充值地址没有 gas,且未配置 SWEEP_GAS_PK 垫资钱包');
    if (!APPLY) return { wouldFundGas: (need - have).toString(), cents };
    const funder = new ethers.Wallet(GAS_PK, provider);
    const tx = await funder.sendTransaction({ to: wallet.address, value: need - have });
    await tx.wait();
  }
  if (!APPLY) return { wouldSweep: bal.toString(), cents };
  const tx = await token.transfer(t.toAddress, bal);
  await tx.wait();
  return { txHash: tx.hash, baseUnits: bal.toString(), cents };
}

async function main() {
  const { targets, treasuryConfigured, skippedNoTreasury } = await pull();
  // 清单是按 (地址 × 代币) 展开的 —— 同一个地址会出现多次,说「地址 N 个」会少报。
  console.log(`[sweep] ${APPLY ? '**真的广播**' : '只看不动'} · 待查 ${targets.length} 条(地址×代币) · 门槛 $${MIN_USD}`);
  if (!treasuryConfigured.evm && !treasuryConfigured.tron) {
    console.error('[sweep] 这个租户没有登记国库地址 —— 归集无处可去。先在后台「加密托管」登记。');
    process.exit(1);
  }
  // 单个族没登记国库时,该族的目标不在清单里 —— 必须说出来,否则只要另一个族
  // 配了,上面那句大警告不触发,这个族的钱就无声消失(2026-09-03 Nile 实撞)。
  for (const [family, n] of Object.entries(skippedNoTreasury ?? {})) {
    console.error(`[sweep] ⚠️ ${n} 条 ${family} 目标因未登记该族国库地址被跳过 —— 去后台「资金托管 → 提现」登记 ${family} 国库地址。`);
  }
  let swept = 0n, skipped = 0;
  for (const t of targets) {
    try {
      if (t.family !== 'TRON' && !RPC[t.network] && !t.rpcUrl) { console.log(`  ${t.network} 无 RPC(本机 RPC_URL_* 未配,平台也没下发 —— 在租户后台「资金托管」给该链配 RPC),跳过`); skipped += 1; continue; }
      // TRON 2026-09-03 起同样实现(此前显式打「尚未实现」)—— 两族同一套流程,
      // 差异只在手续费模型(见 sweepTron 注释)。
      const r = t.family === 'TRON' ? await sweepTron(t) : await sweepEvm(t);
      if (r.skipped === 'no_rpc') { console.log(`  ${t.network} 无 TronGrid 端点(TRONGRID_URL_* 未配,平台也没下发),跳过`); skipped += 1; continue; }
      if (r.skipped) { skipped += 1; continue; }
      // 平台侧标注:这条链租户已停用(或家族待重验),存量照归 —— 关链不弃管存量。
      const disabledTag = t.networkDisabled ? '(链已停用,存量仍归)' : '';
      if (!APPLY) { console.log(`  [只看] ${t.address} ${t.tokenSymbol}${disabledTag} 可归集 ${r.cents / 100n} USD`); continue; }
      await report({
        network: t.network, fromAddress: t.address, toAddress: t.toAddress,
        // **归的是哪个合约必须带上**:一条链多个币,平台按这个字段取小数位。
        // 少了它平台会以参数错误打回 —— 而这时链上的转账**已经广播出去了**,
        // 结果是钱进了国库、`SweepRecord` 一行没有(对账页会认为它还没归)。
        tokenContract: t.tokenContract,
        baseUnits: r.baseUnits, txHash: r.txHash,
        runId: RUN_ID,
      });
      swept += r.cents;
      console.log(`  ✅ ${t.address} ${t.tokenSymbol}${disabledTag} → ${t.toAddress}  ${r.cents / 100n} USD  ${r.txHash}`);
    } catch (e) {
      // 一个地址失败不打断其余的 —— 但**必须打出来**,否则就成了静默跳过。
      console.error(`  ❌ ${t.network} ${t.address} ${t.tokenSymbol}: ${e.message}`);
    }
  }
  console.log(`[sweep] 完成 · 归集 ${swept / 100n} USD · 跳过 ${skipped} 个`);
}

main().catch((e) => { console.error('[sweep] 失败:', e.message); process.exitCode = 1; });
