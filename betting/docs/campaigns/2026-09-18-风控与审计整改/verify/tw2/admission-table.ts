// TW2 取证:「操作员 × 地址 → 结论」表。改前改后各跑一次(同一份脚本),输出进 verify/tw2/。
// 结论 = 放行 / 弹回到哪。pageGuard 用真函数(见 test/pageGuardHarness.ts),accessVerdict 是纯函数。
import { accessVerdict } from '../../../../../src/lib/adminSides';
import { runPageGuard, GUARD_OPERATORS } from '../../../../../test/pageGuardHarness';

const ops = Object.entries(GUARD_OPERATORS);
const PATHS = ['/admin', '/admin/users', '/admin/risk-policy', '/admin/operators', '/admin/security',
  '/platform', '/platform/tenants', '/platform/audit', '/platform/login', '/admin/login', '/games', '/admin/nonexistent'];
const GUARDS: { label: string; pathname: string; key?: string; opts?: { tenantOnly?: boolean; side?: 'platform' | 'tenant' } }[] = [
  { label: '风控策略页  pageGuard(settings.manage,tenantOnly)', pathname: '/admin/risk-policy', key: 'settings.manage', opts: { tenantOnly: true } },
  { label: '租户操作员页 pageGuard(operators.manage,side=tenant)', pathname: '/admin/operators', key: 'operators.manage', opts: { side: 'tenant' } },
  { label: '租户审计页   pageGuard(audit.view,side=tenant)', pathname: '/admin/audit', key: 'audit.view', opts: { side: 'tenant' } },
  { label: '审批待办页   pageGuard(undefined,side=tenant)', pathname: '/admin/approvals', opts: { side: 'tenant' } },
  { label: '平台操作员页 pageGuard(operators.manage,side=platform)', pathname: '/platform/operators', key: 'operators.manage', opts: { side: 'platform' } },
  { label: '平台租户页   pageGuard(tenants.manage)', pathname: '/platform/tenants', key: 'tenants.manage' },
  { label: '平台审计页   pageGuard(audit.view,side=platform)', pathname: '/platform/audit', key: 'audit.view', opts: { side: 'platform' } },
];

async function main() {
  console.log('== accessVerdict(纯函数;未登录 = undefined)==');
  for (const [name, op] of [['未登录', undefined] as const, ...ops.map(([n, o]) => [n, o.tenantId] as const)]) {
    for (const p of PATHS) {
      const v = accessVerdict({ pathname: p, operatorTenantId: op });
      console.log(`${name.padEnd(14)} ${p.padEnd(22)} -> ${v.ok ? '放行' : `${v.reason} 弹回 ${v.redirectTo}`}`);
    }
  }
  console.log('\n== pageGuard(真函数,夹具替身 next/headers · prisma)==');
  for (const g of GUARDS) {
    console.log(`-- ${g.label}`);
    for (const [name, op] of [['未登录', null] as const, ...ops]) {
      const r = await runPageGuard({ operator: op, pathname: g.pathname, key: g.key, opts: g.opts });
      const [pth, qs] = r.kind === 'redirect' ? r.to.split('?') : ['', ''];
      const text = r.kind === 'pass' ? '放行' : r.kind === 'redirect' ? `弹回 ${pth}${qs ? `  [query: ?${qs}]` : ''}` : `异常 ${r.message}`;
      console.log(`   ${name.padEnd(14)} -> ${text}`);
    }
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
