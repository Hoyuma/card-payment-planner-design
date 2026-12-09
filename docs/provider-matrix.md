# 会社別取得仕様

| 会社 | 自動取得 | Web認証 | 確定CSV | 未確定CSV | 未確定合計・支払日・明細全行 | 複数カード | 判定 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 三井住友カード | PENDING | UNVERIFIED | [公式案内あり](https://www.smbc-card.com/mem/oshiharai/meisai_about.jsp) | UNVERIFIED | UNVERIFIED | UNVERIFIED | NOT_TESTED |
| 楽天カード | PENDING | UNVERIFIED | [公式案内あり](https://www.rakuten-card.co.jp/e-navi/p/rc/e-navi/statement/popup2.html) | 確定分が案内対象 | UNVERIFIED | UNVERIFIED | NOT_TESTED |
| PayPayカード | 対象外 | 対象契約はPC会員メニュー不可 | スマホ公式CSVの1形式で本人がプレビュー確認済み。全明細・公式合計・持続保存は確認待ち | 対象外 | 合計・日付を手入力。未確定全行は対象外 | UNVERIFIED | 限定検証（実CSVプレビュー） |

三井住友カード・楽天カードの認証後明細のパスやセレクタ、実CSVの列・文字コードは UNVERIFIED。PayPayは確認したカード請求CSVの12列とUTF-8のみ実ファイルのプレビューを確認した。詳細は [Phase 1.1の受け入れ手順](phase1.1-handoff.md) を参照。

## Phase 1B の本人確認用メモ

三井住友カードと楽天カードは通常のブラウザで本人が手動認証し、JSTの当月から翌々月と直近確定月を画面上で確認する。存在しない月は `not_available` と記す。所有するカードで切替の有無、請求単位、個別明細との対応を確認する。

共有用のメモには会社名、対象月の区分、認証方式の種類、項目のラベル、状態の表示、空表示とページ終端の条件、手動CSVの対象月・文字コード・列名だけを記録する。分割・リボ・手数料・返金については表示値が利用額か当月支払額かを記録する。画面例が必要な場合は架空値に置き換えた構造だけを共有する。実金額、実明細、画面画像、HTML、HAR、認証情報、識別子入りURLはメモから除く。
