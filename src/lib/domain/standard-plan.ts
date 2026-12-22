import type { Plan } from "./types";

/**
 * 料金プラン「スタンダード（月額 25,000円）」。初期費用・オプションは「定価（月額）」と同じ。
 *
 * 新しい DB には supabase/seed.sql が、運用中の DB には SupabaseRepository.listPlans が1件だけ追加する。
 * 追加したあとの金額は「定期請求」の画面で変える(ここを書き換えても、追加済みのプランは変わらない)。
 */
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

/**
 * 運用中の DB に「スタンダード」を足す必要があるか。
 * - 追加済み(名前や金額を変えた・選択肢から外したものを含む)なら足さない
 * - 同じ名前のプランを画面で作ってあれば足さない
 * - プランが1件も無い DB は seed.sql がまとめて入れるので足さない
 *   (先に1件だけ入ると、seed.sql が「投入済み」とみなして残りのプランを入れなくなる)
 */
export function needsStandardPlan(plans: Pick<Plan, "id" | "name" | "term" | "active">[]): boolean {
  return (
    plans.length > 0 &&
    !plans.some(
      (p) =>
        p.id === STANDARD_PLAN.id ||
        (p.active && p.term === STANDARD_PLAN.term && p.name === STANDARD_PLAN.name),
    )
  );
}
