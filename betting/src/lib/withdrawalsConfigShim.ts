/**
 * `withdrawalConfig` 的**无 IO 转发**,只为让单测能 import 它。
 *
 * `withdrawals.ts` 顶部有 `import 'server-only'` —— 在 `tsx --test` 下 import 会让
 * **整个测试文件中止**(2026-08-05 那 14 个零覆盖文件同因,而汇总只报 fail 数、看不出来)。
 * 而「提现默认要不要支付密码」是一条**决定钱能不能被别人提走**的默认值,必须有断言钉住。
 */
export { withdrawalConfig } from './withdrawals';
