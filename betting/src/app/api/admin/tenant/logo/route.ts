import { adminScope } from '@/lib/adminScope';
import { writeAudit } from '@/lib/audit';
import { saveImageFile } from '@/lib/gameImage';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { updateTenantConfig } from '@/lib/tenant';

// 租户 logo 上传/清除(settings.manage,租户作用域)。
// 两个槽**按屏宽分工**:wide = 长方形,玩家端 Web(桌面)顶栏用(建议 240×64);
// mark = 正方形,玩家端移动端顶栏用(建议 64×64)。勘误(2026-08-31):原文写「侧栏展开态 /
// 收起态」,那个桌面侧栏 2026-07-25 就删了,现在没有展开收起这回事。
// 图片复用 GameImage 通用存储,tenant.config 里只存 id(logoWideId / logoMarkId);
// 与 Banner 一致:替换即新建一行,旧行不复用 id,故读图接口可长缓存。

const SLOTS = { wide: 'logoWideId', mark: 'logoMarkId' } as const;
const LOGO_MAX_KB = 256;

type Slot = keyof typeof SLOTS;

function parseSlot(v: unknown): Slot | null {
  return v === 'wide' || v === 'mark' ? v : null;
}

// 读改写在行锁内(2026-09-01 盘点 #2)。此前是事务外读整包 → 改一格 → 整包写回,
// 与另外 7 个写者互相覆盖 —— 运营换个 logo 就可能把别人刚保存的提现规则打回旧值。
async function writeSlot(tenantId: string, key: string, imageId: string | null) {
  await updateTenantConfig(tenantId, (cfg) => {
    if (imageId) cfg[key] = imageId;
    else delete cfg[key];
  });
}

export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('settings.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const form = await req.formData();
    const slot = parseSlot(form.get('slot'));
    if (!slot) return jsonError('槽位无效(wide | mark)');
    if (!(form.get('file') instanceof File)) return jsonError('请选择图片文件');

    const imageId = await saveImageFile(form.get('file'), LOGO_MAX_KB * 1024);
    await writeSlot(tenantId, SLOTS[slot], imageId);
    await writeAudit({ tenantId, actorLabel: operator.email, action: 'tenant.logo.set', targetType: 'tenant', targetId: tenantId });
    return jsonOk({ slot, url: `/api/games/image/${imageId}` });
  } catch (e) {
    return handleError(e);
  }
}

export async function DELETE(req: Request) {
  try {
    const { operator } = await adminScope('settings.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const slot = parseSlot(new URL(req.url).searchParams.get('slot'));
    if (!slot) return jsonError('槽位无效(wide | mark)');

    await writeSlot(tenantId, SLOTS[slot], null);
    await writeAudit({ tenantId, actorLabel: operator.email, action: 'tenant.logo.clear', targetType: 'tenant', targetId: tenantId });
    return jsonOk({ slot });
  } catch (e) {
    return handleError(e);
  }
}
