"use client";

import { BookmarkPlus, Plus, Save, Send, Trash2, Wand2 } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import {
  createContractAction,
  updateContractDraftAction,
} from "@/app/actions/contracts";
import { createPlanAction } from "@/app/actions/subscriptions";
import {
  FeeTablesEditor,
  PartyEditor,
  SectionsEditor,
} from "@/components/contracts/editors";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, Input, Label, Select, Textarea } from "@/components/ui/input";
import { partyFromCustomer, termsFromPlan } from "@/lib/contracts/build";
import type {
  Contract,
  ContractFeeTable,
  ContractParty,
  ContractSection,
  ContractTemplate,
  ContractTerms,
  CustomPlan,
  Customer,
  Plan,
  PlanTerm,
  StorePriceGroup,
} from "@/lib/domain/types";
import {
  isIncludedOption,
  normalizeStoreCount,
  normalizeStoreTiers,
  priceGroupsTotal,
  storePriceGroups,
  subscriptionMonthly,
  withTax,
} from "@/lib/domain/calculations";
import {
  contractPrices,
  describePriceGroups,
  EMPTY_CUSTOM_PLAN,
  feeTablesFromTerms,
  flatPriceGroups,
  initialFeeCharge,
  initialOptionKeys,
  normalizeOverride,
  planDisplayName,
  planFromCustom,
  planInitialFeeGroups,
  pricesMissingFromTables,
  subscriptionFromTerms,
  termsFromCustom,
  validOptionKeys,
} from "@/lib/domain/pricing";
import { STANDARD_PLAN } from "@/lib/domain/standard-plan";
import { formatJPY, genId } from "@/lib/utils";

const emptyParty: ContractParty = {
  name: "",
  postalCode: "",
  address: "",
  representative: "",
  email: "",
};

const emptyTerms: ContractTerms = {
  planId: null,
  planName: "",
  optionKeys: [],
  storeCount: 1,
  initialFee: null,
  monthlyFee: null,
  customPlan: EMPTY_CUSTOM_PLAN,
  startDate: null,
  notes: "",
};

/** 初期費用(合計)と店舗ごとの内訳。内訳が合計と食い違う・無いときは groups が null */
function chargeOf(t: ContractTerms) {
  return t.initialFee == null ? null : initialFeeCharge(t.initialFee, t.initialFeeGroups ?? null, t.storeCount);
}

function sameGroups(a: StorePriceGroup[], b: StorePriceGroup[]): boolean {
  return a.length === b.length && a.every((g, i) => g.from === b[i].from && g.to === b[i].to && g.unitPrice === b[i].unitPrice);
}

/**
 * 保存済みの下書きから「初期費用の1店舗あたりの個別金額」を読み取る。
 * プランどおり(店舗数による割引を含む)なら null。全店舗同じ金額ならその金額。
 */
function initialOverrideOf(t: ContractTerms, plan: Plan | null): number | null {
  const charge = chargeOf(t);
  if (!charge) return null;
  // 店舗ごとの内訳が無い以前の下書きも、1店舗なら合計 = 1店舗あたり
  const groups = charge.groups ?? (charge.storeCount === 1 ? flatPriceGroups(charge.amount, 1) : null);
  if (!groups) return null;
  if (plan && sameGroups(groups, planInitialFeeGroups(plan, charge.storeCount))) return null;
  return groups.length === 1 ? groups[0].unitPrice : null;
}

/**
 * 初期費用を計算し直す。1店舗あたりの個別金額があれば全店舗その金額、無ければプランどおり
 * (店舗数による割引を含む)。プラン連携なしで個別金額も無いときは、今の金額をそのまま残す。
 */
function withInitialFee(t: ContractTerms, plan: Plan | null, override: number | null): ContractTerms {
  const storeCount = normalizeStoreCount(t.storeCount);
  const groups =
    override != null ? flatPriceGroups(override, storeCount) : plan ? planInitialFeeGroups(plan, storeCount) : null;
  if (!groups) return { ...t, storeCount };
  return { ...t, storeCount, initialFee: priceGroupsTotal(groups), initialFeeGroups: groups };
}

