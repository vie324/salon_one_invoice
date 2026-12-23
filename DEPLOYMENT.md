# デプロイ手順（Vercel + Supabase）

本アプリを本番運用するための手順です。所要時間の目安は 15〜20 分。

## 1. Supabase プロジェクトの作成

1. [supabase.com](https://supabase.com) で新規プロジェクトを作成。
2. **Project Settings → API** から次を控える:
   - `Project URL` → `NEXT_PUBLIC_SUPABASE_URL`
   - `anon public` キー → `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `service_role` キー → `SUPABASE_SERVICE_ROLE_KEY`（サーバー専用・非公開）

## 2. データベースの構築

**SQL Editor** で、`supabase/migrations` 内のファイルを番号順に実行します。

1. `0001_init.sql` … テーブル・インデックス
2. `0002_rls.sql` … Row Level Security ポリシー
3. `0003_functions.sql` … サインアップ時の profiles 自動作成ほか
4. `0004_stripe.sql` … Stripe 連携カラム（Stripe 連携は廃止済み。カラムが残るだけなので、番号順にそのまま実行して問題ありません）
5. `0005_stripe_unique.sql` … Stripe サブスクの一意制約（同上）
6. `0006_plan_options.sql` … 料金プランのオプション/初期費用/期間区分
7. `0007_contracts.sql` … 契約書・電子契約（内容凍結/追記専用トリガー・RLS）
8. `0008_agencies_pricing.sql` … 営業代理店・営業マン・個別料金
9. `0009_dev_progress.sql` 〜 `0013_application_contact.sql` … 開発進捗・添付・申込
10. `0014_roles_and_soft_delete.sql` … **役割の複数割当（兼務）** と **削除・復元（ゴミ箱）＋操作ログ**
11. `0015_dev_issue_desired_date_order.sql` … 開発依頼の**希望完了日**と**手動の並び順**
12. `0016_customer_onboarding_reminders.sql` … 顧客ステータス（カンバン）と督促メールの記録
13. `0017_organization_invoice_info.sql` … 自社情報の**インボイス登録番号**の投入と**支店番号**カラム
14. `0018_dev_issue_replies.sql` … **追加ヒアリングの返信**（やり取りスレッド）と通知種別の追加
15. `0019_dev_schedule.sql` … **開発スケジュール（中長期ロードマップ）**、開発進捗との連動、**閲覧できるメンバー**（`profiles.schedule_visible`）
16. `0021_restore_dev_issue_dates.sql` … 開発依頼の `desired_date` / `scheduled_date` を**残すための復旧**（無ければ追加・あれば何もしない）
17. `0022_referrals.sql` … **紹介制度**（`referral_links` / `referrals` / `customers.referred_by_customer_id`）
18. `0023_order_flow.sql` … **受注フローの整理**（申込・契約URL／受注管理のステージ）・**代理店区分と代理店報酬**（`agency_commissions`）・**NSS 口座振替の手続き日付**・**定期契約の店舗数**
19. `0024_marketing_services.sql` … **マーケティング代行**（お客様ごとの申込日・開始日・初期構築費用・月額運用費の最低額・広告費に対する料率）
20. `0025_volume_pricing_invoice_revisions.sql` … **店舗数による割引（ボリューム割引）**（`plans.store_tiers`・定期契約に写す `subscriptions.store_tiers`）と **請求書の修正履歴**（追記専用の `invoice_revisions`・明細の修正を1つのトランザクションで行う関数 `revise_invoice_items`）
21. （任意）`seed.sql` … 初期データ（自社情報・料金プラン）

> 開発進捗の**完了希望日・対応完了予定日はアプリから廃止**しましたが、`dev_issues` の
> `desired_date` / `scheduled_date` カラムは**残してあります**（機能を復活させる可能性があるため）。
> どちらも NULL 許容で、アプリは読み書きしません。入力済みの日付もそのまま保持されます。
>
> 一時期このカラムを削除する `0020_drop_dev_issue_dates.sql` がありましたが、方針変更により
> 取り下げました（番号 `0020` は欠番）。**すでに適用してしまった場合は `0021` を実行**すると
> カラムが戻ります（削除時に失われた日付の中身までは戻りません）。

> `0017` は登録番号が未設定（空）の場合のみ、適格請求書発行事業者の登録番号を投入します。
> 電話番号・振込先などの残りの項目は、アプリの **設定 → 自社情報（請求書の発行元）** から入力してください（管理者のみ）。

> `0014` は既存アカウントの旧種別（`owner`/`staff`/`dev`）を新しい役割（管理者/請求管理者/エンジニア）へ自動で読み替えます。適用前でもアプリは動きますが、**兼務の設定とゴミ箱は `0014` の適用後に使えるようになります**。

> `0018` 未適用でも開発進捗の一覧・詳細はそのまま表示されます（やり取りが空として扱われます）。**追加ヒアリングへの返信は `0018` の適用後に使えるようになります**。

> `0019` は開発スケジュール（`/dev/schedule`）用です。適用時に、氏名に「酒井」「若林」を含むアカウントへ**閲覧のチェックを自動で付けます**（以降はアプリの **設定 → 開発スケジュールを見られるメンバー** で増減できます）。未適用のあいだは管理者だけが閲覧でき、他のメンバーには表示されません。

> `0022` は紹介制度（`/referrals`）用です。**常設の紹介フォーム `/refer` は認証不要で開ける公開ページ**のため、
> `SUPABASE_SERVICE_ROLE_KEY` と、URLのご案内用に `NEXT_PUBLIC_APP_URL` を設定してください
> （未設定の場合はリクエストヘッダからURLを組み立てます）。

> `0023` は受注管理（`/orders`）・申込・契約URL・代理店・NSS引き落としの新しい画面に必要です。**アプリをデプロイする前に適用してください**（未適用のままだと、これらの画面や申込フォームでエラーになります）。何度実行しても同じ結果になります。
> - 旧「顧客ステータス」のステージを読み替えます（契約 → 申込・契約、初回請求／振替手続き／入金チェック → 導入準備）。旧チェックリストの「口座振替依頼書の送付・受領・収納代行へ登録」の日付は NSS の手続き日付へ移し、旧「運用中」の案件は運用中のまま引き継ぎます。
> - 既存の代理店は区分「取次型」になります。営業・初期設定まで担当する代理店は、代理店の画面の「代理店情報を編集」で区分を変えてください。

> `0024` はマーケティング代行の記録用です。未適用でも申込一覧（`/signups`）・顧客の画面はそのまま開けます（マーケティング代行が無いものとして表示）。**マーケティング代行の登録は `0024` の適用後に使えるようになります**。何度実行しても同じ結果になります。
> - 既存の申込URLは「申込のみ」として従来どおり動きます。新しく発行するURLは申込＋電子署名まで1本で完結します。
> - 既存の定期契約は店舗数 1 として扱います。複数店舗のお客様は「定期請求」で店舗数を直してください（以降の請求書から反映）。

> `0025` は店舗数による割引と請求書の修正履歴に必要です。何度実行しても同じ結果になります。
> - 未適用でも画面はそのまま開けます（割引なし・修正履歴なしとして表示）。**料金プランに割引の段を保存すること、請求書の明細を修正することは `0025` の適用後にできるようになります**（修正前の明細を必ず履歴に残すため、適用前は明細の修正をエラーで止めます。請求書は変わりません）。
> - 既存の定期契約・締結済みの契約書は割引なし（今までどおりの金額）のままです。プランに割引の段を追加・変更しても、すでに締結・登録した契約の金額は変わりません（契約したときの段を契約に写して残すため）。

> 電子契約の公開署名ページ（`/sign/<token>`）はサービスロールでデータへアクセスします。
> `SUPABASE_SERVICE_ROLE_KEY` と、署名リンクの絶対URL用に `NEXT_PUBLIC_APP_URL` を必ず設定してください。

> 料金プラン「スタンダード（月額 25,000円・初期費用 200,000円）」「スタンダード 特別（オプション込みで月額 25,000円・初期費用 50,000円）」「スタンダード 優待（オプション込みで月額 10,000円・初期費用 50,000円）」は、運用中の DB には**アプリが自動で1件ずつ追加します（SQL の実行は不要。`seed.sql` は、すでにプランがある DB には何も足しません）**。プランを使う画面（契約書の作成・定期請求など）を最初に開いたときに入ります。
> - 金額・名前は「定期請求」の画面で変えられます。変えたあとに元へ戻ることはありません。
> - 同じ名前の月額プランを先に登録してある場合は追加しません。
> - 使わなくなったら、`plans.active` を `false` にして選択肢から外してください（行を削除すると、次に画面を開いたときにもう一度追加されます）。

> Supabase CLI を使う場合:
> ```bash
> supabase link --project-ref <your-ref>
> supabase db push
> psql "$SUPABASE_DB_URL" -f supabase/seed.sql   # 任意
> ```

## 3. 認証ユーザーの作成

- **Authentication → Users → Add user** で担当者アカウントを作成。
- サインアップ時にトリガーで `profiles` が作成されます（既定 `role = staff`）。
- 経営者・管理者にするには、`profiles` の `role` を `owner` / `admin` に更新:
  ```sql
  update profiles set role = 'owner' where id = '<user-uuid>';
  ```

## 4. Vercel へデプロイ

1. 本リポジトリを GitHub に push。
2. [vercel.com](https://vercel.com) → **New Project** → リポジトリを Import。
3. **Environment Variables** に以下を設定:

   | 変数 | 必須 | 説明 |
   | --- | --- | --- |
   | `NEXT_PUBLIC_SUPABASE_URL` | ✅ | Supabase Project URL |
   | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | ✅ | anon キー |
   | `SUPABASE_SERVICE_ROLE_KEY` | ✅ | service_role キー（Cron 用） |
   | `CRON_SECRET` | ✅ | Cron 保護用の任意文字列 |
   | `MAIL_HOST` ほか `MAIL_*` |  | SMTP でメールを送る場合（→ [5. メールを実際に送る設定](#5-メールを実際に送る設定)） |
   | `RESEND_API_KEY` / `EMAIL_FROM` |  | Resend で送る場合 |
   | `NEXT_PUBLIC_APP_URL` |  | 公開URL。メール内リンク（署名URL等）に使用 |
   | `EMAIL_PROVIDER` |  | 通常は設定不要。`console` で強制的に未送信 |

4. **Deploy**。

> 環境変数を設定しないままデプロイすると、公開状態でも **デモモード** で動作します（サンプルデータ・非永続）。本番では必ず Supabase 変数を設定してください。

## 5. メールを実際に送る設定

既定ではメールは**送信されません**（サーバーログに出力するプレビューのみ）。契約書の署名依頼・締結完了通知、申込の受付通知、代理店の支払明細を実際に届けるには（請求書はメールで送らず、PDF で保存してお渡しします）、**SMTP** か **Resend** のどちらかを設定します。

### A. Google Workspace の SMTP リレーで送る（推奨）

自社ドメインのアドレス（例: `noreply@salonone.net`）から、Google のメールサーバー経由でシステムメールを送ります。
MX を Google Workspace に向けているドメインなら、DNS の追加変更はほぼ不要です（→ [届きやすさ](#届きやすさspf--dkim--dmarc)）。

#### まず認証方法を決める

**Google 管理コンソール** → アプリ → Google Workspace → Gmail → **ルーティング** → 「SMTP リレー サービス」の *認証* で、「誰からの送信を許可するか」が決まります。アプリ側の設定はこれに合わせます。

| リレー側の認証設定 | 送信できる環境 | このアプリ側の設定 |
| --- | --- | --- |
| **SMTP 認証が必要** | どこからでも（**Vercel はこちら**） | `MAIL_USERNAME` + `MAIL_PASSWORD`（アプリ パスワード16桁） |
| **送信元IPアドレスの制限のみ** | 固定グローバルIPのサーバーのみ | `MAIL_AUTH=none`（ユーザー名・パスワードは使わない） |

> ⚠️ **Vercel では「IP制限のみ」は使えません。** サーバーレスのため送信元IPが実行ごとに変わり、許可リストに登録できないからです（`5.7.1` で拒否されます）。
> 認証設定は**両方にチェックできます**。いま「IP制限のみ」で運用している場合、既存のIP制限はそのままに「SMTP 認証が必要」を追加で有効にすれば、固定IPの自社サーバーからも Vercel からも送れる状態にできます（変更後は必ずテスト送信で確認してください）。

#### A-1. SMTP 認証で送る（Vercel から送る場合はこちら）

1. 「SMTP リレー サービス」を次のように設定する。
   - 送信者: **ドメイン内のアドレスのみ**（`salonone.net` のアドレスから送る場合）
   - 認証: **「SMTP 認証が必要」にチェック**（IP制限と併用可）
   - 暗号化: **「TLS 暗号化が必要」にチェック**
2. 送信に使う Google Workspace アカウント（例: `noreply@salonone.net`）で **2段階認証を有効にし、「アプリ パスワード」（16桁）を発行**する。
   通常のログインパスワードでは SMTP 認証は通りません。
   ※ `noreply@…` がエイリアスの場合は、実在するユーザーアカウントで認証し、`MAIL_FROM_ADDRESS` にエイリアスを指定します。
3. Vercel の **Settings → Environment Variables** に下表を設定する（`MAIL_AUTH` は未設定＝`auto` のままでよい）。
4. **再デプロイ** → アプリの **設定 → メール送信** で「接続確認」→「テスト送信」。

#### A-2. 送信元IPの許可だけで送る（固定IPのサーバーから送る場合）

1. 送信元サーバーで `npm run mail:test` を実行し、表示される **「このサーバーのグローバルIP」** を控える。
2. 「SMTP リレー サービス」の認証で **「送信元IPアドレスの制限」にそのIPを登録**する（`/32` で可）。
3. 環境変数に **`MAIL_AUTH=none`** を設定する。`MAIL_USERNAME` / `MAIL_PASSWORD` は空のままで構いません
   （値が残っていても `MAIL_AUTH=none` なら認証を行いません。IP許可のリレーに認証情報を送ると `535` で拒否されるため）。
4. `npm run mail:test you@example.jp` で接続と到達を確認する。

> サーバーのグローバルIPが変わると送信できなくなります。IPが固定でない環境（Vercel・多くのクラウド関数）では A-1 を使ってください。

#### 環境変数

| 変数 | 例 | 説明 |
| --- | --- | --- |
| `MAIL_HOST` | `smtp-relay.gmail.com` | 設定するだけで SMTP 送信モードになる |
| `MAIL_PORT` | `587` | STARTTLS（465 を使う場合は `MAIL_ENCRYPTION=ssl`） |
| `MAIL_ENCRYPTION` | `tls` | `tls`(587) / `ssl`(465) / `none` |
| `MAIL_USERNAME` | `noreply@salonone.net` | SMTP 認証に使う Google Workspace アカウント |
| `MAIL_PASSWORD` | （アプリ パスワード16桁） | 通常のログインパスワードは不可 |
| `MAIL_AUTH` | `auto` | `auto`=ユーザーとパスワードが揃っていれば認証（既定） / `none`=認証しない（IP許可のリレー用） |
| `MAIL_FROM_ADDRESS` | `noreply@salonone.net` | 送信元アドレス |
| `MAIL_FROM_NAME` | `SalonOne` | 送信者の表示名（任意） |
| `NEXT_PUBLIC_APP_URL` | `https://example.vercel.app` | メール内リンク（署名URL等）の基準 |

> `MAIL_MAILER=smtp` を設定しても構いません（`EMAIL_PROVIDER` と同じ扱いになります）。`MAIL_HOST` があれば未設定でも SMTP 送信になります。

#### 動作確認

| 方法 | 何が分かるか |
| --- | --- |
| `npm run mail:test` | 送信せずに SMTP へ接続・認証できるかだけを確認（送信元のグローバルIPも表示） |
| `npm run mail:test you@example.jp` | 実際に1通送って到達を確認 |
| アプリの 設定 → メール送信 → **接続確認** | 本番環境（Vercel）からリレーへ接続できるかを確認 |
| アプリの 設定 → メール送信 → **テスト送信** | 本番環境から実際に1通送る |

#### 届きやすさ（SPF / DKIM / DMARC）

MX を Google Workspace に向けている場合、ドメインのDNS（Xserver のドメイン設定など）に以下が入っていれば追加作業は不要です。

- **SPF**: `v=spf1 include:_spf.google.com ~all`（TXT。1ドメインに1レコードだけ。他サービスの `include:` がある場合は1行にまとめる）
- **DKIM**: 管理コンソール → アプリ → Gmail → **メールの認証** で生成した `google._domainkey` の TXT を登録し、「認証を開始」
- **DMARC**（推奨）: `_dmarc` の TXT に `v=DMARC1; p=none; rua=mailto:postmaster@salonone.net`

#### 送信量の上限

SMTP リレーは **1ユーザーあたり24時間で10,000通**（宛先数も10,000件）、1回の SMTP トランザクションあたりの宛先は100件までです。一斉送付などで上限に近づく場合は送信を分割してください。

### B. Resend（API）で送る

1. [Resend](https://resend.com) で送信ドメインを追加し、表示された DNS レコード（DKIM / SPF）を登録して認証する。
2. API キーを発行し、Vercel に `RESEND_API_KEY` と `EMAIL_FROM`（認証したドメインのアドレス）を設定して再デプロイ。

> プレビュー（未送信）に戻したいときは `EMAIL_PROVIDER=console` を設定します。設定値を消さずに一時停止できます。

## 6. 定期請求 Cron の確認

- [`vercel.json`](vercel.json) に日次スケジュール（`0 1 * * *`）を定義済み。Vercel が自動で `/api/cron/generate-invoices` を呼び出します。
- Vercel のダッシュボード **Settings → Cron Jobs** で稼働を確認できます。
- 手動テスト:
  ```bash
  curl -H "Authorization: Bearer $CRON_SECRET" https://<your-app>.vercel.app/api/cron/generate-invoices
  ```

## 7. 動作確認チェックリスト

- [ ] ログインできる（`/login`）
- [ ] ダッシュボードに数値が表示される
- [ ] 請求書を作成 → 送付 → 入金記録できる
- [ ] 申込・契約URLを発行 → お客様の画面で入力・電子署名 → 受注管理に「受注確認」で並ぶ
- [ ] 受注管理で「受注を確定する」→ 初回請求書と定期請求ができる
- [ ] NSS引き落としで一覧を作成 → CSV 出力 → 「NSSへ登録した」→ 結果を反映できる
- [ ] 代理店URLから申し込み → 受注確定で代理店報酬が計上される
- [ ] 入金確認で銀行明細 CSV を取込 → 消し込みできる
- [ ] 定期請求を生成できる（画面ボタン or Cron）
- [ ] ダッシュボードの月タブで先月・先々月の実績を切り替えられる
- [ ] 「設定 → メール送信」が **実送信** になっていて、テスト送信が届く

---

## トラブルシューティング

| 症状 | 対処 |
| --- | --- |
| ログイン後に何も表示されない | migrations 未適用の可能性。`0001`〜`0003` を実行。 |
| 役割を兼務させられない / ゴミ箱でエラーになる | `0014_roles_and_soft_delete.sql` が未適用。SQL Editor で実行してください。 |
| 開発依頼を並び替えできない | `0015_dev_issue_desired_date_order.sql` が未適用。SQL Editor で実行してください。 |
| 追加ヒアリングに返信を追記できない / やり取りが表示されない | `0018_dev_issue_replies.sql` が未適用。SQL Editor で実行してください。 |
| 開発スケジュールが開けない / 酒井・若林にチェックが付いていない | `0019_dev_schedule.sql` が未適用。SQL Editor で実行してください。 |
| 紹介フォーム（`/refer`）が開けない / 紹介制度の画面でエラーになる | `0022_referrals.sql` が未適用。SQL Editor で実行してください。 |
| 受注管理・申込・契約URL・代理店・NSS引き落としの画面でエラーになる / 申込フォームが送信できない | `0023_order_flow.sql` が未適用。SQL Editor で実行してください。 |
| マーケティング代行を登録すると「DB の更新（…0024_marketing_services.sql）を適用してください」と出る | `0024_marketing_services.sql` が未適用。SQL Editor で実行してください。 |
| 料金プランの「店舗数による割引」を保存できない / 請求書の「明細を修正」で「DB の更新（…0025_volume_pricing_invoice_revisions.sql）を適用…」と出る | `0025_volume_pricing_invoice_revisions.sql` が未適用。SQL Editor で実行してください（適用後も同じ表示なら、SQL Editor で `notify pgrst, 'reload schema';` を実行）。 |
| 保存・作成後に「ページが見つかりません」になる / 保存時に `SUPABASE_SERVICE_ROLE_KEY が未設定…` と表示される | `SUPABASE_SERVICE_ROLE_KEY` が未設定。Vercel の環境変数に service_role キーを設定し、再デプロイ。 |
| 「デモモード」と表示される | `NEXT_PUBLIC_SUPABASE_URL` / `ANON_KEY` が未設定。 |
| Cron が動かない | `CRON_SECRET` 未設定、または Vercel の Cron 権限を確認。 |
| メールが届かない | 「設定 → メール送信」で状態を確認。既定は未送信（プレビュー）です（→ [5. メールを実際に送る設定](#5-メールを実際に送る設定)）。 |
| テスト送信で「送信が拒否されました（5.7.1）」と出る | Google の SMTP リレーが送信元IPで弾いています。Vercel から送る場合はリレー設定で「**SMTP 認証が必要**」を有効にし、`MAIL_USERNAME` / `MAIL_PASSWORD`（アプリ パスワード）を設定してください。固定IPのサーバーから送る場合は、`npm run mail:test` で表示されるグローバルIPを許可リストに登録してください。 |
| テスト送信で「認証に失敗しました（5.7.8 / 535）」と出る | `MAIL_PASSWORD` に通常のログインパスワードを入れていませんか。Google の**アプリ パスワード（16桁）**が必要です。リレーを**IP制限だけ**で運用している場合は `MAIL_AUTH=none` を設定して認証を行わないようにしてください。 |
| 「接続確認」が `ETIMEDOUT` になる | 送信元サーバーから 587 番ポートへ出られていません。ファイアウォール（レンタルサーバーの OP25B など）を確認し、必要なら 465（`MAIL_PORT=465` / `MAIL_ENCRYPTION=ssl`）を試してください。 |
| 設定画面に「MAIL_AUTH=none のため…」と表示される | 意図どおりなら問題ありません（送信元IPの許可で送信中）。Vercel から送る場合は `MAIL_AUTH` を外して SMTP 認証に切り替えてください。 |
| テスト送信で「ドメインが認証済みか確認してください」と出る | （Resend 利用時）`EMAIL_FROM` のドメインが未認証。Resend の Domains で DNS 認証を完了させる。 |
| メール内のリンクが `localhost` などになる | `NEXT_PUBLIC_APP_URL` に公開URLを設定して再デプロイ。 |
