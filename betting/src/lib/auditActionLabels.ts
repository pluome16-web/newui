// 审计动作(`AuditLog.action`)的**唯一登记表**:英文动作键 → 运营看得懂的中文名。
//
// 纯层:无 IO、无 `server-only`。审计页(客户端组件)直接引它渲染「操作」列与「动作」下拉,
// 详情渲染(`auditDetailSpec`)也从这里取名字 —— 动作的中文名只有这一份。
//
// ── 为什么有这张表(2026-09-21,战役「风控与审计整改」T31 · 盘点 #20)─────────────
// 审计页原来把库里的动作键原样显示(`user.adjust` / `payout.mark-paid`),
// 而运营要回答的是「谁调整了余额」,不是「谁做了 user.adjust」。全仓没有任何一张中文映射表。
//
// ── 加一个动作 = 只在这里加一行 ───────────────────────────────────────────────────
// `test/auditActionLabels.test.ts` 两个方向钉着:
//   ① 每个写审计的动作键都必须在这里(漏了红并点名 —— 新加的英文键不会悄悄以英文上线);
//   ② 这里的每个键都必须真有写入方(死键红,防表烂掉)。
// 扫描器在 `test/auditActionScan.ts`,它认得出的写法与「认不出、要登记」的间接写法都写在那里的头部。
//
// ── 两个后缀由表统一推导,不逐个登记 ─────────────────────────────────────────────
// `<动作>.rejected`(被拒的尝试,`writeRejectionAudit`)与 `<动作>.pending_approval`
// (转审批,`writePendingApprovalAudit`)只加后缀,所以只登记**基础动作**:
// 「人工调整余额」→「人工调整余额(被拒)」「人工调整余额(待审批)」。
//
// ── 用词约定(同一类动作用词一致)──────────────────────────────────────────────
// 玩家自己做的写「玩家……」,操作员做的写「操作员……」或直接写动作;
// 「新建 / 修改 / 删除」三个词固定;开关类写「开放 / 关闭」;不写 markdown 记号。

/** 被拒的尝试的后缀(与 `audit.ts#writeRejectionAudit` 同值,由 `test/auditActionLabels.test.ts` 钉着)。 */
export const AUDIT_REJECTED_SUFFIX = '.rejected';
/** 转审批的后缀(与 `audit.ts#writePendingApprovalAudit` 同值)。 */
export const AUDIT_PENDING_SUFFIX = '.pending_approval';

