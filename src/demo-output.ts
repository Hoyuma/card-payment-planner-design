import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFixtures, summarize } from './fixtures.js';

function csvField(value: string | number | null): string {
    if (value === null) return '';
    if (typeof value === 'number') return String(value);
    const safe = /^[\s\uFEFF]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
}

// Only bundled fixtures may reach the writer. Publish the complete directory together.
export function writeDemo(): string {
    const snapshots = loadFixtures();
    const summary = summarize(snapshots);
    const root = mkdtempSync(join(tmpdir(), 'card-payment-planner-demo-'));
    const staging = join(root, 'staging');
    const destination = join(root, 'synthetic');
    try {
        mkdirSync(staging);
        for (const snapshot of snapshots) {
            writeFileSync(join(staging, snapshot.provider + '.json'), JSON.stringify(snapshot, null, 2) + '\n', { flag: 'wx' });
        }
        const lines = ['billing_month,provider,demo_account,captured_at,payment_date,status,official_total_yen,coverage,reconciliation'];
        for (const month of summary) {
            for (const account of month.accounts) {
                lines.push([month.month, account.provider, account.billing_account_id, account.captured_at,
                    account.payment_date, account.status, account.official_total_yen, account.coverage,
                    account.reconciliation].map(csvField).join(','));
            }
        }
        writeFileSync(join(staging, 'summary.csv'), '\uFEFF' + lines.join('\r\n') + '\r\n', { flag: 'wx' });
        const statements = ['provider,billing_account_id,billing_month,payment_date,billing_status,official_total_yen,rows_coverage,source,captured_at,reconciliation_result'];
        const transactions = ['provider,billing_account_id,billing_month,snapshot_id,row_id,card_id,transaction_date,merchant,kind,original_amount_yen,payment_amount_yen,amount_kind,installment_total,installment_current,source'];
        for (const snapshot of snapshots) {
            const identity = [snapshot.provider, snapshot.billing_account_id, snapshot.billing_month];
            statements.push([...identity, snapshot.payment_date, snapshot.billing_status, snapshot.official_total_yen,
                snapshot.coverage.rows, snapshot.source, snapshot.captured_at, snapshot.reconciliation.result].map(csvField).join(','));
            for (const row of snapshot.rows) {
                transactions.push([...identity, snapshot.snapshot_id, row.row_id, row.card_id, row.transaction_date,
                    row.merchant, row.kind, row.original_amount_yen, row.payment_amount_yen, row.amount_kind,
                    row.installment_total, row.installment_current, row.source].map(csvField).join(','));
            }
        }
        writeFileSync(join(staging, 'statements.csv'), '\uFEFF' + statements.join('\r\n') + '\r\n', { flag: 'wx' });
        writeFileSync(join(staging, 'transactions.csv'), '\uFEFF' + transactions.join('\r\n') + '\r\n', { flag: 'wx' });
        renameSync(staging, destination);
        return destination;
    } catch (error) {
        rmSync(root, { recursive: true, force: true });
        throw error;
    }
}
