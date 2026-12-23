import type { SupabaseClient } from "@supabase/supabase-js";
import { contractSendDetail, effectiveContractStatus } from "@/lib/contracts/build";
import { defaultTemplateInput } from "@/lib/contracts/default-template";
import { computeContractHash } from "@/lib/contracts/hash";
import { encryptCredential, maskCredential, revealCredential } from "@/lib/crypto/secrets";
import {
  applicationLinkAvailability,
  applicationNotes,
  generateApplicationToken,
} from "@/lib/domain/application";
import {
  billingDateInMonth,
  calcInvoiceTotals,
  computeNextBillingDate,
  effectiveStatus,
  nextInvoiceNumber,
  normalizeStoreCount,
  normalizeStoreTiers,
  recurringBillingCutoff,
  subscriptionItems,
} from "@/lib/domain/calculations";
import {
  CONTRACT_CODE_MAX_ATTEMPTS,
  DEV_SCHEDULE_PRIORITY_MAX,
  DEV_SCHEDULE_PRIORITY_MIN,
  computeDevExecution,
  devIssueExecutionLabels,
  devNotificationRecipients,
  isProductAdmin,
  normalizeRoles,
} from "@/lib/domain/constants";
import { computeDashboardMetrics } from "@/lib/domain/metrics";
import { referralNotes, referralReward } from "@/lib/domain/referral";
import {
  applyChecklistToggles,
  defaultChecklist,
  initialStageFor,
  legacyProgressFrom,
  mergeChecklist,
  normalizeStage,
} from "@/lib/domain/onboarding";
import { missingStandardPlans } from "@/lib/domain/standard-plan";
import type {
  Activity,
  Agency,
  AgencyCommission,
  AgencyMember,
  AppNotification,
  Application,
  ApplicationLink,
  ApplicationStatus,
  BankTransaction,
  Contract,
  ContractEvent,
  ContractParty,
  ContractTemplate,
  ContractTerms,
  ContractWithCustomer,
  Customer,
  CustomerOnboarding,
  CustomerStatus,
  DataDeletionLog,
  DeletableEntity,
  DeletedRecord,
  DashboardMetrics,
  DevApprovalDecision,
  DevIssue,
  DevIssueApproval,
  DevIssueAttachment,
  DevIssueExecution,
  DevIssueReply,
  DevScheduleItem,
  DevScheduleLinkedIssue,
  DirectDebitBatch,
  DirectDebitMandate,
  Invoice,
  InvoiceItem,
  InvoiceRevision,
  InvoiceStatus,
  InvoiceType,
  InvoiceWithCustomer,
  MarketingService,
  NotificationType,
  Organization,
  Payment,
  PaymentMethod,
  Plan,
  Referral,
  ReferralLink,
  ReferralStatus,
  Role,
  StoreTier,
  Subscription,
  UserProfile,
} from "@/lib/domain/types";
import { formatJPY, genId, toISODate } from "@/lib/utils";
import type {
  ActorRef,
  AgencyCommissionInput,
  AgencyInput,
  AgencyMemberInput,
  ApplicationCredentials,
  ApplicationInput,
  ApplicationLinkInput,
  ApplicationLinkState,
  BankRowInput,
  BatchResultInput,
  ContractActionResult,
  ContractEventInput,
  ContractFilter,
  ContractInput,
  ContractSendParams,
  ContractSignParams,
  ContractTemplateInput,
  CreateAccountInput,
  CustomerInput,
  DevIssueAttachmentInput,
  DevIssueFilter,
  DevIssueInput,
  DevIssueReplyInput,
  DevIssueUpdateInput,
  DevScheduleItemInput,
  DevScheduleItemUpdateInput,
  InvoiceFilter,
  InvoiceInput,
  InvoiceItemsUpdateInput,
  MandateInput,
  MarketingServiceInput,
  OnboardingUpdateInput,
  OrganizationInput,
  PaymentInput,
  PlanInput,
  ReferralInput,
  ReferralLinkInput,
  ReferralRewardInput,
  ReferralUpdateInput,
  Repository,
  SubscriptionInput,
  SubscriptionUpdateInput,
} from "../repository";
import { applicationLinkSettings, type ApplicationLinkSettings } from "../application-link";
import { mergeMandate } from "../mandate";
import { mergeMarketingService } from "../marketing";
import { normalizeItemInputs } from "../invoice-items";
import { invoiceEditBlockedReason } from "@/lib/domain/invoice-edit";
import { normalizeFiscalYearEndMonth, normalizeServiceMonth } from "@/lib/domain/revenue";

/* eslint-disable @typescript-eslint/no-explicit-any */

const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

// ---- row -> domain mappers ----

function mapOrg(r: any): Organization {
  return {
    id: r.id,
    name: r.name,
    postalCode: r.postal_code ?? "",
    address: r.address ?? "",
    tel: r.tel ?? "",
    email: r.email ?? "",
    registrationNumber: r.registration_number ?? "",
    bankName: r.bank_name ?? "",
    bankBranch: r.bank_branch ?? "",
    bankBranchCode: r.bank_branch_code ?? "",
    bankAccountType: r.bank_account_type ?? "普通",
    bankAccountNumber: r.bank_account_number ?? "",
    bankAccountHolder: r.bank_account_holder ?? "",
    invoicePrefix: r.invoice_prefix ?? "INV",
    defaultTaxRate: Number(r.default_tax_rate ?? 0.1),
    logoText: r.logo_text ?? "S1",
    fiscalYearEndMonth: normalizeFiscalYearEndMonth(r.fiscal_year_end_month),
  };
}

function mapCustomer(r: any): Customer {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    kana: r.kana ?? "",
    contactName: r.contact_name ?? "",
    email: r.email ?? "",
    phone: r.phone ?? "",
    postalCode: r.postal_code ?? "",
    address: r.address ?? "",
    paymentMethod: r.payment_method,
    status: r.status,
    assignee: r.assignee ?? "",
    notes: r.notes ?? "",
    createdAt: r.created_at,
    agencyId: r.agency_id ?? null,
    agencyMemberId: r.agency_member_id ?? null,
    // agency_deal_type 列は移行(0023)で追加される。未適用でも読み込みは落とさない。
    agencyDealType: r.agency_deal_type ?? null,
    // referred_by_customer_id 列は移行(0022)で追加される。未適用でも読み書きは落とさない。
    referredByCustomerId: r.referred_by_customer_id ?? null,
  };
}

function mapAgency(r: any): Agency {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    contactName: r.contact_name ?? "",
    email: r.email ?? "",
    phone: r.phone ?? "",
    address: r.address ?? "",
    defaultDealType: r.default_deal_type ?? "referral",
    commissionRate: Number(r.commission_rate ?? 0),
    notes: r.notes ?? "",
    active: r.active ?? true,
    createdAt: r.created_at,
  };
}

function mapAgencyCommission(r: any): AgencyCommission {
  return {
    id: r.id,
    agencyId: r.agency_id,
    agencyMemberId: r.agency_member_id ?? null,
    customerId: r.customer_id,
    invoiceId: r.invoice_id ?? null,
    dealType: r.deal_type,
    baseAmount: Number(r.base_amount ?? 0),
    rate: Number(r.rate ?? 0),
    amount: Number(r.amount ?? 0),
    paidAt: r.paid_at ?? null,
    note: r.note ?? "",
    createdAt: r.created_at,
  };
}

function mapAgencyMember(r: any): AgencyMember {
  return {
    id: r.id,
    agencyId: r.agency_id,
    name: r.name,
    email: r.email ?? "",
    active: r.active ?? true,
    createdAt: r.created_at,
  };
}

function mapMandate(r: any): DirectDebitMandate {
  return {
    id: r.id,
    customerId: r.customer_id,
    bankName: r.bank_name ?? "",
    branchName: r.branch_name ?? "",
    branchCode: r.branch_code ?? "",
    accountType: r.account_type ?? "普通",
    accountNumber: r.account_number ?? "",
    accountHolderKana: r.account_holder_kana ?? "",
    status: r.status,
    registeredAt: r.registered_at ?? null,
    formSentOn: r.form_sent_on ?? null,
    formReceivedOn: r.form_received_on ?? null,
    nssSubmittedOn: r.nss_submitted_on ?? null,
    debitStartMonth: r.debit_start_month ?? null,
    nssCustomerNumber: r.nss_customer_number ?? "",
    note: r.note ?? "",
  };
}

function mapMarketingService(r: any): MarketingService {
  return {
    id: r.id,
    customerId: r.customer_id,
    status: r.status,
    appliedOn: r.applied_on ?? null,
    startedOn: r.started_on ?? null,
    endedOn: r.ended_on ?? null,
    initialFee: Number(r.initial_fee ?? 0),
    monthlyMinimum: Number(r.monthly_minimum ?? 0),
    feeRate: Number(r.fee_rate ?? 0),
    note: r.note ?? "",
    createdAt: r.created_at,
    updatedAt: r.updated_at ?? r.created_at,
  };
}

/**
 * marketing_services テーブルが無い(DB の更新 0024 が未適用)ときのエラーか。
 * 0024 を適用する前にアプリを更新しても、申込一覧・顧客の画面が開けるようにするため。
 */
function isMissingTable(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    /relation "?(public\.)?marketing_services"? does not exist|could not find the table/i.test(error.message ?? "")
  );
}

/** 列が無い(DB の更新が未適用)ときのエラーか */
function isMissingColumn(error: { code?: string; message?: string } | null | undefined, column: string): boolean {
  if (!error) return false;
  return (
    (error.code === "42703" || error.code === "PGRST204") && (error.message ?? "").includes(column)
  );
}

/** 定期契約に写す店舗数による割引(空なら null = 割引なし) */
function subscriptionTiers(tiers: unknown): StoreTier[] | null {
  const list = normalizeStoreTiers(tiers);
  return list.length > 0 ? list : null;
}

const VOLUME_MIGRATION_NOTICE =
  "店舗数による割引を使うには、DB の更新（supabase/migrations/0025_volume_pricing_invoice_revisions.sql）を適用してください";

const ACCOUNTING_MIGRATION_NOTICE =
  "決算月を保存するには、DB の更新（supabase/migrations/0026_accounting_ledger.sql）を適用してください";

const ACCOUNTANT_ROLE_MIGRATION_NOTICE =
  "役割「税理士（閲覧のみ）」を使うには、DB の更新（supabase/migrations/0026_accounting_ledger.sql）を適用してください";

/** 0026 の前の DB では、役割の制約に accountant が無いため保存で弾かれる(check 制約違反) */
function isAccountantRoleRejected(error: { code?: string } | null, roles: Role[]): boolean {
  return Boolean(error && error.code === "23514" && roles.includes("accountant"));
}

const REVISION_MIGRATION_NOTICE =
  "直す前の明細を修正履歴として残すため、DB の更新（supabase/migrations/0025_volume_pricing_invoice_revisions.sql）を適用してから修正してください（請求書は変更していません）";

/** DB の関数が無い(DB の更新が未適用)ときのエラーか */
function isMissingFunction(error: { code?: string; message?: string } | null | undefined, name: string): boolean {
  if (!error) return false;
  return (
    error.code === "PGRST202" ||
    ((error.code === "42883" || /could not find the function/i.test(error.message ?? "")) &&
      (error.message ?? "").includes(name))
  );
}

function mapRevisionItems(raw: unknown): Omit<InvoiceItem, "id">[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((it: any) => ({
    description: String(it?.description ?? ""),
    quantity: Number(it?.quantity ?? 0),
    unitPrice: Number(it?.unit_price ?? 0),
    taxRate: Number(it?.tax_rate ?? 0),
    amount: Number(it?.amount ?? 0),
    serviceMonth: it?.service_month ?? null,
  }));
}

function mapInvoiceRevision(r: any): InvoiceRevision {
  return {
    id: r.id,
    invoiceId: r.invoice_id,
    revisedAt: r.revised_at,
    actor: r.actor ?? "",
    reason: r.reason ?? "",
    beforeItems: mapRevisionItems(r.before_items),
    beforeSubtotal: Number(r.before_subtotal ?? 0),
    beforeTaxTotal: Number(r.before_tax_total ?? 0),
    beforeTotal: Number(r.before_total ?? 0),
    beforeNotes: r.before_notes ?? "",
    afterItems: mapRevisionItems(r.after_items),
    afterTotal: Number(r.after_total ?? 0),
  };
}

const MARKETING_MIGRATION_NOTICE =
  "マーケティング代行を記録するには、DB の更新（supabase/migrations/0024_marketing_services.sql）を適用してください";

function mapPlan(r: any): Plan {
  return {
    id: r.id,
    name: r.name,
    description: r.description ?? "",
    amount: Number(r.amount),
    taxRate: Number(r.tax_rate),
    billingCycle: "monthly",
    billingDay: r.billing_day,
    active: r.active,
    initialFee: Number(r.initial_fee ?? 0),
    term: (r.term ?? "monthly") as Plan["term"],
    options: Array.isArray(r.options) ? r.options : [],
    // 0025 の前の DB には列が無い(割引なしとして読む)
    storeTiers: normalizeStoreTiers(r.store_tiers ?? []),
  };
}

function mapSubscription(r: any): Subscription {
  return {
    id: r.id,
    customerId: r.customer_id,
    planId: r.plan_id,
    status: r.status,
    startedOn: r.started_on,
    nextBillingDate: r.next_billing_date,
    billingDay: r.billing_day,
    canceledOn: r.canceled_on,
    optionKeys: Array.isArray(r.option_keys) ? r.option_keys : [],
    priceOverride: r.price_override == null ? null : Number(r.price_override),
    storeCount: Number(r.store_count ?? 1) || 1,
    storeTiers: (() => {
      const tiers = normalizeStoreTiers(r.store_tiers ?? []);
      return tiers.length > 0 ? tiers : null;
    })(),
  };
}

function mapItem(r: any): InvoiceItem {
  return {
    id: r.id,
    description: r.description,
    quantity: Number(r.quantity),
    unitPrice: Number(r.unit_price),
    taxRate: Number(r.tax_rate),
    amount: Number(r.amount),
    // 0026 の前の DB には列が無い(計上月は請求書の対象月・発行月から決める)
    serviceMonth: r.service_month ?? null,
  };
}

function mapInvoice(r: any): Invoice {
  const items = (r.invoice_items ?? [])
    .slice()
    .sort((a: any, b: any) => (a.position ?? 0) - (b.position ?? 0))
    .map(mapItem);
  return {
    id: r.id,
    invoiceNumber: r.invoice_number,
    customerId: r.customer_id,
    subscriptionId: r.subscription_id,
    type: r.type,
    status: r.status,
    issueDate: r.issue_date,
    dueDate: r.due_date,
    billingPeriod: r.billing_period,
    paymentMethod: r.payment_method,
    items,
    subtotal: Number(r.subtotal),
    taxTotal: Number(r.tax_total),
    total: Number(r.total),
    amountPaid: Number(r.amount_paid ?? 0),
    notes: r.notes ?? "",
    sentAt: r.sent_at,
    paidAt: r.paid_at,
    createdAt: r.created_at,
    reminderCount: Number(r.reminder_count ?? 0),
    lastReminderAt: r.last_reminder_at ?? null,
  };
}