export const AUDIT_ACTION_LABELS: Readonly<Record<string, string>> = {
  // ── 登录与账号安全 ─────────────────────────────────────────────────────────
  'admin.login': '操作员登录',
  'admin.login_locked': '操作员登录被锁定',
  'admin.2fa.enable': '操作员开启两步验证',
  'admin.2fa.disable': '操作员关闭两步验证',
  'operator.2fa_reset': '重置操作员两步验证',
  'security.operator2fa_platform_change': '修改后台两步验证平台总开关',
  'security.operator2fa_tenant_change': '修改租户后台两步验证设置',
  'operator.create': '新建操作员',
  'operator.update': '修改操作员',
  'operator.delete': '删除操作员',
  'operator.password_change': '操作员修改密码',
  'role.create': '新建角色',
  'role.update': '修改角色',
  'role.delete': '删除角色',
  '2fa.enable': '玩家开启两步验证',
  '2fa.disable': '玩家关闭两步验证',
  '2fa.recovery_codes.regenerate': '玩家重新生成恢复码',
  'user.password_change': '玩家修改登录密码',
  'user.payment_pw_set': '玩家设置支付密码',
  'user.payment_pw_change': '玩家修改支付密码',
  'user.sessions_revoke_others': '玩家踢出其他登录设备',
  'demo.login': '演示账号一键登录',
  'demo_mode.update': '修改演示模式设置',
  'user.username_change': '玩家修改用户名',
  'email.verified': '玩家邮箱验证通过',
  'email.changed': '玩家更换绑定邮箱',
  'password.reset.requested': '玩家申请找回密码',
  'password.reset.completed': '玩家找回密码完成',

  // ── 玩家管理 ───────────────────────────────────────────────────────────────
  'user.ban': '封禁玩家',
  'user.unban': '解封玩家',
  'user.adjust': '人工调整余额',
  'user.setTags': '修改玩家标签',
  'user.bulkTag': '批量添加玩家标签',
  'user.setTelegram': '修改玩家 Telegram',
  'user.revealEmail': '查看会员完整邮箱',
  'member_ledger.export': '导出会员账变',
  'game_report.export': '导出游戏报表',
  'user.funds_hold.enter': '玩家进入资金保护态',
  'user.funds_hold.reinforce': '玩家资金保护态追加原因',
  'user.funds_hold.release': '解除玩家资金保护态',
  'user.funds_hold.auto_clear': '玩家资金保护态自动解除',
  'promo_boost.revoke': '撤销玩家活动加成',
  'promo_hold.release': '解除玩家活动提现限制',
  'profile.config.save': '保存用户画像配置',
  'profile.recalc': '重算用户画像',
  'scoring.config.save': '保存用户评分配置',
  'scoring.recalc': '重算用户评分',
  'scoring.dist.rebuild': '重建评分分布',
  'scoring.l4.approve': '批准评分 L4 档',

  // ── 充值与入账 ─────────────────────────────────────────────────────────────
  'deposit.credit': '确认充值到账',
  'deposit.manualCredit': '手工补记充值(人工入账)',
  'deposit.reverse': '充值冲正',
  'deposit.sgpayRequery': '向通道反查充值',
  'deposit.inflowClaim': '不明来款认领给玩家入账',
  // 'settlement.import' 只作为「在途审批单执行时被拒」的基名保留(见 auditManualDepositRefusal,
  // 实际落库是 'settlement.import.rejected')——结算导入已于 T5(战役「对账优化」,2026-09-25)
  // 改只读核对,新提交不会再走这条,成功那条改叫 'settlement.statement.imported'。
  // 'settlement.credit' · 'settlement.import.failed' 已随 `runSettlementImport` 一并删除(死键清理)。
  'settlement.import': '结算文件批量入账',
  'settlement.statement.imported': '结算文件只读核对',
  'bonus.cancel': '取消奖金',
  'recon.sweepAck': '确认归集记录',
  'recon.sweepRescan': '重新扫描归集',
  // 对账差错台(T3,战役「对账优化」)状态机迁移留痕(§4.2)。review_requested/review_rejected
  // 归 T30(本单没有接口能触发它们,登记表只收本单实际会写的动作)。
  'recon.exception.opened': '建立差错单',
  'recon.exception.claimed': '认领差错单',
  'recon.exception.released': '放弃认领差错单',
  'recon.exception.reassigned': '转派差错单',
  'recon.exception.closed': '关闭差错单',
  'recon.exception.autocleared': '差错单系统自愈',
  'recon.exception.reopened': '重开差错单',
  'recon.exception.review_requested': '提交差错单复核',
  'recon.exception.review_rejected': '差错单复核未通过,退回处理中',
  'recon.exception.parked': '不明来款挂账',
  'recon.exception.unparked': '不明来款取消挂账',
  'recon.exception.park_escalated': '不明来款挂账满 90 天升为严重',
  'recon.exception.inflow_claim_submitted': '不明来款认领提交审批',
  'recon.exception.inflow_claim_close_failed': '不明来款已入账但关单失败',
  // 差错台评论(T4):运营在详情抽屉留言,只追加、不改删。
  'recon.exception.note': '差错单添加评论',
  // 客服代玩家建单(T19b,战役「对账优化」):建新单 / 并进已有未关闭的同一笔(不另建,只加笔记)。
  'recon.exception.support_reported': '客服代玩家报充值未到账(建单)',
  'recon.exception.support_merged': '客服代玩家报充值未到账(并进已有差错单)',
  // 人工配对(T34,战役「对账优化」)。成功走 `writeAudit` 直写 `.matched`;拒绝走
  // `writeRejectionAudit(action: 'recon.exception.match', …)`,落库时自动带 `.rejected` 后缀
  // (与下面 `withdrawal.address_block` 同一惯例:登记的是被拒尝试的基础动作,不是拒绝本身)。
  'recon.exception.matched': '差错单人工配对成功',
  'recon.exception.match': '差错单人工配对',
  // 差错单私有附件(T33,战役「对账优化」):上传与评论同一事务落盘;查看只读、不改数据。
  'recon.attachment.uploaded': '上传差错单附件',
  'recon.attachment.viewed': '查看差错单附件',
  // 差错台熔断记录 · 放行 / 重跑(T8a 第③段,战役「对账优化」)。
  'recon.circuitBreak.release': '放行熔断的建单批次',
  'recon.circuitBreak.rerun': '重跑熔断窗口的取数与判定',
  // 对账历史回补(T9c 第②段,战役「对账优化」):发起 / 取消回补任务(不审批,回补不动钱)。
  'recon.backfill.start': '发起对账历史回补',
  'recon.backfill.cancel': '取消对账历史回补',
  // 商户出金登记(T10e,战役「对账优化」):登记 · 审批通过后生效 · 同单号重登 / 提交审批失败时旧行作废让位。
  'recon.merchantWithdrawal.registered': '登记商户出金',
  'recon.merchantWithdrawal.confirmed': '商户出金登记生效',
  'recon.merchantWithdrawal.voided': '作废商户出金登记',
  'fiatpay.sgpay.save': '保存 SGPay 通道配置',
  'sgpay.callback.badSign': '通道回调验签失败',
  'sgpay.callback.configBroken': '通道回调时配置损坏',
  'sgpay.callback.creditRejected': '通道回调入账被拒',
  'sgpay.callback.duplicateArrival': '通道回调重复到账',
  'sgpay.callback.ipRejected': '通道回调来源 IP 不在白名单',
  'sgpay.callback.midMismatch': '通道回调商户号不符',
  // 金额不符唯一出口(T10b,战役「对账优化」):入账当场发现实付≠下单额 · 出口打标 / 建差错单失败的信号。
  'sgpay.credit.amountMismatch': '通道入账金额与下单额不符',
  'sgpay.mismatch.raiseFailed': '金额不符建差错单失败(待巡检补建)',

  // ── 提现与出款 ─────────────────────────────────────────────────────────────
  'withdrawal.approve': '提现审核通过',
  'withdrawal.reject': '提现驳回',
  'payout.sent': '提现已打款',
  'payout.fail': '提现打款失败并退回',
  'payout.retry': '提现重新打款',
  'payout.mark-paid': '存疑提现标记已付',
  'payout.stalled': '提现打款重试耗尽',
  'payout.recover.failed': '提现打款认领失败',
  'payout.recover.skipped': '提现打款认领跳过',
  'payout.disputed': '提现转账被两单争用(存疑)',
  'payout.dispute.refund': '存疑提现核实并退回',
  'payout.dispute.repoint': '存疑提现改指新交易哈希',
  'withdrawal.address_block': '提现命中收款地址黑名单',
  'withdrawal.address_block.add': '收款地址加入黑名单',
  'withdrawal.address_block.remove': '收款地址移出黑名单',

  // ── 收款托管与币种 ─────────────────────────────────────────────────────────
  'custody.setXpub': '设置收款公钥(xpub)',
  'custody.verify': '验证收款地址归属',
  'custody.setDepositChains': '设置开放充值的链',
  'custody.setPayoutNetworks': '设置出款网络',
  'custody.setRpc': '设置链节点 RPC',
  'custody.setSweepAlert': '设置待归集提醒线',
  'custody.setTronApiKey': '设置 Tron API 密钥',
  'custody.setTronScanApiKey': '设置 TronScan 第三方取数密钥',
  'custody.setEtherscanApiKey': '设置 Etherscan 第三方取数密钥',
  'custody.setPayoutMode': '设置出款模式',
  'custody.setTreasury': '设置国库地址',
  'custody.setMinDeposit': '设置最小充值金额',
  'custody.setPayoutSecret': '设置出款签名器密钥',
  'platform.token.enable': '开放币种充值',
  'platform.token.disable': '关闭币种充值',
  'platform.token.setPayout': '设置币种出款',

  // ── 审批 ───────────────────────────────────────────────────────────────────
  'approval.submit': '提交审批申请',
  'approval.approve': '审批通过',
  'approval.reject': '审批驳回',
  'approval.cancel': '撤销审批申请',
  'approval.cancelScoped': '批量撤销审批申请',
  'approval.executed': '审批通过后已执行',
  'approval.failed': '审批执行失败',
  'approval.expired': '审批申请已过期',
  'approval.interrupted': '审批执行中断',
  'approval.config': '修改审批设置',
  'approval.solo_relax_exit': '单人放松管控(防锁死出口)',

  // ── 租户设置(租户后台 / 平台后台)──────────────────────────────────────────
  'tenant.update': '修改租户设置',
  'tenant.limits.update': '修改资金限额与风控设置',
  'tenant.config': '平台修改租户基础配置',
  'tenant.create': '新建租户',
  'tenant.status': '变更租户状态',
  'tenant.domain_add': '添加租户域名',
  'tenant.domain_remove': '移除租户域名',
  'tenant.game_allow': '开放租户游戏',
  'tenant.game_allow_bulk': '批量开放租户游戏',
  'tenant.game_deny_bulk': '批量关闭租户游戏',
  'tenant.logo.set': '上传租户 Logo',
  'tenant.logo.clear': '清除租户 Logo',
  'tenant.referral_rate.dropped_unknown': '保存时丢弃了不存在的推广比例行',
  'tenant.referral_turnover.started': '推广佣金新规则起算',
  'tenant.venue_margin.dropped_auto': '保存时丢弃了自动取值场馆的利润空间',
  'provider_integration.update': '修改三方供应商接入配置',
  'provider_integration.env_migrated': '三方供应商接入配置从环境变量迁入',
  'eh_demo.switch': '切换演示厅开关',
  'mail.config.saved': '保存邮件配置',
  'mail.send.failed': '邮件发送失败',
  'support.config.saved': '保存客服配置',
  'support.data_denied': 'AI 客服取数被拒绝',
  'llm.provider.set': '设置 AI 服务商',
  'llm.key.set': '设置 AI 密钥',
  'llm.key.replace': '更换 AI 密钥',
  'llm.key.clear': '清除 AI 密钥',
  'llm.caps.set': '设置 AI 用量上限',

  // ── 六合彩 ─────────────────────────────────────────────────────────────────
  'lottery.createDraws': '建立六合彩期次',
  'lottery.saveConfig': '保存六合彩赔率与限额',
  'lottery.setDrawOdds': '修改六合彩本期赔率',
  'lottery.setDrawOdds.voided': '六合彩本期赔率修改作废',
  'lottery.publish': '六合彩确认开盘',
  'lottery.close': '六合彩封盘',
  'lottery.reschedule': '修改六合彩期次(改期 / 重开投注)',
  'lottery.enter': '录入六合彩开奖号码',
  'lottery.review': '复核六合彩开奖号码',
  'lottery.reject': '驳回六合彩开奖录入',
  'lottery.void': '六合彩期次作废',
  'lottery.void.note': '六合彩作废补充说明',
  'lottery.void.request': '申请作废六合彩期次',
  'lottery.void.withdraw': '撤回六合彩作废申请',
  'lottery.void.reject': '驳回六合彩作废申请',
  'lottery.history.import': '导入六合彩历史开奖',
  'lottery.history.update': '修改六合彩历史开奖',
  'lottery.history.delete': '删除六合彩历史开奖',
  'lottery.rules.save': '保存六合彩玩法说明',
  'lottery.rules.clear': '清除六合彩玩法说明',

  // ── 游戏与分类 ─────────────────────────────────────────────────────────────
  'game.publish': '游戏上架',
  'game.unpublish': '游戏下架',
  'game.bulk-publish': '批量上架游戏',
  'game.bulk-unpublish': '批量下架游戏',
  'game.home_feature': '设为首页主推游戏',
  'game.home_unfeature': '取消首页主推游戏',
  'game.platform_enable': '平台启用游戏',
  'game.platform_disable': '平台停用游戏',
  'game.delist_confirm': '确认游戏下线',
  'game.delist_revoke': '撤销游戏下线',
  'game.category_assign': '设置游戏分类',
  'game.category_clear': '清除游戏分类',
  'game.category_override': '本站覆盖游戏分类',
  'game.category_override_clear': '清除游戏分类覆盖',
  'game.bulk-category_assign': '批量设置游戏分类',
  'game.bulk-category_override': '批量覆盖游戏分类',
  'game.subcategory_create': '新建二级分类',
  'game.subcategory_update': '修改二级分类',
  'game.subcategory_delete': '删除二级分类',
  'game.subcategory_assign': '游戏加入二级分类',
  'game.subcategory_unassign': '游戏移出二级分类',
  'game.image_set_default': '设置游戏默认图',
  'game.image_clear_default': '清除游戏默认图',
  'game.image_set_override': '设置游戏本站图',
  'game.image_clear_override': '清除游戏本站图',
  'game.vendor_image_set_override': '设置厂商本站图',
  'game.vendor_image_clear_override': '清除厂商本站图',
  'game.vendor_override': '修改厂商显示',
  'game.vendor_override_clear': '清除厂商显示修改',
  'game_category.create': '新建游戏分类',
  'game_category.update': '修改游戏分类',
  'game_category.delete': '删除游戏分类',
  'game_category.override': '修改分类本站显示',
  'game_category.home_visibility': '修改分类首页显示',
  'game_category.override_clear': '清除分类本站修改',
  'game.turnoverCoef.set': '设置游戏打码系数',
  'venue.turnoverCoef.set': '设置场馆打码系数',
  'game.wagerRules.set': '设置游戏打码规则',
  'rebate.venue_create': '新建返水场馆',
  'rebate.venue_update': '修改返水场馆',
  'rebate.venue_delete': '删除返水场馆',
  'rounds.export': '导出注单',
  'audit.export': '导出审计日志',
  'provider.daily.repull': '重新拉取供应商日对账单',
  'provider.daily.resolve': '处理供应商日对账差异',
  'provider.pending.void': '作废供应商未结算局',
  'provider.settlement.dispute': '对供应商结算提出争议',
  'provider.settlement.mark': '标记供应商结算',
  'provider.settlement.export': '导出供应商成本分摊',

  // ── 营销与内容 ─────────────────────────────────────────────────────────────
  'promo_rule.create': '新建营销活动',
  'promo_rule.save': '保存营销活动',
  'promo_rule.display': '修改营销活动展示',
  'promo_rule.transition': '变更营销活动状态',
  'promo_rule.submit_confirm': '确认提交营销活动',
  'promo_rule.ai_draft': 'AI 起草营销活动',
  'promo_rule.invoke_grant': '手动触发活动发放',
  'promo.application.submit': '玩家提交活动申请',
  'promo.application.reject': '驳回活动申请',
  'reward_budget.set': '设置奖励预算',
  'reward_budget.set_rule': '设置活动预算',
  'banner.create': '新建 Banner',
  'banner.update': '修改 Banner',
  'banner.delete': '删除 Banner',
  'announcement.create': '新建公告',
  'announcement.update': '修改公告',
  'announcement.delete': '删除公告',
  'notification.send': '发送站内信',
  'notification.segmentSend': '按人群发送站内信',

  // ── 风控 ───────────────────────────────────────────────────────────────────
  'risk.resolve': '处理风控告警',
  'risk.notify': '风控提醒玩家',
  'risk.scan': '手动触发风控扫描',
};

