import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/**
 * 注释里往往就写着被扫的那个名字,不滤会让守卫恒真(纪律 ②′)。
 *
 * **必须整块删 `/* … *\/`,不能按行首匹配**:写这条守卫时当场栽了 —— JSX 里的
 * `{/* … *\/}` 说明块,续行不以 `*` 开头,于是逐行过滤留下了整段中文,
 * 而那段话里恰好有「查不到」三个字 → 断言恒真,证伪(把那一支渲染删掉)照样绿。
 */
const code = (p: string) => read(p)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .filter((l) => { const t = l.trim(); return t && !t.startsWith('//'); })
  .join('\n');

// 租户列表的**读侧** 2026-08-27 搬到了 `src/lib/adminTenantList.ts`(平台租户页要
// 服务端直出首屏 —— 服务端组件不能 HTTP 调自己的接口)。**事实没变,位置变了**。
// 下面的断言读「读侧 + 路由」两份拼起来的文本:
//  · 正向断言(要有 initialAdminEmail / 查审计)在哪一份里都算数;
//  · 反向断言(不许查 Operator 表列举)必须**两份都不许**,拼起来扫正好覆盖。
const API_LIB = 'src/lib/adminTenantList.ts';
const API_ROUTE = 'src/app/api/admin/tenants/route.ts';
const API = API_LIB;
const PAGE = 'src/app/platform/tenants/[id]/TenantDetailClient.tsx';

// 平台「租户档案」页上,那些**平台自己做过的决定**必须看得见 —— 它们做完就没有第二个
// 地方能查。2026-08-14 用户实机指出时区没显示,顺着查出同一形态的还有开户时创建的
// 管理员账号:创建成功的 toast 里闪一次,之后平台任何地方都查不到。
//
// (结算时区的显示钉在 `serverClockDay.test.ts` 那一组里,和它的写入点规则放在一起。)

test('**开通时创建的管理员账号要能查到** —— 此前只在创建成功的提示里出现一次', () => {
  const page = code(PAGE);
  assert.match(page, /开通时创建的管理员账号/, '租户档案不再显示开户时的管理员账号');
  assert.match(page, /t\.initialAdminEmail/, '页面没有读这个字段');
  // 查不到时必须**如实说**,不能渲染成空白 —— 空白会被读成「这个租户没有管理员」。
  assert.match(page, /审计里没有这个租户的开通记录/,
    '取不到开通记录时页面是空白的,而空白会被误读成「这个租户没有管理员」');

  const api = code(API_LIB) + code(API_ROUTE);
  assert.match(api, /initialAdminEmail:/, '接口不再返回这个字段');
});

test('**这个邮箱只能取自开户审计,不许去查租户的账号表** —— 那是隔离边界', () => {
  // 平台与租户的账号体系是刻意完全隔离的(`accountScope`:每个组织只看得见自己的算子)。
  // 运营要的答案是「我开户时给的是哪个邮箱」= **平台自己做过的事**,记在自己的审计里。
  // 而「顺手改成查 Operator 表」是个看起来更直接、实际越过隔离的改法,且**改完功能照常** ——
  // 页面显示的东西几乎一样,没有任何东西会红。所以这条守卫钉的是**取数来源**。
  const api = code(API_LIB) + code(API_ROUTE);

  assert.match(api, /action: 'tenant\.create'/, '不再从开户审计取 —— 换了来源就要重新审隔离');
  assert.match(api, /prisma\.auditLog\.findMany/, '取数不是查审计表');

  // 这个路由整体不许出现对 Operator 表的查询。
  // (建租户的 POST 里有 `prisma.operator.findUnique` 查邮箱占用 —— 那是**写路径**的
  //  唯一性检查,不是拿租户的人员名单,所以只禁 `findMany`/`findFirst` 这类列举式读取。)
  assert.doesNotMatch(api, /prisma\.operator\.(findMany|findFirst)/,
    '租户列表接口开始列举租户的算子了 —— 平台不看租户的账号名单,要的是开户时那个历史事实');
  assert.doesNotMatch(api, /tx\.operator\.findMany/, '同上(事务里也不行)');
});
