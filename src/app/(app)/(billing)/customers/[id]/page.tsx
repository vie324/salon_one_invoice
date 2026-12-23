import { ArrowLeft, FileSignature, Mail, MapPin, Megaphone, Phone, Plus, SquareKanban } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LtvChart } from "@/components/charts/ltv-chart";
import { InvoiceTable } from "@/components/invoices/invoice-table";
import {
  ContractStatusBadge,
  MandateStatusBadge,
  SubscriptionStatusBadge,
} from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getServiceRepository } from "@/lib/data";
import {
  isIncludedOption,
  selectedOptions,
  storePriceGroups,
  subscriptionMonthlyOf,
  taxAmount,
  withTax,
} from "@/lib/domain/calculations";
import { paymentMethodLabels } from "@/lib/domain/constants";
import { describePriceGroups } from "@/lib/domain/pricing";
import { computeCustomerLtv } from "@/lib/domain/ltv";
import { formatDate, formatJPY, formatMonthKey, maskAccount } from "@/lib/utils";
import { DeleteRecordButton } from "@/components/records/delete-record-button";
import { ClearBankInfoButton } from "@/app/(app)/(billing)/orders/[id]/order-actions";
import { DealTypeBadge } from "@/components/orders/order-ui";
import { hasLegacyBankInfo } from "@/lib/data/mandate";
import { resolveDealType } from "@/lib/domain/agency";
import { nssStage, nssStageLabels } from "@/lib/domain/nss";
import { MarketingServiceButton } from "@/components/marketing/marketing-service-dialog";
import {
  formatFeeRate,
  marketingBreakEvenAdSpend,
  marketingStatusLabels,
  marketingStatusTone,
} from "@/lib/domain/marketing";
import { EditCustomerButton } from "./edit-customer-button";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const repo = await getServiceRepository();
  const c = await repo.getCustomer(id);
  return { title: c ? c.name : "顧客" };
}

