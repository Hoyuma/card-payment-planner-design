# クレジットカード支払い予定管理基盤

「クレジットカード支払い予定管理基盤 — 開発設計書」v1.1を採用。Phase 1Aに、PayPayカードのスマホ確定CSV取り込みと支払い予定額の手入力を追加した。実CSVの1形式でプレビュー、端末保存、再起動後の再読込、重複拒否を本人が確認済み。確定月の全明細と公式請求額の照合、未確定額の手入力から同月の確定CSVへの切替も本人確認済み。同梱サンプルは架空データ。

開発を再開する場合は [現在の状況と次の作業](STATUS.md)、[ADR](docs/adr/README.md)、[文書更新ルール](AGENTS.md) を参照。

## Windows で再現

このディレクトリで PowerShell 7 を開く。Node.js 24 LTS と npm を使用する。初回の依存取得には npm レジストリへの接続が必要。ビルド済み CLI とテストはネットワーク接続を使用しない。

GitHub Actions の `Windows tests` はPRと `main` の更新時に、Windows・Node.js 24でロックファイルから `npm ci` を実行し、`npm test` でDPAPIを含む既存テストを実行する。テストデータは架空データを使う。

```powershell
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd run build
.\scripts\run.ps1 doctor
.\scripts\run.ps1 test-fixtures
.\scripts\run.ps1 summary
.\scripts\run.ps1 export-fixtures
.\scripts\run.ps1 report
.\scripts\run.ps1 import-ui
```

`summary` は同じ会社・請求単位・支払月の最新公式値を1回だけ集計する。例では 6,500 円の部分小計と PayPay の未取得が表示される。個別カードの金額には請求単位の対応確認が必要。

`export-fixtures` は Windows の一時ディレクトリに独立した架空データの出力先を作成して表示する。JSON 3件と、UTF-8 BOM付きの請求・明細・小計CSVを生成する。このコマンドの入力は同梱 fixture に固定している。

`collect` は三井住友カードと楽天カードで規約確認待ちのため終了コード3。PayPayカードはブラウザ対象外で終了コード8と取込画面の案内を返す。CLIの `summary` は架空データ用。実際の取り込みと現在額・履歴の確認には画面を使う。

手動で取得したCSVの行構造を確認するには `.\scripts\run.ps1 inspect-csv-structure 'C:\path\to\example.csv'` を使う。診断は端末内で実行し、セルの値やファイル名を出力せず、取込・保存も行わない。文字コードの指定方法や出力の見方は [会社別取得仕様](docs/provider-matrix.md#端末内での行構造の診断) を参照。

## PayPayカード取込画面

起動時に表示された `http://127.0.0.1:…/#…` を、同じPCのブラウザで開く。URLは起動ごとのローカルセッション用。終了は起動したPowerShellで Ctrl+C。

1. 引数なしの `import-ui` で、`fixtures/synthetic/phase1.1-paypay.csv` を選択またはドロップする。
2. 請求単位の匿名別名に `main` と入力し、対象を確認する。CSV内の支払月が自動判定される。プレビューで2027年1月、4件、9,500円、照合一致を確認して保存する。このモードはサーバー終了で履歴が消える。
3. 「支払い予定額を入力」で別の月とアプリでの確認日時、予定額、確定状態を入力。日付や金額が未表示なら空欄にできる。プレビュー後に保存し、明細未取得と表示されることを確認する。

実CSVの初回照合には `import-ui --memory` を使う。公式アプリと照合しながら明細の列を割り当てる。観測日時には原本の内容を確認した時点を入力すると、古いCSVの再取込で現在額が逆行するのを避けられる。更新の詳しい条件は開発設計を参照。ブラウザの日時入力にはPCのローカル時刻を使う。

プレビューに現在額への反映見込みと確認項目が表示される。確定CSVは保存前に公式アプリの請求額と確認日時を照合する。入力を直す場合は取り消して再プレビューする。保存後は、同じ請求単位・月の同一CSVを再取込して入力内容を訂正することはできない。

スマホのPayPayアプリでは「カード」→「請求明細」から確定した請求月を選び、「明細出力」→「CSVをダウンロードする」を選ぶ。アプリの「取引履歴」から出力したCSVは、この画面で案内を表示して取り込みを止める。[PayPayカード公式ヘルプ](https://www.paypay-card.co.jp/service/000247.html)

確認済みのカード請求CSVと列名・順序が一致する場合、「列名と件数を確認」で列の割り当てを提案し、「当月お支払日」から支払月を判定する。「当月支払金額」は各明細の金額。請求全体の金額は、アプリに表示された請求額を確認して入力する。

`import-ui --local` は `%LOCALAPPDATA%\CardPaymentPlanner-Phase1.1` にユーザー限定ACLで暗号化保存する。PowerShell 7が必要。ユーザー限定の保護を確認できない場合は起動を停止する。公式CSV原本は選択した場所に残る。

再起動後に履歴が空の場合は、`.\scripts\run.ps1 import-ui --local` を実行し、その起動で表示されたURLを開く。実CSVを保存するときは、画面上部に「Windowsユーザーで暗号化してローカルに保存します。」と表示されることを確認し、プレビューから保存して「端末に保存しました。」を確認する。`--memory` で取り込んだ記録はその起動中だけ参照できる。端末に保存する場合は、元のCSVを `--local` で取り込み直す。

[開発設計とデータモデル](docs/design-v1.1.md) · [PayPay取込の受け入れと引き継ぎ](docs/paypay-import-acceptance.md) · [カード明細取得の検証報告](docs/card-acquisition-verification.md) · [規約台帳](docs/provider-policy.md) · [会社別確認票](docs/provider-matrix.md)
