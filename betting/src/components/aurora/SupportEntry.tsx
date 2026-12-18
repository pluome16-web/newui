'use client';
import { CustomerServiceOutlined, RightOutlined } from '@/components/ui/icons';
import { openSupport } from '@/lib/openSupport';

/**
 * 客服入口 —— 移动端**三个**落点共用这一个组件(2026-08-10 建,2026-09-05 加第三处)。
 *
 * 勘误(2026-09-20 PO 定,反复两次):上午悬浮球曾**全端隐藏**,所以 `link` 这一档去掉了 `lg:hidden`、**桌面也渲染**;晚上 PO 又定**桌面加回悬浮球**。
 * 球回来后 `link` 档**仍保留桌面渲染**(不再是桌面唯一的门,而是第二个门:登录弹窗会盖住球、忘记密码页文案在指路,代价只是桌面多一行小字)。
 * 原来写的「全部只在移动端出现:桌面一直有悬浮球,再放一个就是同一入口一屏两处」因此**部分**回到成立 —— 这三处是有意接受的例外。
 * `row`(个人中心分组列表)仍只在移动端列表里;桌面个人中心左菜单**没有**客服入口,见 `test/memberCenter.test.ts` 与 CHANGELOG 的说明。
 * 悬浮球的隐藏原因见 `lib/openSupport.ts` 与 `globals.css`。落点:
 *  · `row`  —— 个人中心**移动端**分组列表(已登录)
 *  · `link` —— 登录/注册弹窗底部(未登录玩家没有个人中心,这是他们唯一的门)
 *  · `link` —— **忘记密码页**(2026-09-05,FP-04):同样是未登录页,而且它**不渲染
 *              登录弹窗** —— 在补这一处之前,移动端玩家在那一页一个客服入口都没有,
 *              而页面上偏偏写着「点右下角的客服按钮找我们协助找回」。
 *              这一处**跟着租户有没有接客服走**(`supportWidget`),没接就不渲染。
 *
 * 这里没有 `menu`(桌面左菜单)那一档 —— 加回来之前先想清楚桌面要几个入口。
 *
 * **三处必须是同一个组件**:各写一遍的话,将来改客服接入方式(换方法名、
 * 改成跳独立页)只会想起改其中一处,而漏掉的那处表现是**点了没反应**,
 * 不报错、typecheck 也看不见。
 *
 * 已登录与未登录是**两种状态各自的落点**,不是"至少有一处"——
 * 守卫各钉一条(`test/memberCenter.test.ts`),删掉任一处都要变红。
 */
export function SupportEntry({ variant }: { variant: 'row' | 'link' }) {
  const label = '在线客服';

  if (variant === 'link') {
    return (
      <button
        type="button"
        onClick={openSupport}
        // 全屏宽都渲染(2026-09-20:桌面另有悬浮球,这里是弹窗盖住球时的第二个门;移动端是唯一的门)
        className="mx-auto mt-3 flex items-center gap-1.5 text-xs transition-opacity hover:opacity-75"
        style={{ color: 'var(--au-sub)' }}
      >
        <CustomerServiceOutlined />
        遇到问题?{label}
      </button>
    );
  }

  // row:个人中心移动端分组列表
  return (
    <div className="glass-thin overflow-hidden rounded-2xl">
      <button
        type="button"
        onClick={openSupport}
        className="flex w-full items-center gap-2.5 px-3.5 py-3 text-left text-sm"
      >
        <span className="text-base leading-none" style={{ color: 'var(--au-sub)' }}><CustomerServiceOutlined /></span>
        {label}
        <span className="ml-auto text-xs" style={{ color: 'var(--au-sub)' }}><RightOutlined /></span>
      </button>
    </div>
  );
}
