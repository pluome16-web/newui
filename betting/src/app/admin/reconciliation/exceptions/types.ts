/**
 * 差错台页面(T4)的客户端类型 —— 接口响应经 `jsonOk` 序列化后的形状
 * (BigInt → string、Date → ISO 串,见 `src/lib/api.ts` 的 `JsonSafe`)。
 */
export interface ReconExceptionRow {
  id: string; tenantId: string;
  source: 'SYSTEM' | 'SUPPORT' | 'MANUAL';
  status: string;
  severity: 'CRITICAL' | 'NORMAL';
  dimension: string; kind: string; dedupeKey: string;
  orderId: string | null; withdrawalId: string | null; sweepId: string | null;
  settlementLineId: string | null; journalEntryId: string | null; accountId: string | null;
  chainRef: string | null; windowDay: string | null; playerId: string | null;
  oursSnapshot: unknown; theirsSnapshot: unknown;
  diffMinor: string | null; diffUsdCents: string | null; diffUnit: string | null;
  firstSeenAt: string; lastSeenAt: string; seenCount: number;
  dueAt: string; escalationLevel: number; notifiedAt: string | null;
  version: number; assigneeId: string | null; claimedAt: string | null;
  closeReason: string | null; closeNote: string | null; closedBy: string | null; closedAt: string | null;
  reviewApprovalId: string | null; unrecoveredMinor: string | null; unrecoveredUsdCents: string | null;
  carriedFrom: string | null; parkedSince: string | null; createdAt: string; updatedAt: string;
}

/** 附件元信息(不带内容,T33 第②段)。 */
export interface ReconAttachmentMetaRow { id: string; fileName: string; mimeType: string; sizeBytes: number }

export interface ReconNoteRow {
  id: string; tenantId: string; exceptionId: string;
  authorId: string | null; kind: string; body: string;
  attachments: ReconAttachmentMetaRow[];
  createdAt: string;
}

export interface ReconOperatorOption { id: string; label: string }
