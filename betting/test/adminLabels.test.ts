import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// 后台字段命名归属(2026-08-31 用户指出)。
//
// `Tenant.slug` 在后台有三个露脸的地方,而其中一处一直挂着英文原名 `slug`:
//   · 平台「新建租户」弹窗   → 租户编号(运营手填的就是它)
//   · 平台「租户列表」那一列 → 租户编号
//   · 租户后台「系统配置」   → **原来写的是 `slug(不可修改)`**
// 同一个字段两个名字,运营对不上是哪个 —— 而这类缺陷不报错、不缺数据,
// typecheck 与单测都看不见,只有人打开两个页面并排看才发现。

const SITES: [string, string][] = [
  ['src/app/platform/tenants/TenantManager.tsx', '平台 · 新建租户弹窗与租户列表'],
  ['src/app/admin/settings/SettingsForm.tsx', '租户后台 · 系统配置'],
];

for (const [file, label] of SITES) {
  // 逐处各钉一条:合并成「至少有一处叫租户编号」的话,改回其中一处照样绿(纪律 ②⁷)。
  test(`tenant.slug 的标签叫「租户编号」:${label}`, () => {
    const src = readFileSync(file, 'utf8');
    assert.match(src, /租户编号/, `${file} 没有把这个字段叫「租户编号」`);
    // 不许再出现把 slug 当成用户可见标签的写法(注释里提到 slug 是可以的)。
    const labels = [...src.matchAll(/(?:label|title):?=?\s*["'{]([^"'}\n]{0,40})["'}]/g)].map((m) => m[1]);
    const raw = labels.filter((l) => /\bslug\b/i.test(l));
    assert.deepEqual(raw, [], `${file} 还有标签直接写着 slug:${raw.join(' / ')}`);
  });
}

test('客服配置页那两项各自说清是哪个系统的,别和租户编号混', () => {
  // 客服页的「租户编号(tenant id)」指的是 **ai-support 那边** 的 id,不是本平台的 slug。
  // 两者同名不同物,所以那一处必须带限定词,不能光写「租户编号」。
  const src = readFileSync('src/app/admin/support/SupportForm.tsx', 'utf8');
  const m = /label="([^"]*租户编号[^"]*)"/.exec(src);
  assert.ok(m, '客服页找不到租户编号那一项 —— 这条守卫的目标没了');
  assert.notEqual(m[1].trim(), '租户编号', '客服页那项光写「租户编号」会和本平台的租户编号混,要带限定词');
});
