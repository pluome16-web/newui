// 只有一个作用:在 `src/middleware` 被 import **之前**把地理封锁的 env 设好。
// 那个常量在模块顶层求值一次,而 import 语句会被提升到普通赋值语句上面 ——
// 直接在测试文件里写 `process.env.X = ...` 是不生效的(实测:地理封锁用例拿到 200)。
process.env.BLOCKED_COUNTRIES = 'CN';
export const BLOCKED = 'CN';
