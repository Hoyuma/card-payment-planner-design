import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { parse } from 'csv-parse/sync';
import { providers, type Provider } from './policy.js';
import { reconcile, validateSnapshot, safeYen, type Snapshot, type StatementRow } from './snapshot.js';

const header = ['transaction_date', 'merchant', 'kind', 'original_amount_yen',
    'payment_amount_yen', 'amount_kind', 'installment_total', 'installment_current'];

function integer(value: string): number | null {
    if (value === '') return null;
    if (!/^-?(0|[1-9][0-9]*)$/.test(value)) throw new Error('INVALID_INTEGER');
    return safeYen(BigInt(value));
}

export function parseSyntheticCsv(bytes: Uint8Array): unknown[] {
    if (bytes.byteLength > 10_000_000) throw new Error('CSV_TOO_LARGE');
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const records = parse(content, { bom: true, max_record_size: 8192, to: 10002 }) as string[][];
    const fields = records.shift();
    if (!fields || fields.length !== header.length || header.some((name, index) => fields[index] !== name)
        || records.length > 10000) throw new Error('INVALID_FIXTURE_CSV');
    return records.map(([date, merchant, kind, original, payment, amountKind, total, current]) => ({
        row_id: randomUUID(), card_id: null, provider_row_id: null, source: 'manual',
        transaction_date: date || null, merchant: merchant || null, kind,
        original_amount_yen: integer(original!), payment_amount_yen: integer(payment!), amount_kind: amountKind,
        installment_total: integer(total!), installment_current: integer(current!),
    }));
}

export function loadFixture(provider: Provider, runId = randomUUID()): Snapshot {
    const folder = new URL('../fixtures/synthetic/', import.meta.url);
    const input = JSON.parse(readFileSync(new URL(provider + '.json', folder), 'utf8')) as Omit<Snapshot, 'reconciliation'>;
    const rows = parseSyntheticCsv(readFileSync(new URL(provider + '.csv', folder))) as StatementRow[];
    const draft = { ...input, run_id: runId, snapshot_id: randomUUID(), rows };
    return validateSnapshot({ ...draft, reconciliation: reconcile(draft) });
}

export function loadFixtures(): Snapshot[] {
    const runId = randomUUID();
    return providers.map(provider => loadFixture(provider, runId));
}

export function summarize(snapshots: readonly Snapshot[]) {
    const newest = new Map<string, Snapshot>();
    for (const snapshot of snapshots) {
        if (snapshot.official_total_yen === null || snapshot.coverage.scope !== 'billing_account') continue;
        const key = [snapshot.provider, snapshot.billing_account_id.toLowerCase(), snapshot.billing_month].join('/');
        const previous = newest.get(key);
        if (!previous || Date.parse(snapshot.captured_at) > Date.parse(previous.captured_at)) {
            newest.set(key, snapshot);
        } else if (Date.parse(snapshot.captured_at) === Date.parse(previous.captured_at)
            && snapshot.snapshot_id !== previous.snapshot_id) {
            throw new Error('AMBIGUOUS_CAPTURE_TIME');
        }
    }
    const accounts = [...newest.values()];
    return [...new Set(snapshots.map(snapshot => snapshot.billing_month))].sort().map(month => {
        const entries = accounts.filter(snapshot => snapshot.billing_month === month);
        return {
            month,
            subtotal_yen: entries.length === 0 ? null
                : safeYen(entries.reduce((sum, snapshot) => sum + BigInt(snapshot.official_total_yen!), 0n)),
            missing_providers: providers.filter(provider => !entries.some(snapshot => snapshot.provider === provider)),
            accounts: entries.map(snapshot => ({
                provider: snapshot.provider,
                billing_account_id: snapshot.billing_account_id,
                captured_at: snapshot.captured_at,
                payment_date: snapshot.payment_date,
                status: snapshot.billing_status,
                official_total_yen: snapshot.official_total_yen,
                coverage: snapshot.coverage.rows,
                reconciliation: snapshot.reconciliation.result,
            })),
        };
    });
}
