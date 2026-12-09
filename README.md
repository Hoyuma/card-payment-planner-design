# クレジットカード支払い予定管理基盤

添付の「クレジットカード支払い予定管理基盤 — 開発設計書」v1.0（2026-12-09 JST）を初期仕様とする。現在は Phase 1A のオフライン実装。サンプルの金額、日付、列名はすべて架空。

## Windows で再現

このディレクトリで PowerShell 7 を開く。Node.js 24 LTS と npm を使用する。初回の依存取得には npm レジストリへの接続が必要。ビルド済み CLI とテストはネットワーク接続を使用しない。

```powershell
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd run build
.\scripts\run.ps1 doctor
.\scripts\run.ps1 test-fixtures
.\scripts\run.ps1 summary
.\scripts\run.ps1 export-fixtures
.\scripts\run.ps1 report
```

`summary` は同じ会社・請求単位・支払月の最新公式値を1回だけ集計する。例では 6,500 円の部分小計と PayPay の未取得が表示される。個別カードの金額には請求単位の対応確認が必要。

`export-fixtures` は Windows の一時ディレクトリに独立した架空データの出力先を作成して表示する。JSON 3件と、UTF-8 BOM付きの請求・明細・小計CSVを生成する。このコマンドの入力は同梱 fixture に固定している。

`collect --provider smbc --account main` は終了コード 3 で停止する。楽天カードとPayPayカードも同じ。実データ取込の `import` と `import-manual` は終了コード 8。 `summary` の実データ用月指定は後続の Phase 1 で扱う。

[Phase 1 検証報告](docs/phase1-report.md) · [規約台帳](docs/provider-policy.md) · [会社別マトリクスと手動調査票](docs/provider-matrix.md)
