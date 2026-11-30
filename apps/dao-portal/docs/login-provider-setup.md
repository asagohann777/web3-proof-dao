# DAO のログイン方法を接続するための設定

更新日：2026年11月30日

ChatGPT、メールアドレス、Google、LINE のログインを同じ DAO で扱うための運営者向け手順です。

**現時点では、追加する3方式の外部サービス接続と、実アカウントによる一連のログイン確認は完了していません。** コードの検証と、各サービスへの接続・配送確認は区別してください。設定が不足する方式は利用開始できません。

## 1. 公開範囲と利用条件

- 現在のサイトは所有者向けの非公開設定です。外側の Sites 認証を通る必要があるため、この状態では ChatGPT を使わない一般参加者は入れません。
- Google・LINE・メールの設定だけでは、この制限は解除されません。一般参加を始めるには、接続確認後に創設者が公開範囲の変更を明示的に決定する必要があります。設定作業で自動的に一般公開しません。
- 創設者の管理権限は、従来どおり ChatGPT の認証に限定します。Google・LINE・メールの認証結果から管理者へ昇格させません。
- DAO の参加条件は13歳以上、13〜17歳は保護者の同意が必要です。ログイン方法の追加によって年齢条件は変わりません。

## 2. サーバーに登録する設定

値は Sites の実行環境設定へ登録します。秘密情報は秘密設定として保存し、ソースコード、公開文書、スクリーンショット、チャット本文には貼り付けません。

| 設定名 | 内容 |
|---|---|
| `DAO_AUTH_ORIGIN` | `https://web3-proof-dao-portal.amicablecamel1.chatgpt.site` |
| `GOOGLE_CLIENT_ID` | この DAO 用の Google Web アプリケーションのクライアント ID |
| `GOOGLE_CLIENT_SECRET` | 同じ Google クライアントの秘密情報。秘密設定として登録 |
| `LINE_CHANNEL_ID` | この DAO 用の LINE Login チャネル ID |
| `LINE_CHANNEL_SECRET` | 同じ LINE Login チャネルの秘密情報。秘密設定として登録 |
| `RESEND_API_KEY` | メール配送に使う Resend の API キー。秘密設定として登録 |
| `DAO_EMAIL_FROM` | Resend で認証済みの送信ドメインに属する送信元アドレス |

`DAO_AUTH_ORIGIN` は設定済みです。Google・LINE・メール配送の認証情報は未設定です。既存の `DAO_OWNER_EMAIL` とデータベース設定は維持します。設定を保存した後は、対応するソースのバージョンをデプロイして反映します。

## 3. Google の設定

