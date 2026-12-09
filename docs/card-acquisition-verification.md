# カード明細取得の検証報告

最新結果は [STATUS.md](../STATUS.md) と [PayPay取込の受け入れと引き継ぎ](paypay-import-acceptance.md)。PayPayカードの実CSVでは再起動後の再読込と重複拒否まで本人が確認済み。Phase 1Aの履歴を以下に保持。

## 2026-12-10 JST — オフライン基盤

- 初期仕様は「クレジットカード支払い予定管理基盤 — 開発設計書」v1.0（2026-12-09 JST）。ソースはこのチャットの作業領域に新規作成。Git の初期化・公開なし。
- 実行環境は Windows 11 Pro 64ビット、PowerShell 7.6.9、Node.js 24.21.0 LTS、npm 11.19.0、Git 2.56.0.windows.1。PowerShell 実行ポリシーは RemoteSigned のまま使用。Node 24 は [公式リリース表](https://nodejs.org/en/about/previous-releases) で LTS を確認。
- TypeScript strict、Ajv、ajv-formats、csv-parse、Node標準テストランナーを採用。依存の直接バージョンを固定し npm lockfile を作成。Phase 1A の CLI はブラウザが不要なため、Playwright と Chromium の導入は Phase 1C の判断まで延期。
- `npm.cmd ci --ignore-scripts --no-audit --no-fund`、`npm.cmd run build`、`npm.cmd test` を実機で実行。オフラインテスト13件全件合格。 `npm.cmd audit` は当日のデータベースで検出0件。
- `doctor`、`test-fixtures`、`summary`、`report` を PowerShell ランチャーで確認。テスト経由で3社の `collect` 拒否と架空データの出力を確認。JSON 3件とUTF-8 BOM付きCSVを一意の一時フォルダへ書き出し、スキーマと出力内容を照合。テストの出力先はテスト終了時に削除。
- 集計例は一括3,000円、分割の当月支払額4,000円、返金−500円で6,500円。利用金額のみの行は照合対象外。明示0円と未取得、既知小計と未取得会社を区別。実行時に不正日付・金額・照合結果を拒否。
- 実データ保存先の候補は `%LOCALAPPDATA%\CardPaymentPlanner`。未作成のため対象ACLは未確認。BitLocker の照会は権限不足で確認できなかった。実データの読み込みと保存は無効。架空データでキャンセル・障害時の復旧を含む全ケースまで検証した段階ではない。
- CSV試験範囲は合成形式のUTF-8、UTF-8 BOM、引用符とセル内改行、不正UTF-8・未知ヘッダ・過大入力の拒否。実CSVの文字コード、金額表記、ヘッダは手動調査後に決定する。

## 基礎実装時点の会社別評価

[規約台帳](provider-policy.md) に自動操作の方式別状態を記録。3社とも PENDING。実画面・認証・実明細・会社別CSVとの突合結果はいずれも NOT_TESTED。DOMのラベル・パス・列定義は UNVERIFIED。

基礎実装時点では、次の作業として本人による手動調査を予定していた。現在の対象経路は [手動経路の決定](adr/20261210-verified-manual-acquisition.md) を参照。

## 2026-12-10 JST — 手動CSV取得とPayPay取込の検証

三井住友カードと楽天カードの明細CSVを本人が手動取得できた。ローカルで各1ファイルの文字コードと行構成を確認し、現行のCSV形式検査の結果を記録した。対象の確定月は両社とも画面の請求額と一致したと本人が確認した。補助行の意味と両社の取込保存は確認待ち。[会社別取得仕様](provider-matrix.md)

オフラインテスト26件を再実行し、全件合格。Windowsの `import-ui --local` を一時保存先で起動し、架空データで手入力の再読込、同月の確定CSVへの切替、再起動後の保存内容、重複拒否を確認した。PayPayの実CSVでも、端末保存、再起動後の再読込、同一CSVの重複保存拒否を本人が確認した。確定月の全明細と公式請求額の照合、未確定額の手入力から同月の確定CSVへの切替も本人が確認した。[検証と引き継ぎ](paypay-import-acceptance.md)

三井住友・楽天の取込設計に向けて、補助行と欠損について [本人確認と架空CSVの条件](provider-matrix.md#取込設計用の確認条件) を整理した。

構造を模した架空CSVを作成し、三井住友の列数混在の拒否、楽天の続き行・欠損・明示0円に対する現行処理を回帰テストで確認した。ローカルWindowsで30件成功、失敗0件、スキップ0件。[架空CSVで確認した現行の挙動](provider-matrix.md#架空csvで確認した現行の挙動)

端末内のCSV構造診断を追加し、架空CSVで列数の混在・空欄・引用符内改行を確認した。正常出力と形式エラーにファイル名・列名・セル値が出ないことを検証した。ローカルWindowsで31件成功、失敗0件、スキップ0件。[端末内での行構造の診断](provider-matrix.md#端末内での行構造の診断)

確定月の追加照合では、三井住友の途中行と画面の弁済金の一致、楽天の続き行と直前の明細の対応、楽天のCSV空欄に対応する画面の当月支払額の表示を本人が確認した。[取込時の扱い](adr/20261210-provider-csv-row-roles.md)