/** 登记表里的键清单(给守卫与下拉用)。 */
export const AUDIT_ACTION_KEYS: readonly string[] = Object.keys(AUDIT_ACTION_LABELS);

function registered(key: string): boolean {
  // 原型链上的名字(`constructor` / `toString`)不许被当成「已登记」。
  return Object.prototype.hasOwnProperty.call(AUDIT_ACTION_LABELS, key);
}

/**
 * 拆出后缀:`user.adjust.rejected` → `{ base: 'user.adjust', suffix: '.rejected' }`。
 * **只在整键没登记时才拆** —— 一个键本身就以后缀结尾又登记了(今天没有)按它自己算。
 */
function splitSuffix(action: string): { base: string; kind: 'rejected' | 'pending' | null } {
  if (registered(action)) return { base: action, kind: null };
  if (action.endsWith(AUDIT_REJECTED_SUFFIX)) return { base: action.slice(0, -AUDIT_REJECTED_SUFFIX.length), kind: 'rejected' };
  if (action.endsWith(AUDIT_PENDING_SUFFIX)) return { base: action.slice(0, -AUDIT_PENDING_SUFFIX.length), kind: 'pending' };
  return { base: action, kind: null };
}

/** 这个动作(含两个后缀的推导形态)登记过吗? */
export function isRegisteredAuditAction(action: string): boolean {
  return registered(splitSuffix(action).base);
}