1. [Google Cloud Console](https://console.cloud.google.com/) で、この DAO 用のプロジェクトを選択します。
2. Google Auth Platform でアプリ名、サポート連絡先、対象ユーザー、ホームページ、プライバシーポリシー等を設定します。公開用の説明と実際の取得情報を一致させてください。
3. OAuth クライアントの種類を **Web アプリケーション** にし、次の URL を「承認済みのリダイレクト URI」に登録します。

```text
https://web3-proof-dao-portal.amicablecamel1.chatgpt.site/api/auth/google/callback
```

4. クライアント ID と秘密情報を、上表の Google 用設定へ登録します。
5. テスト状態では登録したテストユーザーで確認します。一般利用前に、Google 側の公開状態・必要な確認手続きも整えます。

要求する範囲は `openid email profile` です。Google Drive や Gmail の内容を読む権限は要求しません。コールバック URL は文字の大小や末尾の `/` まで登録値と一致させます。

Google 認証は、通常ブラウザーのトップレベルで開きます。認証画面を iframe に埋め込みません。ChatGPT や LINE のアプリ内ブラウザーで利用できない場合は、DAO を Safari・Chrome などで開いてから操作します。アプリ内ブラウザーでの制限を回避する処理は行いません。

## 4. LINE の設定

1. [LINE Developers Console](https://developers.line.biz/console/) に入り、運営主体の Provider 内に、この DAO 用の **LINE Login** チャネルを用意します。Messaging API のチャネルではありません。
2. アプリタイプを **Web app** にし、名称・説明・連絡先等を登録します。
3. LINE Login の設定で、次のコールバック URL を登録します。

```text
https://web3-proof-dao-portal.amicablecamel1.chatgpt.site/api/auth/line/callback
```

4. チャネル ID とチャネルの秘密情報を、上表の LINE 用設定へ登録します。
5. 開発中は許可されたテストアカウントで確認します。一般利用前にチャネルを公開状態へ変更します。

要求する範囲は `openid profile` です。LINE のメールアドレス取得権限は前提にしません。LINE の利用者 ID で識別します。メールアドレス取得を将来追加する場合は、取得目的の説明と LINE 側の申請を別途行います。

## 5. メールアドレスの設定

メールに届くワンタイムコードでログインします。DAO 専用のパスワードを利用者に作らせる方式ではありません。

1. [Resend](https://resend.com/) で、運営主体が管理する送信ドメインを追加します。
2. Resend が指定する DNS レコードをドメイン管理側へ登録し、認証完了を確認します。既存メールの設定を壊さないよう、用途を分けた送信サブドメインを利用できます。
3. メール送信に必要な API キーを用意し、`RESEND_API_KEY` へ秘密設定として登録します。
4. 認証済みドメインの送信元アドレスを `DAO_EMAIL_FROM` に登録します。
5. 管理者の試験用アドレスで、実際の受信、コードの有効期限、一回限りの利用、再送時の挙動を確認します。送信 API の成功だけで配送確認済みとしません。

配送サービスのテスト用送信元を、一般参加者への本番配送に使用しません。送信件数や料金は契約するサービス側でも管理します。参加者への費用請求は行いません。

## 6. 同じ会員へのログイン方法の追加

ログイン方法を増やす場合は、**既存の会員としてログインした状態から、新しい方法を明示的に連携**します。メールアドレスや表示名が一致するだけで、自動的に会員情報を結合しません。

現在の会員から追加できるのは、メール・Google・LINEです。外部方式で作成した会員へChatGPTを追加する機能はありません。「ChatGPTに切り替える」はChatGPT側の会員へ入り直す操作であり、会員情報を統合しません。

連携前後で会員番号、紹介関係、参加順位、投票履歴、PFT の記録が維持されることを確認します。別の方法でログインしたことを理由に、参加報酬をもう一度付与しません。

## 7. 接続後の確認

- それぞれの方式で開始、認証、DAO への復帰、ログアウト、再ログインができること。
- 認証の取消し、期限切れコード、コードの再利用、無効な認証応答が拒否されること。
- Google・LINE のアカウント切替と、メールコードの再送が意図した会員へつながること。
- 既存会員への明示的な連携後も、会員情報と PFT の記録が変わらないこと。
- Google・LINE・メールだけの認証で創設者用の操作ができないこと。
- iPhone・iPad の通常ブラウザーで認証後に戻れること。アプリ内表示も別途確認すること。
- 一般公開を決定した場合は、所有者以外の試験アカウントでも入口から確認すること。

## 公式資料

- [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)
- [Google の ID トークン検証](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token)
- [Google OAuth 2.0 ポリシー](https://developers.google.com/identity/protocols/oauth2/policies)
- [LINE Login の導入](https://developers.line.biz/ja/docs/line-login/getting-started/)
- [Web アプリへの LINE Login 組込み](https://developers.line.biz/ja/docs/line-login/integrate-line-login/)
- [LINE Login の PKCE 対応](https://developers.line.biz/ja/docs/line-login/integrate-pkce/)
- [LINE Login API](https://developers.line.biz/ja/reference/line-login/)
- [Resend のドメイン認証](https://resend.com/docs/dashboard/domains/introduction)
- [Resend のメール送信 API](https://resend.com/docs/api-reference/emails/send-email)
