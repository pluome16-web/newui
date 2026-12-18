import { MemberBackButton } from './MemberBackButton';

// 个人中心每一页的页头:**移动端返回箭头 + 大标题 + 副标题**,一行搞定。
//
// ## 为什么要收成一个组件
//
// 这段 `<h1 …><p …>` 原来在 13 个页面里各写了一遍(奖金中心因为有加载态,自己就写了两遍)。
// 复制出来的东西不会一起变:2026-07-26 要把返回箭头挪到大标题左边,如果逐页去插,
// 插漏一页的表现是**那一页在移动端回不去**,而它看起来完全正常。
//
// 收进来之后,「每页有且只有一个 h1」也变成结构上的事实,不再靠人记
// (`test/memberCenter.test.ts` 钉住:(member) 下的页面不许再出现裸 `<h1`)。
export function MemberHeader({ title, subtitle, accountHomeBack = false }: { title: string; subtitle?: string; accountHomeBack?: boolean }) {
  return (
    <div className="flex items-start gap-2.5">
      <MemberBackButton accountHome={accountHomeBack} />
      <div className="min-w-0">
        <h1 className="text-[19px] font-extrabold tracking-tight lg:text-2xl" style={{ color: 'var(--au-ink)' }}>{title}</h1>
        {subtitle && <p className="mt-0.5 text-[11px] lg:text-sm" style={{ color: 'var(--au-sub)' }}>{subtitle}</p>}
      </div>
    </div>
  );
}