/** 没登记的动作显示成什么:说清「表里没有」,并带原键(运营拿着去问)。 */
export function unregisteredAuditActionText(action: string): string {
  return `未登记的动作(${action})`;
}

/**
 * 动作的中文名。**永远返回非空的人话**:登记过的给中文名(带后缀的加「(被拒)」「(待审批)」),
 * 没登记的(库里的老动作 / 别处新加还没来登记的)给兜底文案,不显示成裸英文、也不显示成空白。
 */
export function auditActionLabel(action: string): string {
  const { base, kind } = splitSuffix(action);
  if (!registered(base)) return unregisteredAuditActionText(action);
  const name = AUDIT_ACTION_LABELS[base];
  if (kind === 'rejected') return `${name}(被拒)`;
  if (kind === 'pending') return `${name}(待审批)`;
  return name;
}

/** 「动作」下拉的选项:显示「中文名(英文键)」,值仍是英文键(接口按它精确匹配)。 */
export function auditActionOptions(actions: readonly string[]): { label: string; value: string }[] {
  return actions.map((a) => ({ label: isRegisteredAuditAction(a) ? `${auditActionLabel(a)}(${a})` : a, value: a }));
}

// ── 对象类型(`AuditLog.targetType`)的**唯一登记表**(2026-09-21,战役「风控与审计整改」T-tw78 #1)──
//
// 对象类型下拉原来把库里的原始英文字面量直接摆出来,而全仓写库时**同一个对象大小写不一致**
// (`targetType: 'tenant'` 与 `targetType: 'Tenant'` 都在写,`ApprovalRequest`/`User`/`Transaction`
// 这类甚至只有帕斯卡写法)——下拉里因此出现一堆看起来像同一样东西的重复项,运营选哪个都只筛到一半。
//
// **判定口径**(与动作键那张表同一个模式,`normalizeTargetType` 只做大小写归一,不改语义):
// ① 下拉按归一化(小写)去重,值也是归一化后的小写键;
// ② 后台按归一化(不区分大小写)匹配 `targetType`(见 `adminAuditList.ts#filtersOf`);
// ③ 「对象」列与 CSV「对象类型」列都显示中文名,同一份登记表;
// ④ 没登记的类型**不静默留白**,回落「未登记的类型(原文)」,带着原始拼写方便运营去问。
//
// 「对象名称」(id → 可读名字,如把一串用户 id 解出用户名)**明确不在这一单范围内** ——
// 这次只做「类型」这一层的中文化,详情列已经有专门渲染各动作详情的 `auditDetailSpec`。
//
// `test/auditTargetTypeLabels.test.ts` 扫全仓 `targetType: '...'` 字面量,钉住「每个真实写过的
// 类型(排除 `orderBy: { targetType: 'asc' }` 这个 Prisma 排序方向的同名假阳性)都在这里登记过」。

