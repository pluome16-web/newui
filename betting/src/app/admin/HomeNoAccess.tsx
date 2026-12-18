'use client';
import { Button, Card, Typography } from 'antd';
import { AdminPageHeader } from '@/components/admin';

const { Paragraph } = Typography;

/**
 * **没有「查看概览」权限的人在首页看到的说明页**(TW2,走查清单 #40),两侧首页共用。
 *
 * 原来这个人一登录就落在首页,而首页开头 `adminScope('dashboard.view')` 会抛错 —— 整页是英文的
 * 「Something went wrong」+ 一个 FORBIDDEN,他分不清是没权限还是系统坏了。现在首页在调那个抛错的函数**之前**
 * 先判权限,没有就渲染这一页:说清缺什么、并指给他一个**他自己能用的**功能入口。
 *
 * 只收纯展示数据(权限中文名、落点),不 import 判定层 —— 客户端组件不许沾 `server-only` 的引用闭包。
 * 落点由调用方按菜单登记表 + `canSeeMenu` 算好传进来;一个可见项都没有时只剩说明与「联系管理员」。
 */
export function HomeNoAccess({
  permissionName,
  landing,
}: {
  permissionName: string;
  landing: { path: string; label: string } | null;
}) {
  return (
    <div>
      <AdminPageHeader title="欢迎使用后台" desc="你的账号可以使用的功能,都列在菜单里。" />
      <Card>
        <Paragraph style={{ marginBottom: 12 }}>
          你的账号没有「{permissionName}」权限,所以这里不显示经营概览。
        </Paragraph>
        {landing ? (
          <Button type="primary" href={landing.path}>前往「{landing.label}」</Button>
        ) : (
          <Paragraph type="secondary" style={{ marginBottom: 0 }}>
            你的账号还没有开通任何可用的功能,请联系管理员开通。
          </Paragraph>
        )}
      </Card>
    </div>
  );
}
