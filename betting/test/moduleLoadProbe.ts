// 「把一个模块单独加载一遍」的探针(2026-09-12)。
//
// **必须每个模块一个新进程** —— 这是这条守卫能不能成立的关键:
// 模块求值只发生一次,同一个进程里先 import 了别的模块就会把环「预热」掉,
// 于是真正会炸的那个加载顺序再也复现不出来。第一版就是在同一个进程里按数组顺序
// 依次 import,证伪时**一动不动**(我先 import 了 promoExecutor,而真正会炸的入口是
// 先加载 `rewardBudget`)。
//
// 用法:`npx tsx test/moduleLoadProbe.ts <模块名>`,求值期抛错就非 0 退出。
// ⚠️ **变量别叫 `name`** —— `lib.dom` 里有一个 `declare const name: void`,
// 撞上之后 tsc 报的是「不能重复声明」与「void 不能判真假」,与这个文件在做的事毫无关系。
const mod = process.argv[2];
if (!mod) { console.error('用法:moduleLoadProbe.ts <src/lib 下的模块名>'); process.exit(2); }
void import(`../src/lib/${mod}`)
  .then(() => process.exit(0))
  .catch((e: unknown) => {
    console.error(e instanceof Error ? `${e.name}: ${e.message}` : String(e));
    process.exit(1);
  });