/**
 * 月額合計を計算し直す(基本料金は店舗数による割引を含む・オプションは全店舗同じ金額)。
 * 下書きのうちはプランの今の割引を写し直す(送付したあとは契約書の写しが固定される)。
 */
function withMonthlyFee(t: ContractTerms, plan: Plan | null): ContractTerms {
  if (!plan) return t;
  const tiers = normalizeStoreTiers(plan.storeTiers);
  const storeTiers = tiers.length > 0 ? tiers : null;
  const optionKeys = validOptionKeys(plan, t.optionKeys);
  return {
    ...t,
    optionKeys,
    storeTiers,
    monthlyFee: subscriptionMonthly(plan, optionKeys, t.priceOverride ?? null, t.storeCount, storeTiers),
  };
}

/**
 * 月額合計を手で決める。1店舗あたりの基本料金に直せるなら直す(基本料金・料金表・請求がそろう)。
 * 割り切れない・オプションより安いときは基本料金を空欄にして、合計だけを決めた契約にする。
 */
function withMonthlyTotal(t: ContractTerms, plan: Plan, total: number | null): ContractTerms {
  const sub = subscriptionFromTerms({ ...t, priceOverride: null, monthlyFee: total }, plan);
  const perStore =
    total != null &&
    sub.storeCount === normalizeStoreCount(t.storeCount) &&
    sub.optionKeys.length === t.optionKeys.length;
  if (t.planId || !t.customPlan) {
    return { ...t, monthlyFee: total, priceOverride: perStore ? sub.priceOverride : null };
  }
  const amount = perStore ? (sub.priceOverride ?? plan.amount) : null;
  return { ...t, monthlyFee: total, customPlan: { ...t.customPlan, amount } };
}

/**
 * 保存済みの下書きを、画面の入力に読み替える(金額は変えない)。
 * - 月額合計だけを手で直した下書き: 1店舗あたりの基本料金に直せるなら、基本料金の欄にも出す
 * - プランを使わず金額だけを入れた以前の下書き: 金額を直接入力した契約として開く
 */
function openDraft(t: ContractTerms, plan: Plan | null): ContractTerms {
  if (t.planId) {
    return plan && t.monthlyFee != null && t.priceOverride == null ? withMonthlyTotal(t, plan, t.monthlyFee) : t;
  }
  if (t.customPlan) return t;
  const custom: CustomPlan = { ...EMPTY_CUSTOM_PLAN, initialFee: initialOverrideOf(t, null) };
  return withMonthlyTotal({ ...t, optionKeys: [], customPlan: custom }, planFromCustom(custom), t.monthlyFee);
}

function sameFeeTables(a: ContractFeeTable[], b: ContractFeeTable[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (t, i) =>
        t.title === b[i].title &&
        t.rows.length === b[i].rows.length &&
        t.rows.every((r, j) => {
          const o = b[i].rows[j];
          return r.item === o.item && r.amount === o.amount && (r.note ?? "") === (o.note ?? "");
        }),
    )
  );
}

/** 直接入力のオプションに、名前か金額の無い行があればその説明 */
function optionProblem(custom: CustomPlan): string | null {
  for (const o of custom.options) {
    if (!o.name.trim()) return "オプションの名前を入力してください（使わない行は削除してください）";
    if (o.monthly == null) return `オプション「${o.name.trim()}」の金額を入力してください（無料なら0、使わない行は削除）`;
  }
  return null;
}

/**
 * 契約書の作成・編集フォーム(下書きのみ編集可)。
 * テンプレートから本文をコピーし、顧客・プランに応じて料金表や条文を編集できる。
 * 料金は、登録済みのプランから選ぶか、金額を直接入力する。
 */
