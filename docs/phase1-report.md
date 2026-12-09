# Phase 1 検証報告

最新結果は [STATUS.md](../STATUS.md) と [Phase 1.1 検証と引き継ぎ](phase1.1-handoff.md)。PayPayカードの実CSVではプレビューまで確認済み。Phase 1Aの履歴を以下に保持。

## 2026-12-10 JST — Phase 1A

- 初期仕様は「クレジットカード支払い予定管理基盤 — 開発設計書」v1.0（2026-12-09 JST）。ソースはこのチャットの作業領域に新規作成。Git の初期化・公開なし。
- 実行環境は Windows 11 Pro 64ビット、PowerShell 7.6.9、Node.js 24.21.0 LTS、npm 11.19.0、Git 2.56.0.windows.1。PowerShell 実行ポリシーは RemoteSigned のまま使用。Node 24 は [公式リリース表](https://nodejs.org/en/about/previous-releases) で LTS を確認。
- TypeScript strict、Ajv、ajv-formats、csv-parse、Node標準テストランナーを採用。依存の直接バージョンを固定し npm lockfile を作成。Phase 1A の CLI はブラウザが不要なため、Playwright と Chromium の導入は Phase 1C の判断まで延期。
- `npm.cmd ci --ignore-scripts --no-audit --no-fund`、`npm.cmd run build`、`npm.cmd test` を実機で実行。オフラインテスト13件全件合格。 `npm.cmd audit` は当日のデータベースで検出0件。
- `doctor`、`test-fixtures`、`summary`、`report` を PowerShell ランチャーで確認。テスト経由で3社の `collect` 拒否と架空データの出力を確認。JSON 3件とUTF-8 BOM付きCSVを一意の一時フォルダへ書き出し、スキーマと出力内容を照合。テストの出力先はテスト終了時に削除。
- 集計例は一括3,000円、分割の当月支払額4,000円、返金−500円で6,500円。利用金額のみの行は照合対象外。明示0円と未取得、既知小計と未取得会社を区別。実行時に不正日付・金額・照合結果を拒否。
- 実データ保存先の候補は `%LOCALAPPDATA%\CardPaymentPlanner`。未作成のため対象ACLは未確認。BitLocker の照会は権限不足で確認できなかった。実データの読み込みと保存は無効。架空データでキャンセル・障害時の復旧を含む全ケースまで検証した段階ではない。
- CSV試験範囲は合成形式のUTF-8、UTF-8 BOM、引用符とセル内改行、不正UTF-8・未知ヘッダ・過大入力の拒否。実CSVの文字コード、金額表記、ヘッダは手動調査後に決定する。

## 会社別評価と次の開始位置

[規約台帳](provider-policy.md) に自動操作の方式別状態を記録。3社とも PENDING。実画面・認証・実明細・会社別CSVとの突合結果はいずれも NOT_TESTED。DOMのラベル・パス・列定義は UNVERIFIED。

次は Phase 1B の本人による手動調査。[会社別取得仕様](provider-matrix.md) の確認票を使う。再開時は `.\scripts\run.ps1 doctor` で環境とゲート状態を確認する。Phase 2 の方式選定は Phase 1 全体の結果を受けて判断する。