export default async function CustomerDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const repo = await getServiceRepository();
  const customer = await repo.getCustomer(id);
  if (!customer) notFound();

  const [mandate, subscriptions, plans, invoices, payments, contracts, agencies, agencyMembers, marketing] =
    await Promise.all([
      repo.getMandateByCustomer(id),
      repo.listSubscriptions(),
      repo.listPlans(),
      repo.listInvoices({ customerId: id }),
      repo.listPayments({ customerId: id }),
      repo.listContracts({ customerId: id }),
      repo.listAgencies(),
      repo.listAgencyMembers(),
      repo.getMarketingServiceByCustomer(id),
    ]);
  const agency = customer.agencyId ? agencies.find((a) => a.id === customer.agencyId) : null;
  const agencyMember = customer.agencyMemberId
    ? agencyMembers.find((m) => m.id === customer.agencyMemberId)
    : null;
  const subscription = subscriptions.find((s) => s.customerId === id);
  const plan = subscription ? plans.find((p) => p.id === subscription.planId) : null;
  // 基本料金の店舗ごとの内訳(契約に写した店舗数による割引。個別価格なら全店舗その金額)
  const subscriptionBaseGroups =
    subscription && plan && subscription.priceOverride == null
      ? storePriceGroups(plan.amount, subscription.storeTiers, "monthly", subscription.storeCount)
      : null;
  const outstanding = invoices
    .filter((i) => !["paid", "canceled", "draft"].includes(i.status))
    .reduce((s, i) => s + (i.total - i.amountPaid), 0);
  const ltv = computeCustomerLtv(customer, payments);

  return (
    <div>
      <Link
        href="/customers"
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        顧客一覧へ
      </Link>

      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-center gap-4">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-primary/12 text-lg font-bold text-primary">
            {customer.name.slice(0, 1)}
          </div>
          <div>
            <h1 className="text-xl font-bold sm:text-2xl">{customer.name}</h1>
            <div className="mt-1 flex items-center gap-2 text-sm text-muted-foreground">
              <span className="tabular">{customer.code}</span>
              <span>・</span>
              <span>{customer.kana}</span>
              <Badge tone={customer.status === "active" ? "success" : "neutral"} dot>
                {customer.status === "active" ? "稼働中" : "休止"}
              </Badge>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <EditCustomerButton
            customer={customer}
            agencies={agencies}
            agencyMembers={agencyMembers}
          />
          <Link
            href={`/orders/${customer.id}`}
            className={buttonClasses({ variant: "outline", size: "sm" })}
          >
            <SquareKanban className="h-4 w-4" />
            受注管理の案件
          </Link>
          <Link
            href={`/contracts/new?customer=${customer.id}`}
            className={buttonClasses({ variant: "outline", size: "sm" })}
          >
            <FileSignature className="h-4 w-4" />
            契約書を作成
          </Link>
          <Link
            href={`/invoices/new?customer=${customer.id}`}
            className={buttonClasses({ size: "sm" })}
          >
            <Plus className="h-4 w-4" />
            請求書を作成
          </Link>
          <DeleteRecordButton
            entity="customer"
            id={customer.id}
            label={`${customer.name}（${customer.code}）`}
            redirectTo="/customers"
          />
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
              <CardTitle>月々の支払いとLTV</CardTitle>
              {ltv.firstPaymentMonth && (
                <span className="text-xs text-muted-foreground">
                  初回入金 {formatMonthKey(ltv.firstPaymentMonth)} から
                </span>
              )}
            </CardHeader>
            <CardContent>
              <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <LtvStat label="累計LTV" value={formatJPY(ltv.total)} emphasize />
                <LtvStat
                  label="平均月額"
                  value={ltv.averageMonthly > 0 ? formatJPY(ltv.averageMonthly) : "—"}
                />
                <LtvStat
                  label="継続月数"
                  value={ltv.monthsActive > 0 ? `${ltv.monthsActive}ヶ月` : "—"}
                />
                <LtvStat
                  label="直近12ヶ月"
                  value={ltv.last12 > 0 ? formatJPY(ltv.last12) : "—"}
                />
              </div>
              {ltv.total > 0 || ltv.series.length > 1 ? (
                <LtvChart data={ltv.series} />
              ) : (
                <p className="text-sm text-muted-foreground">
                  入金が記録されると、毎月の支払い額と累計LTVのグラフが表示されます。
                </p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>契約書</CardTitle>
              <Link
                href={`/contracts/new?customer=${customer.id}`}
                className="text-sm text-primary hover:underline"
              >
                新規作成
              </Link>
            </CardHeader>
            <CardContent>
              {contracts.length > 0 ? (
                <ul className="divide-y divide-border">
                  {contracts.map((c) => (
                    <li key={c.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                      <div className="min-w-0">
                        <Link
                          href={`/contracts/${c.id}`}
                          className="tabular font-medium text-primary hover:underline"
                        >
                          {c.contractNumber}
                        </Link>
                        <div className="truncate text-xs text-muted-foreground">
                          {c.terms.planName || c.title}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-3">
                        <span className="text-xs text-muted-foreground">
                          {c.signedAt ? `締結 ${formatDate(c.signedAt)}` : c.sentAt ? `送付 ${formatDate(c.sentAt)}` : `作成 ${formatDate(c.createdAt)}`}
                        </span>
                        <ContractStatusBadge status={c.status} />
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  契約書はまだありません。「契約書を作成」から電子契約を開始できます。
                </p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>請求書</CardTitle>
              <span className="text-sm text-muted-foreground">
                未収 <span className="tabular font-semibold text-warning">{formatJPY(outstanding)}</span>
              </span>
            </CardHeader>
            <CardContent>
              <InvoiceTable invoices={invoices} hideCustomer />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>入金履歴</CardTitle>
            </CardHeader>
            <CardContent>
              {payments.length > 0 ? (
                <ul className="divide-y divide-border">
                  {payments.map((p) => (
                    <li key={p.id} className="flex items-center justify-between py-2.5 text-sm">
                      <div>
                        <span className="tabular font-medium">{formatJPY(p.amount)}</span>
                        <span className="ml-2 text-xs text-muted-foreground">
                          {paymentMethodLabels[p.method as keyof typeof paymentMethodLabels] ?? "調整"}
                        </span>
                      </div>
                      <span className="text-xs text-muted-foreground">
                        {formatDate(p.paidAt)} ・ {p.reference || "—"}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">入金の記録はまだありません。</p>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>連絡先</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2.5 text-sm">
              <InfoRow icon={<Mail className="h-4 w-4" />} value={customer.email || "—"} />
              <InfoRow icon={<Phone className="h-4 w-4" />} value={customer.phone || "—"} />
              <InfoRow
                icon={<MapPin className="h-4 w-4" />}
                value={`${customer.postalCode ? "〒" + customer.postalCode + " " : ""}${customer.address || "—"}`}
              />
              <div className="border-t border-border pt-2.5 text-muted-foreground">
                先方担当： {customer.contactName || "—"}
                <br />
                支払方法： {paymentMethodLabels[customer.paymentMethod]}
                <br />
                社内担当： {customer.assignee || "—"}
                {agency && (
                  <>
                    <br />
                    獲得代理店： {agency.name}
                    {agencyMember ? `（${agencyMember.name}）` : ""}{" "}
                    <DealTypeBadge dealType={resolveDealType(customer, agency)} withRate />
                  </>
                )}
              </div>
              {customer.notes && (
                <div className="rounded-md bg-muted px-3 py-2 text-xs">
                  <div className="mb-0.5 font-medium text-foreground">メモ</div>
                  <p className="whitespace-pre-wrap">{customer.notes}</p>
                </div>
              )}
            </CardContent>
          </Card>

          {customer.paymentMethod === "direct_debit" && (
            <Card>
              <CardHeader className="flex-row items-center justify-between">
                <CardTitle>口座振替（NSS）</CardTitle>
                {mandate && <MandateStatusBadge status={mandate.status} />}
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <div className="text-sm font-medium">{nssStageLabels[nssStage(mandate)]}</div>
                <dl className="space-y-1 text-xs text-muted-foreground">
                  <NssRow label="依頼書を郵送" value={mandate?.formSentOn} />
                  <NssRow label="依頼書を回収" value={mandate?.formReceivedOn} />
                  <NssRow label="NSSへ登録" value={mandate?.nssSubmittedOn} />
                  <NssRow label="登録完了" value={mandate?.registeredAt} />
                  {mandate?.debitStartMonth && (
                    <div className="flex justify-between">
                      <dt>振替開始月</dt>
                      <dd className="tabular text-foreground">{mandate.debitStartMonth.replace("-", "年")}月分〜</dd>
                    </div>
                  )}
                  {mandate?.nssCustomerNumber && (
                    <div className="flex justify-between">
                      <dt>NSS顧客番号</dt>
                      <dd className="tabular text-foreground">{mandate.nssCustomerNumber}</dd>
                    </div>
                  )}
                  {mandate?.note && <p className="pt-1">メモ: {mandate.note}</p>}
                </dl>
                <Link
                  href={`/orders/${customer.id}`}
                  className={buttonClasses({ variant: "outline", size: "sm", className: "w-full" })}
                >
                  手続きを記録する（受注管理の案件ページ）
                </Link>
                <p className="text-[11px] text-muted-foreground">
                  口座番号などの口座情報は NSS で管理しています（このツールには保存しません）。
                </p>
                {mandate && hasLegacyBankInfo(mandate) && (
                  <div className="rounded-md bg-muted/60 p-2.5 text-xs text-muted-foreground">
                    旧運用で保存した口座情報: {mandate.bankName} {mandate.branchName} {mandate.accountType}{" "}
                    {maskAccount(mandate.accountNumber)}
                    <div className="mt-1 text-right">
                      <ClearBankInfoButton customerId={customer.id} />
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>定期契約</CardTitle>
              {subscription && <SubscriptionStatusBadge status={subscription.status} />}
            </CardHeader>
            <CardContent className="text-sm">
              {subscription && plan ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-medium">{plan.name}</span>
                    <span className="flex items-center gap-1.5">
                      {subscription.priceOverride != null && (
                        <Badge tone="primary">個別価格</Badge>
                      )}
                      <Badge tone="neutral">{plan.term === "annual" ? "年間" : "月額"}</Badge>
                    </span>
                  </div>
                  <div className="space-y-0.5 text-xs text-muted-foreground">
                    <div className="flex justify-between gap-2">
                      <span className="shrink-0">基本料金{subscription.priceOverride != null ? "（個別）" : ""}</span>
                      <span className="tabular text-right">
                        {subscriptionBaseGroups && subscriptionBaseGroups.length > 1
                          ? describePriceGroups(subscriptionBaseGroups)
                          : formatJPY(subscription.priceOverride ?? plan.amount)}
                      </span>
                    </div>
                    {selectedOptions(plan, subscription.optionKeys).map((o) => (
                      <div key={o.key} className="flex justify-between">
                        <span>＋{o.name}</span>
                        <span className="tabular">{isIncludedOption(o) ? "込み" : formatJPY(o.monthly)}</span>
                      </div>
                    ))}
                  </div>
                  <div className="flex justify-between border-t border-border pt-1.5 text-xs text-muted-foreground">
                    <span>小計（税抜）</span>
                    <span className="tabular">
                      {formatJPY(subscriptionMonthlyOf(plan, subscription))}
                    </span>
                  </div>
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>消費税（{Math.round(plan.taxRate * 100)}%）</span>
                    <span className="tabular">
                      {formatJPY(taxAmount(subscriptionMonthlyOf(plan, subscription), plan.taxRate))}
                    </span>
                  </div>
                  <div className="flex justify-between border-t border-border pt-1.5 font-semibold">
                    <span>月額合計（税込）</span>
                    <span className="tabular">
                      {formatJPY(withTax(subscriptionMonthlyOf(plan, subscription), plan.taxRate))}
                    </span>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {(subscription.storeCount ?? 1) > 1 ? `${subscription.storeCount}店舗・` : ""}
                    次回請求 {formatDate(subscription.nextBillingDate)}
                  </div>
                </div>
              ) : (
                <p className="text-muted-foreground">定期契約はありません。</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle className="flex items-center gap-2">
                <Megaphone className="h-4 w-4 text-[hsl(38_55%_38%)] dark:text-accent" />
                マーケティング代行
              </CardTitle>
              {marketing && (
                <Badge tone={marketingStatusTone[marketing.status]} dot>
                  {marketingStatusLabels[marketing.status]}
                </Badge>
              )}
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              {marketing ? (
                <>
                  <dl className="space-y-1 text-xs text-muted-foreground">
                    <NssRow label="申込日" value={marketing.appliedOn} />
                    <NssRow label="運用の開始日" value={marketing.startedOn} />
                    {marketing.endedOn && <NssRow label="停止日" value={marketing.endedOn} />}
                    <div className="flex justify-between border-t border-border pt-1.5">
                      <dt>初期構築費用（税抜）</dt>
                      <dd className="tabular text-foreground">{formatJPY(marketing.initialFee)}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt>月額運用費（税抜）</dt>
                      <dd className="tabular font-semibold text-foreground">
                        {formatJPY(marketing.monthlyMinimum)}
                        {marketing.feeRate > 0 ? "〜" : ""}
                      </dd>
                    </div>
                    {marketingBreakEvenAdSpend(marketing) != null && (
                      <p className="text-[11px]">
                        広告費が{formatJPY(marketingBreakEvenAdSpend(marketing) as number)}を超える月は、広告費の
                        {formatFeeRate(marketing.feeRate)}
                      </p>
                    )}
                  </dl>
                  {marketing.note && (
                    <p className="whitespace-pre-wrap rounded-md bg-muted px-3 py-2 text-xs">{marketing.note}</p>
                  )}
                </>
              ) : (
                <p className="text-muted-foreground">
                  利用していません。お申込みがあったら登録すると、申込一覧に申込日と金額が並びます。
                </p>
              )}
              <MarketingServiceButton
                customerId={customer.id}
                customerName={customer.name}
                service={marketing}
                className="w-full"
              />
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

function NssRow({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div className="flex justify-between">
      <dt>{label}</dt>
      <dd className={value ? "tabular text-foreground" : ""}>{value ? formatDate(value) : "—"}</dd>
    </div>
  );
}

function LtvStat({
  label,
  value,
  emphasize,
}: {
  label: string;
  value: React.ReactNode;
  emphasize?: boolean;
}) {
  return (
    <div className="rounded-md border border-border px-3 py-2.5">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div
        className={
          emphasize
            ? "tabular mt-0.5 text-lg font-bold text-primary"
            : "tabular mt-0.5 text-lg font-bold"
        }
      >
        {value}
      </div>
    </div>
  );
}

function InfoRow({ icon, value }: { icon: React.ReactNode; value: string }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="text-muted-foreground">{icon}</span>
      <span>{value}</span>
    </div>
  );
}
