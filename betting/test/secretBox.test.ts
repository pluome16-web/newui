import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CURRENT_VERSION, deriveKey, encryptWith, decryptWith, versionOf,
  isEncrypted, isLegacyCiphertext,
} from '../src/lib/secretBoxSpec';

// 敏感值加密的守卫(2026-08-31 用户拍板:切断与 AUTH_SECRET 的耦合)。
//
// 这段代码决定「收款 xpub / SMTP 密码 / 客服与 LLM 密钥还解不解得开」,
// 而在抽出 `secretBoxSpec` 之前它**一条断言都没有** —— 因为真正干活的函数长在
// `secretBox.ts` 里,那个文件顶部有 `server-only`,`tsx --test` 下 import 会让整个
// 测试文件中止(与 2026-08-10 查出的 14 个零覆盖文件同因)。

const KEY = deriveKey('用来测试的密钥字符串-not-a-real-secret');
const OTHER = deriveKey('另一把完全不同的密钥');

test('加解密往返:原样拿回明文', () => {
  for (const plain of ['xpub6C…短的', '', '带中文和 emoji 🎲 的明文', 'a'.repeat(4096)]) {
    assert.equal(decryptWith(KEY, encryptWith(KEY, plain)), plain);
  }
});

test('新写的密文一律打当代版本号', () => {
  const blob = encryptWith(KEY, 'x');
  assert.ok(blob.startsWith(`${CURRENT_VERSION}:`), `新密文应以 ${CURRENT_VERSION}: 开头,实际 ${blob.slice(0, 8)}`);
  assert.equal(blob.split(':').length, 4, '密文必须是四段');
});

test('每次加密的密文都不同(IV 是随机的)', () => {
  // 相同明文加两次得到相同密文的话,等于泄露「这两个字段值一样」。
  assert.notEqual(encryptWith(KEY, '同一个明文'), encryptWith(KEY, '同一个明文'));
});

test('换一把钥匙解不开 —— 而且是抛错,不是返回垃圾', () => {
  // GCM 带认证标签,钥匙不对时**必须抛**。如果它安静地返回一串乱码,
  // 「钥匙配错了」就会以「数据损坏」的形态出现在别处。
  assert.throws(() => decryptWith(OTHER, encryptWith(KEY, 'x')));
});

test('密文被改一个字节就解不开', () => {
  const blob = encryptWith(KEY, 'x');
  const parts = blob.split(':');
  const raw = Buffer.from(parts[3], 'base64'); raw[0] ^= 0xff;
  parts[3] = raw.toString('base64');
  assert.throws(() => decryptWith(KEY, parts.join(':')));
});

test('v1 旧密文仍然解得开 —— 这条断了就是存量数据全废', () => {
  // v1 与 v2 只差版本前缀,所以把当代密文的前缀换掉就是一份忠实的旧密文夹具。
  const legacy = 'v1:' + encryptWith(KEY, '一条旧密文').slice(CURRENT_VERSION.length + 1);
  assert.equal(versionOf(legacy), 'v1');
  assert.ok(isLegacyCiphertext(legacy), '应被认成上一代');
  assert.equal(decryptWith(KEY, legacy), '一条旧密文');
});

test('版本判定:认不出的一律返回 null,不猜', () => {
  assert.equal(versionOf(encryptWith(KEY, 'x')), CURRENT_VERSION);
  assert.equal(versionOf('v9:a:b:c'), null, '未来版本不许当成认识的');
  assert.equal(versionOf('明文'), null);
  assert.equal(versionOf('a:b:c'), null, '段数不对');
  assert.equal(versionOf(null), null);
  assert.equal(versionOf(123), null);
});

test('isEncrypted 两代都认,isLegacyCiphertext 只认上一代', () => {
  const cur = encryptWith(KEY, 'x');
  const legacy = 'v1:' + cur.slice(CURRENT_VERSION.length + 1);
  assert.ok(isEncrypted(cur) && isEncrypted(legacy), '两代都该算密文');
  assert.ok(!isLegacyCiphertext(cur), '当代不该被当成待迁移');
  assert.ok(isLegacyCiphertext(legacy));
  assert.ok(!isEncrypted('这是明文'));
});

test('密钥派生必须稳定 —— 改了它所有已存密文都解不开', () => {
  // 这条不是在测 sha256,是在钉住「派生规则是承重的」:
  // 同一个字符串必须永远派生出同一把钥匙,否则重启一次库里的东西就全废了。
  assert.deepEqual(deriveKey('abc'), deriveKey('abc'));
  assert.equal(deriveKey('abc').length, 32, 'AES-256 要 32 字节');
  assert.notDeepEqual(deriveKey('abc'), deriveKey('abd'));
});

// ── 结构守卫:回退路径不许回来 ──────────────────────────────────────────
//
// 这是本轮的核心决定。行为断言证明不了它 —— 「加密时悄悄换一把钥匙」在功能上
// 完全正常,只有在**很久以后有人更换 AUTH_SECRET** 的那一刻才引爆,且不可逆。
test('加密路径不许再读 AUTH_SECRET(注释里可以解释,代码里不许有)', () => {
  const src = readFileSync('src/lib/secretBox.ts', 'utf8');
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, '')      // 块注释:这里正解释着为什么删掉回退
    .replace(/\/\/[^\n]*/g, '');
  assert.ok(/process\.env\.CUSTODY_ENC_KEY\b/.test(code), '加密密钥的来源不见了?');
  assert.doesNotMatch(code, /process\.env\.AUTH_SECRET/,
    '加密路径又读回 AUTH_SECRET 了 —— 那正是 2026-08-31 删掉的静默回退');
  assert.doesNotMatch(code, /CUSTODY_ENC_KEY\s*\|\|\s*process\.env\.AUTH_SECRET/,
    '回退写法回来了');
});

test('spec 层不许沾 server-only —— 沾了迁移脚本与本文件都会整个中止', () => {
  // **先去注释**:那个文件的注释里正解释着「无 server-only」,
  // 不去注释的话守卫会红在一句对它自己的引用上(纪律 ②ʸ:扫描器分不出主张与引用)。
  const src = readFileSync('src/lib/secretBoxSpec.ts', 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(src, /server-only/, 'secretBoxSpec 引了 server-only,它就不再可测也不可迁移');
  // 反向:真正的出口仍然要挡住客户端打包
  assert.match(readFileSync('src/lib/secretBox.ts', 'utf8'), /^import 'server-only';/m,
    'secretBox 掉了 server-only —— 密钥读取可能被打进客户端包');
});

test('迁移脚本存在、默认不写、且与 secretBox 用同一个口径', () => {
  const src = readFileSync('scripts/reencrypt-secrets.ts', 'utf8');
  assert.match(src, /--apply/, '迁移脚本必须有显式的写入开关');
  assert.match(src, /from '\.\.\/src\/lib\/secretBoxSpec'/,
    '迁移脚本必须复用 spec 层 —— 自己抄一份密码学必然与主路径漂移');
  assert.match(src, /isLegacyCiphertext/, '挑待迁移项要用共用判定,不许自己判前缀');
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.ok(pkg.scripts['secrets:reencrypt'], 'npm 脚本没登记,运维照文档跑会扑空');
});
