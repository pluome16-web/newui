// Regenerates the「支持的链与币种」section of docs/tenant-crypto-deployment-guide.md
// from the single source of truth (src/lib/networkSpec.ts). Runs at `prebuild` (see
// package.json) via tsx, so the doc never drifts from code. Idempotent: only the
// content between the GEN markers is rewritten.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ALL_NETWORK_SPECS, DERIVATION_PATH, payoutSupported } from '../src/lib/networkSpec';
import type { AddressFamily } from '../src/lib/networkSpec';

const here = dirname(fileURLToPath(import.meta.url));
const DOC = join(here, 'tenant-crypto-deployment-guide.md');
const START = '<!-- GEN:networks:start -->';
const END = '<!-- GEN:networks:end -->';

const rows = ALL_NETWORK_SPECS.map(
  (s) => `| ${s.label} | ${s.tokens.map((t) => t.symbol).join(' / ')} | ${s.tokens[0]?.standard ?? ''} | ${s.defaultConfirmations} | ${s.isTestnet ? '**测试网**(仅验证,生产隐藏)' : '主网'} |`,
).join('\n');

// 出款支持范围从代码事实(networkSpec.payoutSupported)派生,勿手写结论。
const FAMILY_LABEL: Record<AddressFamily, string> = {
  EVM: 'EVM(Ethereum / Arbitrum / Arb Sepolia)',
  TRON: 'Tron',
};
const payoutFamilies = (Object.keys(FAMILY_LABEL) as AddressFamily[]).filter((f) => payoutSupported(f));
const payoutLine =
  payoutFamilies.length === Object.keys(FAMILY_LABEL).length
    ? `- **出款(提现)EVM 与 Tron 均已支持**(M1 手动回填 / M2 signer 自动签发)。`
    : `- **出款(提现)目前支持:${payoutFamilies.map((f) => FAMILY_LABEL[f]).join('、')}**;其余链后续。`;

const block = `${START}
<!-- 本节由 docs/deployment-guide.gen.ts 从 src/lib/networkSpec.ts 生成(prebuild 自动执行),请勿手改 -->

| 链 | 币种 | 代币标准 | 到账确认数 | 说明 |
|---|---|---|---|---|
${rows}

- **派生路径**:EVM \`${DERIVATION_PATH.EVM}\`、TRON \`${DERIVATION_PATH.TRON}\`(收款地址 = 账户/0/序号)。
- **地址规则**:每个玩家 2 个固定地址 —— 1 个 EVM(以太坊 / Arbitrum / Arb Sepolia **共用**)+ 1 个 Tron。
${payoutLine}
${END}`;

const md = readFileSync(DOC, 'utf8');
const re = new RegExp(`${START}[\\s\\S]*?${END}`);
if (!re.test(md)) {
  console.error('[deployment-guide.gen] markers not found, skipping');
  process.exit(0);
}
const next = md.replace(re, block);
if (next !== md) {
  writeFileSync(DOC, next);
  console.log('[deployment-guide.gen] 已从 networkSpec.ts 重新生成链表');
} else {
  console.log('[deployment-guide.gen] 无变化');
}
