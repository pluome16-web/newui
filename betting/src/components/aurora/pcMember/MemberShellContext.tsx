'use client';
import { createContext, useContext } from 'react';

// 个人中心外壳(`(member)/layout.tsx`)**已经取好**的读侧数据,往下给电脑端页面用。
//
// 为什么走 context 而不是让页面自己再查一遍:外壳为了左栏角标本来就调了 `memberBadges`,
// 钱包余额卡要的「锁定奖金 / 可领返水」就在同一份结果里 —— 页面再调一次是同一份数白查两遍,
// 而且两次查的时刻不同,理论上左栏与余额卡能对不上。PRD 2026-09-23 修订:逻辑一律不改,不新增查询。
//
// 金额一律是**分的整数串**(BigInt 过不了服务端 → 客户端边界),展示走 `formatUsdCents`。
export interface MemberShellData {
  lockedBonusCents: string;
  rebateClaimableCents: string;
}

const Ctx = createContext<MemberShellData | null>(null);

export function MemberShellProvider({ value, children }: { value: MemberShellData | null; children: React.ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** 取不到(外壳没给 / 读侧失败)时是 null —— 调用方显示「正在接入」,不许补 0。 */
export function useMemberShellData(): MemberShellData | null {
  return useContext(Ctx);
}
