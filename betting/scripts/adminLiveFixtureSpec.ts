// 后台实机夹具的**纯层**(无 IO、不连库):前缀 / 命名口径、spec 解析与校验、会话行、残留判定、token 文件路径判定。
// `scripts/adminLiveFixture.ts` 是连库的那一半(启动闸 `assertTestDb` 在它顶层),单测 `test/adminLiveFixture.test.ts` 只 import 这一半 ——
// 拆开的理由:连库脚本的模块顶层有「库名不含 betting_test 就退出进程」的闸(全仓统一,`scripts/assertTestDb.ts`),
// 单测进程里 import 它会让整个测试文件在导入阶段被闸杀掉;而纯函数本来就该能不带库被单测。

import crypto from 'node:crypto';
import { isAbsolute, relative, resolve } from 'node:path';
import { z } from 'zod';
import { ALL_PERMISSION_KEYS, isPlatformOnlyPermission } from '../src/lib/permissions';

export const FIXTURE_EMAIL_SUFFIX = '@fixture.test';
export const SESSION_COOKIE = 'bs_admin_session';
export const EXIT_BAD_DB = 2;
export const EXIT_USAGE = 64;

/** 前缀必须:小写字母开头、只含小写字母 / 数字 / 连字符、长度 3–32。返回错误说明,合法返回 null。 */
export function validatePrefix(prefix: string): string | null {
  if (typeof prefix !== 'string' || prefix.length === 0) return '前缀不能为空(空前缀会匹配全部)';
  if (!/^[a-z][a-z0-9-]{2,31}$/.test(prefix)) return `前缀必须以小写字母开头、只含小写字母 / 数字 / 连字符、长度 3–32:「${prefix}」`;
  return null;
}
export const slugOf = (prefix: string): string => `${prefix}probe`;
export const tenantNameOf = (prefix: string): string => `${prefix} fixture tenant`;
export const roleNameOf = (prefix: string, key: string): string => `${prefix}${key}`;
export const emailOf = (prefix: string, key: string): string => `${prefix}${key}${FIXTURE_EMAIL_SUFFIX}`.toLowerCase();
export const rateKeyOfOperator = (operatorId: string): string => `admin-chpwd:${operatorId}`;

const KEY_RE = /^[A-Za-z0-9_]{1,32}$/;
const RoleSpec = z.object({ permissions: z.array(z.string()), platform: z.boolean().optional() }).strict();
const OperatorSpec = z.object({
  super: z.boolean().optional(),
  role: z.string().optional(),
  platform: z.boolean().optional(),
  twoFactorEnabled: z.boolean().optional(),
  mustChangePassword: z.boolean().optional(),
}).strict();
const SpecShape = z.object({ roles: z.record(RoleSpec).default({}), operators: z.record(OperatorSpec) }).strict();

export interface FixtureRole { key: string; permissions: string[]; platform: boolean }
export interface FixtureOperator {
  key: string; platform: boolean; isSuper: boolean; roleKey: string | null;
  twoFactorEnabled: boolean; mustChangePassword: boolean;
}
export interface FixtureSpec { roles: FixtureRole[]; operators: FixtureOperator[] }

/** 解析并校验 spec;不合法抛 Error(消息说清哪一项)。 */
export function parseSpec(raw: unknown): FixtureSpec {
  const parsed = SpecShape.safeParse(raw);
  if (!parsed.success) throw new Error(`spec 不合法:${parsed.error.issues.map((i) => `${i.path.join('.') || '(根)'} ${i.message}`).join(';')}`);
  const { roles, operators } = parsed.data;
  const known = new Set(ALL_PERMISSION_KEYS);
  const roleList: FixtureRole[] = [];
  for (const [key, r] of Object.entries(roles)) {
    if (!KEY_RE.test(key)) throw new Error(`角色 key 只许字母 / 数字 / 下划线、1–32 位:「${key}」`);
    const platform = r.platform === true;
    for (const p of r.permissions) {
      if (!known.has(p)) throw new Error(`角色「${key}」里有不认识的权限键「${p}」(写错的键不报错、只会让持有者静默没有权限)`);
      if (!platform && isPlatformOnlyPermission(p)) throw new Error(`角色「${key}」是租户角色,不能带平台专属权限键「${p}」(加 "platform": true 建平台角色)`);
    }
    roleList.push({ key, permissions: [...r.permissions], platform });
  }
  const seen = new Set<string>();
  const opList: FixtureOperator[] = [];
  for (const [key, o] of Object.entries(operators)) {
    if (!KEY_RE.test(key)) throw new Error(`操作员 key 只许字母 / 数字 / 下划线、1–32 位:「${key}」`);
    const lower = key.toLowerCase();
    if (seen.has(lower)) throw new Error(`操作员 key「${key}」与另一个只差大小写(邮箱全小写,会撞唯一约束)`);
    seen.add(lower);
    const platform = o.platform === true;
    if (o.role !== undefined) {
      const role = roleList.find((r) => r.key === o.role);
      if (!role) throw new Error(`操作员「${key}」引用了不存在的角色「${o.role}」`);
      if (role.platform !== platform) throw new Error(`操作员「${key}」是${platform ? '平台' : '租户'}操作员,角色「${o.role}」却是${role.platform ? '平台' : '租户'}角色`);
    }
    opList.push({
      key, platform, isSuper: o.super === true, roleKey: o.role ?? null,
      twoFactorEnabled: o.twoFactorEnabled ?? true, mustChangePassword: o.mustChangePassword ?? false,
    });
  }
  if (opList.length === 0) throw new Error('spec 里至少要有一个操作员');
  return { roles: roleList, operators: opList };
}

/** 一条会话行(口径照抄 adminSession.createAdminSession:随机 token,库里只存 sha256)。 */
export function sessionRowOf(token: string, ttlHours: number, now: number): { tokenHash: string; expiresAt: Date } {
  return { tokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(now + ttlHours * 3_600_000) };
}

/** 残留判定:任何一项 > 0 即脏,点名是哪一项。 */
export function residueVerdict(left: Record<string, number>): { clean: boolean; dirty: string[] } {
  const dirty = Object.entries(left).filter(([, n]) => n > 0).map(([k, n]) => `${k}=${n}`);
  return { clean: dirty.length === 0, dirty };
}

/** token 文件的路径落在仓库目录内(此时还要再问版本控制忽没忽略它,忽略了才许写)。 */
export function insideRepo(root: string, p: string): boolean {
  const rel = relative(root, resolve(p));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}
