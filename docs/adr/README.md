# アーキテクチャ決定記録（ADR）

記録日 2026-12-10 JST。進捗と確認順は [STATUS.md](../../STATUS.md) を参照。

| ADR | 状態 | 決定・判断事項 |
| --- | --- | --- |
| [0001](0001-paypay-import.md) | 採用 | PayPayカードの取得経路、確認済みCSVの扱い、月額と保存方法 |
| [0002](0002-pending-validation.md) | 検討中 | 対応フォーマットの拡張、現在額の理由表示、保存後の訂正方式、自動取得と経路追加の条件 |
| [20261210-roadmap-naming](20261210-roadmap-naming.md) | 採用 | 内容に基づく命名とロードマップでのPhase管理 |
| [20261210-verified-manual-acquisition](20261210-verified-manual-acquisition.md) | 採用 | 検証済みのPayPay手動経路から再現性確認を開始 |
| [20261210-local-csv-structure](20261210-local-csv-structure.md) | 採用 | 明細の値を出力せずに端末内でCSVの構造を確認 |
| [20261210-provider-csv-row-roles](20261210-provider-csv-row-roles.md) | 採用 | 三井住友の弁済金・合計行と楽天の続き行・請求額欠損の扱い |

方針が変わる場合は経緯を残して状態を更新し、影響を受ける文書を同じ変更で更新する。

並行PRでの採番衝突を避けるため、新規ADRのファイル名は `YYYYMMDD-判断内容.md` とし、日付には JST の記録日を使う。一覧のADR欄にはファイル名と同じ識別子を記載する。既存ADRの番号とリンクは維持する。共通文書の更新範囲は [並行PRでの文書更新](../../AGENTS.md#並行prでの文書更新) を参照。
