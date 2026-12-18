// 从 src/lib/deploymentConfig.ts 生成 docs/deployment-config.md(prebuild 自动跑)。
// 与 deployment-guide.gen.ts 同一模式:**可推导事实自动生成,别手写**。
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { CONFIG_ITEMS, ENV_NOT_CONFIG, type ConfigItem } from '../src/lib/deploymentConfig';
import { parseFlyEnvKeys, landingLabel } from '../src/lib/deployLandingSpec';

const here = dirname(fileURLToPath(import.meta.url));

// **落点是算出来的,不是这里写死的**(2026-08-31)。原来这张表把 env 一律写成
// 「服务器 .env」—— 那是自托管的视角,而实际在跑的是中心托管(Fly)那一套:
// 非密钥在 fly.toml 的 [env]、密钥在 fly secrets、进程是 [processes] 进程组。
// 这个错法已经兑现过一次(TRUSTED_PROXY 标着必配、清单说去 .env,于是一直没配)。
// 唯一的输入是 fly.toml 本身 —— 它就在仓库里,是能推导的事实,不该再有人手填一份。
const flyEnvKeys = parseFlyEnvKeys(readFileSync(join(here, '..', 'fly.toml'), 'utf8'));
if (flyEnvKeys.size === 0) {
  // 解析不出来就**直接失败**,不要静默生成一份"全都写着 fly.toml 未声明"的文档 ——
  // 那比不改更糟:它看起来像一次真实的盘点结果。
  throw new Error('fly.toml 的 [env] 段解析为空 —— 段名改了还是文件动了?落点列会全错,拒绝生成');
}

function section(title: string, items: ConfigItem[]): string {
  if (!items.length) return '';
  const groups = [...new Set(items.map((c) => c.group))];
  let out = `\n## ${title}\n`;
  for (const g of groups) {
    out += `\n### ${g}\n\n| 配置项 | 配在哪 | 必须 | 不配会怎样 |\n|---|---|---|---|\n`;
    for (const c of items.filter((x) => x.group === g)) {
      const name = c.where === 'env' || c.where === 'tenant-host' ? `\`${c.key}\`` : c.label;
      const secret = c.secret ? ' 🔒' : '';
      const href = c.href ? ` <br/><sub>${c.href}</sub>` : '';
      out += `| ${name}${secret}${href} | ${landingLabel(c, flyEnvKeys)} | ${c.required ? '**必须**' : '可选'} | ${c.impact} |\n`;
    }
  }
  return out;
}

const md = `# 部署配置清单(平台 / 租户)

> **本文件自动生成**(\`docs/deployment-config.gen.ts\` ← \`src/lib/deploymentConfig.ts\`,prebuild 执行),请勿手改。
> 后台内同一份数据渲染在「部署指南」页(平台版含全部,租户版只含租户自己的项,且可点击跳转)。
> 🔒 = 机密,只放环境变量 / 后台加密存储(中心托管走 \`fly secrets\`,自托管走服务器 \`.env\`),页面与本文档都不显示值。
> **「配在哪」一列按部署形态给**:两种形态相同就写一个,不同则写成 \`Fly:… · 自托管:…\`。
> 中心托管那一半**由 \`fly.toml\` 推导**(prebuild 时读),不是人工登记的 —— 改了 \`fly.toml\` 这一列会自己跟着变。
> 共 ${CONFIG_ITEMS.length} 项:平台 ${CONFIG_ITEMS.filter((c) => c.owner === 'platform').length} · 租户 ${CONFIG_ITEMS.filter((c) => c.owner === 'tenant').length}。

## 谁配什么(一句话)

- **平台**:基础设施与安全边界(数据库、密钥、区块链节点、游戏供应商凭据)+ 创建租户 + 常驻进程。
- **租户**:自己的经营参数(品牌、收款、提现、上架、风控、营销)。全部在租户后台,**无需碰服务器**——
  只有开「自动出款签名器」时才需要在自己主机配几个变量(私钥永不上平台)。
${section('平台方', CONFIG_ITEMS.filter((c) => c.owner === 'platform'))}
${section('租户方', CONFIG_ITEMS.filter((c) => c.owner === 'tenant'))}
## 不算部署配置的环境变量(守卫豁免)

| 变量 | 为什么不算 |
|---|---|
${Object.entries(ENV_NOT_CONFIG).map(([k, v]) => `| \`${k}\` | ${v} |`).join('\n')}

---

*守卫:\`test/deploymentConfig.test.ts\` 把本清单与代码实际读取的 env 逐个对账 —— 漏登记、留废项、后台项少跳转链接、文案混入 markdown,四种情况都会让 \`npm test\` 变红。*
`;

writeFileSync(join(here, 'deployment-config.md'), md);
console.log(`[deployment-config.gen] 已生成 ${CONFIG_ITEMS.length} 项`);
