import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

/**
 * ProLayout 的断点 hook 换成**水合安全**的那一份(2026-09-09)。
 *
 * 上游 `useBreakpoint` 的初值直接问 `window.matchMedia`,于是服务端渲染出的
 * ProLayout 根 div 没有 `screen-xl` 这个类、浏览器首帧有 —— **后台每一页**的控制台
 * 都常驻一条 `Prop \`className\` did not match`。它本身不改变页面,但它盖在每一页上,
 * 于是「后台页改完打开浏览器看一眼、零 console 报错」这条验收规矩事实上执行不了:
 * 下一个人的真报错会被它埋掉。理由与替身实现都写在替身文件的头部注释里。
 *
 * 用整 module 替换而不是 alias:pro-utils 的 barrel 用**相对路径** `./useMediaQuery`
 * 引它,alias 匹配的是请求字符串、匹配不到;NormalModuleReplacementPlugin 匹配的是
 * **解析后的绝对路径**,两种写法都能罩住。
 */
const PRO_UTILS_MEDIA_QUERY = /@ant-design[\\/]pro-utils[\\/]es[\\/]useMediaQuery[\\/]index\.js$/;

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // ── 构建时的类型检查:**只在 CI 的部署链上跳过**(2026-09-20)────────────────
  //
  // `next build` 默认会自己再跑一遍 tsc。实测那一遍要 **66 秒**(整个构建 220 秒),
  // 而 CI 的链是 `checks → db → deploy` 且 fail-closed —— `checks` 里**刚跑过**
  // 一次类型检查(22 秒,有 tsc 增量缓存所以更快),类型不过根本走不到部署这一步。
  // **同一件事做了两遍,第二遍纯属白烧。**
  //
  // ⚠️ **判据是环境变量,不是"一律跳过"**:
  //   · CI 部署链上 `CI_TYPECHECKED=1` → 跳过(前面那道闸已经查过);
  //   · **本地 `npm run build` 与任何没设这个变量的地方照常查** ——
  //     本地没有"前面那道闸",关掉就等于把类型错误留到运行时。
  //
  // 这与 `deploy.mjs` 的前置闸是同一条思路:把检查提前到破坏性动作之前做一次,
  // 而不是在每个环节各做一次。
  typescript: { ignoreBuildErrors: process.env.CI_TYPECHECKED === '1' },
  // ── 构建产物目录:默认 `.next`,可用 `NEXT_DIST_DIR` 挪走 ────────────────
  // **不设这个环境变量时行为与以前完全一致**(部署脚本、CI、日常开发都不用管)。
  //
  // 存在的理由:实机验收要跑一次真构建,而生产实例正开着并占着 `.next` ——
  // 在它跑着的时候 `npm run build` 会把 `.next` 弄成没有 BUILD_ID 的半成品,
  // 站点当场起不来(2026-08-03 实撞过一次)。于是「验收」和「别把线上搞挂」
  // 变成二选一,结果就是验收被跳过。
  // 有了它,验收实例可以 `NEXT_DIST_DIR=.next-verify npm run build` 建到别处,
  // 生产那份一个字节都不动。
  distDir: process.env.NEXT_DIST_DIR || '.next',
  output: 'standalone',
  poweredByHeader: false,
  experimental: {
    serverComponentsExternalPackages: ['@prisma/client', 'bcryptjs'],
  },
  webpack(config, { webpack }) {
    config.plugins.push(
      new webpack.NormalModuleReplacementPlugin(
        PRO_UTILS_MEDIA_QUERY,
        path.join(ROOT, 'vendor', 'pro-layout-breakpoint', 'useMediaQuery.js'),
      ),
    );
    return config;
  },
  async headers() {
    // ── HSTS 只在本站**真的**走 HTTPS 时才发(2026-07-30 改)──────────────────
    // 原注释写的是「HSTS only meaningful over HTTPS; harmless otherwise」——
    // **这个假设在 HTTP 部署上是错的,而且已经咬到人**:游戏方局域网联调时
    // 报 ERR_SSL_PROTOCOL_ERROR。HSTS 的语义是「这个主机今后一年只准用 HTTPS」,
    // 浏览器记住之后,**再输 http:// 也会被自己改写成 https://**,而我方端口没有
    // TLS —— 于是每次都失败,且**不会自愈**(清缓存、换标签页都没用,要手动删记录)。
    // 判据用既有的「站点地址」声明,不新增配置项:APP_URL 是 https 才发。
    // 生产接了 TLS(APP_URL=https://…)会照常发,安全等级不降。
    const servesTls = (process.env.APP_URL || '').startsWith('https://');

    // Baseline security headers for all responses.
    const securityHeaders = [
      { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'X-DNS-Prefetch-Control', value: 'off' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
      ...(servesTls
        ? [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }]
        : []),
    ];
    // ── Client Hints:让浏览器多报一点设备信息(2026-09-14,PO 要求显示机器型号)──
    //
    // 后台注单页要显示「这一局是在什么设备上打的」。光靠 User-Agent:
    //   · **安卓**机型码在 UA 里就有,Client Hints 只是更可靠;
    //   · **Windows 10 与 11 在 UA 里长得一模一样**(都自称 NT 10.0,微软没给新版本号),
    //     只有 `Sec-CH-UA-Platform-Version` 分得开;
    //   · **iPhone 拿不到型号** —— 苹果把它从 UA 抹掉了,而 **Safari 不支持 Client Hints**,
    //     所以这一条对 iPhone **一点帮助都没有**。别指望它,页面文案也不许假装知道。
    //
    // ⚠️ **`Accept-CH` 是「申请」不是「命令」**:浏览器可以不给(Safari 就不给),
    // 而且**要下一次请求才带上** —— 玩家第一次进站那一发是没有的。
    // 所以读侧必须能在**全都取不到**的情况下正常工作(`deviceModelLabel` 的入参全可选)。
    //
    // 只申请这三项:型号 / 平台 / 平台版本。**不申请高熵的 full-version-list、bitness、arch**
    // —— 那些对「这是什么设备」没有增量,只是多采一份可用于指纹追踪的数据。
    const clientHints = [
      { key: 'Accept-CH', value: 'Sec-CH-UA-Model, Sec-CH-UA-Platform, Sec-CH-UA-Platform-Version' },
      // 只在本站自己的页面上要,不跨站带出去(默认就是同源,写出来是为了让意图可读)
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), ch-ua-model=(self), ch-ua-platform-version=(self)' },
    ];

    return [{
      source: '/:path*',
      // `Permissions-Policy` 在两张表里都有 —— 后写的覆盖前面那条,
      // 所以 clientHints 那份必须**包含** securityHeaders 里原有的三项(camera/microphone/geolocation),
      // 否则加这个功能会顺手把那三项关闭声明弄丢。
      headers: [...securityHeaders, ...clientHints],
    }];
  },
};

export default nextConfig;
