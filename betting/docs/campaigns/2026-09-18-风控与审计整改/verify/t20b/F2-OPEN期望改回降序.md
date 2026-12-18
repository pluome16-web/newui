# T20b · F2:把 OPEN 档的期望顺序改回降序 → `e2e-admin-list-paging` 必须红

**拆掉的那一项**:`scripts/e2e-admin-list-paging.ts` 的 `RISK_ORDER.OPEN`(本单改成「等待最久在前」的那一行)。
**为什么要证**:证明这一行真的在守 OPEN 档的排序,而不是写了个跟谁都不矛盾的期望。
**顺带证明了夹具够用**(纪律 ②⁶):升序与降序在这份夹具上结果不同 —— 同严重度里既有时间各不相同的行,
也有 12 条时间完全相同、只能靠 `id` 分先后的行,所以「走到那一行」与「显出差异」两件事都成立。

注入:

```
OPEN: [{ severity: 'desc' }, { createdAt: 'asc'  }, { id: 'asc'  }]
  →   OPEN: [{ severity: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }]
```

```
❌ 三张列表服务端分页 HTTP E2E 失败: AssertionError [ERR_ASSERTION]: 风控告警 OPEN:逐页取完的顺序 / 集合与库里对不上(漏了或串了)
EXIT=1
```

**错误文案点名了 OPEN 这一档**(纪律 ②ᵉ)。恢复后回读第 79 行,已回到 `asc` / `asc`。