/** 归一化:大小写不敏感,统一收成小写。首尾空白一并清掉(防止手抄带空格的脏值)。 */
export function normalizeTargetType(t: string): string {
  return t.trim().toLowerCase();
}

export const AUDIT_TARGET_TYPE_LABELS: Readonly<Record<string, string>> = {
  announcement: '公告',
  approvalrequest: '审批申请',
  audit: '审计导出',
  banner: 'Banner(首页横幅)',
  blocked_withdrawal_address: '收款地址黑名单',
  bonusgrant: '奖金发放',
  chaintoken: '链上币种',
  deposit: '充值单',
  depositaddress: '充值地址',
  depositorder: '充值订单',
  game: '游戏',
  game_category: '游戏分类',
  game_subcategory: '游戏二级分类',
  lotterydraw: '六合彩期次',
  lotteryhistorydraw: '六合彩历史开奖',
  lotteryruledoc: '六合彩玩法说明',
  merchantwithdrawalregistration: '商户出金登记',
  notification: '站内信',
  operator: '操作员',
  promoapplication: '活动申请',
  promorule: '营销活动',
  providerdailystatement: '供应商日对账单',
  providerintegration: '三方供应商接入配置',
  providersettlement: '供应商结算',
  providertransaction: '供应商交易/注单',
  rebate_venue: '返水场馆',
  report: '报表导出',
  reconbackfilljob: '对账历史回补任务',
  reconcircuitbreak: '差错台熔断记录',
  reconexception: '差错单',
  rewardbudget: '奖励预算',
  riskflag: '风控标记',
  role: '角色',
  rounds: '游戏注单导出',
  settlement: '结算批次',
  sweeprecord: '归集记录',
  systemstate: '系统状态',
  tenant: '租户',
  transaction: '交易/提现单',
  user: '玩家',
  vendor: '游戏厂商',
} as const;