export function ContractForm({
  customers,
  plans,
  templates,
  initial,
  initialCustomerId,
}: {
  customers: Customer[];
  plans: Plan[];
  templates: ContractTemplate[];
  /** 編集時の既存契約(下書き) */
  initial?: Contract;
  /** 新規作成時のプリセット顧客(顧客詳細からの導線) */
  initialCustomerId?: string;
}) {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);

  const defaultTemplate = templates[0] ?? null;
  const [templateId, setTemplateId] = React.useState<string>(
    initial?.templateId ?? defaultTemplate?.id ?? "",
  );

  const [customerId, setCustomerId] = React.useState(
    initial?.customerId ?? initialCustomerId ?? customers[0]?.id ?? "",
  );
  const [title, setTitle] = React.useState(
    initial?.title ?? defaultTemplate?.docTitle ?? "サービス利用契約書",
  );
  const [preamble, setPreamble] = React.useState(
    initial?.preamble ?? defaultTemplate?.preamble ?? "",
  );
  const [provider, setProvider] = React.useState<ContractParty>(
    initial?.provider ?? defaultTemplate?.providerDefault ?? emptyParty,
  );
  const [customerParty, setCustomerParty] = React.useState<ContractParty>(
    initial?.customerParty ??
      (customers.find((c) => c.id === (initialCustomerId ?? customers[0]?.id))
        ? partyFromCustomer(
            customers.find((c) => c.id === (initialCustomerId ?? customers[0]?.id))!,
          )
        : emptyParty),
  );
  const [sections, setSections] = React.useState<ContractSection[]>(
    initial?.sections ?? defaultTemplate?.sections ?? [],
  );
  const [feeTables, setFeeTables] = React.useState<ContractFeeTable[]>(
    initial?.feeTables ?? defaultTemplate?.feeTables ?? [],
  );
  const [terms, setTerms] = React.useState<ContractTerms>(() =>
    initial ? openDraft(initial.terms, plans.find((p) => p.id === initial.terms.planId) ?? null) : emptyTerms,
  );

  /** この画面で「料金プランに登録」したプラン(画面を開き直すまで plans に無い) */
  const [addedPlans, setAddedPlans] = React.useState<Plan[]>([]);
  const allPlans = [...plans, ...addedPlans.filter((a) => !plans.some((p) => p.id === a.id))];
  const selectedPlan = allPlans.find((p) => p.id === terms.planId) ?? null;
  /** 直接入力した料金。null = 登録済みのプランを使う */
  const custom = terms.planId ? null : (terms.customPlan ?? EMPTY_CUSTOM_PLAN);
  /** プランを選ぶ前に入力していた料金(直接入力に戻したときに使う) */
  const [typedBefore, setTypedBefore] = React.useState<CustomPlan>(EMPTY_CUSTOM_PLAN);
  /** 金額の計算に使うプラン(直接入力ならその金額のプラン) */
  const plan = custom ? planFromCustom(custom) : selectedPlan;
  /** プランを選んだときの、初期費用の1店舗あたりの個別金額(null = プランどおり) */
  const [initialOverride, setInitialOverride] = React.useState<number | null>(() =>
    initialOverrideOf(
      initial?.terms ?? emptyTerms,
      plans.find((p) => p.id === initial?.terms.planId) ?? null,
    ),
  );

  /* ---- 顧客変更 → 乙欄へ反映 ---- */
  const onCustomerChange = (id: string) => {
    setCustomerId(id);
    const cus = customers.find((c) => c.id === id);
    if (cus) setCustomerParty(partyFromCustomer(cus));
  };

  /* ---- テンプレート適用(新規のみ) ---- */
  const applyTemplate = (id: string) => {
    setTemplateId(id);
    const tpl = templates.find((t) => t.id === id);
    if (!tpl) return;
    setTitle(tpl.docTitle);
    setPreamble(tpl.preamble);
    setSections(tpl.sections);
    setFeeTables(tpl.feeTables);
    setProvider(tpl.providerDefault);
  };

  /* ---- 申込内容(プラン・料金)の変更 ---- */
  /**
   * 申込内容を変える。申込内容から作ったままの(手で直していない)料金表なら、料金表も作り直す。
   * nextPlan は next の金額の計算に使うプラン。
   */
  const changeTerms = (next: ContractTerms, nextPlan: Plan | null) => {
    if (plan && nextPlan && sameFeeTables(feeTables, feeTablesFromTerms(plan, terms))) {
      setFeeTables(feeTablesFromTerms(nextPlan, next));
    }
    setTerms(next);
  };

  const selectPlan = (next: Plan, optionKeys: string[]) => {
    setInitialOverride(null);
    changeTerms(
      { ...termsFromPlan(next, validOptionKeys(next, optionKeys), terms.storeCount, terms.startDate), notes: terms.notes },
      next,
    );
  };

  const onPlanChange = (planId: string) => {
    const next = allPlans.find((p) => p.id === planId);
    if (next) {
      if (custom) setTypedBefore(custom);
      selectPlan(next, initialOptionKeys(next, terms.optionKeys, custom ?? selectedPlan));
      return;
    }
    setInitialOverride(null);
    changeTerms(
      { ...termsFromCustom(typedBefore, terms.storeCount, terms.startDate), notes: terms.notes },
      planFromCustom(typedBefore),
    );
  };

  /** 直接入力した料金を変える。合計を計算し直すのは変えた項目だけ(手で決めた合計を、名前の変更などで消さない) */
  const changeCustom = (patch: Partial<CustomPlan>) => {
    if (!custom) return;
    const nextCustom = { ...custom, ...patch };
    const next = termsFromCustom(nextCustom, terms.storeCount, terms.startDate);
    changeTerms(
      {
        ...next,
        ...("initialFee" in patch ? {} : { initialFee: terms.initialFee, initialFeeGroups: terms.initialFeeGroups }),
        ...("amount" in patch || "options" in patch ? {} : { monthlyFee: terms.monthlyFee }),
        notes: terms.notes,
      },
      planFromCustom(nextCustom),
    );
  };
  const changeCustomOption = (key: string, patch: Partial<CustomPlan["options"][number]>) =>
    changeCustom({ options: custom?.options.map((o) => (o.key === key ? { ...o, ...patch } : o)) });

  const toggleOption = (key: string) => {
    if (!selectedPlan) return;
    const optionKeys = terms.optionKeys.includes(key)
      ? terms.optionKeys.filter((k) => k !== key)
      : [...terms.optionKeys, key];
    changeTerms(withMonthlyFee({ ...terms, optionKeys }, selectedPlan), selectedPlan);
  };

  const setStoreCount = (n: number) => {
    const storeCount = Math.max(1, Math.round(n) || 1);
    if (custom) {
      const next = termsFromCustom(custom, storeCount, terms.startDate);
      // 1店舗あたりに分けられない合計だけを決めた金額は、店舗数を変えても合計のまま残す
      const kept = {
        ...next,
        initialFee: next.initialFee ?? terms.initialFee,
        notes: terms.notes,
      };
      const nextPlan = planFromCustom(custom);
      changeTerms(totalOnly ? withMonthlyTotal(kept, nextPlan, terms.monthlyFee) : kept, nextPlan);
      return;
    }
    // 初期費用・月額とも1店舗あたりなので、店舗数を変えたら合計も変える(店舗数による割引も数え直す)
    changeTerms(
      withMonthlyFee(withInitialFee({ ...terms, storeCount }, selectedPlan, initialOverride), selectedPlan),
      selectedPlan,
    );
  };

  const setInitialPerStore = (value: string) => {
    const perStore = normalizeOverride(value);
    if (custom) return changeCustom({ initialFee: perStore });
    setInitialOverride(perStore);
    changeTerms(withInitialFee(terms, selectedPlan, perStore), selectedPlan);
  };

  const setBasePerStore = (value: string) => {
    const priceOverride = normalizeOverride(value);
    if (custom) return changeCustom({ amount: priceOverride });
    changeTerms(withMonthlyFee({ ...terms, priceOverride }, selectedPlan), selectedPlan);
  };

  const setMonthlyTotal = (value: string) => {
    if (!plan) return;
    const next = withMonthlyTotal(terms, plan, normalizeOverride(value));
    changeTerms(next, next.customPlan && !next.planId ? planFromCustom(next.customPlan) : plan);
  };

  /** 月額合計を空欄のまま離れたら、基本料金とオプションから計算した金額に戻す */
  const restoreMonthlyTotal = () => {
    if (terms.monthlyFee != null) return;
    if (custom) changeCustom({ amount: custom.amount });
    else changeTerms(withMonthlyFee(terms, selectedPlan), selectedPlan);
  };

  /** 直接入力した料金を料金プランに登録して、そのプランを選ぶ */
  const registerPlan = () =>
    start(async () => {
      setError(null);
      if (!custom) return;
      if (!custom.name.trim()) return setError("料金プランに登録するには、プラン名を入力してください");
      if (custom.amount == null) {
        return setError("料金プランに登録するには、月額 基本料金（1店舗あたり）を入力してください");
      }
      const problem = optionProblem(custom);
      if (problem) return setError(problem);
      const typed = planFromCustom(custom);
      if (allPlans.some((p) => p.active && p.name === typed.name && p.term === typed.term)) {
        return setError(`「${planDisplayName(typed)}」は登録済みです。プランの一覧から選ぶか、別の名前にしてください`);
      }
      const res = await createPlanAction({ ...typed, active: true });
      if (!res.ok) return setError(res.error);
      setAddedPlans((ps) => [...ps, res.plan]);
      setTypedBefore(EMPTY_CUSTOM_PLAN);
      selectPlan(res.plan, terms.optionKeys);
    });

  /* ---- 金額の説明 ---- */
  const prices = plan ? contractPrices(plan, terms) : null;
  const charge = chargeOf(terms);
  const planInitialGroups = selectedPlan ? planInitialFeeGroups(selectedPlan, terms.storeCount) : null;
  const initialPlaceholder = !planInitialGroups
    ? "例）100000"
    : planInitialGroups.length === 1
      ? `プランどおり（${formatJPY(planInitialGroups[0].unitPrice)}）`
      : "プランどおり（店舗数で割引）";
  const initialHint = !charge
    ? selectedPlan
      ? "空欄ならプランどおりの金額です"
      : "空欄なら初期費用はありません"
    : !charge.groups
      ? `合計 ${formatJPY(charge.amount)}（店舗ごとの内訳なし）`
      : charge.storeCount === 1
        ? "店舗を増やすと、店舗ごとの金額を足して請求します"
        : `${describePriceGroups(charge.groups)} ＝ 合計 ${formatJPY(charge.amount)}`;
  // 月額の基本料金の内訳(プランどおりのとき。店舗数による割引があれば段に分かれる)
  const planBaseGroups = selectedPlan
    ? storePriceGroups(selectedPlan.amount, terms.storeTiers, "monthly", terms.storeCount)
    : null;
  /** 月額を、1店舗あたりに分けられない合計だけで決めている */
  const totalOnly = prices?.monthly != null && prices.monthly.groups == null;
  const basePlaceholder = totalOnly
    ? "月額合計で指定"
    : !planBaseGroups
      ? "例）25000"
      : planBaseGroups.length === 1
        ? `プランどおり（${formatJPY(planBaseGroups[0].unitPrice)}）`
        : "プランどおり（店舗数で割引）";
  const planOptions = custom?.options ?? selectedPlan?.options ?? [];
  const baseHint =
    !totalOnly && terms.priceOverride == null && planBaseGroups && planBaseGroups.length > 1
      ? describePriceGroups(planBaseGroups)
      : !planOptions.some(isIncludedOption)
        ? "オプションを含まない金額です"
        : planOptions.every(isIncludedOption)
          ? "オプション込みの金額です"
          : "有料のオプションを含まない金額です";
  const monthlyHint =
    terms.monthlyFee == null
      ? "基本料金とオプションから計算します"
      : `税込 ${formatJPY(withTax(terms.monthlyFee, plan?.taxRate ?? 0.1))}${
          totalOnly ? "・1店舗あたりに分けられないため、合計の金額で契約・請求します" : ""
        }`;

  /* ---- 契約書の料金表との関係 ---- */
  const tablesFollow = plan != null && sameFeeTables(feeTables, feeTablesFromTerms(plan, terms));
  const missingPrices = prices ? pricesMissingFromTables(prices, feeTables) : [];
  const generateFeeTables = () => {
    if (plan) setFeeTables(feeTablesFromTerms(plan, terms));
  };

  const addSection = () =>
    setSections((prev) => [...prev, { title: `第${prev.length + 1}条　（　）`, body: "" }]);
  const addFeeTable = () =>
    setFeeTables((prev) => [...prev, { title: "■ 料金表", rows: [{ item: "", amount: "" }] }]);

  /* ---- 保存 ---- */
  const submit = () =>
    start(async () => {
      setError(null);
      if (!customerId) return setError("顧客を選択してください");
      if (!title.trim()) return setError("契約書タイトルを入力してください");
      const problem = custom && optionProblem(custom);
      if (problem) return setError(problem);
      const nothingTyped =
        custom != null &&
        !custom.name.trim() &&
        custom.options.length === 0 &&
        terms.initialFee == null &&
        terms.monthlyFee == null;
      const savedTerms: ContractTerms = !custom
        ? terms
        : nothingTyped
          ? { ...terms, planName: "", customPlan: null }
          : { ...terms, planName: planDisplayName(planFromCustom(custom)) };
      const tpl = templates.find((t) => t.id === templateId);
      const input = {
        customerId,
        templateId: templateId || null,
        templateVersion: tpl?.version ?? null,
        title: title.trim(),
        preamble,
        provider,
        customerParty,
        sections,
        feeTables,
        terms: savedTerms,
      };
      let id = initial?.id;
      if (initial) {
        const res = await updateContractDraftAction(initial.id, input);
        if (!res.ok) {
          setError(res.error);
          return;
        }
      } else {
        const res = await createContractAction(input);
        if (!res.ok) {
          setError(res.error);
          return;
        }
        id = res.id;
      }
      router.push(`/contracts/${id}`);
      router.refresh();
    });

  return (
    <div className="space-y-6">
      {/* 基本情報 */}
      <Card className="p-5">
        <h2 className="mb-4 text-sm font-semibold">基本情報</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="顧客(契約者)">
            <Select value={customerId} onChange={(e) => onCustomerChange(e.target.value)}>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}（{c.code}）
                </option>
              ))}
            </Select>
          </Field>
          {!initial && (
            <Field label="テンプレート" hint="適用するとタイトル・条文・料金表が置き換わります">
              <Select value={templateId} onChange={(e) => applyTemplate(e.target.value)}>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}（v{t.version}）
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="契約書タイトル" className="sm:col-span-2">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="前文" className="sm:col-span-2">
            <Textarea
              value={preamble}
              onChange={(e) => setPreamble(e.target.value)}
              className="min-h-[100px]"
            />
          </Field>
        </div>
      </Card>

      {/* 申込内容(プラン・料金) */}
      <Card className="p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">申込内容（プラン・料金）</h2>
          <Button
            variant="outline"
            size="sm"
            onClick={generateFeeTables}
            disabled={!prices?.initial && !prices?.monthly}
            title="この申込内容の金額で、契約書の料金表を作り直します"
          >
            <Wand2 className="h-4 w-4" />
            申込内容から料金表を生成
          </Button>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field
            label="プラン"
            hint={
              custom
                ? "月額を入れると、受注確定のときに毎月の請求も自動で作られます"
                : "締結後の定期請求の自動作成に使われます"
            }
          >
            <Select
              value={terms.planId ?? ""}
              onChange={(e) => onPlanChange(e.target.value)}
              className="truncate"
            >
              <option value="">金額を入力して作成（プランなし）</option>
              {allPlans
                .filter((p) => p.active || p.id === terms.planId)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {planDisplayName(p)} 初期 {formatJPY(p.initialFee)} / 月 {formatJPY(p.amount)}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="契約店舗数">
            <Input
              type="number"
              min={1}
              value={terms.storeCount}
              onChange={(e) => setStoreCount(Number(e.target.value))}
            />
          </Field>
          <Field label="利用開始日(予定)">
            <Input
              type="date"
              value={terms.startDate ?? ""}
              onChange={(e) =>
                setTerms((t) => ({ ...t, startDate: e.target.value || null }))
              }
            />
          </Field>
          {custom && (
            <>
              <Field label="プラン名" hint="契約書と請求書に載ります（空欄なら「個別プラン」）">
                <Input
                  value={custom.name}
                  onChange={(e) => changeCustom({ name: e.target.value })}
                  placeholder="例）スタンダード"
                />
              </Field>
              <Field label="契約区分">
                <Select
                  value={custom.term}
                  onChange={(e) => changeCustom({ term: e.target.value as PlanTerm })}
                >
                  <option value="monthly">月額</option>
                  <option value="annual">年間</option>
                </Select>
              </Field>
              <Field label="ほかの契約でも使う" hint="次からプランの一覧で選べます">
                <Button type="button" variant="outline" onClick={registerPlan} disabled={pending} className="w-full">
                  <BookmarkPlus className="h-4 w-4" />
                  料金プランに登録
                </Button>
              </Field>
            </>
          )}
          {selectedPlan && selectedPlan.options.length > 0 && (
            <div className="sm:col-span-3">
              <div className="mb-1.5 text-sm font-medium">オプション</div>
              <div className="flex flex-wrap gap-3">
                {selectedPlan.options.map((o) => (
                  <label
                    key={o.key}
                    className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-2 text-sm"
                  >
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-[var(--color-primary)]"
                      checked={terms.optionKeys.includes(o.key)}
                      onChange={() => toggleOption(o.key)}
                    />
                    {o.name}（{isIncludedOption(o) ? "込み" : `${formatJPY(o.monthly)}/月`}）
                  </label>
                ))}
              </div>
            </div>
          )}
          <Field label="初期費用(税抜・1店舗あたり)" hint={initialHint}>
            <Input
              type="number"
              min={0}
              value={(custom ? custom.initialFee : initialOverride) ?? ""}
              placeholder={initialPlaceholder}
              onChange={(e) => setInitialPerStore(e.target.value)}
            />
          </Field>
          <Field label="月額 基本料金(税抜・1店舗あたり)" hint={baseHint}>
            <Input
              type="number"
              min={0}
              value={(custom ? custom.amount : terms.priceOverride) ?? ""}
              placeholder={basePlaceholder}
              onChange={(e) => setBasePerStore(e.target.value)}
              disabled={!plan}
            />
          </Field>
          <Field label="月額合計(税抜)" hint={monthlyHint}>
            <Input
              type="number"
              min={0}
              value={terms.monthlyFee ?? ""}
              onChange={(e) => setMonthlyTotal(e.target.value)}
              onBlur={restoreMonthlyTotal}
              disabled={!plan}
            />
          </Field>
          {custom && (
            <CustomOptionsEditor
              options={custom.options}
              onAdd={(o) => changeCustom({ options: [...custom.options, o] })}
              onChange={changeCustomOption}
              onRemove={(key) => changeCustom({ options: custom.options.filter((o) => o.key !== key) })}
            />
          )}
          <Field label="備考(申込内容)" className="sm:col-span-3">
            <Input
              value={terms.notes}
              onChange={(e) => setTerms((t) => ({ ...t, notes: e.target.value }))}
              placeholder="例）マーケティング代行を含む"
            />
          </Field>
        </div>
        {tablesFollow && (prices?.initial || prices?.monthly) ? (
          <p className="mt-4 rounded-md bg-success/10 px-3 py-2 text-xs">
            契約書の料金表は、この申込内容の金額になっています（ここの金額を変えると、料金表も変わります）。
          </p>
        ) : (
          missingPrices.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-warning/40 bg-warning/10 px-3 py-2.5 text-xs">
              <p className="min-w-0 flex-1 basis-64">
                契約書に印刷される料金表（下）に、<strong>{missingPrices.join("・")}</strong> が載っていません。
              </p>
              <Button type="button" size="sm" onClick={generateFeeTables}>
                <Wand2 className="h-4 w-4" />
                この金額の料金表にする
              </Button>
            </div>
          )
        )}
      </Card>

      {/* 当事者 */}
      <Card className="p-5">
        <h2 className="mb-4 text-sm font-semibold">当事者（署名欄の記載）</h2>
        <div className="grid gap-6 lg:grid-cols-2">
          <PartyEditor label="【甲】サービス提供者" party={provider} onChange={setProvider} />
          <PartyEditor
            label="【乙】契約者"
            party={customerParty}
            onChange={setCustomerParty}
            emailHint="署名依頼メールの既定の送付先になります"
          />
        </div>
      </Card>

      {/* 料金表 */}
      <Card className="p-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-semibold">
            料金表（本文の {"{{料金表}}"} の位置に表示されます）
          </h2>
          <Button variant="outline" size="sm" onClick={addFeeTable}>
            <Plus className="h-4 w-4" />
            表を追加
          </Button>
        </div>
        <FeeTablesEditor feeTables={feeTables} onChange={setFeeTables} />
      </Card>

      {/* 条文 */}
      <Card className="p-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-semibold">条文（{sections.length}条）</h2>
          <Button variant="outline" size="sm" onClick={addSection}>
            <Plus className="h-4 w-4" />
            条文を追加
          </Button>
        </div>
        <SectionsEditor sections={sections} onChange={setSections} />
      </Card>

      {/* 保存(スマホでは下のメニューに隠れない位置に出し、エラーはボタンの上に1行ずつ使う) */}
      <div className="sticky bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-10 flex flex-wrap items-center justify-end gap-3 rounded-lg border border-border bg-card/95 p-4 shadow-lg backdrop-blur lg:bottom-4">
        {error && <p className="w-full text-sm text-destructive sm:w-auto sm:flex-1">{error}</p>}
        <Button variant="outline" onClick={() => router.back()} disabled={pending}>
          キャンセル
        </Button>
        <Button onClick={submit} disabled={pending}>
          {initial ? <Save className="h-4 w-4" /> : <Send className="h-4 w-4" />}
          {initial ? "下書きを保存" : "下書きとして作成"}
        </Button>
      </div>
    </div>
  );
}