function mapOnboarding(r: any): CustomerOnboarding {
  return {
    id: r.id,
    customerId: r.customer_id,
    // 旧ステージ(移行 0023 の前の値)は新しいステージへ読み替える
    stage: normalizeStage(r.stage),
    sortOrder: Number(r.sort_order ?? 0),
    dueDate: r.due_date ?? null,
    nextAction: r.next_action ?? "",
    checklist: mergeChecklist((r.checklist as any[]) ?? []),
    stageChangedAt: r.stage_changed_at ?? r.created_at,
    history: ((r.history as any[]) ?? []).map((h: any) => ({
      stage: normalizeStage(h.stage),
      at: h.at,
      by: h.by ?? "",
    })),
    // 旧「顧客ステータス」での進み具合(読み替え前の履歴・旧チェックから読み取る)
    legacy: legacyProgressFrom(r.checklist, r.history),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapPayment(r: any): Payment {
  return {
    id: r.id,
    invoiceId: r.invoice_id,
    customerId: r.customer_id,
    amount: Number(r.amount),
    method: r.method,
    status: r.status,
    paidAt: r.paid_at,
    reference: r.reference ?? "",
    matchedBy: r.matched_by ?? "manual",
    memo: r.memo ?? "",
    createdAt: r.created_at,
  };
}

function mapBatch(r: any): DirectDebitBatch {
  return {
    id: r.id,
    name: r.name,
    scheduledDate: r.scheduled_date,
    status: r.status,
    createdAt: r.created_at,
    items: (r.direct_debit_batch_items ?? []).map((it: any) => ({
      id: it.id,
      batchId: it.batch_id,
      invoiceId: it.invoice_id,
      customerId: it.customer_id,
      mandateId: it.mandate_id,
      amount: Number(it.amount),
      result: it.result,
      resultReason: it.result_reason ?? "",
    })),
  };
}

function mapBankTxn(r: any): BankTransaction {
  return {
    id: r.id,
    transactionDate: r.transaction_date,
    amount: Number(r.amount),
    payerName: r.payer_name ?? "",
    description: r.description ?? "",
    matchedInvoiceId: r.matched_invoice_id,
    matchedPaymentId: r.matched_payment_id,
    importedAt: r.imported_at,
  };
}

function mapActivity(r: any): Activity {
  return {
    id: r.id,
    kind: r.kind,
    message: r.message,
    actor: r.actor ?? "",
    createdAt: r.created_at,
    amount: r.amount == null ? null : Number(r.amount),
    linkInvoiceId: r.link_invoice_id,
  };
}

const EMPTY_PARTY: ContractParty = {
  name: "",
  postalCode: "",
  address: "",
  representative: "",
  email: "",
};

const EMPTY_TERMS: ContractTerms = {
  planId: null,
  planName: "",
  optionKeys: [],
  storeCount: 1,
  initialFee: null,
  monthlyFee: null,
  startDate: null,
  notes: "",
};

function mapContractTemplate(r: any): ContractTemplate {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    description: r.description ?? "",
    docTitle: r.doc_title,
    preamble: r.preamble ?? "",
    sections: Array.isArray(r.sections) ? r.sections : [],
    feeTables: Array.isArray(r.fee_tables) ? r.fee_tables : [],
    providerDefault: { ...EMPTY_PARTY, ...(r.provider_default ?? {}) },
    version: r.version ?? 1,
    active: r.active ?? true,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapContract(r: any): Contract {
  return {
    id: r.id,
    contractNumber: r.contract_number,
    customerId: r.customer_id,
    templateId: r.template_id,
    templateVersion: r.template_version,
    title: r.title,
    preamble: r.preamble ?? "",
    status: r.status,
    provider: { ...EMPTY_PARTY, ...(r.provider ?? {}) },
    customerParty: { ...EMPTY_PARTY, ...(r.customer_party ?? {}) },
    sections: Array.isArray(r.sections) ? r.sections : [],
    feeTables: Array.isArray(r.fee_tables) ? r.fee_tables : [],
    terms: { ...EMPTY_TERMS, ...(r.terms ?? {}) },
    signToken: r.sign_token,
    accessCode: r.access_code,
    accessCodeAttempts: r.access_code_attempts ?? 0,
    expiresAt: r.expires_at,
    contentHash: r.content_hash,
    sentAt: r.sent_at,
    firstViewedAt: r.first_viewed_at,
    signedAt: r.signed_at,
    signerName: r.signer_name ?? "",
    signerEmail: r.signer_email ?? "",
    signerIp: r.signer_ip ?? "",
    signerUserAgent: r.signer_user_agent ?? "",
    declinedAt: r.declined_at,
    declineReason: r.decline_reason ?? "",
    canceledAt: r.canceled_at,
    cancelReason: r.cancel_reason ?? "",
    linkedSubscriptionId: r.linked_subscription_id,
    linkedInvoiceId: r.linked_invoice_id,
    createdBy: r.created_by ?? "",
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapContractEvent(r: any): ContractEvent {
  return {
    id: r.id,
    contractId: r.contract_id,
    type: r.type,
    actor: r.actor ?? "",
    ip: r.ip ?? "",
    userAgent: r.user_agent ?? "",
    detail: r.detail ?? "",
    contentHash: r.content_hash ?? "",
    createdAt: r.created_at,
  };
}

function mapDevApproval(r: any): DevIssueApproval {
  return {
    id: r.id,
    issueId: r.issue_id,
    approverId: r.approver_id,
    approverName: r.approver_name ?? "",
    decision: r.decision,
    createdAt: r.created_at,
  };
}

function mapDevReply(r: any): DevIssueReply {
  return {
    id: r.id,
    issueId: r.issue_id,
    authorId: r.author_id ?? "",
    authorName: r.author_name ?? "",
    authorRole: r.author_role === "engineer" ? "engineer" : "requester",
    body: r.body ?? "",
    notifiedNames: (r.notified_names as string[]) ?? [],
    createdAt: r.created_at,
  };
}

function mapDevIssue(r: any): DevIssue {
  const approvals = ((r.dev_issue_approvals ?? []) as any[])
    .map(mapDevApproval)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return {
    id: r.id,
    issueNumber: Number(r.issue_number ?? 0),
    title: r.title,
    detail: r.detail ?? "",
    category: r.category,
    priority: r.priority,
    status: r.status,
    execution: r.execution ?? "undecided",
    executionSetByName: r.execution_set_by_name ?? null,
    executionSetAt: r.execution_set_at ?? null,
    requesterId: r.requester_id ?? "",
    requesterName: r.requester_name ?? "",
    completedDate: r.completed_date,
    devNote: r.dev_note ?? "",
    approvals,
    // やり取りは別クエリで添える(attachDevIssueReplies)
    replies: [],
    sortOrder: Number(r.sort_order ?? 0),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapNotification(r: any): AppNotification {
  return {
    id: r.id,
    userId: r.user_id,
    type: r.type,
    message: r.message,
    issueId: r.issue_id,
    read: r.read ?? false,
    createdAt: r.created_at,
  };
}

function mapScheduleItem(r: any): DevScheduleItem {
  return {
    id: r.id,
    category: r.category ?? "",
    title: r.title ?? "",
    priority: Number(r.priority ?? 3),
    status: r.status ?? "planned",
    // target_month は date 型(その月の1日)で保持しているため YYYY-MM に戻す
    targetMonth: r.target_month ? String(r.target_month).slice(0, 7) : null,
    targetDate: r.target_date ?? null,
    confirmed: r.confirmed ?? false,
    note: r.note ?? "",
    sortOrder: Number(r.sort_order ?? 0),
    // 連動先は別クエリで添える(attachScheduleLinks)
    links: [],
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** 優先度(★の数)を 1〜5 に収める */
function clampSchedulePriority(priority: number | undefined): number {
  if (priority === undefined || Number.isNaN(priority)) return 3;
  return Math.min(
    DEV_SCHEDULE_PRIORITY_MAX,
    Math.max(DEV_SCHEDULE_PRIORITY_MIN, Math.round(priority)),
  );
}

/** 表の列(YYYY-MM)を date 型へ入れるため、その月の1日にする */
function monthColumn(month: string | null | undefined): string | null {
  return month ? `${month}-01` : null;
}

function mapProfile(r: any, email = ""): UserProfile {
  const role = (r.role as Role) ?? "billing";
  return {
    id: r.id,
    name: r.full_name ?? "",
    email,
    role,
    // roles 列は移行(0014)で追加される。未適用でも主ロールから復元する。
    roles: normalizeRoles({ role, roles: (r.roles as Role[]) ?? null }),
    // schedule_visible 列は移行(0019)で追加される。未適用でも「未許可」として扱う。
    scheduleVisible: r.schedule_visible === true,
    createdAt: r.created_at,
  };
}

const INVOICE_SELECT = "*, invoice_items(*)";
const CONTRACT_SELECT = "*, customer:customers(*)";
const DEV_ISSUE_SELECT = "*, dev_issue_approvals(*)";
const ATTACHMENT_BUCKET = "dev-issue-attachments";
/** 署名付きURLの有効期限(秒)。ページは都度サーバー描画のため1時間で十分 */
const ATTACHMENT_URL_TTL = 3600;

function mapAttachment(r: any, url: string): DevIssueAttachment {
  return {
    id: r.id,
    issueId: r.issue_id,
    fileName: r.file_name ?? "",
    contentType: r.content_type ?? "image/png",
    url,
    kind: r.kind === "mock" ? "mock" : "screenshot",
    uploadedById: r.uploaded_by_id ?? "",
    uploadedByName: r.uploaded_by_name ?? "",
    createdAt: r.created_at,
  };
}

function mapReferralLink(r: any): ReferralLink {
  // referrals(count) は [{ count: n }] 形式で返る(select に含めない場合は 0)
  const counts = Array.isArray(r.referrals) ? r.referrals : [];
  return {
    id: r.id,
    token: r.token,
    name: r.name ?? "",
    referrerCustomerId: r.referrer_customer_id ?? null,
    referrerName: r.referrer_name ?? "",
    active: Boolean(r.active),
    expiresAt: r.expires_at ?? null,
    submissionCount: Number(counts[0]?.count ?? 0),
    createdBy: r.created_by ?? "",
    createdAt: r.created_at,
  };
}

function mapReferral(r: any): Referral {
  return {
    id: r.id,
    linkId: r.link_id ?? null,
    referrerName: r.referrer_name ?? "",
    referrerCustomerId: r.referrer_customer_id ?? null,
    companyName: r.company_name ?? "",
    contactName: r.contact_name ?? "",
    phone: r.phone ?? "",
    email: r.email ?? "",
    contactMethod: r.contact_method ?? "phone",
    preferredDate: r.preferred_date ?? null,
    preferredTimeSlot: r.preferred_time_slot ?? "anytime",
    note: r.note ?? "",
    status: r.status ?? "submitted",
    customerId: r.customer_id ?? null,
    rewardBaseAmount: Number(r.reward_base_amount ?? 0),
    rewardAmount: Number(r.reward_amount ?? 0),
    rewardStatus: r.reward_status ?? "pending",
    rewardPaidAt: r.reward_paid_at ?? null,
    agencyId: r.agency_id ?? null,
    agencyMemberId: r.agency_member_id ?? null,
    applicationLinkId: r.application_link_id ?? null,
    submittedAt: r.submitted_at,
    submittedIp: r.submitted_ip ?? "",
    updatedAt: r.updated_at ?? r.submitted_at,
  };
}

function mapApplicationLink(r: any): ApplicationLink {
  // applications(count) は [{ count: n }] 形式で返る(select に含めない場合は 0)
  const counts = Array.isArray(r.applications) ? r.applications : [];
  return {
    id: r.id,
    token: r.token,
    name: r.name ?? "",
    active: Boolean(r.active),
    expiresAt: r.expires_at ?? null,
    submissionCount: Number(counts[0]?.count ?? 0),
    // 以下は移行(0023)で追加される列。未適用のDBでは「申込のみ」のURLとして扱う。
    withContract: Boolean(r.with_contract),
    planId: r.plan_id ?? null,
    optionKeys: Array.isArray(r.option_keys) ? r.option_keys : [],
    storeCount: r.store_count == null ? null : Number(r.store_count),
    initialFeeOverride: r.initial_fee_override == null ? null : Number(r.initial_fee_override),
    monthlyPriceOverride: r.monthly_price_override == null ? null : Number(r.monthly_price_override),
    agencyId: r.agency_id ?? null,
    agencyMemberId: r.agency_member_id ?? null,
    agencyDealType: r.agency_deal_type ?? null,
    referralId: r.referral_id ?? null,
    allowInquiry: Boolean(r.allow_inquiry),
    createdBy: r.created_by ?? "",
    createdAt: r.created_at,
  };
}

/** 申込・契約URLの設定を DB 行の形にする */
function applicationLinkRow(settings: ApplicationLinkSettings) {
  return {
    with_contract: settings.withContract,
    plan_id: settings.planId,
    option_keys: settings.optionKeys,
    store_count: settings.storeCount,
    initial_fee_override: settings.initialFeeOverride,
    monthly_price_override: settings.monthlyPriceOverride,
    agency_id: settings.agencyId,
    agency_member_id: settings.agencyMemberId,
    agency_deal_type: settings.agencyDealType,
    referral_id: settings.referralId,
    allow_inquiry: settings.allowInquiry,
  };
}

/** DB 行から暗号化済みの連携情報を取り出す(復号・マスクは呼び出し側) */
function rawCredential(
  r: any,
  key: "hotpepper" | "minimo" | "epark",
): { loginId: string | null; password: string | null } | null {
  const loginId = r[`${key}_login_id`] ?? null;
  const password = r[`${key}_password`] ?? null;
  if (!loginId && !password) return null;
  return { loginId, password };
}

/** 申込を画面表示用にマップする(連携情報はマスク済み。平文は含まない) */
function mapApplicationMasked(r: any): Application {
  return {
    id: r.id,
    linkId: r.link_id ?? null,
    linkName: r.link_name ?? "",
    companyName: r.company_name ?? "",
    address: r.address ?? "",
    representativeTitle: r.representative_title ?? "",
    representativeName: r.representative_name ?? "",
    contactName: r.contact_name ?? "",
    phone: r.phone ?? "",
    email: r.email ?? "",
    hotpepper: maskCredential(rawCredential(r, "hotpepper")),
    minimo: maskCredential(rawCredential(r, "minimo")),
    epark: maskCredential(rawCredential(r, "epark")),
    lineRequested: Boolean(r.line_requested),
    status: r.status,
    customerId: r.customer_id ?? null,
    contractId: r.contract_id ?? null,
    agencyId: r.agency_id ?? null,
    agencyMemberId: r.agency_member_id ?? null,
    referralId: r.referral_id ?? null,
    submittedAt: r.submitted_at,
    submittedIp: r.submitted_ip ?? "",
  };
}

/** Supabase(Postgres) 実装。RLS 適用のクライアントを受け取る。 */
export class SupabaseRepository implements Repository {
  constructor(private db: SupabaseClient) {}

  /** 操作ログ(最近の動き)。本体の業務処理を失敗させないため書き込みは best-effort。 */
  private async logActivity(a: Omit<Activity, "id" | "createdAt">) {
    await this.db.from("activities").insert({
      kind: a.kind,
      message: a.message,
      actor: a.actor,
      amount: a.amount,
      link_invoice_id: a.linkInvoiceId,
    });
  }

  async getOrganization(): Promise<Organization> {
    const { data, error } = await this.db.from("organizations").select("*").limit(1).single();
    if (error) throw error;
    return mapOrg(data);
  }

  async updateOrganization(input: OrganizationInput): Promise<Organization> {
    // 組織は1件のみ運用のため、既存行を特定してから更新する
    const current = await this.getOrganization();
    const patch: Record<string, unknown> = {
      name: input.name,
      postal_code: input.postalCode,
      address: input.address,
      tel: input.tel,
      email: input.email,
      registration_number: input.registrationNumber,
      bank_name: input.bankName,
      bank_branch: input.bankBranch,
      bank_branch_code: input.bankBranchCode,
      bank_account_type: input.bankAccountType,
      bank_account_number: input.bankAccountNumber,
      bank_account_holder: input.bankAccountHolder,
      invoice_prefix: input.invoicePrefix,
      default_tax_rate: input.defaultTaxRate,
    };
    if (input.fiscalYearEndMonth !== undefined) {
      patch.fiscal_year_end_month = normalizeFiscalYearEndMonth(input.fiscalYearEndMonth);
    }
    let { data, error } = await this.db.from("organizations").update(patch).eq("id", current.id).select("*").single();
    if (isMissingColumn(error, "fiscal_year_end_month")) {
      // 0026 の前の DB: 決算月を変えないなら、列を書かずにそのほかを保存する
      if (patch.fiscal_year_end_month !== current.fiscalYearEndMonth) throw new Error(ACCOUNTING_MIGRATION_NOTICE);
      delete patch.fiscal_year_end_month;
      ({ data, error } = await this.db.from("organizations").update(patch).eq("id", current.id).select("*").single());
    }
    if (error) throw error;
    return mapOrg(data);
  }

  async listCustomers(filter?: { status?: CustomerStatus; search?: string }): Promise<Customer[]> {
    let q = this.db.from("customers").select("*").is("deleted_at", null).order("code");
    if (filter?.status) q = q.eq("status", filter.status);
    if (filter?.search) {
      const s = `%${filter.search}%`;
      q = q.or(`name.ilike.${s},kana.ilike.${s},code.ilike.${s},email.ilike.${s}`);
    }
    const { data, error } = await q;
    if (error) throw error;
    return (data ?? []).map(mapCustomer);
  }

  async getCustomer(id: string): Promise<Customer | null> {
    // error を握りつぶすと、DB 障害や権限不足が「顧客が存在しない」= 404 に
    // 化けて原因が隠れるため、必ず伝播させる(以下の単一行取得も同様)。
    const { data, error } = await this.db
      .from("customers")
      .select("*")
      .eq("id", id)
      .is("deleted_at", null)
      .maybeSingle();
    if (error) throw error;
    return data ? mapCustomer(data) : null;
  }

  async createCustomer(input: CustomerInput): Promise<Customer> {
    let count = 0;
    if (!input.code) {
      const res = await this.db.from("customers").select("*", { count: "exact", head: true });
      if (res.error) throw res.error;
      count = res.count ?? 0;
    }
    const row = {
      name: input.name,
      kana: input.kana ?? "",
      contact_name: input.contactName ?? input.name,
      email: input.email ?? "",
      phone: input.phone ?? "",
      postal_code: input.postalCode ?? "",
      address: input.address ?? "",
      payment_method: input.paymentMethod,
      status: input.status ?? "active",
      assignee: input.assignee ?? "",
      notes: input.notes ?? "",
      agency_id: input.agencyId ?? null,
      agency_member_id: input.agencyMemberId ?? null,
      ...(input.agencyId && input.agencyDealType ? { agency_deal_type: input.agencyDealType } : {}),
      referred_by_customer_id: input.referredByCustomerId ?? null,
    };
    // 申込・契約URLからの同時受付で顧客コードがぶつかった場合は、番号を進めて取り直す
    let data: any = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = input.code || `M-${String(count + 1 + attempt).padStart(4, "0")}`;
      const res = await this.db.from("customers").insert({ code, ...row }).select("*").single();
      if (!res.error) {
        data = res.data;
        break;
      }
      if (input.code || res.error.code !== "23505") throw res.error;
    }
    if (!data) throw new Error("顧客コードの採番に失敗しました。時間をおいて再度お試しください。");
    await this.logActivity({
      kind: "customer_created",
      message: `新規顧客 ${input.name} 様を登録`,
      actor: input.assignee || "担当者",
      amount: null,
      linkInvoiceId: null,
    });
    return mapCustomer(data);
  }

  async updateCustomer(id: string, input: Partial<CustomerInput>): Promise<Customer> {
    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.kana !== undefined) patch.kana = input.kana;
    if (input.contactName !== undefined) patch.contact_name = input.contactName;
    if (input.email !== undefined) patch.email = input.email;
    if (input.phone !== undefined) patch.phone = input.phone;
    if (input.postalCode !== undefined) patch.postal_code = input.postalCode;
    if (input.address !== undefined) patch.address = input.address;
    if (input.paymentMethod !== undefined) patch.payment_method = input.paymentMethod;
    if (input.status !== undefined) patch.status = input.status;
    if (input.assignee !== undefined) patch.assignee = input.assignee;
    if (input.notes !== undefined) patch.notes = input.notes;
    if (input.agencyId !== undefined) patch.agency_id = input.agencyId;
    if (input.agencyMemberId !== undefined) patch.agency_member_id = input.agencyMemberId;
    if (input.agencyDealType !== undefined) patch.agency_deal_type = input.agencyDealType;
    if (input.referredByCustomerId !== undefined) {
      patch.referred_by_customer_id = input.referredByCustomerId;
    }
    const { data, error } = await this.db
      .from("customers")
      .update(patch)
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    return mapCustomer(data);
  }

  async getMandateByCustomer(customerId: string): Promise<DirectDebitMandate | null> {
    const { data, error } = await this.db
      .from("direct_debit_mandates")
      .select("*")
      .eq("customer_id", customerId)
      .maybeSingle();
    if (error) throw error;
    return data ? mapMandate(data) : null;
  }

  async listMandates(): Promise<DirectDebitMandate[]> {
    const { data, error } = await this.db.from("direct_debit_mandates").select("*");
    if (error) throw error;
    return (data ?? []).map(mapMandate);
  }

  async upsertMandate(customerId: string, input: MandateInput): Promise<DirectDebitMandate> {
    const existing = await this.getMandateByCustomer(customerId);
    const m = mergeMandate(existing, customerId, input);
    const row = {
      customer_id: customerId,
      bank_name: m.bankName,
      branch_name: m.branchName,
      branch_code: m.branchCode,
      account_type: m.accountType,
      account_number: m.accountNumber,
      account_holder_kana: m.accountHolderKana,
      status: m.status,
      registered_at: m.registeredAt,
      form_sent_on: m.formSentOn,
      form_received_on: m.formReceivedOn,
      nss_submitted_on: m.nssSubmittedOn,
      debit_start_month: m.debitStartMonth,
      nss_customer_number: m.nssCustomerNumber,
      note: m.note,
    };
    const { data, error } = await this.db
      .from("direct_debit_mandates")
      .upsert(row, { onConflict: "customer_id" })
      .select("*")
      .single();
    if (error) throw error;
    return mapMandate(data);
  }

  async listMarketingServices(): Promise<MarketingService[]> {
    const { data, error } = await this.db
      .from("marketing_services")
      // 削除(ゴミ箱)した顧客の記録は出さない
      .select("*, customers!inner(deleted_at)")
      .is("customers.deleted_at", null);
    if (isMissingTable(error)) return [];
    if (error) throw error;
    return (data ?? []).map(mapMarketingService);
  }

  async getMarketingServiceByCustomer(customerId: string): Promise<MarketingService | null> {
    const { data, error } = await this.db
      .from("marketing_services")
      .select("*")
      .eq("customer_id", customerId)
      .maybeSingle();
    if (isMissingTable(error)) return null;
    if (error) throw error;
    return data ? mapMarketingService(data) : null;
  }

  async upsertMarketingService(
    customerId: string,
    input: MarketingServiceInput,
  ): Promise<MarketingService> {
    const { data: existing, error: readError } = await this.db
      .from("marketing_services")
      .select("*")
      .eq("customer_id", customerId)
      .maybeSingle();
    if (isMissingTable(readError)) throw new Error(MARKETING_MIGRATION_NOTICE);
    if (readError) throw readError;
    const m = mergeMarketingService(existing ? mapMarketingService(existing) : null, customerId, input);
    const { data, error } = await this.db
      .from("marketing_services")
      .upsert(
        {
          customer_id: customerId,
          status: m.status,
          applied_on: m.appliedOn,
          started_on: m.startedOn,
          ended_on: m.endedOn,
          initial_fee: m.initialFee,
          monthly_minimum: m.monthlyMinimum,
          fee_rate: m.feeRate,
          note: m.note,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "customer_id" },
      )
      .select("*")
      .single();
    if (error) throw error;
    return mapMarketingService(data);
  }

  async deleteMarketingService(customerId: string): Promise<void> {
    const { error } = await this.db.from("marketing_services").delete().eq("customer_id", customerId);
    if (isMissingTable(error)) throw new Error(MARKETING_MIGRATION_NOTICE);
    if (error) throw error;
  }

  async listPlans(): Promise<Plan[]> {
    const { data, error } = await this.db.from("plans").select("*").order("amount");
    if (error) throw error;
    const plans = (data ?? []).map(mapPlan);
    const missing = missingStandardPlans(plans);
    return missing.length > 0 ? this.addStandardPlans(plans, missing) : plans;
  }

  /**
   * 運用中の DB に、まだ無い「スタンダード」のプランを足して、一覧を読み直す
   * (契約書の既定テンプレートと同じく初回アクセス時に自動投入。id が重なる投入は無視される)。
   * 足せなくても、今あるプランの一覧はそのまま出す。
   */
  private async addStandardPlans(plans: Plan[], missing: Plan[]): Promise<Plan[]> {
    const { error } = await this.db.from("plans").upsert(
      missing.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        amount: p.amount,
        tax_rate: p.taxRate,
        billing_cycle: p.billingCycle,
        billing_day: p.billingDay,
        active: p.active,
        initial_fee: p.initialFee,
        term: p.term,
        options: p.options,
      })),
      { onConflict: "id", ignoreDuplicates: true },
    );
    if (error) return plans;
    const { data } = await this.db.from("plans").select("*").order("amount");
    return data ? data.map(mapPlan) : plans;
  }

  async getPlan(id: string): Promise<Plan | null> {
    const { data, error } = await this.db.from("plans").select("*").eq("id", id).maybeSingle();
    if (error) throw error;
    return data ? mapPlan(data) : null;
  }

  async createPlan(input: PlanInput): Promise<Plan> {
    const { data, error } = await this.db
      .from("plans")
      .insert({
        name: input.name,
        description: input.description ?? "",
        amount: input.amount,
        tax_rate: input.taxRate,
        billing_cycle: "monthly",
        billing_day: input.billingDay,
        active: input.active ?? true,
        initial_fee: input.initialFee ?? 0,
        term: input.term ?? "monthly",
        options: input.options ?? [],
        // 割引が無いプランは列を書かない(0025 の前の DB でもプランを作れるように)
        ...(normalizeStoreTiers(input.storeTiers ?? []).length > 0
          ? { store_tiers: normalizeStoreTiers(input.storeTiers) }
          : {}),
      })
      .select("*")
      .single();
    if (isMissingColumn(error, "store_tiers")) throw new Error(VOLUME_MIGRATION_NOTICE);
    if (error) throw error;
    return mapPlan(data);
  }

  async updatePlan(id: string, input: Partial<PlanInput>): Promise<Plan> {
    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.description !== undefined) patch.description = input.description;
    if (input.amount !== undefined) patch.amount = input.amount;
    if (input.taxRate !== undefined) patch.tax_rate = input.taxRate;
    if (input.billingDay !== undefined) patch.billing_day = input.billingDay;
    if (input.active !== undefined) patch.active = input.active;
    if (input.initialFee !== undefined) patch.initial_fee = input.initialFee;
    if (input.term !== undefined) patch.term = input.term;
    if (input.options !== undefined) patch.options = input.options;
    if (input.storeTiers !== undefined) patch.store_tiers = normalizeStoreTiers(input.storeTiers);
    let { data, error } = await this.db.from("plans").update(patch).eq("id", id).select("*").single();
    if (isMissingColumn(error, "store_tiers")) {
      // 0025 の前の DB: 割引を付けないなら、列を書かずにそのほかを保存する
      if (normalizeStoreTiers(input.storeTiers ?? []).length > 0) throw new Error(VOLUME_MIGRATION_NOTICE);
      delete patch.store_tiers;
      ({ data, error } = await this.db.from("plans").update(patch).eq("id", id).select("*").single());
    }
    if (error) throw error;
    return mapPlan(data);
  }

  async listSubscriptions(): Promise<Subscription[]> {
    const { data, error } = await this.db.from("subscriptions").select("*").is("deleted_at", null);
    if (error) throw error;
    return (data ?? []).map(mapSubscription);
  }

  async createSubscription(input: SubscriptionInput): Promise<Subscription> {
    const plan = await this.getPlan(input.planId);
    const billingDay = input.billingDay ?? plan?.billingDay ?? 27;
    const { data, error } = await this.db
      .from("subscriptions")
      .insert({
        customer_id: input.customerId,
        plan_id: input.planId,
        status: "active",
        started_on: input.startedOn,
        // 最初に請求する月の指定があればその月から。無ければ紹介制度の無料月数ぶん先送りする
        next_billing_date: input.firstBillingMonth
          ? billingDateInMonth(input.firstBillingMonth, billingDay)
          : deferBilling(computeNextBillingDate(input.startedOn, billingDay), input.freeMonths ?? 0, billingDay),
        billing_day: billingDay,
        option_keys: input.optionKeys ?? [],
        price_override: input.priceOverride ?? null,
        // 1店舗の契約は列を書かない(移行 0023 の前のDBでも定期契約を作れるように)
        ...(normalizeStoreCount(input.storeCount) > 1
          ? { store_count: normalizeStoreCount(input.storeCount) }
          : {}),
        // 店舗数による割引(締結時点の写し)。未指定はプランの今の割引。割引なしは列を書かない
        ...(subscriptionTiers(input.storeTiers === undefined ? plan?.storeTiers : input.storeTiers)
          ? { store_tiers: subscriptionTiers(input.storeTiers === undefined ? plan?.storeTiers : input.storeTiers) }
          : {}),
      })
      .select("*")
      .single();
    if (isMissingColumn(error, "store_tiers")) throw new Error(VOLUME_MIGRATION_NOTICE);
    if (error) throw error;
    return mapSubscription(data);
  }

  async updateSubscription(id: string, input: SubscriptionUpdateInput): Promise<Subscription> {
    const patch: Record<string, unknown> = {};
    if (input.optionKeys !== undefined) patch.option_keys = input.optionKeys;
    if (input.priceOverride !== undefined) patch.price_override = input.priceOverride;
    if (input.billingDay !== undefined) patch.billing_day = input.billingDay;
    if (input.storeCount !== undefined) patch.store_count = normalizeStoreCount(input.storeCount);
    const { data, error } = await this.db
      .from("subscriptions")
      .update(patch)
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    return mapSubscription(data);
  }

  // ---- 営業代理店 ----

  async listAgencies(): Promise<Agency[]> {
    const { data, error } = await this.db.from("agencies").select("*").order("code");
    if (error) throw error;
    return (data ?? []).map(mapAgency);
  }

  async getAgency(id: string): Promise<Agency | null> {
    const { data, error } = await this.db
      .from("agencies")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    return data ? mapAgency(data) : null;
  }

  async createAgency(input: AgencyInput): Promise<Agency> {
    let code = input.code;
    if (!code) {
      const { count, error } = await this.db
        .from("agencies")
        .select("*", { count: "exact", head: true });
      if (error) throw error;
      code = `AG-${String((count ?? 0) + 1).padStart(3, "0")}`;
    }
    const { data, error } = await this.db
      .from("agencies")
      .insert({
        code,
        name: input.name,
        contact_name: input.contactName ?? "",
        email: input.email ?? "",
        phone: input.phone ?? "",
        address: input.address ?? "",
        default_deal_type: input.defaultDealType ?? "referral",
        commission_rate: input.commissionRate ?? 0,
        notes: input.notes ?? "",
        active: input.active ?? true,
      })
      .select("*")
      .single();
    if (error) throw error;
    return mapAgency(data);
  }

  async updateAgency(id: string, input: Partial<AgencyInput>): Promise<Agency> {
    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.contactName !== undefined) patch.contact_name = input.contactName;
    if (input.email !== undefined) patch.email = input.email;
    if (input.phone !== undefined) patch.phone = input.phone;
    if (input.address !== undefined) patch.address = input.address;
    if (input.defaultDealType !== undefined) patch.default_deal_type = input.defaultDealType;
    if (input.commissionRate !== undefined) patch.commission_rate = input.commissionRate;
    if (input.notes !== undefined) patch.notes = input.notes;
    if (input.active !== undefined) patch.active = input.active;
    const { data, error } = await this.db
      .from("agencies")
      .update(patch)
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    return mapAgency(data);
  }

  async listAgencyMembers(agencyId?: string): Promise<AgencyMember[]> {
    let q = this.db.from("agency_members").select("*").order("name");
    if (agencyId) q = q.eq("agency_id", agencyId);
    const { data, error } = await q;
    if (error) throw error;
    return (data ?? []).map(mapAgencyMember);
  }

  async createAgencyMember(input: AgencyMemberInput): Promise<AgencyMember> {
    const { data, error } = await this.db
      .from("agency_members")
      .insert({
        agency_id: input.agencyId,
        name: input.name,
        email: input.email ?? "",
        active: input.active ?? true,
      })
      .select("*")
      .single();
    if (error) throw error;
    return mapAgencyMember(data);
  }

  async updateAgencyMember(
    id: string,
    input: Partial<Omit<AgencyMemberInput, "agencyId">>,
  ): Promise<AgencyMember> {
    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.email !== undefined) patch.email = input.email;
    if (input.active !== undefined) patch.active = input.active;
    const { data, error } = await this.db
      .from("agency_members")
      .update(patch)
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    return mapAgencyMember(data);
  }

  // ---- 代理店報酬 ----

  async listAgencyCommissions(filter?: {
    agencyId?: string;
    customerId?: string;
  }): Promise<AgencyCommission[]> {
    let q = this.db
      .from("agency_commissions")
      .select("*")
      .order("created_at", { ascending: false });
    if (filter?.agencyId) q = q.eq("agency_id", filter.agencyId);
    if (filter?.customerId) q = q.eq("customer_id", filter.customerId);
    const { data, error } = await q;
    if (error) throw error;
    return (data ?? []).map(mapAgencyCommission);
  }

  async createAgencyCommission(input: AgencyCommissionInput): Promise<AgencyCommission> {
    // 同じ初回請求に対する報酬は1件だけ(受注確定のやり直しで二重に作らない)
    if (input.invoiceId) {
      const { data: dup, error: dupError } = await this.db
        .from("agency_commissions")
        .select("*")
        .eq("invoice_id", input.invoiceId)
        .maybeSingle();
      if (dupError) throw dupError;
      if (dup) return mapAgencyCommission(dup);
    }
    const { data, error } = await this.db
      .from("agency_commissions")
      .insert({
        agency_id: input.agencyId,
        agency_member_id: input.agencyMemberId ?? null,
        customer_id: input.customerId,
        invoice_id: input.invoiceId ?? null,
        deal_type: input.dealType,
        base_amount: input.baseAmount,
        rate: input.rate,
        amount: input.amount,
        note: input.note ?? "",
      })
      .select("*")
      .single();
    if (error) {
      // 同時に確定された場合は一意制約(同じ初回請求に1件)に当たる → 先に作られた方を返す
      if (error.code === "23505" && input.invoiceId) {
        const { data: existing, error: existingError } = await this.db
          .from("agency_commissions")
          .select("*")
          .eq("invoice_id", input.invoiceId)
          .maybeSingle();
        if (existingError) throw existingError;
        if (existing) return mapAgencyCommission(existing);
      }
      throw error;
    }
    return mapAgencyCommission(data);
  }

  async updateAgencyCommissionBase(id: string, baseAmount: number): Promise<AgencyCommission> {
    const { data: row, error: readError } = await this.db
      .from("agency_commissions")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (readError) throw readError;
    if (!row) throw new Error("代理店報酬が見つかりません");
    if (row.paid_at) throw new Error("支払済みの代理店報酬は変更できません");
    const base = Math.max(0, Math.round(baseAmount));
    const { data, error } = await this.db
      .from("agency_commissions")
      .update({ base_amount: base, amount: Math.round(base * Number(row.rate ?? 0)) })
      .eq("id", id)
      .is("paid_at", null)
      .select("*")
      .single();
    if (error) throw error;
    return mapAgencyCommission(data);
  }

  async setAgencyCommissionsPaid(ids: string[], paidAt: string | null, actor: string): Promise<void> {
    if (ids.length === 0) return;
    const { data, error } = await this.db
      .from("agency_commissions")
      .update({ paid_at: paidAt })
      .in("id", ids)
      .select("*");
    if (error) throw error;
    const rows = (data ?? []).map(mapAgencyCommission);
    if (paidAt && rows.length > 0) {
      const agency = await this.getAgency(rows[0].agencyId);
      await this.logActivity({
        kind: "commission_paid",
        message: `${agency?.name ?? "代理店"} へ報酬 ${rows.length}件 をお支払い済みにしました`,
        actor,
        amount: rows.reduce((s, c) => s + c.amount, 0),
        linkInvoiceId: null,
      });
    }
  }

  async updateSubscriptionStatus(
    id: string,
    status: Subscription["status"],
  ): Promise<Subscription> {
    const patch: Record<string, unknown> = { status };
    if (status === "canceled") patch.canceled_on = toISODate(new Date());
    const { data, error } = await this.db
      .from("subscriptions")
      .update(patch)
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    return mapSubscription(data);
  }

  // --- 顧客ステータス管理(カンバン) ---

  async listOnboardings(): Promise<CustomerOnboarding[]> {
    const [{ data: customers, error: cusError }, { data: rows, error }] = await Promise.all([
      this.db.from("customers").select("*").is("deleted_at", null),
      this.db.from("customer_onboardings").select("*").order("sort_order"),
    ]);
    if (cusError) throw cusError;
    if (error) throw error;

    const cards = rows ?? [];
    const existing = new Set(cards.map((r: any) => r.customer_id));
    const missing = (customers ?? []).filter((c: any) => !existing.has(c.id));

    // カード未作成の顧客: 実データから初期ステージを推定して自動作成する
    if (missing.length > 0) {
      const ids = missing.map((c: any) => c.id);
      const [contractsRes, invoicesRes, subsRes, mandatesRes, plansRes] = await Promise.all([
        this.db.from("contracts").select("*").in("customer_id", ids),
        this.db.from("invoices").select("*").in("customer_id", ids).is("deleted_at", null),
        this.db.from("subscriptions").select("*").in("customer_id", ids).is("deleted_at", null),
        this.db.from("direct_debit_mandates").select("*").in("customer_id", ids),
        this.db.from("plans").select("*"),
      ]);
      for (const res of [contractsRes, invoicesRes, subsRes, mandatesRes, plansRes]) {
        if (res.error) throw res.error;
      }
      const plans = (plansRes.data ?? []).map(mapPlan);
      const contracts = (contractsRes.data ?? []).map(mapContract);
      const invoices = (invoicesRes.data ?? []).map(mapInvoice);
      const subscriptions = (subsRes.data ?? []).map(mapSubscription);
      const mandates = (mandatesRes.data ?? []).map(mapMandate);
      let maxOrder = cards.reduce((m: number, r: any) => Math.max(m, Number(r.sort_order ?? 0)), 0);
      const nowIso = new Date().toISOString();
      const inserts = missing.map((row: any) => {
        const c = mapCustomer(row);
        const stage = initialStageFor({
          customer: c,
          contracts: contracts.filter((x) => x.customerId === c.id),
          invoices: invoices.filter((x) => x.customerId === c.id),
          subscriptions: subscriptions.filter((x) => x.customerId === c.id),
          plans,
          mandate: mandates.find((m) => m.customerId === c.id) ?? null,
        });
        return {
          customer_id: c.id,
          stage,
          sort_order: ++maxOrder,
          due_date: null,
          next_action: "",
          checklist: defaultChecklist(),
          history: [{ stage, at: nowIso, by: "システム" }],
          stage_changed_at: nowIso,
        };
      });
      // 同時アクセスで二重作成されないよう customer_id の一意制約に乗せて upsert する
      const { data: created, error: insError } = await this.db
        .from("customer_onboardings")
        .upsert(inserts, { onConflict: "customer_id", ignoreDuplicates: true })
        .select("*");
      if (insError) throw insError;
      cards.push(...(created ?? []));
    }

    const aliveIds = new Set((customers ?? []).map((c: any) => c.id));
    return cards
      .filter((r: any) => aliveIds.has(r.customer_id))
      .map(mapOnboarding)
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }

  async updateOnboarding(
    id: string,
    input: OnboardingUpdateInput,
  ): Promise<CustomerOnboarding> {
    const { data: row, error: getError } = await this.db
      .from("customer_onboardings")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (getError) throw getError;
    if (!row) throw new Error("カードが見つかりません");

    const current = mapOnboarding(row);
    const nowIso = new Date().toISOString();
    const actor = input.actor || "担当者";
    const patch: Record<string, unknown> = { updated_at: nowIso };
    if (input.stage !== undefined && input.stage !== current.stage) {
      patch.stage = input.stage;
      patch.stage_changed_at = nowIso;
      // 履歴は保存されている形(読み替え前のステージ名)のまま残す。旧画面からの引き継ぎに使う
      const rawHistory = Array.isArray(row.history) ? row.history : [];
      patch.history = [...rawHistory, { stage: input.stage, at: nowIso, by: actor }];
    }
    if (input.dueDate !== undefined) patch.due_date = input.dueDate;
    if (input.nextAction !== undefined) patch.next_action = input.nextAction;
    if (input.checklist?.length) {
      // 旧「顧客ステータス」のチェックは消さずに残す
      patch.checklist = applyChecklistToggles(row.checklist as any[], input.checklist, actor, nowIso);
    }

    const { data, error } = await this.db
      .from("customer_onboardings")
      .update(patch)
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    return mapOnboarding(data);
  }

  async reorderOnboardings(orderedIds: string[]): Promise<void> {
    if (orderedIds.length === 0) return;
    // 対象カードが現在持っている並び順の枠を、渡された順に割り当て直す
    const { data, error } = await this.db
      .from("customer_onboardings")
      .select("id, sort_order")
      .in("id", orderedIds);
    if (error) throw error;
    const current = new Map<string, number>(
      (data ?? []).map((r: any) => [r.id as string, Number(r.sort_order ?? 0)]),
    );
    const slots = [...current.values()].sort((a, b) => a - b);
    const targets = orderedIds.filter((id) => current.has(id));
    for (const [index, id] of targets.entries()) {
      const next = slots[index];
      if (current.get(id) === next) continue;
      const { error: upError } = await this.db
        .from("customer_onboardings")
        .update({ sort_order: next, updated_at: new Date().toISOString() })
        .eq("id", id);
      if (upError) throw upError;
    }
  }

  async listInvoices(filter?: InvoiceFilter): Promise<InvoiceWithCustomer[]> {
    let q = this.db
      .from("invoices")
      .select(`${INVOICE_SELECT}, customer:customers(*)`)
      .is("deleted_at", null)
      .order("issue_date", { ascending: false });
    if (filter?.customerId) q = q.eq("customer_id", filter.customerId);
    if (filter?.type && filter.type !== "all") q = q.eq("type", filter.type);
    if (filter?.paymentMethod && filter.paymentMethod !== "all") {
      q = q.eq("payment_method", filter.paymentMethod);
    }
    const { data, error } = await q;
    if (error) throw error;
    let list = (data ?? []).map((r: any) => {
      const inv = mapInvoice(r);
      return {
        ...inv,
        status: effectiveStatus(inv),
        customer: mapCustomer(r.customer),
      } as InvoiceWithCustomer;
    });
    if (filter?.status && filter.status !== "all") {
      list = list.filter((i) => i.status === filter.status);
    }
    if (filter?.search) {
      const s = filter.search.toLowerCase();
      list = list.filter(
        (i) =>
          i.invoiceNumber.toLowerCase().includes(s) ||
          i.customer?.name.toLowerCase().includes(s),
      );
    }
    return list;
  }

  async getInvoice(id: string): Promise<InvoiceWithCustomer | null> {
    const { data, error } = await this.db
      .from("invoices")
      .select(`${INVOICE_SELECT}, customer:customers(*)`)
      .eq("id", id)
      .is("deleted_at", null)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const inv = mapInvoice(data);
    return {
      ...inv,
      status: effectiveStatus(inv),
      customer: mapCustomer((data as any).customer),
    };
  }

  async createInvoice(input: InvoiceInput): Promise<Invoice> {
    const items: InvoiceItem[] = input.items.map((it) => ({
      id: genId("it"),
      description: it.description,
      quantity: it.quantity,
      unitPrice: it.unitPrice,
      taxRate: it.taxRate,
      amount: Math.round(it.quantity * it.unitPrice),
      serviceMonth: normalizeServiceMonth(it.serviceMonth),
    }));
    const totals = calcInvoiceTotals(items);
    const org = await this.getOrganization();
    const { data: existing, error: numsError } = await this.db
      .from("invoices")
      .select("invoice_number");
    if (numsError) throw numsError;
    const number = nextInvoiceNumber(
      org.invoicePrefix,
      input.issueDate,
      (existing ?? []).map((r: any) => r.invoice_number),
    );
    const status: InvoiceStatus = input.status ?? "draft";
    const { data: invRow, error } = await this.db
      .from("invoices")
      .insert({
        invoice_number: number,
        customer_id: input.customerId,
        subscription_id: input.subscriptionId ?? null,
        type: input.type,
        status,
        issue_date: input.issueDate,
        due_date: input.dueDate,
        billing_period: input.billingPeriod ?? null,
        payment_method: input.paymentMethod,
        subtotal: totals.subtotal,
        tax_total: totals.taxTotal,
        total: totals.total,
        amount_paid: 0,
        notes: input.notes ?? "",
        sent_at: status !== "draft" ? new Date().toISOString() : null,
      })
      .select("*")
      .single();
    if (error) throw error;
    const itemRows = items.map((it, idx) => ({
      invoice_id: invRow.id,
      description: it.description,
      quantity: it.quantity,
      unit_price: it.unitPrice,
      tax_rate: it.taxRate,
      amount: it.amount,
      position: idx,
      ...(it.serviceMonth ? { service_month: it.serviceMonth } : {}),
    }));
    let { error: itemsError } = await this.db.from("invoice_items").insert(itemRows);
    if (isMissingColumn(itemsError, "service_month")) {
      // 0026 の前の DB: 計上月を書かずに保存する(計上月は請求書の対象月・発行月から決める)
      ({ error: itemsError } = await this.db
        .from("invoice_items")
        .insert(itemRows.map(({ service_month: _sm, ...row }: any) => row)));
    }
    if (itemsError) throw itemsError;
    await this.logActivity({
      kind: status === "draft" ? "invoice_created" : "invoice_sent",
      message:
        status === "draft"
          ? `請求書 ${number} を作成`
          : `請求書 ${number} を送付`,
      actor: "担当者",
      amount: totals.total,
      linkInvoiceId: invRow.id,
    });
    return { ...mapInvoice(invRow), items };
  }

  async updateInvoiceItems(id: string, input: InvoiceItemsUpdateInput): Promise<Invoice> {
    const inv = await this.getInvoice(id);
    if (!inv) throw new Error("請求書が見つかりません");
    const { data: listed, error: listedError } = await this.db
      .from("direct_debit_batch_items")
      .select("id, direct_debit_batches!inner(deleted_at)")
      .eq("invoice_id", id)
      .is("direct_debit_batches.deleted_at", null)
      .limit(1);
    if (listedError) throw listedError;
    const blocked = invoiceEditBlockedReason(inv, (listed ?? []).length > 0);
    if (blocked) throw new Error(blocked);

    const items = normalizeItemInputs(input.items);
    const totals = calcInvoiceTotals(items);
    // 修正履歴の追記(直す前の明細・金額) → 明細の入れ替え → 合計の更新を、DB の関数で
    // 1つのトランザクションとして行う。途中で失敗しても、履歴の無い修正や明細の欠けは残らない。
    const { error: rpcError } = await this.db.rpc("revise_invoice_items", {
      p_invoice_id: id,
      p_items: items.map((it) => ({
        description: it.description,
        quantity: it.quantity,
        unit_price: it.unitPrice,
        tax_rate: it.taxRate,
        amount: it.amount,
        service_month: it.serviceMonth ?? null,
      })),
      p_subtotal: totals.subtotal,
      p_tax_total: totals.taxTotal,
      p_total: totals.total,
      p_notes: input.notes ?? null,
      p_actor: input.actor,
      p_reason: input.reason,
    });
    if (rpcError) {
      if (isMissingFunction(rpcError, "revise_invoice_items")) throw new Error(REVISION_MIGRATION_NOTICE);
      throw new Error(rpcError.message);
    }
    await this.logActivity({
      kind: "invoice_updated",
      message: `${inv.customer?.name ?? ""} 様の請求書 ${inv.invoiceNumber} の明細を修正（${formatJPY(inv.total)} → ${formatJPY(totals.total)}・理由: ${input.reason}）`,
      actor: input.actor,
      amount: totals.total,
      linkInvoiceId: id,
    });
    const updated = await this.getInvoice(id);
    if (!updated) throw new Error("請求書が見つかりません");
    return updated;
  }

  async listInvoiceRevisions(invoiceId: string): Promise<InvoiceRevision[]> {
    const { data, error } = await this.db
      .from("invoice_revisions")
      .select("*")
      .eq("invoice_id", invoiceId)
      .order("revised_at", { ascending: false });
    if (error) {
      // DB の更新(0025)が未適用なら、まだ履歴は無い
      if (isMissingTable(error)) return [];
      throw error;
    }
    return (data ?? []).map(mapInvoiceRevision);
  }

  async updateInvoiceStatus(id: string, status: InvoiceStatus): Promise<Invoice> {
    const patch: Record<string, unknown> = { status };
    if (status === "paid") {
      const inv = await this.getInvoice(id);
      if (inv) {
        patch.amount_paid = inv.total;
        patch.paid_at = new Date().toISOString();
      }
    }
    const { data, error } = await this.db
      .from("invoices")
      .update(patch)
      .eq("id", id)
      .select(INVOICE_SELECT)
      .single();
    if (error) throw error;
    return mapInvoice(data);
  }

  async updateInvoicePaymentMethod(id: string, paymentMethod: PaymentMethod): Promise<Invoice> {
    // 期限超過などの表示用ステータスではなく、保存されている値を見て読み替える
    const { data: row, error: readError } = await this.db
      .from("invoices")
      .select("status")
      .eq("id", id)
      .is("deleted_at", null)
      .maybeSingle();
    if (readError) throw readError;
    if (!row) throw new Error("請求書が見つかりません");

    const patch: Record<string, unknown> = { payment_method: paymentMethod };
    // 入金待ち(振替予定) ⇔ 送付済(振込待ち) を支払方法に合わせて読み替える
    if (paymentMethod === "direct_debit" && row.status === "sent") {
      patch.status = "awaiting_payment";
    }
    if (paymentMethod !== "direct_debit" && row.status === "awaiting_payment") {
      patch.status = "sent";
    }
    const { data, error } = await this.db
      .from("invoices")
      .update(patch)
      .eq("id", id)
      .select(INVOICE_SELECT)
      .single();
    if (error) throw error;
    return mapInvoice(data);
  }

  async updateInvoiceType(id: string, type: InvoiceType): Promise<Invoice> {
    const patch: Record<string, unknown> = { type };
    // 定期請求の対象月は「定期」の請求書だけが持つ
    if (type !== "recurring") patch.billing_period = null;
    const { data, error } = await this.db
      .from("invoices")
      .update(patch)
      .eq("id", id)
      .is("deleted_at", null)
      .select(INVOICE_SELECT)
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error("請求書が見つかりません");
    return mapInvoice(data);
  }

  async sendInvoice(id: string): Promise<Invoice> {
    const current = await this.getInvoice(id);
    if (!current) throw new Error("請求書が見つかりません");
    const patch: Record<string, unknown> = { sent_at: new Date().toISOString() };
    if (current.status === "draft") {
      patch.status = current.paymentMethod === "direct_debit" ? "awaiting_payment" : "sent";
    }
    const { data, error } = await this.db
      .from("invoices")
      .update(patch)
      .eq("id", id)
      .select(INVOICE_SELECT)
      .single();
    if (error) throw error;
    await this.logActivity({
      kind: "invoice_sent",
      message: `請求書 ${current.invoiceNumber} を送付`,
      actor: "担当者",
      amount: current.total,
      linkInvoiceId: id,
    });
    return mapInvoice(data);
  }

  async listPayments(filter?: { customerId?: string }): Promise<Payment[]> {
    let q = this.db
      .from("payments")
      .select("*")
      .is("deleted_at", null)
      .order("paid_at", { ascending: false });
    if (filter?.customerId) q = q.eq("customer_id", filter.customerId);
    const { data, error } = await q;
    if (error) throw error;
    return (data ?? []).map(mapPayment);
  }

  async recordPayment(input: PaymentInput): Promise<Payment> {
    const { data, error } = await this.db
      .from("payments")
      .insert({
        invoice_id: input.invoiceId ?? null,
        customer_id: input.customerId,
        amount: input.amount,
        method: input.method,
        status: "confirmed",
        paid_at: input.paidAt,
        reference: input.reference ?? "",
        matched_by: input.matchedBy ?? "manual",
        memo: input.memo ?? "",
      })
      .select("*")
      .single();
    if (error) throw error;
    if (input.invoiceId) {
      const inv = await this.getInvoice(input.invoiceId);
      if (inv) {
        const paid = inv.amountPaid + input.amount;
        const patch: Record<string, unknown> = { amount_paid: paid };
        if (paid >= inv.total) {
          patch.status = "paid";
          patch.paid_at = input.paidAt;
        } else if (paid > 0) {
          patch.status = "partially_paid";
        }
        const { error: invUpdError } = await this.db
          .from("invoices")
          .update(patch)
          .eq("id", input.invoiceId);
        if (invUpdError) throw invUpdError;
      }
    }
    await this.logActivity({
      kind: "payment_confirmed",
      message: `入金を確認（${input.reference || ""}）`,
      actor: "担当者",
      amount: input.amount,
      linkInvoiceId: input.invoiceId ?? null,
    });
    return mapPayment(data);
  }

  async listBatches(): Promise<DirectDebitBatch[]> {
    const { data, error } = await this.db
      .from("direct_debit_batches")
      .select("*, direct_debit_batch_items(*)")
      .is("deleted_at", null)
      .order("scheduled_date", { ascending: false });
    if (error) throw error;
    return (data ?? []).map(mapBatch);
  }

  async getBatch(id: string): Promise<DirectDebitBatch | null> {
    const { data, error } = await this.db
      .from("direct_debit_batches")
      .select("*, direct_debit_batch_items(*)")
      .eq("id", id)
      .is("deleted_at", null)
      .maybeSingle();
    if (error) throw error;
    return data ? mapBatch(data) : null;
  }

  async createBatchFromAwaiting(
    scheduledDate: string,
    invoiceIds?: string[],
  ): Promise<DirectDebitBatch> {
    let q = this.db
      .from("invoices")
      .select("*, invoice_items(*)")
      .eq("payment_method", "direct_debit")
      .in("status", ["awaiting_payment", "sent", "partially_paid", "overdue"])
      .is("deleted_at", null);
    if (invoiceIds) q = q.in("id", invoiceIds.length > 0 ? invoiceIds : ["00000000-0000-0000-0000-000000000000"]);
    const { data: invoices, error: invoicesError } = await q;
    if (invoicesError) throw invoicesError;
    const candidates = (invoices ?? []).map(mapInvoice).filter((inv) => inv.amountPaid < inv.total);

    // 既に(削除されていない)一覧に入っている請求書を除外する(NSS への二重登録を防ぐ)。
    // 全明細を読むと件数の上限で切り捨てられるため、候補の請求書に絞って少しずつ調べる
    const batched = new Set<string>();
    const candidateIds = candidates.map((inv) => inv.id);
    for (let i = 0; i < candidateIds.length; i += 200) {
      const { data: existingItems, error: itemsError } = await this.db
        .from("direct_debit_batch_items")
        .select("invoice_id, direct_debit_batches!inner(deleted_at)")
        .in("invoice_id", candidateIds.slice(i, i + 200))
        .is("direct_debit_batches.deleted_at", null);
      if (itemsError) throw itemsError;
      for (const r of existingItems ?? []) batched.add((r as { invoice_id: string }).invoice_id);
    }
    const targets = candidates.filter((inv) => !batched.has(inv.id));
    if (targets.length === 0) {
      throw new Error("引き落としの対象になる請求がありません（入金待ちの口座振替の請求が対象です）");
    }

    const { data: batchRow, error } = await this.db
      .from("direct_debit_batches")
      .insert({
        name: `${ym(new Date(scheduledDate))} NSS引き落とし`,
        scheduled_date: scheduledDate,
        status: "draft",
      })
      .select("*")
      .single();
    if (error) throw error;

    const mandates = await Promise.all(
      targets.map((inv) => this.getMandateByCustomer(inv.customerId)),
    );
    // 明細の書き込み失敗を握りつぶすと「空の一覧」が静かに出来上がる
    const { error: insertError } = await this.db.from("direct_debit_batch_items").insert(
      targets.map((inv, i) => ({
        batch_id: batchRow.id,
        invoice_id: inv.id,
        customer_id: inv.customerId,
        mandate_id: mandates[i]?.id ?? null,
        amount: inv.total - inv.amountPaid,
        result: "pending",
        result_reason: "",
      })),
    );
    if (insertError) {
      // 明細が入らなかった一覧は残さない
      await this.db.from("direct_debit_batches").delete().eq("id", batchRow.id);
      throw insertError;
    }
    return (await this.getBatch(batchRow.id))!;
  }

  async markBatchSubmitted(id: string, actor: string): Promise<DirectDebitBatch> {
    const batch = await this.getBatch(id);
    if (!batch) throw new Error("引き落としの一覧が見つかりません");
    if (batch.status === "completed") throw new Error("結果を反映済みの一覧です");
    const { error } = await this.db
      .from("direct_debit_batches")
      .update({ status: "submitted" })
      .eq("id", id);
    if (error) throw error;
    await this.logActivity({
      kind: "debit_registered",
      message: `${batch.name}（${batch.items.length}件）を NSS へ登録`,
      actor,
      amount: batch.items.reduce((s, i) => s + i.amount, 0),
      linkInvoiceId: null,
    });
    return (await this.getBatch(id))!;
  }

  async processBatch(
    id: string,
    results: BatchResultInput[],
    actor: string,
  ): Promise<DirectDebitBatch> {
    const batch = await this.getBatch(id);
    if (!batch) throw new Error("引き落としの一覧が見つかりません");
    let success = 0;
    let failed = 0;
    for (const r of results) {
      const item = batch.items.find((i) => i.id === r.itemId);
      // 反映済みの明細は二重に入金記録しない
      if (!item || item.result !== "pending") continue;
      if (r.result === "success") {
        // 結果待ちの明細だけを更新できたときに入金を記録する(同時操作での二重記録を防ぐ)
        const { data: updated, error: okError } = await this.db
          .from("direct_debit_batch_items")
          .update({ result: "success", result_reason: "" })
          .eq("id", item.id)
          .eq("result", "pending")
          .select("id");
        if (okError) throw okError;
        if (!updated?.length) continue;
        await this.recordPayment({
          invoiceId: item.invoiceId,
          customerId: item.customerId,
          amount: item.amount,
          method: "direct_debit",
          paidAt: batch.scheduledDate,
          reference: "NSS 口座振替",
          matchedBy: "auto",
          memo: `${batch.name} の引き落とし結果を反映（${actor}）`,
        });
        success++;
      } else {
        const { data: updated, error: ngError } = await this.db
          .from("direct_debit_batch_items")
          .update({ result: "failed", result_reason: r.reason?.trim() || "引き落とし不可" })
          .eq("id", item.id)
          .eq("result", "pending")
          .select("id");
        if (ngError) throw ngError;
        if (!updated?.length) continue;
        const { error: invError } = await this.db
          .from("invoices")
          .update({ status: "failed" })
          .eq("id", item.invoiceId)
          .neq("status", "paid");
        if (invError) throw invError;
        failed++;
      }
    }
    const after = (await this.getBatch(id))!;
    const status = after.items.every((i) => i.result !== "pending") ? "completed" : "processing";
    const { error: doneError } = await this.db
      .from("direct_debit_batches")
      .update({ status })
      .eq("id", id);
    if (doneError) throw doneError;
    if (success + failed > 0) {
      await this.logActivity({
        kind: "batch_processed",
        message: `${batch.name} の結果を反映（引き落とし済 ${success}件 / 不可 ${failed}件）`,
        actor,
        amount: after.items
          .filter((i) => i.result === "success")
          .reduce((s, i) => s + i.amount, 0),
        linkInvoiceId: null,
      });
    }
    return (await this.getBatch(id))!;
  }

  async listBankTransactions(): Promise<BankTransaction[]> {
    const { data, error } = await this.db
      .from("bank_transactions")
      .select("*")
      .is("deleted_at", null)
      .order("transaction_date", { ascending: false });
    if (error) throw error;
    return (data ?? []).map(mapBankTxn);
  }

  async importBankTransactions(rows: BankRowInput[]): Promise<BankTransaction[]> {
    const { data, error } = await this.db
      .from("bank_transactions")
      .insert(
        rows.map((r) => ({
          transaction_date: r.transactionDate,
          amount: r.amount,
          payer_name: r.payerName,
          description: r.description,
        })),
      )
      .select("*");
    if (error) throw error;
    return (data ?? []).map(mapBankTxn);
  }

  async matchBankTransaction(txnId: string, invoiceId: string): Promise<void> {
    const { data: txn, error: txnError } = await this.db
      .from("bank_transactions")
      .select("*")
      .eq("id", txnId)
      .maybeSingle();
    if (txnError) throw txnError;
    const inv = await this.getInvoice(invoiceId);
    if (!txn || !inv) throw new Error("対象が見つかりません");
    const payment = await this.recordPayment({
      invoiceId,
      customerId: inv.customerId,
      amount: Number(txn.amount),
      method: "bank_transfer",
      paidAt: txn.transaction_date,
      reference: txn.payer_name,
      matchedBy: "manual",
      memo: "銀行明細から消込",
    });
    const { error: matchError } = await this.db
      .from("bank_transactions")
      .update({ matched_invoice_id: invoiceId, matched_payment_id: payment.id })
      .eq("id", txnId);
    if (matchError) throw matchError;
  }

  async getDashboardMetrics(month?: string): Promise<DashboardMetrics> {
    const [invoicesRes, paymentsRes, subsRes, plansRes, customersRes] = await Promise.all([
      this.db.from("invoices").select(INVOICE_SELECT).is("deleted_at", null),
      this.db.from("payments").select("*").is("deleted_at", null),
      this.db.from("subscriptions").select("*").is("deleted_at", null),
      this.db.from("plans").select("*"),
      this.db.from("customers").select("*").is("deleted_at", null),
    ]);
    // 読み取り失敗を握りつぶすと売上ゼロ等の誤った数値を表示してしまう
    for (const res of [invoicesRes, paymentsRes, subsRes, plansRes, customersRes]) {
      if (res.error) throw res.error;
    }
    return computeDashboardMetrics({
      invoices: (invoicesRes.data ?? []).map(mapInvoice),
      payments: (paymentsRes.data ?? []).map(mapPayment),
      subscriptions: (subsRes.data ?? []).map(mapSubscription),
      plans: (plansRes.data ?? []).map(mapPlan),
      customers: (customersRes.data ?? []).map(mapCustomer),
      month,
    });
  }

  // --- 削除(ゴミ箱) / 復元 ---

  /** 種別 → テーブル名 */
  private deletableTable(entity: DeletableEntity): string {
    const map: Record<DeletableEntity, string> = {
      invoice: "invoices",
      customer: "customers",
      payment: "payments",
      subscription: "subscriptions",
      bank_transaction: "bank_transactions",
      batch: "direct_debit_batches",
    };
    const table = map[entity];
    if (!table) throw new Error("不正なデータ種別です");
    return table;
  }

  /** ゴミ箱一覧・ログ表示用の見出しを作る */
  private async describeRecord(
    entity: DeletableEntity,
    row: any,
  ): Promise<{ label: string; sublabel: string }> {
    const customerName = async (id: string | null) => {
      if (!id) return "";
      const { data } = await this.db.from("customers").select("name").eq("id", id).maybeSingle();
      return (data as any)?.name ?? "";
    };
    switch (entity) {
      case "invoice":
        return {
          label: row.invoice_number ?? row.id,
          sublabel: `${await customerName(row.customer_id)} ・ ${formatJPY(row.total ?? 0)} ・ ${row.issue_date ?? ""}`,
        };
      case "customer":
        return { label: row.name ?? row.id, sublabel: `${row.code ?? ""} ・ ${row.email || "—"}` };
      case "payment":
        return {
          label: `${formatJPY(row.amount ?? 0)} の入金`,
          sublabel: `${await customerName(row.customer_id)} ・ ${row.paid_at ?? ""}`,
        };
      case "subscription":
        return { label: await customerName(row.customer_id), sublabel: row.plan_id ?? "" };
      case "bank_transaction":
        return {
          label: `${row.payer_name ?? ""} ${formatJPY(row.amount ?? 0)}`,
          sublabel: row.transaction_date ?? "",
        };
      case "batch":
        return { label: row.name ?? row.id, sublabel: `引落予定 ${row.scheduled_date ?? ""}` };
      default:
        return { label: row.id, sublabel: "" };
    }
  }

  private async logDeletion(params: {
    entity: DeletableEntity;
    entityId: string;
    entityLabel: string;
    action: "delete" | "restore";
    actor: string;
    reason: string;
  }) {
    const { error } = await this.db.from("data_deletions").insert({
      entity: params.entity,
      entity_id: params.entityId,
      entity_label: params.entityLabel,
      action: params.action,
      actor: params.actor,
      reason: params.reason,
    });
    if (error) throw error;
  }

  async softDeleteRecord(
    entity: DeletableEntity,
    id: string,
    params: { actor: string; reason: string },
  ): Promise<void> {
    const table = this.deletableTable(entity);
    const { data: row, error: readError } = await this.db
      .from(table)
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (readError) throw readError;
    if (!row) throw new Error("対象のデータが見つかりません");
    if ((row as any).deleted_at) return;
    const { label } = await this.describeRecord(entity, row);
    const { error } = await this.db
      .from(table)
      .update({
        deleted_at: new Date().toISOString(),
        deleted_by: params.actor,
        delete_reason: params.reason,
      })
      .eq("id", id);
    if (error) throw error;
    await this.logDeletion({
      entity,
      entityId: id,
      entityLabel: label,
      action: "delete",
      actor: params.actor,
      reason: params.reason,
    });
  }

  async restoreRecord(
    entity: DeletableEntity,
    id: string,
    params: { actor: string },
  ): Promise<void> {
    const table = this.deletableTable(entity);
    const { data: row, error: readError } = await this.db
      .from(table)
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (readError) throw readError;
    if (!row) throw new Error("対象のデータが見つかりません");
    if (!(row as any).deleted_at) return;
    const { label } = await this.describeRecord(entity, row);
    const { error } = await this.db
      .from(table)
      .update({ deleted_at: null, deleted_by: null, delete_reason: null })
      .eq("id", id);
    if (error) throw error;
    await this.logDeletion({
      entity,
      entityId: id,
      entityLabel: label,
      action: "restore",
      actor: params.actor,
      reason: "",
    });
  }

  async listDeletedRecords(): Promise<DeletedRecord[]> {
    const entities: DeletableEntity[] = [
      "invoice",
      "customer",
      "payment",
      "subscription",
      "bank_transaction",
      "batch",
    ];
    const out: DeletedRecord[] = [];
    for (const entity of entities) {
      const { data, error } = await this.db
        .from(this.deletableTable(entity))
        .select("*")
        .not("deleted_at", "is", null);
      if (error) throw error;
      for (const row of data ?? []) {
        out.push({
          entity,
          id: (row as any).id,
          ...(await this.describeRecord(entity, row)),
          deletedAt: (row as any).deleted_at,
          deletedBy: (row as any).deleted_by ?? "",
          reason: (row as any).delete_reason ?? "",
        });
      }
    }
    return out.sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : -1));
  }

  async listDeletionLogs(limit = 100): Promise<DataDeletionLog[]> {
    const { data, error } = await this.db
      .from("data_deletions")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) throw error;
    return (data ?? []).map((r: any) => ({
      id: r.id,
      entity: r.entity as DeletableEntity,
      entityId: r.entity_id,
      entityLabel: r.entity_label ?? "",
      action: r.action as "delete" | "restore",
      actor: r.actor ?? "",
      reason: r.reason ?? "",
      createdAt: r.created_at,
    }));
  }

  async listActivities(limit = 12): Promise<Activity[]> {
    const { data, error } = await this.db
      .from("activities")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) throw error;
    return (data ?? []).map(mapActivity);
  }

  async runRecurringBilling(asOf?: string): Promise<{ created: Invoice[] }> {
    const asOfDate = asOf ?? toISODate(new Date());
    // 引き落とし日がこの月のうちの契約は、月初(発行日 = 1日)に請求書を作る
    const cutoff = recurringBillingCutoff(asOfDate);
    const { data: subs, error: subsError } = await this.db
      .from("subscriptions")
      .select("*")
      .eq("status", "active")
      .is("deleted_at", null) // 削除(ゴミ箱)済みの契約は生成しない
      .lte("next_billing_date", cutoff);
    if (subsError) throw subsError;
    const created: Invoice[] = [];
    for (const subRow of subs ?? []) {
      const sub = mapSubscription(subRow);
      const plan = await this.getPlan(sub.planId);
      if (!plan) continue;
      const period = ym(new Date(sub.nextBillingDate));
      // エラーを「未生成」と誤判定すると請求書が二重生成されるため伝播させる
      const { data: exists, error: existsError } = await this.db
        .from("invoices")
        .select("id")
        .eq("subscription_id", sub.id)
        .eq("billing_period", period)
        .maybeSingle();
      if (existsError) throw existsError;
      if (!exists) {
        const customer = await this.getCustomer(sub.customerId);
        const inv = await this.createInvoice({
          customerId: sub.customerId,
          type: "recurring",
          issueDate: `${period}-01`,
          dueDate: sub.nextBillingDate,
          paymentMethod: customer?.paymentMethod ?? "direct_debit",
          billingPeriod: period,
          subscriptionId: sub.id,
          items: subscriptionItems(
            plan,
            sub.optionKeys ?? [],
            period,
            sub.priceOverride,
            sub.storeCount ?? 1,
            sub.storeTiers,
          ),
          status: customer?.paymentMethod === "direct_debit" ? "awaiting_payment" : "sent",
        });
        created.push(inv);
      }
      const { error: nextError } = await this.db
        .from("subscriptions")
        .update({ next_billing_date: computeNextBillingDate(sub.nextBillingDate, sub.billingDay) })
        .eq("id", sub.id);
      if (nextError) throw nextError;
    }
    return { created };
  }

  // ---- 契約書テンプレート ----

  async listContractTemplates(): Promise<ContractTemplate[]> {
    const { data, error } = await this.db
      .from("contract_templates")
      .select("*")
      .order("created_at");
    if (error) throw error;
    if (!(data ?? []).some((r: any) => r.slug === defaultTemplateInput.slug)) {
      // 既定テンプレートを初回アクセス時に自動投入(slug 一意制約で競合は無視)
      await this.db
        .from("contract_templates")
        .upsert(
          {
            slug: defaultTemplateInput.slug,
            name: defaultTemplateInput.name,
            description: defaultTemplateInput.description,
            doc_title: defaultTemplateInput.docTitle,
            preamble: defaultTemplateInput.preamble,
            sections: defaultTemplateInput.sections,
            fee_tables: defaultTemplateInput.feeTables,
            provider_default: defaultTemplateInput.providerDefault,
            version: 1,
            active: true,
          },
          { onConflict: "slug", ignoreDuplicates: true },
        );
      const { data: again, error: err2 } = await this.db
        .from("contract_templates")
        .select("*")
        .order("created_at");
      if (err2) throw err2;
      return (again ?? []).map(mapContractTemplate);
    }
    return (data ?? []).map(mapContractTemplate);
  }

  async getContractTemplate(id: string): Promise<ContractTemplate | null> {
    const { data, error } = await this.db
      .from("contract_templates")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    return data ? mapContractTemplate(data) : null;
  }

  async createContractTemplate(input: ContractTemplateInput): Promise<ContractTemplate> {
    const { data, error } = await this.db
      .from("contract_templates")
      .insert({
        slug: input.slug ?? genId("tpl"),
        name: input.name,
        description: input.description ?? "",
        doc_title: input.docTitle,
        preamble: input.preamble ?? "",
        sections: input.sections,
        fee_tables: input.feeTables,
        provider_default: input.providerDefault,
        version: 1,
        active: input.active ?? true,
      })
      .select("*")
      .single();
    if (error) throw error;
    return mapContractTemplate(data);
  }

  async updateContractTemplate(
    id: string,
    input: Partial<ContractTemplateInput>,
  ): Promise<ContractTemplate> {
    const current = await this.getContractTemplate(id);
    if (!current) throw new Error("テンプレートが見つかりません");
    const patch: Record<string, unknown> = { version: current.version + 1 };
    if (input.name !== undefined) patch.name = input.name;
    if (input.description !== undefined) patch.description = input.description;
    if (input.docTitle !== undefined) patch.doc_title = input.docTitle;
    if (input.preamble !== undefined) patch.preamble = input.preamble;
    if (input.sections !== undefined) patch.sections = input.sections;
    if (input.feeTables !== undefined) patch.fee_tables = input.feeTables;
    if (input.providerDefault !== undefined) patch.provider_default = input.providerDefault;
    if (input.active !== undefined) patch.active = input.active;
    const { data, error } = await this.db
      .from("contract_templates")
      .update(patch)
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    return mapContractTemplate(data);
  }

  // ---- 契約書 / 電子契約 ----

  private async logContractEvent(contractId: string, e: ContractEventInput): Promise<void> {
    const { error } = await this.db.from("contract_events").insert({
      contract_id: contractId,
      type: e.type,
      actor: e.actor,
      ip: e.ip ?? "",
      user_agent: e.userAgent ?? "",
      detail: e.detail ?? "",
      content_hash: e.contentHash ?? "",
    });
    if (error) throw error;
  }

  private decorateContract(r: any): ContractWithCustomer {
    const c = mapContract(r);
    return {
      ...c,
      status: effectiveContractStatus(c),
      customer: mapCustomer(r.customer),
    };
  }

  /**
   * 保存値そのままの契約(実効ステータス補正なし)。
   * 状態遷移の判定に使う。getContract() は期限切れを expired に補正するため、
   * それで判定すると期限切れ契約の再送・取消・書面締結登録ができなくなる。
   */
  private async rawContract(id: string): Promise<Contract | null> {
    const { data, error } = await this.db
      .from("contracts")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    return data ? mapContract(data) : null;
  }

  private async rawContractByToken(token: string): Promise<Contract | null> {
    if (!token) return null;
    const { data, error } = await this.db
      .from("contracts")
      .select("*")
      .eq("sign_token", token)
      .maybeSingle();
    if (error) throw error;
    return data ? mapContract(data) : null;
  }

  /** アクセスコード失敗の原子的カウント(加算後の値を返す) */
  private async bumpCodeAttempts(contractId: string, fallback: number): Promise<number> {
    const { data, error } = await this.db.rpc("bump_contract_code_attempts", {
      cid: contractId,
    });
    if (error || typeof data !== "number") return fallback + 1;
    return data;
  }

  async listContracts(filter?: ContractFilter): Promise<ContractWithCustomer[]> {
    let q = this.db
      .from("contracts")
      .select(CONTRACT_SELECT)
      .order("created_at", { ascending: false });
    if (filter?.customerId) q = q.eq("customer_id", filter.customerId);
    const { data, error } = await q;
    if (error) throw error;
    let list = (data ?? []).map((r: any) => this.decorateContract(r));
    if (filter?.status && filter.status !== "all") {
      list = list.filter((c) => c.status === filter.status);
    }
    if (filter?.search) {
      const s = filter.search.toLowerCase();
      list = list.filter(
        (c) =>
          c.contractNumber.toLowerCase().includes(s) ||
          c.title.toLowerCase().includes(s) ||
          c.customer?.name.toLowerCase().includes(s),
      );
    }
    return list;
  }

  async getContract(id: string): Promise<ContractWithCustomer | null> {
    const { data, error } = await this.db
      .from("contracts")
      .select(CONTRACT_SELECT)
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    return data ? this.decorateContract(data) : null;
  }

  async getContractByToken(token: string): Promise<ContractWithCustomer | null> {
    if (!token) return null;
    const { data, error } = await this.db
      .from("contracts")
      .select(CONTRACT_SELECT)
      .eq("sign_token", token)
      .maybeSingle();
    if (error) throw error;
    return data ? this.decorateContract(data) : null;
  }

  async createContract(input: ContractInput): Promise<Contract> {
    const { data: existing, error: numsError } = await this.db
      .from("contracts")
      .select("contract_number");
    if (numsError) throw numsError;
    const number = nextInvoiceNumber(
      "CTR",
      toISODate(new Date()),
      (existing ?? []).map((r: any) => r.contract_number),
    );
    const { data, error } = await this.db
      .from("contracts")
      .insert({
        contract_number: number,
        customer_id: input.customerId,
        template_id: input.templateId ?? null,
        template_version: input.templateVersion ?? null,
        title: input.title,
        preamble: input.preamble ?? "",
        status: "draft",
        provider: input.provider,
        customer_party: input.customerParty,
        sections: input.sections,
        fee_tables: input.feeTables,
        terms: input.terms,
        created_by: input.createdBy ?? "",
      })
      .select("*")
      .single();
    if (error) throw error;
    await this.logContractEvent(data.id, {
      type: "created",
      actor: input.createdBy || "担当者",
      detail: "契約書を作成",
    });
    await this.logActivity({
      kind: "contract_created",
      message: `契約書 ${number} を作成`,
      actor: input.createdBy || "担当者",
      amount: null,
      linkInvoiceId: null,
    });
    return mapContract(data);
  }

  async updateContractDraft(id: string, input: Partial<ContractInput>): Promise<Contract> {
    const current = await this.rawContract(id);
    if (!current) throw new Error("契約書が見つかりません");
    if (current.status !== "draft") {
      throw new Error("送付済みの契約書は編集できません。取消して新しい契約書を作成してください。");
    }
    const patch: Record<string, unknown> = {};
    if (input.customerId !== undefined) patch.customer_id = input.customerId;
    if (input.title !== undefined) patch.title = input.title;
    if (input.preamble !== undefined) patch.preamble = input.preamble;
    if (input.provider !== undefined) patch.provider = input.provider;
    if (input.customerParty !== undefined) patch.customer_party = input.customerParty;
    if (input.sections !== undefined) patch.sections = input.sections;
    if (input.feeTables !== undefined) patch.fee_tables = input.feeTables;
    if (input.terms !== undefined) patch.terms = input.terms;
    const { data, error } = await this.db
      .from("contracts")
      .update(patch)
      .eq("id", id)
      .eq("status", "draft") // 競合ガード: 下書きの間のみ更新
      .select("*");
    if (error) throw error;
    if (!data || data.length === 0) {
      throw new Error("他の操作と競合しました。画面を更新して再度お試しください。");
    }
    await this.logContractEvent(id, {
      type: "updated",
      actor: input.createdBy || "担当者",
      detail: "下書きを更新",
    });
    return mapContract(data[0]);
  }

  async markContractSent(id: string, params: ContractSendParams): Promise<Contract> {
    const current = await this.rawContract(id);
    if (!current) throw new Error("契約書が見つかりません");
    if (!["draft", "sent", "viewed"].includes(current.status)) {
      throw new Error("このステータスの契約書は送付できません");
    }
    const isResend = current.status !== "draft";
    if (isResend && current.contentHash && current.contentHash !== params.contentHash) {
      throw new Error("契約内容のハッシュが一致しません(内容が変更されています)");
    }
    const { data, error } = await this.db
      .from("contracts")
      .update({
        status: "sent",
        sign_token: params.token,
        access_code: params.accessCode,
        access_code_attempts: 0,
        expires_at: params.expiresAt,
        content_hash: params.contentHash,
        sent_at: new Date().toISOString(),
        signer_email: params.signerEmail,
      })
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    await this.logContractEvent(id, {
      type: "sent",
      actor: params.actor,
      ip: params.ip,
      userAgent: params.userAgent,
      detail: contractSendDetail({
        deliveryMethod: params.deliveryMethod,
        signerEmail: params.signerEmail,
        hasAccessCode: !!params.accessCode,
        isResend,
      }),
      contentHash: params.contentHash,
    });
    // 申込・契約URL(お客様がその場で署名)は、申込受付・締結の記録で足りるので残さない
    if (params.deliveryMethod !== "form") {
      await this.logActivity({
        kind: "contract_sent",
        message:
          params.deliveryMethod === "link"
            ? `契約書 ${current.contractNumber} の署名リンクを発行`
            : `契約書 ${current.contractNumber} の署名依頼を送付`,
        actor: params.actor,
        amount: null,
        linkInvoiceId: null,
      });
    }
    return mapContract(data);
  }

  async recordContractViewed(
    token: string,
    meta: { ip: string; userAgent: string },
  ): Promise<void> {
    const c = await this.rawContractByToken(token);
    if (!c) return;
    if (c.status !== "sent" && c.status !== "viewed") return;
    const patch: Record<string, unknown> = {};
    if (!c.firstViewedAt) patch.first_viewed_at = new Date().toISOString();
    if (c.status === "sent") patch.status = "viewed";
    if (Object.keys(patch).length > 0) {
      const { error } = await this.db.from("contracts").update(patch).eq("id", c.id);
      if (error) return; // 状態を更新できなかった場合は証跡も残さない(不整合防止)
    }
    await this.logContractEvent(c.id, {
      type: "viewed",
      actor: c.customerParty.representative || "契約者",
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  }

  async verifyContractAccessCode(
    token: string,
    code: string,
    meta: { ip: string; userAgent: string },
  ): Promise<{ ok: boolean; locked?: boolean; error?: string }> {
    const c = await this.rawContractByToken(token);
    if (!c) return { ok: false, error: "契約書が見つかりません" };
    if (!c.accessCode) return { ok: true };
    if (c.accessCodeAttempts >= CONTRACT_CODE_MAX_ATTEMPTS) {
      return { ok: false, locked: true, error: "試行回数の上限に達しました。送信元にお問い合わせください。" };
    }
    if (code === c.accessCode) {
      await this.logContractEvent(c.id, {
        type: "code_verified",
        actor: c.customerParty.representative || "契約者",
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      await this.recordContractViewed(token, meta);
      return { ok: true };
    }
    const attempts = await this.bumpCodeAttempts(c.id, c.accessCodeAttempts);
    await this.logContractEvent(c.id, {
      type: "code_failed",
      actor: "契約者",
      ip: meta.ip,
      userAgent: meta.userAgent,
      detail: `失敗 ${attempts} 回目`,
    });
    const locked = attempts >= CONTRACT_CODE_MAX_ATTEMPTS;
    return {
      ok: false,
      locked,
      error: locked
        ? "試行回数の上限に達しました。送信元にお問い合わせください。"
        : "アクセスコードが一致しません",
    };
  }

  async signContract(token: string, params: ContractSignParams): Promise<ContractActionResult> {
    const c = await this.rawContractByToken(token);
    if (!c) return { ok: false, error: "契約書が見つかりません" };
    if (c.status !== "sent" && c.status !== "viewed") {
      return { ok: false, error: "この契約書は署名できる状態ではありません" };
    }
    if (c.expiresAt && new Date(c.expiresAt).getTime() < Date.now()) {
      return { ok: false, error: "署名期限が切れています。送信元に再送を依頼してください。" };
    }
    if (c.accessCode) {
      if (c.accessCodeAttempts >= CONTRACT_CODE_MAX_ATTEMPTS) {
        return { ok: false, locked: true, error: "試行回数の上限に達しました" };
      }
      if (params.accessCode !== c.accessCode) {
        // 署名アクション経由の総当たりも試行回数に数え、証跡に残す
        const attempts = await this.bumpCodeAttempts(c.id, c.accessCodeAttempts);
        await this.logContractEvent(c.id, {
          type: "code_failed",
          actor: "契約者",
          ip: params.ip,
          userAgent: params.userAgent,
          detail: `署名時のコード不一致 (失敗 ${attempts} 回目)`,
        });
        return { ok: false, error: "アクセスコードが一致しません" };
      }
    }
    // 改ざん検知: 送付時に固定化したハッシュと現在の内容を照合
    const recomputed = computeContractHash(c);
    if (!c.contentHash || recomputed !== c.contentHash) {
      return {
        ok: false,
        error: "契約内容の整合性エラーが検出されました。送信元にお問い合わせください。",
      };
    }
    const now = new Date().toISOString();
    const { data, error } = await this.db
      .from("contracts")
      .update({
        status: "signed",
        signed_at: now,
        signer_name: params.signerName,
        signer_ip: params.ip,
        signer_user_agent: params.userAgent,
      })
      .eq("id", c.id)
      .in("status", ["sent", "viewed"]) // 競合ガード(二重署名防止)
      .select("*");
    if (error) return { ok: false, error: error.message };
    if (!data || data.length === 0) {
      return { ok: false, error: "この契約書は既に処理されています" };
    }
    await this.logContractEvent(c.id, {
      type: "signed",
      actor: params.signerName,
      ip: params.ip,
      userAgent: params.userAgent,
      detail: "電子署名(同意)。内容ハッシュ照合 OK",
      contentHash: c.contentHash,
    });
    await this.logActivity({
      kind: "contract_signed",
      message: `契約書 ${c.contractNumber} に電子署名されました`,
      actor: params.signerName,
      amount: null,
      linkInvoiceId: null,
    });
    return { ok: true, contract: mapContract(data[0]) };
  }

  async declineContract(
    token: string,
    params: { reason: string; accessCode?: string; ip: string; userAgent: string },
  ): Promise<ContractActionResult> {
    const c = await this.rawContractByToken(token);
    if (!c) return { ok: false, error: "契約書が見つかりません" };
    if (c.status !== "sent" && c.status !== "viewed") {
      return { ok: false, error: "この契約書は辞退できる状態ではありません" };
    }
    if (c.accessCode) {
      if (c.accessCodeAttempts >= CONTRACT_CODE_MAX_ATTEMPTS) {
        return { ok: false, locked: true, error: "試行回数の上限に達しました" };
      }
      if (params.accessCode !== c.accessCode) {
        const attempts = await this.bumpCodeAttempts(c.id, c.accessCodeAttempts);
        await this.logContractEvent(c.id, {
          type: "code_failed",
          actor: "契約者",
          ip: params.ip,
          userAgent: params.userAgent,
          detail: `辞退時のコード不一致 (失敗 ${attempts} 回目)`,
        });
        return { ok: false, error: "アクセスコードが一致しません" };
      }
    }
    const { data, error } = await this.db
      .from("contracts")
      .update({
        status: "declined",
        declined_at: new Date().toISOString(),
        decline_reason: params.reason,
      })
      .eq("id", c.id)
      .in("status", ["sent", "viewed"])
      .select("*");
    if (error) return { ok: false, error: error.message };
    if (!data || data.length === 0) {
      return { ok: false, error: "この契約書は既に処理されています" };
    }
    await this.logContractEvent(c.id, {
      type: "declined",
      actor: c.customerParty.representative || "契約者",
      ip: params.ip,
      userAgent: params.userAgent,
      detail: params.reason,
    });
    return { ok: true, contract: mapContract(data[0]) };
  }

  async cancelContract(id: string, reason: string, actor: string): Promise<Contract> {
    const current = await this.rawContract(id);
    if (!current) throw new Error("契約書が見つかりません");
    if (!["draft", "sent", "viewed"].includes(current.status)) {
      throw new Error("締結済み・終了済みの契約書は取消できません");
    }
    const { data, error } = await this.db
      .from("contracts")
      .update({
        status: "canceled",
        canceled_at: new Date().toISOString(),
        cancel_reason: reason,
        sign_token: null, // 署名リンクを無効化
      })
      .eq("id", id)
      .in("status", ["draft", "sent", "viewed"])
      .select("*");
    if (error) throw error;
    if (!data || data.length === 0) {
      throw new Error("他の操作と競合しました。画面を更新して再度お試しください。");
    }
    await this.logContractEvent(id, { type: "canceled", actor, detail: reason });
    return mapContract(data[0]);
  }

  async markContractSignedManually(
    id: string,
    params: { signerName: string; signedAt: string; note: string; actor: string },
  ): Promise<Contract> {
    const current = await this.rawContract(id);
    if (!current) throw new Error("契約書が見つかりません");
    if (!["draft", "sent", "viewed"].includes(current.status)) {
      throw new Error("このステータスの契約書は締結登録できません");
    }
    const contentHash = current.contentHash ?? computeContractHash(current);
    const patch: Record<string, unknown> = {
      status: "signed",
      signed_at: params.signedAt,
      signer_name: params.signerName,
      sign_token: null, // 未使用の署名リンクを無効化
    };
    // 未送付(下書き)から直接締結する場合のみ内容を凍結
    if (!current.contentHash) patch.content_hash = contentHash;
    const { data: rows, error } = await this.db
      .from("contracts")
      .update(patch)
      .eq("id", id)
      .in("status", ["draft", "sent", "viewed"])
      .select("*");
    if (error) throw error;
    if (!rows || rows.length === 0) {
      throw new Error("他の操作と競合しました。画面を更新して再度お試しください。");
    }
    const data = rows[0];
    await this.logContractEvent(id, {
      type: "manual_signed",
      actor: params.actor,
      detail: `書面締結を登録: 署名者 ${params.signerName}${params.note ? ` / ${params.note}` : ""}`,
      contentHash,
    });
    return mapContract(data);
  }

  async linkContractBilling(
    id: string,
    params: {
      subscriptionId?: string | null;
      invoiceId?: string | null;
      actor: string;
      detail?: string;
      guardUnlinked?: boolean;
    },
  ): Promise<Contract | null> {
    const patch: Record<string, unknown> = {};
    if (params.subscriptionId !== undefined) patch.linked_subscription_id = params.subscriptionId;
    if (params.invoiceId !== undefined) patch.linked_invoice_id = params.invoiceId;
    let q = this.db.from("contracts").update(patch).eq("id", id);
    if (params.guardUnlinked) {
      // 並行実行ガード: 未紐付けの場合のみ更新できる
      q = q.is("linked_subscription_id", null).is("linked_invoice_id", null);
    }
    const { data, error } = await q.select("*");
    if (error) throw error;
    if (!data || data.length === 0) {
      if (params.guardUnlinked) return null; // 先に別の実行が紐付け済み
      throw new Error("契約書が見つかりません");
    }
    await this.logContractEvent(id, {
      type: "billing_linked",
      actor: params.actor,
      detail: params.detail ?? "請求連携を開始",
    });
    return mapContract(data[0]);
  }

  async listContractEvents(contractId: string): Promise<ContractEvent[]> {
    const { data, error } = await this.db
      .from("contract_events")
      .select("*")
      .eq("contract_id", contractId)
      .order("created_at");
    if (error) throw error;
    return (data ?? []).map(mapContractEvent);
  }

  async addContractEvent(contractId: string, event: ContractEventInput): Promise<void> {
    await this.logContractEvent(contractId, event);
  }

  // --- 開発依頼 / 進捗管理 ---

  async listDevIssues(filter?: DevIssueFilter): Promise<DevIssue[]> {
    let q = this.db
      .from("dev_issues")
      .select(DEV_ISSUE_SELECT)
      .order("created_at", { ascending: false });
    if (filter?.status && filter.status !== "all") q = q.eq("status", filter.status);
    if (filter?.category && filter.category !== "all") q = q.eq("category", filter.category);
    if (filter?.priority && filter.priority !== "all") q = q.eq("priority", filter.priority);
    if (filter?.search) {
      const s = `%${filter.search}%`;
      q = q.or(`title.ilike.${s},detail.ilike.${s},dev_note.ilike.${s},requester_name.ilike.${s}`);
    }
    const { data, error } = await q;
    if (error) throw error;
    return this.attachDevIssueReplies((data ?? []).map(mapDevIssue));
  }

  async getDevIssue(id: string): Promise<DevIssue | null> {
    const { data, error } = await this.db
      .from("dev_issues")
      .select(DEV_ISSUE_SELECT)
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const [issue] = await this.attachDevIssueReplies([mapDevIssue(data)]);
    return issue;
  }

  /**
   * 依頼に追加ヒアリングのやり取りを添える(まとめて1クエリ)。
   * 移行(0018)未適用でも一覧・詳細が落ちないよう、取得できなければ返信なしとして扱う。
   */
  private async attachDevIssueReplies(issues: DevIssue[]): Promise<DevIssue[]> {
    if (issues.length === 0) return issues;
    try {
      const { data, error } = await this.db
        .from("dev_issue_replies")
        .select("*")
        .in(
          "issue_id",
          issues.map((i) => i.id),
        )
        .order("created_at", { ascending: true });
      if (error) throw error;
      const byIssue = new Map<string, DevIssueReply[]>();
      for (const row of data ?? []) {
        const reply = mapDevReply(row);
        const list = byIssue.get(reply.issueId);
        if (list) list.push(reply);
        else byIssue.set(reply.issueId, [reply]);
      }
      for (const issue of issues) issue.replies = byIssue.get(issue.id) ?? [];
    } catch {
      // 移行未適用など。返信は空のままにして本体の表示は続ける
    }
    return issues;
  }

  async reorderDevIssues(orderedIds: string[]): Promise<void> {
    if (orderedIds.length === 0) return;
    // 対象の依頼が現在持っている並び順の枠を、渡された順に割り当て直す
    const { data, error } = await this.db
      .from("dev_issues")
      .select("id, sort_order")
      .in("id", orderedIds);
    if (error) throw error;
    const current = new Map<string, number>(
      (data ?? []).map((r: any) => [r.id as string, Number(r.sort_order ?? 0)]),
    );
    const slots = [...current.values()].sort((a, b) => a - b);
    const targets = orderedIds.filter((id) => current.has(id));
    for (const [index, id] of targets.entries()) {
      const next = slots[index];
      if (current.get(id) === next) continue;
      const { error: upError } = await this.db
        .from("dev_issues")
        .update({ sort_order: next })
        .eq("id", id);
      if (upError) throw upError;
    }
  }

  async createDevIssue(input: DevIssueInput): Promise<DevIssue> {
    const { data, error } = await this.db
      .from("dev_issues")
      .insert({
        title: input.title,
        detail: input.detail ?? "",
        category: input.category,
        priority: input.priority ?? "medium",
        status: "open",
        execution: "undecided",
        // デモID等の uuid でない依頼者IDは NULL(表示は requester_name を使う)
        requester_id: isUuid(input.requester.id) ? input.requester.id : null,
        requester_name: input.requester.name,
      })
      .select(DEV_ISSUE_SELECT)
      .single();
    if (error) throw error;
    const issue = mapDevIssue(data);
    // 通知のための依頼者IDは元の値を保持する
    issue.requesterId = input.requester.id;
    await this.notifyDevIssue(
      "issue_created",
      issue,
      `${input.requester.name} さんが #${issue.issueNumber}「${issue.title}」を登録しました`,
      input.requester.id,
    );
    return issue;
  }

  async updateDevIssue(
    id: string,
    input: DevIssueUpdateInput,
    actor: ActorRef,
  ): Promise<DevIssue> {
    const before = await this.getDevIssue(id);
    if (!before) throw new Error("開発依頼が見つかりません");
    const patch: Record<string, unknown> = {};
    if (input.title !== undefined) patch.title = input.title;
    if (input.detail !== undefined) patch.detail = input.detail;
    if (input.category !== undefined) patch.category = input.category;
    if (input.priority !== undefined) patch.priority = input.priority;
    if (input.status !== undefined) patch.status = input.status;
    if (input.completedDate !== undefined) patch.completed_date = input.completedDate;
    if (input.devNote !== undefined) patch.dev_note = input.devNote;
    // 対応完了にした場合、完了日が未入力なら当日を補完する
    const nextStatus = (input.status ?? before.status) as DevIssue["status"];
    const nextCompleted =
      input.completedDate !== undefined ? input.completedDate : before.completedDate;
    if (nextStatus === "done" && !nextCompleted) {
      patch.completed_date = toISODate(new Date());
    }
    if (Object.keys(patch).length === 0) return before;
    const { data, error } = await this.db
      .from("dev_issues")
      .update(patch)
      .eq("id", id)
      .select(DEV_ISSUE_SELECT)
      .single();
    if (error) throw error;
    const issue = mapDevIssue(data);
    if (issue.status !== before.status) {
      if (issue.status === "done") {
        await this.notifyDevIssue(
          "issue_done",
          issue,
          `#${issue.issueNumber}「${issue.title}」が対応完了になりました（${actor.name}）`,
          actor.id,
        );
      } else if (issue.status === "hearing") {
        await this.notifyDevIssue(
          "issue_hearing",
          issue,
          `#${issue.issueNumber}「${issue.title}」に追加ヒアリングがあります（${actor.name}）`,
          actor.id,
        );
      }
    }
    return issue;
  }

  async setDevIssueApproval(
    issueId: string,
    approver: ActorRef,
    decision: DevApprovalDecision | null,
  ): Promise<DevIssue> {
    const before = await this.getDevIssue(issueId);
    if (!before) throw new Error("開発依頼が見つかりません");
    // 自分の判定を入れ替える(取消は削除のみ)
    const { error: delError } = await this.db
      .from("dev_issue_approvals")
      .delete()
      .eq("issue_id", issueId)
      .eq("approver_id", approver.id);
    if (delError) throw delError;
    if (decision) {
      const { error: insError } = await this.db.from("dev_issue_approvals").insert({
        issue_id: issueId,
        approver_id: approver.id,
        approver_name: approver.name,
        decision,
      });
      if (insError) throw insError;
    }
    const { data: apRows, error: apError } = await this.db
      .from("dev_issue_approvals")
      .select("*")
      .eq("issue_id", issueId);
    if (apError) throw apError;
    // 承認者(管理者)全員の承諾で「実行」になる
    const { data: approverRows } = await this.db.from("profiles").select("*");
    const approverCount = (approverRows ?? []).filter((r: any) =>
      isProductAdmin(normalizeRoles({ role: r.role as Role, roles: (r.roles as Role[]) ?? null })),
    ).length;
    const execution = computeDevExecution(
      (apRows ?? []).map((r: any) => r.decision as DevApprovalDecision),
      approverCount,
    );
    // 全体管理者が直接設定している間は、承諾の増減で実行有無を上書きしない
    const patch = before.executionSetByName ? {} : { execution };
    const { data, error } = await this.db
      .from("dev_issues")
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq("id", issueId)
      .select(DEV_ISSUE_SELECT)
      .single();
    if (error) throw error;
    const issue = mapDevIssue(data);
    if (issue.execution !== before.execution && issue.execution !== "undecided") {
      await this.notifyDevIssue(
        "issue_execution",
        issue,
        `#${issue.issueNumber}「${issue.title}」の実行有無が「${devIssueExecutionLabels[issue.execution]}」になりました`,
        approver.id,
      );
    }
    return issue;
  }

  async setDevIssueExecution(
    issueId: string,
    execution: DevIssueExecution | null,
    actor: ActorRef,
  ): Promise<DevIssue> {
    const before = await this.getDevIssue(issueId);
    if (!before) throw new Error("開発依頼が見つかりません");
    let patch: Record<string, unknown>;
    if (execution === null) {
      // 直接設定を解除し、承諾状況からの自動判定に戻す
      const { data: apRows, error: apError } = await this.db
        .from("dev_issue_approvals")
        .select("decision")
        .eq("issue_id", issueId);
      if (apError) throw apError;
      patch = {
        execution: computeDevExecution(
          (apRows ?? []).map((r: any) => r.decision as DevApprovalDecision),
        ),
        execution_set_by_name: null,
        execution_set_at: null,
      };
    } else {
      patch = {
        execution,
        execution_set_by_name: actor.name,
        execution_set_at: new Date().toISOString(),
      };
    }
    const { data, error } = await this.db
      .from("dev_issues")
      .update(patch)
      .eq("id", issueId)
      .select(DEV_ISSUE_SELECT)
      .single();
    if (error) throw error;
    const issue = mapDevIssue(data);
    if (issue.execution !== before.execution && issue.execution !== "undecided") {
      await this.notifyDevIssue(
        "issue_execution",
        issue,
        `#${issue.issueNumber}「${issue.title}」の実行有無が「${devIssueExecutionLabels[issue.execution]}」になりました（${actor.name}）`,
        actor.id,
      );
    }
    return issue;
  }

  async deleteDevIssue(id: string): Promise<void> {
    const before = await this.getDevIssue(id);
    if (!before) throw new Error("開発依頼が見つかりません");
    // 添付画像の実体(Storage)のパスを先に控えておく
    const { data: attRows, error: attError } = await this.db
      .from("dev_issue_attachments")
      .select("storage_path")
      .eq("issue_id", id);
    if (attError) throw attError;
    // 実行判定・通知・添付メタデータはFKのcascadeで一緒に削除される
    const { error } = await this.db.from("dev_issues").delete().eq("id", id);
    if (error) throw error;
    // 実体の削除は best-effort(メタデータが消えていれば表示されない)
    const paths = (attRows ?? [])
      .map((r: any) => r.storage_path as string)
      .filter(Boolean);
    if (paths.length > 0) {
      await this.db.storage.from(ATTACHMENT_BUCKET).remove(paths);
    }
  }

  // --- 開発依頼の添付画像 (Supabase Storage) ---

  /** バケットが無ければ作成(マイグレーションで作成済みなら何もしない) */
  private attachmentBucketReady = false;
  private async ensureAttachmentBucket(): Promise<void> {
    if (this.attachmentBucketReady) return;
    try {
      const { error } = await this.db.storage.createBucket(ATTACHMENT_BUCKET, {
        public: false,
      });
      // 既存(重複)エラーは成功扱い
      if (error && !/already exists|duplicate/i.test(error.message)) throw error;
      this.attachmentBucketReady = true;
    } catch (e) {
      const msg = (e as Error).message ?? "";
      if (/already exists|duplicate/i.test(msg)) {
        this.attachmentBucketReady = true;
        return;
      }
      throw new Error(
        "添付画像の保存先(Storageバケット)を作成できませんでした。" +
          "SUPABASE_SERVICE_ROLE_KEY の設定を確認してください: " + msg,
      );
    }
  }

  // --- 追加ヒアリングの返信 ---

  async listDevIssueReplies(issueId: string): Promise<DevIssueReply[]> {
    const { data, error } = await this.db
      .from("dev_issue_replies")
      .select("*")
      .eq("issue_id", issueId)
      .order("created_at", { ascending: true });
    if (error) throw error;
    return (data ?? []).map(mapDevReply);
  }

  async addDevIssueReply(issueId: string, input: DevIssueReplyInput): Promise<DevIssueReply> {
    const issue = await this.getDevIssue(issueId);
    if (!issue) throw new Error("開発依頼が見つかりません");
    const body = input.body.trim();
    if (!body) throw new Error("返信内容を入力してください");
    const { data, error } = await this.db
      .from("dev_issue_replies")
      .insert({
        issue_id: issueId,
        // デモID等の uuid でない投稿者IDは NULL(表示は author_name を使う)
        author_id: isUuid(input.author.id) ? input.author.id : null,
        author_name: input.author.name,
        author_role: input.authorRole,
        body,
      })
      .select("*")
      .single();
    if (error) throw error;
    const reply = mapDevReply(data);
    reply.authorId = input.author.id;
    // 相手側(依頼者⇔エンジニア)へ共有し、誰に届いたかを返信に残す
    const notifiedNames = await this.notifyDevIssue(
      "issue_hearing_reply",
      issue,
      `#${issue.issueNumber}「${issue.title}」の追加ヒアリングに ${input.author.name} さんが返信しました`,
      input.author.id,
    );
    reply.notifiedNames = notifiedNames;
    if (notifiedNames.length > 0) {
      // 共有先の表示に使う。記録に失敗しても通知自体は届いている
      await this.db
        .from("dev_issue_replies")
        .update({ notified_names: notifiedNames })
        .eq("id", reply.id);
    }
    // 一覧の「最終更新」がやり取りに追従するようにする(updated_at はトリガーで更新される)
    await this.db.from("dev_issues").update({ status: issue.status }).eq("id", issueId);
    return reply;
  }

  async listDevIssueAttachments(issueId: string): Promise<DevIssueAttachment[]> {
    const { data, error } = await this.db
      .from("dev_issue_attachments")
      .select("*")
      .eq("issue_id", issueId)
      .order("created_at", { ascending: true });
    if (error) throw error;
    const rows = data ?? [];
    if (rows.length === 0) return [];
    const { data: signed, error: signError } = await this.db.storage
      .from(ATTACHMENT_BUCKET)
      .createSignedUrls(rows.map((r: any) => r.storage_path), ATTACHMENT_URL_TTL);
    if (signError) throw signError;
    const urlByPath = new Map<string, string>();
    for (const s of signed ?? []) {
      if (s.path && s.signedUrl) urlByPath.set(s.path, s.signedUrl);
    }
    return rows.map((r: any) => mapAttachment(r, urlByPath.get(r.storage_path) ?? ""));
  }

  async addDevIssueAttachment(
    issueId: string,
    input: DevIssueAttachmentInput,
  ): Promise<DevIssueAttachment> {
    const match = /^data:([^;,]+);base64,(.+)$/s.exec(input.dataUrl);
    if (!match) throw new Error("画像データの形式が不正です");
    const contentType = input.contentType || match[1];
    const bytes = Buffer.from(match[2], "base64");
    if (bytes.byteLength > 6 * 1024 * 1024) {
      throw new Error("画像が大きすぎます(6MBまで)。縮小して再度お試しください");
    }
    await this.ensureAttachmentBucket();
    const id = genId("att");
    const ext = contentType === "image/jpeg" ? "jpg" : contentType === "image/webp" ? "webp" : "png";
    const path = `${issueId}/${id}.${ext}`;
    const { error: upError } = await this.db.storage
      .from(ATTACHMENT_BUCKET)
      .upload(path, bytes, { contentType, upsert: false });
    if (upError) throw new Error("画像のアップロードに失敗しました: " + upError.message);
    const { data, error } = await this.db
      .from("dev_issue_attachments")
      .insert({
        issue_id: issueId,
        file_name: input.fileName,
        content_type: contentType,
        storage_path: path,
        kind: input.kind,
        uploaded_by_id: isUuid(input.uploadedBy.id) ? input.uploadedBy.id : null,
        uploaded_by_name: input.uploadedBy.name,
      })
      .select("*")
      .single();
    if (error) {
      // メタデータ登録に失敗したら実体も掃除して再送可能にする
      await this.db.storage.from(ATTACHMENT_BUCKET).remove([path]);
      throw error;
    }
    const { data: signed } = await this.db.storage
      .from(ATTACHMENT_BUCKET)
      .createSignedUrl(path, ATTACHMENT_URL_TTL);
    const att = mapAttachment(data, signed?.signedUrl ?? "");
    // 削除権限の判定にはデモID等も使うため元の値を保持
    att.uploadedById = input.uploadedBy.id;
    return att;
  }

  async getDevIssueAttachment(id: string): Promise<DevIssueAttachment | null> {
    const { data, error } = await this.db
      .from("dev_issue_attachments")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const { data: signed } = await this.db.storage
      .from(ATTACHMENT_BUCKET)
      .createSignedUrl(data.storage_path, ATTACHMENT_URL_TTL);
    return mapAttachment(data, signed?.signedUrl ?? "");
  }

  async deleteDevIssueAttachment(id: string): Promise<void> {
    const { data, error } = await this.db
      .from("dev_issue_attachments")
      .select("id, storage_path")
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error("添付画像が見つかりません");
    const { error: delError } = await this.db
      .from("dev_issue_attachments")
      .delete()
      .eq("id", id);
    if (delError) throw delError;
    // 実体の削除は best-effort(メタデータが消えていれば表示されない)
    await this.db.storage.from(ATTACHMENT_BUCKET).remove([data.storage_path]);
  }

  // --- 開発スケジュール (中長期ロードマップ) ---

  /**
   * 行に連動先の依頼を添える(まとめて2クエリ)。
   * 依頼の最新のステータスを毎回引き直すので、スケジュール表は開発進捗と常に一致する。
   */
  private async attachScheduleLinks(items: DevScheduleItem[]): Promise<DevScheduleItem[]> {
    if (items.length === 0) return items;
    const { data: linkRows, error: linkError } = await this.db
      .from("dev_schedule_links")
      .select("item_id, issue_id")
      .in(
        "item_id",
        items.map((i) => i.id),
      );
    if (linkError) throw linkError;
    const rows = linkRows ?? [];
    if (rows.length === 0) return items;

    const issueIds = [...new Set(rows.map((r: any) => r.issue_id as string))];
    const { data: issueRows, error: issueError } = await this.db
      .from("dev_issues")
      .select(
        "id, issue_number, title, category, priority, status, execution, completed_date",
      )
      .in("id", issueIds);
    if (issueError) throw issueError;
    const byIssue = new Map<string, DevScheduleLinkedIssue>(
      (issueRows ?? []).map((r: any) => [
        r.id as string,
        {
          issueId: r.id,
          issueNumber: Number(r.issue_number ?? 0),
          title: r.title ?? "",
          category: r.category,
          priority: r.priority,
          status: r.status,
          execution: r.execution ?? "undecided",
          completedDate: r.completed_date ?? null,
        },
      ]),
    );

    const byItem = new Map<string, DevScheduleLinkedIssue[]>();
    for (const row of rows as any[]) {
      const linked = byIssue.get(row.issue_id);
      if (!linked) continue;
      const list = byItem.get(row.item_id);
      if (list) list.push(linked);
      else byItem.set(row.item_id, [linked]);
    }
    for (const item of items) {
      item.links = (byItem.get(item.id) ?? []).sort((a, b) => a.issueNumber - b.issueNumber);
    }
    return items;
  }

  /** 連動先を渡された集合に入れ替える(uuid でないIDと重複は捨てる) */
  private async replaceScheduleLinks(itemId: string, issueIds: string[]): Promise<void> {
    const next = [...new Set(issueIds)].filter(isUuid);
    const { error: delError } = await this.db
      .from("dev_schedule_links")
      .delete()
      .eq("item_id", itemId);
    if (delError) throw delError;
    if (next.length === 0) return;
    const { error } = await this.db
      .from("dev_schedule_links")
      .insert(next.map((issueId) => ({ item_id: itemId, issue_id: issueId })));
    if (error) throw error;
  }

  async listDevScheduleItems(): Promise<DevScheduleItem[]> {
    const { data, error } = await this.db
      .from("dev_schedule_items")
      .select("*")
      .order("sort_order", { ascending: true });
    if (error) throw error;
    return this.attachScheduleLinks((data ?? []).map(mapScheduleItem));
  }

  async getDevScheduleItem(id: string): Promise<DevScheduleItem | null> {
    const { data, error } = await this.db
      .from("dev_schedule_items")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const [item] = await this.attachScheduleLinks([mapScheduleItem(data)]);
    return item;
  }

  async createDevScheduleItem(input: DevScheduleItemInput): Promise<DevScheduleItem> {
    // 新しい項目は既存の末尾へ置く
    const { data: last, error: lastError } = await this.db
      .from("dev_schedule_items")
      .select("sort_order")
      .order("sort_order", { ascending: false })
      .limit(1);
    if (lastError) throw lastError;
    const sortOrder = Number(last?.[0]?.sort_order ?? 0) + 1;

    const { data, error } = await this.db
      .from("dev_schedule_items")
      .insert({
        category: input.category ?? "",
        title: input.title,
        priority: clampSchedulePriority(input.priority),
        status: input.status ?? "planned",
        target_month: monthColumn(input.targetMonth),
        target_date: input.targetDate ?? null,
        confirmed: input.confirmed ?? false,
        note: input.note ?? "",
        sort_order: sortOrder,
      })
      .select("*")
      .single();
    if (error) throw error;
    const item = mapScheduleItem(data);
    await this.replaceScheduleLinks(item.id, input.issueIds ?? []);
    const [withLinks] = await this.attachScheduleLinks([item]);
    return withLinks;
  }

  async updateDevScheduleItem(
    id: string,
    input: DevScheduleItemUpdateInput,
  ): Promise<DevScheduleItem> {
    const patch: Record<string, unknown> = {};
    if (input.category !== undefined) patch.category = input.category;
    if (input.title !== undefined) patch.title = input.title;
    if (input.priority !== undefined) patch.priority = clampSchedulePriority(input.priority);
    if (input.status !== undefined) patch.status = input.status;
    if (input.targetMonth !== undefined) patch.target_month = monthColumn(input.targetMonth);
    if (input.targetDate !== undefined) patch.target_date = input.targetDate;
    if (input.confirmed !== undefined) patch.confirmed = input.confirmed;
    if (input.note !== undefined) patch.note = input.note;

    let row: any;
    if (Object.keys(patch).length > 0) {
      const { data, error } = await this.db
        .from("dev_schedule_items")
        .update(patch)
        .eq("id", id)
        .select("*")
        .single();
      if (error) throw error;
      row = data;
    } else {
      const { data, error } = await this.db
        .from("dev_schedule_items")
        .select("*")
        .eq("id", id)
        .maybeSingle();
      if (error) throw error;
      row = data;
    }
    if (!row) throw new Error("スケジュール項目が見つかりません");
    if (input.issueIds !== undefined) await this.replaceScheduleLinks(id, input.issueIds);
    const [item] = await this.attachScheduleLinks([mapScheduleItem(row)]);
    return item;
  }

  async deleteDevScheduleItem(id: string): Promise<void> {
    // dev_schedule_links は on delete cascade で一緒に消える(依頼本体は残る)
    const { error } = await this.db.from("dev_schedule_items").delete().eq("id", id);
    if (error) throw error;
  }

  async reorderDevScheduleItems(orderedIds: string[]): Promise<void> {
    if (orderedIds.length === 0) return;
    // 対象の項目が現在持っている並び順の枠を、渡された順に割り当て直す
    const { data, error } = await this.db
      .from("dev_schedule_items")
      .select("id, sort_order")
      .in("id", orderedIds);
    if (error) throw error;
    const current = new Map<string, number>(
      (data ?? []).map((r: any) => [r.id as string, Number(r.sort_order ?? 0)]),
    );
    const slots = [...current.values()].sort((a, b) => a - b);
    const targets = orderedIds.filter((id) => current.has(id));
    for (const [index, id] of targets.entries()) {
      const next = slots[index];
      if (current.get(id) === next) continue;
      const { error: upError } = await this.db
        .from("dev_schedule_items")
        .update({ sort_order: next })
        .eq("id", id);
      if (upError) throw upError;
    }
  }

  async setScheduleVisibility(userId: string, visible: boolean): Promise<void> {
    const { error } = await this.db
      .from("profiles")
      .update({ schedule_visible: visible })
      .eq("id", userId);
    if (error) throw error;
  }

  // --- 申込用URL ---

  async listApplicationLinks(): Promise<ApplicationLink[]> {
    const { data, error } = await this.db
      .from("application_links")
      .select("*, applications(count)")
      .order("created_at", { ascending: false });
    if (error) throw error;
    return (data ?? []).map(mapApplicationLink);
  }

  async createApplicationLink(input: ApplicationLinkInput): Promise<ApplicationLink> {
    const days = input.expiryDays ?? 0;
    const { data, error } = await this.db
      .from("application_links")
      .insert({
        token: generateApplicationToken(),
        name: input.name.trim(),
        active: true,
        expires_at:
          days > 0
            ? new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString()
            : null,
        created_by: input.createdBy,
        ...applicationLinkRow(applicationLinkSettings(input)),
      })
      .select("*")
      .single();
    if (error) throw error;
    return mapApplicationLink(data);
  }

  async setApplicationLinkActive(id: string, active: boolean): Promise<ApplicationLink> {
    const { data, error } = await this.db
      .from("application_links")
      .update({ active })
      .eq("id", id)
      .select("*, applications(count)")
      .single();
    if (error) throw error;
    return mapApplicationLink(data);
  }

  async deleteApplicationLink(id: string): Promise<void> {
    // 受付済みの申込は残す(link_id は on delete set null。linkName は保持済み)
    const { error } = await this.db.from("application_links").delete().eq("id", id);
    if (error) throw error;
  }

  async getApplicationLinkByToken(
    token: string,
  ): Promise<{ link: ApplicationLink | null; state: ApplicationLinkState }> {
    if (!token) return { link: null, state: "not_found" };
    const { data, error } = await this.db
      .from("application_links")
      .select("*, applications(count)")
      .eq("token", token)
      .maybeSingle();
    if (error) throw error;
    if (!data) return { link: null, state: "not_found" };
    const link = mapApplicationLink(data);
    return { link, state: applicationLinkAvailability(link) };
  }

  // --- 申込 ---

  async listApplications(filter?: { status?: ApplicationStatus | "all" }): Promise<Application[]> {
    let q = this.db.from("applications").select("*").order("submitted_at", { ascending: false });
    if (filter?.status && filter.status !== "all") q = q.eq("status", filter.status);
    const { data, error } = await q;
    if (error) throw error;
    return (data ?? []).map(mapApplicationMasked);
  }

  async getApplication(id: string): Promise<Application | null> {
    const { data, error } = await this.db
      .from("applications")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    return data ? mapApplicationMasked(data) : null;
  }

  async submitApplication(token: string, input: ApplicationInput): Promise<Application> {
    const { link, state } = await this.getApplicationLinkByToken(token);
    if (!link || state === "not_found") throw new Error("申込URLが見つかりません");
    if (state === "inactive") throw new Error("この申込URLは現在受付を停止しています");
    if (state === "expired") throw new Error("この申込URLは有効期限が切れています");

    // ID・パスワードは平文で保存しない(AES-256-GCM で暗号化した文字列を格納)
    const hpb = encryptCredential(input.hotpepper);
    const min = encryptCredential(input.minimo);
    const epk = encryptCredential(input.epark);
    const { data, error } = await this.db
      .from("applications")
      .insert({
        link_id: link.id,
        link_name: link.name,
        company_name: input.companyName.trim(),
        address: input.address.trim(),
        representative_title: input.representativeTitle.trim(),
        representative_name: input.representativeName.trim(),
        contact_name: input.contactName.trim(),
        phone: input.phone.trim(),
        email: input.email.trim(),
        hotpepper_login_id: hpb?.loginId ?? null,
        hotpepper_password: hpb?.password ?? null,
        minimo_login_id: min?.loginId ?? null,
        minimo_password: min?.password ?? null,
        epark_login_id: epk?.loginId ?? null,
        epark_password: epk?.password ?? null,
        line_requested: input.lineRequested,
        status: "submitted",
        submitted_ip: input.submittedIp ?? "",
        // 代理店・紹介の紐付けはURL(サーバー側の設定)から引き継ぐ。
        // 移行(0023)前のDBでも申込を受け付けられるよう、値があるときだけ書く
        ...(link.agencyId
          ? { agency_id: link.agencyId, agency_member_id: link.agencyMemberId }
          : {}),
        ...(link.referralId ? { referral_id: link.referralId } : {}),
      })
      .select("*")
      .single();
    if (error) throw error;
    const app = mapApplicationMasked(data);
    await this.logActivity({
      kind: "application_submitted",
      message: `申込フォームから「${app.companyName}」の申込がありました`,
      actor: app.companyName,
      amount: null,
      linkInvoiceId: null,
    });
    return app;
  }

  async revealApplicationCredentials(id: string): Promise<ApplicationCredentials | null> {
    const { data, error } = await this.db
      .from("applications")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return {
      hotpepper: revealCredential(rawCredential(data, "hotpepper")),
      minimo: revealCredential(rawCredential(data, "minimo")),
      epark: revealCredential(rawCredential(data, "epark")),
    };
  }

  async updateApplicationStatus(id: string, status: ApplicationStatus): Promise<Application> {
    const { data, error } = await this.db
      .from("applications")
      .update({ status })
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    return mapApplicationMasked(data);
  }

  async createCustomerFromApplication(id: string, actor: string): Promise<Customer> {
    const app = await this.getApplication(id);
    if (!app) throw new Error("申込が見つかりません");
    // 登録した顧客を削除(ゴミ箱へ移動)していた場合は、もう一度登録できる
    if (app.customerId && (await this.getCustomer(app.customerId))) {
      throw new Error("この申込は既に顧客として登録されています");
    }
    const [linkRes, referral] = await Promise.all([
      app.linkId
        ? this.db.from("application_links").select("*").eq("id", app.linkId).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      app.referralId ? this.getReferral(app.referralId) : Promise.resolve(null),
    ]);
    if (linkRes.error) throw linkRes.error;
    const link = linkRes.data ? mapApplicationLink(linkRes.data) : null;
    const customer = await this.createCustomer({
      name: app.companyName,
      contactName: app.contactName || app.representativeName,
      email: app.email,
      phone: app.phone,
      address: app.address,
      paymentMethod: "direct_debit",
      notes: applicationNotes(app),
      assignee: actor,
      agencyId: app.agencyId ?? referral?.agencyId ?? null,
      agencyMemberId: app.agencyMemberId ?? referral?.agencyMemberId ?? null,
      agencyDealType: link?.agencyDealType ?? null,
      referredByCustomerId: referral?.referrerCustomerId ?? null,
    });
    // 読んだ時点の紐付けのままのときだけ書き換える(二重クリック・同時操作で顧客が2件できるのを防ぐ)
    const linkQuery = this.db
      .from("applications")
      .update({ customer_id: customer.id, status: "customer_created" })
      .eq("id", id);
    const { data: linked, error } = await (app.customerId
      ? linkQuery.eq("customer_id", app.customerId)
      : linkQuery.is("customer_id", null)
    ).select("id");
    if (error) throw error;
    if (!linked?.length) {
      await this.softDeleteRecord("customer", customer.id, {
        actor,
        reason: "同じ申込からの二重登録のため取り消し",
      });
      throw new Error("この申込は既に顧客として登録されています");
    }
    if (referral && !referral.customerId) {
      const { error: refError } = await this.db
        .from("referrals")
        .update({ customer_id: customer.id, status: "customer_created" })
        .eq("id", referral.id)
        .is("customer_id", null);
      if (refError) throw refError;
    } else if (referral && app.customerId && referral.customerId === app.customerId) {
      // 削除した顧客に付いていた紹介は、登録し直した顧客へ付け替える
      const { error: refError } = await this.db
        .from("referrals")
        .update({ customer_id: customer.id })
        .eq("id", referral.id)
        .eq("customer_id", app.customerId);
      if (refError) throw refError;
    }
    return customer;
  }

  async linkApplicationRecords(
    id: string,
    params: { customerId?: string | null; contractId?: string | null; status?: ApplicationStatus },
  ): Promise<Application> {
    const patch: Record<string, unknown> = {};
    if (params.customerId !== undefined) patch.customer_id = params.customerId;
    if (params.contractId !== undefined) patch.contract_id = params.contractId;
    if (params.status !== undefined) patch.status = params.status;
    const { data, error } = await this.db
      .from("applications")
      .update(patch)
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    return mapApplicationMasked(data);
  }

  // --- 紹介制度 ---

  async listReferralLinks(): Promise<ReferralLink[]> {
    const { data, error } = await this.db
      .from("referral_links")
      .select("*, referrals(count)")
      .order("created_at", { ascending: false });
    if (error) throw error;
    return (data ?? []).map(mapReferralLink);
  }

  async createReferralLink(input: ReferralLinkInput): Promise<ReferralLink> {
    const days = input.expiryDays ?? 0;
    // 紹介者を指定したリンクは、顧客名も控えて顧客削除後も分かるようにする
    let referrerName = "";
    if (input.referrerCustomerId) {
      const customer = await this.getCustomer(input.referrerCustomerId);
      referrerName = customer?.name ?? "";
    }
    const { data, error } = await this.db
      .from("referral_links")
      .insert({
        token: generateApplicationToken(),
        name: input.name.trim(),
        referrer_customer_id: input.referrerCustomerId ?? null,
        referrer_name: referrerName,
        active: true,
        expires_at:
          days > 0 ? new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString() : null,
        created_by: input.createdBy,
      })
      .select("*")
      .single();
    if (error) throw error;
    return mapReferralLink(data);
  }

  async setReferralLinkActive(id: string, active: boolean): Promise<ReferralLink> {
    const { data, error } = await this.db
      .from("referral_links")
      .update({ active })
      .eq("id", id)
      .select("*, referrals(count)")
      .single();
    if (error) throw error;
    return mapReferralLink(data);
  }

  async deleteReferralLink(id: string): Promise<void> {
    // 受付済みの紹介は残す(link_id は on delete set null)
    const { error } = await this.db.from("referral_links").delete().eq("id", id);
    if (error) throw error;
  }

  async getReferralLinkByToken(
    token: string,
  ): Promise<{ link: ReferralLink | null; state: ApplicationLinkState }> {
    if (!token) return { link: null, state: "not_found" };
    const { data, error } = await this.db
      .from("referral_links")
      .select("*, referrals(count)")
      .eq("token", token)
      .maybeSingle();
    if (error) throw error;
    if (!data) return { link: null, state: "not_found" };
    const link = mapReferralLink(data);
    return { link, state: applicationLinkAvailability(link) };
  }

  async listReferrals(filter?: { status?: ReferralStatus | "all" }): Promise<Referral[]> {
    let q = this.db.from("referrals").select("*").order("submitted_at", { ascending: false });
    if (filter?.status && filter.status !== "all") q = q.eq("status", filter.status);
    const { data, error } = await q;
    if (error) throw error;
    return (data ?? []).map(mapReferral);
  }

  async getReferral(id: string): Promise<Referral | null> {
    const { data, error } = await this.db
      .from("referrals")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    return data ? mapReferral(data) : null;
  }

  async submitReferral(token: string | null, input: ReferralInput): Promise<Referral> {
    // token 無し = 常設フォーム(/refer)からの受付
    let link: ReferralLink | null = null;
    if (token) {
      const found = await this.getReferralLinkByToken(token);
      if (!found.link || found.state === "not_found") {
        throw new Error("紹介フォームURLが見つかりません");
      }
      if (found.state === "inactive") throw new Error("この紹介URLは現在受付を停止しています");
      if (found.state === "expired") throw new Error("この紹介URLは有効期限が切れています");
      link = found.link;
    }

    // 紹介者を指定したURLからの受付なら、その顧客を紹介者として引き継ぐ
    const referrerName = (link?.referrerName || input.referrerName).trim();
    // 代理店経由の問い合わせは顧客の紹介ではない(紹介報酬25%の対象外)
    const referrerCustomerId = input.agencyId
      ? null
      : (link?.referrerCustomerId ?? (await this.matchReferrerCustomer(referrerName)));

    const { data, error } = await this.db
      .from("referrals")
      .insert({
        link_id: link?.id ?? null,
        referrer_name: referrerName,
        referrer_customer_id: referrerCustomerId,
        company_name: input.companyName.trim(),
        contact_name: input.contactName.trim(),
        phone: input.phone.trim(),
        email: input.email.trim(),
        contact_method: input.contactMethod,
        preferred_date: input.preferredDate || null,
        preferred_time_slot: input.preferredTimeSlot,
        note: input.note?.trim() ?? "",
        status: "submitted",
        submitted_ip: input.submittedIp ?? "",
        application_link_id: input.applicationLinkId ?? null,
        ...(input.agencyId
          ? {
              agency_id: input.agencyId,
              agency_member_id: input.agencyMemberId ?? null,
            }
          : {}),
      })
      .select("*")
      .single();
    if (error) throw error;
    const referral = mapReferral(data);
    await this.logActivity({
      kind: "referral_submitted",
      message: referral.agencyId
        ? `代理店URLから「${referral.companyName || referral.contactName}」のご相談がありました（代理店: ${referral.referrerName}）`
        : `紹介フォームから「${referral.companyName || referral.contactName}」のご紹介がありました（紹介者: ${referral.referrerName}）`,
      actor: referral.contactName,
      amount: null,
      linkInvoiceId: null,
    });
    return referral;
  }

  async updateReferral(id: string, input: ReferralUpdateInput): Promise<Referral> {
    const patch: Record<string, unknown> = {};
    if (input.status !== undefined) patch.status = input.status;
    if (input.note !== undefined) patch.note = input.note;
    if (input.customerId !== undefined) patch.customer_id = input.customerId;
    if (input.referrerCustomerId !== undefined) {
      patch.referrer_customer_id = input.referrerCustomerId;
      if (input.referrerCustomerId) {
        // 顧客に紐付けたら、表示名もその顧客名に合わせる
        const customer = await this.getCustomer(input.referrerCustomerId);
        if (customer) patch.referrer_name = customer.name;
      }
    }
    const { data, error } = await this.db
      .from("referrals")
      .update(patch)
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    return mapReferral(data);
  }

  async createCustomerFromReferral(id: string, actor: string): Promise<Customer> {
    const referral = await this.getReferral(id);
    if (!referral) throw new Error("紹介が見つかりません");
    if (referral.customerId) throw new Error("この紹介は既に顧客として登録されています");
    const customer = await this.createCustomer({
      name: referral.companyName || referral.contactName,
      contactName: referral.contactName,
      email: referral.email,
      phone: referral.phone,
      paymentMethod: "direct_debit",
      notes: referralNotes(referral),
      assignee: actor,
      referredByCustomerId: referral.agencyId ? null : referral.referrerCustomerId,
      agencyId: referral.agencyId ?? null,
      agencyMemberId: referral.agencyMemberId ?? null,
    });
    const { error } = await this.db
      .from("referrals")
      .update({ customer_id: customer.id, status: "customer_created" })
      .eq("id", id);
    if (error) throw error;
    return customer;
  }

  async setReferralReward(id: string, input: ReferralRewardInput): Promise<Referral> {
    const amount = input.rewardAmount ?? referralReward(input.rewardBaseAmount);
    const { data, error } = await this.db
      .from("referrals")
      .update({
        reward_base_amount: input.rewardBaseAmount,
        reward_amount: amount,
        reward_status: input.status,
        reward_paid_at: input.status === "paid" ? new Date().toISOString() : null,
      })
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    return mapReferral(data);
  }

  async findReferralByCustomerId(customerId: string): Promise<Referral | null> {
    const { data, error } = await this.db
      .from("referrals")
      .select("*")
      .eq("customer_id", customerId)
      .maybeSingle();
    if (error) throw error;
    return data ? mapReferral(data) : null;
  }

  /** 「誰に紹介されたか」の入力を、同じ名前の顧客に突き合わせる(1件に定まる場合だけ) */
  private async matchReferrerCustomer(name: string): Promise<string | null> {
    const q = name.trim();
    if (!q) return null;
    const { data, error } = await this.db
      .from("customers")
      .select("id")
      .eq("name", q)
      .is("deleted_at", null)
      .limit(2);
    if (error) return null;
    return data?.length === 1 ? (data[0].id as string) : null;
  }

  // --- アプリ内通知 ---

  async listNotifications(
    userId: string,
    opts?: { unreadOnly?: boolean; limit?: number },
  ): Promise<AppNotification[]> {
    let q = this.db
      .from("notifications")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(opts?.limit ?? 50);
    if (opts?.unreadOnly) q = q.eq("read", false);
    const { data, error } = await q;
    if (error) throw error;
    return (data ?? []).map(mapNotification);
  }

  async countUnreadNotifications(userId: string): Promise<number> {
    const { count, error } = await this.db
      .from("notifications")
      .select("*", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("read", false);
    if (error) throw error;
    return count ?? 0;
  }

  async markNotificationsRead(userId: string, ids?: string[]): Promise<void> {
    let q = this.db.from("notifications").update({ read: true }).eq("user_id", userId);
    if (ids && ids.length > 0) q = q.in("id", ids);
    const { error } = await q;
    if (error) throw error;
  }

  // --- アカウント(プロフィール) ---

  async listUserProfiles(): Promise<UserProfile[]> {
    const { data, error } = await this.db
      .from("profiles")
      .select("*")
      .order("created_at", { ascending: true });
    if (error) throw error;
    // メールアドレスは auth.users 側にあるため、サービスロール時のみ突き合わせる
    const emails = new Map<string, string>();
    try {
      const { data: usersData } = await this.db.auth.admin.listUsers({
        page: 1,
        perPage: 1000,
      });
      for (const u of usersData?.users ?? []) emails.set(u.id, u.email ?? "");
    } catch {
      // RLS クライアント(サービスロール未設定)では取得できない — 空欄表示にとどめる
    }
    return (data ?? []).map((r: any) => mapProfile(r, emails.get(r.id) ?? ""));
  }

  async updateUserRoles(userId: string, roles: Role[]): Promise<void> {
    // プロフィール行が無いユーザー(トリガー導入前の作成など)でも成立するよう upsert。
    // full_name は指定しないため既存行の名前は保持される。
    // role(主ロール)は後方互換のため roles の先頭を保存する。
    const { error } = await this.db
      .from("profiles")
      .upsert({ id: userId, role: roles[0], roles }, { onConflict: "id" });
    if (isAccountantRoleRejected(error, roles)) throw new Error(ACCOUNTANT_ROLE_MIGRATION_NOTICE);
    if (error) throw error;
  }

  async createUserAccount(input: CreateAccountInput): Promise<UserProfile> {
    // Supabase Auth のユーザー作成はサービスロールが必須
    let created;
    try {
      created = await this.db.auth.admin.createUser({
        email: input.email,
        password: input.password,
        email_confirm: true,
        user_metadata: { full_name: input.name, role: input.roles[0] },
      });
    } catch (e) {
      throw new Error(
        "アカウント作成には SUPABASE_SERVICE_ROLE_KEY の設定が必要です: " + (e as Error).message,
      );
    }
    if (created.error) {
      // 0026 の前の DB では、ユーザー作成時のトリガーが役割 accountant を保存できずに失敗する
      if (input.roles.includes("accountant") && /database error/i.test(created.error.message)) {
        throw new Error(ACCOUNTANT_ROLE_MIGRATION_NOTICE);
      }
      throw new Error(created.error.message);
    }
    const user = created.data.user;
    if (!user) throw new Error("アカウントの作成に失敗しました");
    // トリガー(handle_new_user)で profiles は作成されるが、確実に反映する
    const { data, error } = await this.db
      .from("profiles")
      .upsert({ id: user.id, full_name: input.name, role: input.roles[0], roles: input.roles })
      .select("*")
      .single();
    if (isAccountantRoleRejected(error, input.roles)) throw new Error(ACCOUNTANT_ROLE_MIGRATION_NOTICE);
    if (error) throw error;
    return mapProfile(data, input.email);
  }

  async updateUserName(userId: string, name: string): Promise<void> {
    const { error } = await this.db
      .from("profiles")
      .update({ full_name: name })
      .eq("id", userId);
    if (error) throw error;
  }

  async updateAccountPassword(userId: string, password: string): Promise<void> {
    // Supabase Auth のパスワード変更はサービスロールが必須
    try {
      const { error } = await this.db.auth.admin.updateUserById(userId, { password });
      if (error) throw new Error(error.message);
    } catch (e) {
      throw new Error(
        "パスワードの変更に失敗しました(SUPABASE_SERVICE_ROLE_KEY の設定が必要です): " +
          (e as Error).message,
      );
    }
  }

  async deleteUserAccount(userId: string): Promise<void> {
    // Auth ユーザー削除 → profiles は on delete cascade で消える。
    // dev_issues.requester_id は set null になり、requester_name で履歴表示は残る。
    try {
      const { error } = await this.db.auth.admin.deleteUser(userId);
      if (error) throw new Error(error.message);
    } catch (e) {
      throw new Error(
        "アカウントの削除に失敗しました(SUPABASE_SERVICE_ROLE_KEY の設定が必要です): " +
          (e as Error).message,
      );
    }
    // 本人宛の通知を掃除(失敗しても削除自体は成立している)
    await this.db.from("notifications").delete().eq("user_id", userId);
  }

  /**
   * 開発依頼イベントの通知を該当ユーザーへ配信(操作者本人は除外)。best-effort。
   * 届けた相手の氏名を返す(誰に共有できたかの表示に使う)。
   */
  private async notifyDevIssue(
    type: NotificationType,
    issue: DevIssue,
    message: string,
    actorId: string,
  ): Promise<string[]> {
    try {
      // roles 列は移行(0014)で追加されるため列指定せず取得する
      const { data: profRows, error } = await this.db.from("profiles").select("*");
      if (error) throw error;
      const rows = profRows ?? [];
      const recipients = devNotificationRecipients({
        type,
        profiles: rows.map((r: any) => ({
          id: r.id,
          role: r.role as Role,
          roles: normalizeRoles({ role: r.role as Role, roles: (r.roles as Role[]) ?? null }),
        })),
        requesterId: issue.requesterId,
        actorId,
      }).filter(isUuid); // notifications.user_id は uuid のため
      if (recipients.length === 0) return [];
      const { error: insError } = await this.db.from("notifications").insert(
        recipients.map((userId) => ({
          user_id: userId,
          type,
          message,
          issue_id: issue.id,
        })),
      );
      if (insError) throw insError;
      const nameOf = new Map<string, string>(
        rows.map((r: any) => [r.id as string, (r.full_name as string) ?? ""]),
      );
      return recipients.map((id) => nameOf.get(id) ?? "").filter(Boolean);
    } catch {
      // 通知の失敗で本体の業務処理(依頼の登録・更新)を失敗させない
      return [];
    }
  }
}

/**
 * 無料月数のぶん、次回請求日を先送りする(0 ならそのまま)。
 * 月末が短い月でも請求日が溢れないよう、その月の末日に丸める。
 */
function deferBilling(nextBillingDate: string, freeMonths: number, billingDay: number): string {
  if (!freeMonths || freeMonths <= 0) return nextBillingDate;
  const d = new Date(nextBillingDate);
  const year = d.getFullYear();
  const month = d.getMonth() + freeMonths;
  const lastDay = new Date(year, month + 1, 0).getDate();
  return toISODate(new Date(year, month, Math.min(billingDay, lastDay)));
}

/** uuid 形式か(デモID等を uuid カラムへ入れないためのガード) */
function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}
