# prisma · 数据库与迁移敏感区

> 编辑 schema 或跑迁移时自动加载。数据库错误操作不可逆。

## 红线

- **绝不**重置或对 `betting`(生产/常用库)跑破坏性迁移(`migrate reset`、`db push --force-reset`、`dropdb`)。
- E2E / 测试 / 任何可能清库的操作,**只能**在 `betting_test` 上做。
- 改 `schema.prisma` 后:开发用 `npx prisma db push`;涉及生产用 `prisma migrate`(谨慎,先确认)。
- 改完务必 `npx prisma generate`,否则类型与运行时不一致。

## 约定

- 金额字段一律整数最小单位(`BigInt`),禁止 `Float`/`Decimal` 表示钱。
- 业务表必须有 `tenantId` 并建索引;新表先想清隔离(见 `.claude/rules/multi-tenant-isolation.md`)。
- 账本三件套 `Account` / `JournalEntry` / `Posting` 的关系不可破坏借贷相抵语义。
- 种子 `seed.ts` 仅写演示数据;**绝不**在种子或 schema 里硬编码密钥。

## 自检

迁移前问自己:这条命令会不会清空 `betting`?目标库是不是 `betting_test`?`DATABASE_URL` 指向哪?
