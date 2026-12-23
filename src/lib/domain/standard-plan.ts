import type { Plan } from "./types";

/*
 * 「スタンダード」の料金プラン。
 *
 * 新しい DB には supabase/seed.sql が、運用中の DB には SupabaseRepository.listPlans が1件ずつ追加する。
 * 追加したあとの金額は「定期請求」の画面で変える(ここを書き換えても、追加済みのプランは変わらない)。
 */

/** スタンダード（月額 25,000円）。初期費用・オプションは「定価（月額）」と同じ */
export const STANDARD_PLAN: Plan = {
  id: "c0000000-0000-0000-0000-000000000009",
  name: "スタンダード",
  description: "スタンダードプラン（月額）",
  amount: 25000,
  taxRate: 0.1,
  billingCycle: "monthly",
  billingDay: 27,
  active: true,
  initialFee: 200000,
  term: "monthly",
  options: [
    { key: "hpb", name: "HPB・ミニモ連携", monthly: 10000 },
    { key: "line", name: "LINE連携", monthly: 10000 },
  ],
  storeTiers: [],
};

/** スタンダード 特別（オプション込みで月額 25,000円・初期費用 50,000円） */
export const STANDARD_SPECIAL_PLAN: Plan = {
  ...STANDARD_PLAN,
  id: "c0000000-0000-0000-0000-000000000010",
  name: "スタンダード 特別",
  description: "初期費用特別価格・オプション込みのスタンダードプラン（月額）",
  initialFee: 50000,
  // 0円 = 月額に含む(画面には「込み」、契約書には「月額利用料に含む」と出る)
  options: STANDARD_PLAN.options.map((o) => ({ ...o, monthly: 0 })),
};

/** スタンダード 優待（オプション込みで月額 10,000円・初期費用 50,000円） */
export const STANDARD_DISCOUNT_PLAN: Plan = {
  ...STANDARD_SPECIAL_PLAN,
  id: "c0000000-0000-0000-0000-000000000011",
  name: "スタンダード 優待",
  description: "優待価格・オプション込みのスタンダードプラン（月額）",
  amount: 10000,
};

/** 「スタンダード」のプランの一覧。増やすときは、ここと supabase/seed.sql の両方に足す */
export const STANDARD_PLANS: Plan[] = [STANDARD_PLAN, STANDARD_SPECIAL_PLAN, STANDARD_DISCOUNT_PLAN];

/**
 * 運用中の DB に、まだ無い「スタンダード」のプラン。
 * - 追加済み(名前や金額を変えた・選択肢から外したものを含む)なら足さない
 * - 同じ名前のプランを画面で作ってあれば足さない
 * - プランが1件も無い DB は seed.sql がまとめて入れるので足さない
 *   (先に入ると、seed.sql が「投入済み」とみなして残りのプランを入れなくなる)
 */
export function missingStandardPlans(plans: Pick<Plan, "id" | "name" | "term" | "active">[]): Plan[] {
  if (plans.length === 0) return [];
  return STANDARD_PLANS.filter(
    (s) => !plans.some((p) => p.id === s.id || (p.active && p.term === s.term && p.name === s.name)),
  );
}
