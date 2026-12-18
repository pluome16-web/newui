# T20b · F4:把 ALL 档的期望误写成升序 → `e2e-admin-list-paging` 必须红

**拆掉的那一项**:`scripts/e2e-admin-list-paging.ts` 的 `RISK_ORDER.ALL`。
**为什么要证**:三档共用一个循环,要证明它守的是「每一档」而不是「至少还剩一档对」(纪律 ②⁷)。
F2 证的是 OPEN 那一档会红,这一份证的是另一档独立地会红。

注入:

```
ALL: [{ severity: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }]
  →  ALL: [{ severity: 'desc' }, { createdAt: 'asc'  }, { id: 'asc'  }]
```

```
❌ 三张列表服务端分页 HTTP E2E 失败: AssertionError [ERR_ASSERTION]: 风控告警 ALL:逐页取完的顺序 / 集合与库里对不上(漏了或串了)
EXIT=1
```

**错误文案点名的是 ALL,不是 OPEN**(纪律 ②ᵉ);同一次运行里 OPEN 与 RESOLVED 两档**先各自通过**
(输出里那两条 ✓ 都在),所以三档确实是三条各自会红的断言。
恢复后回读第 78–82 行,三档都回到本单定稿的值。