/** 直接入力した料金に付けるオプション(月額)の入力。並べた行はすべて契約に含む */
function CustomOptionsEditor({
  options,
  onAdd,
  onChange,
  onRemove,
}: {
  options: CustomPlan["options"];
  onAdd: (option: CustomPlan["options"][number]) => void;
  onChange: (key: string, patch: Partial<CustomPlan["options"][number]>) => void;
  onRemove: (key: string) => void;
}) {
  // いつものオプションは名前を打たずに足せる(申込・契約URLの画面が key で LINE 連携などを見分ける)
  const usual = STANDARD_PLAN.options.filter((u) => !options.some((o) => o.key === u.key));
  return (
    <div className="sm:col-span-3">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <Label className="mb-0">オプション（月額・税抜・1店舗あたり）</Label>
        <div className="flex flex-wrap gap-2">
          {usual.map((u) => (
            <Button
              key={u.key}
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onAdd({ key: u.key, name: u.name, monthly: null })}
            >
              <Plus className="h-3.5 w-3.5" />
              {u.name}
            </Button>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onAdd({ key: genId("opt"), name: "", monthly: null })}
          >
            <Plus className="h-3.5 w-3.5" />
            その他
          </Button>
        </div>
      </div>
      {options.length > 0 && (
        <div className="space-y-2">
          {options.map((o) => (
            <div key={o.key} className="flex items-center gap-2">
              <Input
                value={o.name}
                onChange={(e) => onChange(o.key, { name: e.target.value })}
                placeholder="オプション名"
                aria-label="オプション名"
                className="flex-1"
              />
              <div className="relative w-32">
                <Input
                  type="number"
                  min={0}
                  value={o.monthly ?? ""}
                  onChange={(e) => onChange(o.key, { monthly: normalizeOverride(e.target.value) })}
                  placeholder="金額"
                  aria-label={`${o.name || "オプション"}の金額`}
                  className="pr-8"
                />
                <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                  /月
                </span>
              </div>
              <button
                type="button"
                onClick={() => onRemove(o.key)}
                className="text-muted-foreground hover:text-destructive"
                aria-label="オプションを削除"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
