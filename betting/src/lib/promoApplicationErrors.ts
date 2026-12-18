import { DomainError } from './domainError';

/**
 * 活动发放申请的业务拒绝。**必须是 `DomainError` 的子类,不许抛裸 `Error`** ——
 * 裸 Error 会被接口层当成未预期异常 → HTTP 500 + 一句与事实无关的「服务器错误」,
 * 而真实原因(「这张申请已超过 7 天无人审核,已作废」)被吞掉。
 *
 * 单独一个文件是因为 `promoApplications` 与 `promoApplicationExec` 都要抛它,
 * 而那两个文件刻意不互相 import(见 `promoApplicationExec` 文件头的 import 环)。
 */
export class PromoApplicationError extends DomainError {}