function registeredTargetType(normalized: string): boolean {
  return Object.prototype.hasOwnProperty.call(AUDIT_TARGET_TYPE_LABELS, normalized);
}

/** 这个对象类型(任意大小写)登记过吗? */
export function isRegisteredTargetType(t: string): boolean {
  return registeredTargetType(normalizeTargetType(t));
}

/** 没登记的类型显示成什么:说清「表里没有」,并带**原始拼写**(不是归一化后的)方便运营去问。 */
export function unregisteredAuditTargetTypeText(t: string): string {
  return `未登记的类型(${t})`;
}

/** 对象类型的中文名。永远返回非空人话 —— 登记过给中文名,没登记的给兜底文案(带原文),不给空白也不给裸英文。 */
export function auditTargetTypeLabel(t: string): string {
  const norm = normalizeTargetType(t);
  return registeredTargetType(norm) ? AUDIT_TARGET_TYPE_LABELS[norm] : unregisteredAuditTargetTypeText(t);
}

/**
 * 「对象类型」下拉的选项:按归一化(小写)**去重**,值是归一化后的键(接口按它做不区分大小写匹配)。
 * 同一个归一化键出现多种大小写拼法时,只留第一次遇到的原始拼写用于未登记时的兜底文案。
 */
export function auditTargetTypeOptions(types: readonly string[]): { label: string; value: string }[] {
  const seen = new Map<string, string>();
  for (const t of types) {
    const norm = normalizeTargetType(t);
    if (!seen.has(norm)) seen.set(norm, t);
  }
  return [...seen.entries()].map(([norm, original]) => ({
    label: registeredTargetType(norm) ? AUDIT_TARGET_TYPE_LABELS[norm] : unregisteredAuditTargetTypeText(original),
    value: norm,
  }));
}
