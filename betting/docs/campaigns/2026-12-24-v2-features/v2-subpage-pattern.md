# /v2 二级页怎么写(T01)

从「我的」等处点进去的单功能页(资金明细、投注记录、提款 …)都按这一页写。首批页面的通用约定仍看 `../2026-12-19-new-ui-v2/v2-page-pattern.md`。样板:`src/components/v2/pages/funds/`(列表)· `pages/report/`(单份数据)。

## 接一个入口:四处

1. `src/lib/v2/entries.ts` 加一行:`['info/投注记录', { href: `${V2_HOME}/bets`, member: true }]`。充值这种不带 `info/` 的动作(`deposit` / `wallet-deposit`)也写在这里。
2. `src/lib/v2/comingSoon.ts` 删掉同名的那个(两张表都有 → 测试红)。充值不在那张表里,跳过这步。
3. `test/v2Entries.test.ts` 顶上的清单加一行;`test/v2Engine.test.ts` 的「暂未开放」清单删一个。
4. `src/lib/trackPaths.ts` 的豁免表登记新地址(/v2 不接埋点)。

页面里已有的 `data-action="info/…"` 不用改。

## 路由文件 `src/app/v2/<名>/page.tsx`

照抄 `src/app/v2/funds/page.tsx`:第一句 `await requirePlayerUiV2()`;需登录的第二句 `if (!(await signedInHere())) redirect(v2LoginHref('/v2/<名>'))`;页面自己的 css 在这里 import;不写 `metadata`。

## 页面组件

```tsx
export function XxxPage() {
  const load = useCallback<V2LoadPage<Row, number>>(async (cursor) => { … }, [筛选条件]);
  const list = useV2List(load);
  return (
    <V2Subpage title="…" right={{ label: '…', action: 'info/…' }}>
      <V2Filters … />
      <V2Card>{ loading → V2Loading · failed → V2Failed · 空 → V2Empty · 否则列表 + V2ListFoot }</V2Card>
    </V2Subpage>
  );
}
```

- **`V2Subpage`**:手机画页头 + 内容,宽屏画 `V2PcTitle` + 内容。只渲染一份 children,切宽度会重挂 → **状态放在 `XxxPage` 里**,别放在 children 的小组件里(输入到一半会丢)。
- **取数**:列表用 `useV2List`,单份数据用 `useV2Query`(都在 `common/useV2Data.ts`)。`load` 用 `useCallback`,依赖写筛选条件;切换后旧请求自动作废。游标可以是偏移量,也可以是接口给的游标,没有下一页给 `null`。接口地址只写在 `lib/v2/api.ts`。
- **统一件**(`common/V2Kit.tsx`):`V2Card` · `V2Button`(主 / 次,`busy` 防连点)· `V2Field`(文字与密码输入,`error` 标红)· `V2Tip` · `V2Filters` · `V2Loading` · `V2Empty` · `V2Failed`(登录过期自动换成「去登录」)· `V2ListFoot` · `useV2Confirm()`(确认弹层)。操作结果用外壳 `notice()`。
- `V2Field` 与 `useV2Confirm` 本单没有页面在用(给后面的表单备的),第一张用到的单在实机里看一眼。

## 外壳已经管了的,页面别再做

- **时间**:`useSiteTime()`(站点时区)。不用 `toLocaleString`。
- **余额变了**:做完资金动作 `window.dispatchEvent(new Event('wallet:changed'))`,外壳重取余额、值变了就更新并 `router.refresh()`;连发只算一轮。页面要跟着重取自己的列表 → `useV2BalanceChange(refresh)`。不要自己监听 `wallet:changed`(测试管着只有一处)。
- **停用横幅**:外壳画。

## 样式

- 公共样式 `common/subpage.css`(外壳引入);页面自己的写 `pages/<名>/<名>.css`,类名 `v2s-` 开头,选择器 `.w2 .v2s-…`。
- **尺寸写 `calc(14*var(--u))`**:`--u` 是一个渲染像素,手机、宽屏一套数。字号不小于 13;输入框字号不用写(外壳统一 16)。
- 颜色用 `--v2s-sub`(次要文字)· `--v2s-in`(入账、链接)· `--v2s-bad`(错误)。

## 显示口径

与旧页同一件事,口径只留一份:在旧组件里就先抽成 `src/lib/` 的纯模块两边引,旧页改前改后各抓一次页面 HTML 逐字节比。已抽好的:`walletHistoryView` · `walletRefCell` · `accountStatsView` · `listById`。金额走 `money.ts`。
