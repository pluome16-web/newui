// 用户画像物化列的部署回填(PRD 2026-07-29 §7 上线步骤,顺序硬性):
//   schema push → **跑本脚本** → 验证分布 → 再放开菜单入口与白名单字段。
// 不跑的后果:存量用户顶着列默认值(lifecycle='new' 等),首轮 6h job 之前
// 列表与圈人全是错档 —— 注册半年的人显示"新手"。
// 幂等:只写变化行,可反复跑;第二遍 changed 应为 0。
// 运行:npx tsx scripts/profile-backfill.ts(用当前 DATABASE_URL,生产回填就指生产库)
//
// `--asof YYYY-MM-DD`(地基批 4):按**那一天的时点**回算并写当天的快照行。
// 用途不是"补历史"(研发期数据可清空,回算存量没意义),而是**上线后新增特征时
// 把历史补齐** —— 没有它,新特征的历史只能从上线日开始攒,一个模型要等三个月才能训。
// 已知近似:市场分层(geoTier)取的是**今天**的国家,User.country 没有历史版本;
// 训练集导出会把这类特征列出来(见 featuresExport.approximatedFeatures)。
import { refreshProfilesAll } from '../src/lib/profileRefresh';
import { prisma } from '../src/lib/prisma';

function asOfArg(): Date {
  const i = process.argv.indexOf('--asof');
  if (i < 0) return new Date();
  const d = new Date(`${process.argv[i + 1]}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new Error('--asof 格式应为 YYYY-MM-DD');
  // 未来时点没有意义,而且会写出一行"明天的快照"污染时间轴
  if (d.getTime() > Date.now()) throw new Error('--asof 不能是未来');
  return d;
}

async function main() {
  const asOf = asOfArg();
  const r = await refreshProfilesAll(asOf);
  const tag = process.argv.includes('--asof') ? ` · 时点 ${asOf.toISOString().slice(0, 10)}` : '';
  console.log(`画像回填完成${tag} — 租户 ${r.tenants} · 扫描 ${r.scanned} · 写入 ${r.changed} · 快照 ${r.snapshotRows}(失败 ${r.snapshotErrors}) · 坏配置 ${r.invalidConfigs} · 最老档位变更 ${r.oldestBandChangeAgeHours}h`);
  if (r.invalidConfigs > 0) process.exitCode = 1; // 坏配置回退默认在跑 —— 显式红,别静默
}

main().finally(() => prisma.$disconnect());
