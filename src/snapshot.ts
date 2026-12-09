import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import type { Provider } from './policy.js';

type Source = 'official_csv' | 'web_dom' | 'manual';
type Reason = 'ROWS_UNVERIFIED' | 'UNKNOWN_PAYMENT' | 'TOTAL_MISSING' |
    'NEGATIVE_TOTAL' | 'TOTAL_MISMATCH' | 'EMPTY_ROWS_UNVERIFIED';

export interface StatementRow {
    row_id: string;
    card_id: string | null;
    provider_row_id: string | null;
    source: Source;
    transaction_date: string | null;
    merchant: string | null;
    kind: 'purchase' | 'installment' | 'revolving' | 'fee' | 'refund' | 'adjustment' | 'other' | 'unknown';
    original_amount_yen: number | null;
    payment_amount_yen: number | null;
    amount_kind: 'payment_due' | 'purchase_only' | 'unknown';
    installment_total: number | null;
    installment_current: number | null;
}

interface Reconciliation {
    comparable: boolean;
    row_payment_sum_yen: number | null;
    difference_yen: number | null;
    result: 'matched' | 'mismatch' | 'not_comparable';
    reason_codes: Reason[];
}

export interface Snapshot {
    schema_version: 1;
    snapshot_id: string;
    run_id: string;
    provider: Provider;
    billing_account_id: string;
    billing_month: string;
    payment_date: string | null;
    billing_status: 'confirmed' | 'unconfirmed' | 'unknown';
    currency: 'JPY';
    captured_at: string;
    source: Source;
    total_source: Source | null;
    official_total_yen: number | null;
    coverage: {
        rows: 'complete' | 'partial' | 'not_available';
        scope: 'billing_account' | 'card_subset' | 'unknown';
        expected_rows: number | null;
        captured_rows: number;
        pages_seen: number;
        terminal_verified: boolean;
    };
    rows: StatementRow[];
    reconciliation: Reconciliation;
    warnings: Reason[];
    adapter_version: string;
}

const ajv = new Ajv.default();
addFormats.default(ajv);
const conforms = ajv.compile<Snapshot>(
    JSON.parse(readFileSync(new URL('../schemas/snapshot-v1.schema.json', import.meta.url), 'utf8')),
);

export function safeYen(value: bigint): number {
    const result = Number(value);
    if (!Number.isSafeInteger(result)) throw new Error('YEN_OVERFLOW');
    return result;
}

export function reconcile(snapshot: Omit<Snapshot, 'reconciliation'>): Reconciliation {
    const { coverage, rows, official_total_yen: official } = snapshot;
    const reasons: Reason[] = [];
    if (coverage.rows !== 'complete' || coverage.scope !== 'billing_account') reasons.push('ROWS_UNVERIFIED');
    if (rows.some(row => row.amount_kind !== 'payment_due' || row.payment_amount_yen === null)) {
        reasons.push('UNKNOWN_PAYMENT');
    }
    const sum = reasons.length === 0
        ? safeYen(rows.reduce((total, row) => total + BigInt(row.payment_amount_yen!), 0n))
        : null;
    if (official === null) reasons.push('TOTAL_MISSING');
    if (official === null || sum === null) {
        return { comparable: false, row_payment_sum_yen: sum, difference_yen: null,
            result: 'not_comparable', reason_codes: reasons };
    }
    const difference = safeYen(BigInt(official) - BigInt(sum));
    return { comparable: true, row_payment_sum_yen: sum, difference_yen: difference,
        result: difference === 0 ? 'matched' : 'mismatch',
        reason_codes: difference === 0 ? [] : ['TOTAL_MISMATCH'] };
}

export function validateSnapshot(input: unknown): Snapshot {
    if (!conforms(input)) throw new Error('INVALID_SCHEMA');
    const { rows, coverage, reconciliation } = input;
    if ((input.payment_date !== null && input.payment_date.slice(0, 7) !== input.billing_month)
        || (input.official_total_yen === null) !== (input.total_source === null)
        || rows.length !== coverage.captured_rows
        || (coverage.expected_rows !== null && coverage.expected_rows < rows.length)
        || (coverage.rows === 'not_available' && rows.length !== 0)
        || (coverage.rows === 'complete' && (!coverage.terminal_verified || coverage.pages_seen < 1
            || (coverage.expected_rows !== null && coverage.expected_rows !== rows.length)
            || (rows.length === 0 && coverage.expected_rows !== 0)))
        || new Set(rows.map(row => row.row_id.toLowerCase())).size !== rows.length
        || rows.some(row => (row.amount_kind === 'payment_due') !== (row.payment_amount_yen !== null)
            || (row.installment_current !== null && row.installment_total !== null
                && row.installment_current > row.installment_total))) {
        throw new Error('INVALID_STATEMENT');
    }
    const expected = reconcile(input);
    if (reconciliation.comparable !== expected.comparable
        || reconciliation.row_payment_sum_yen !== expected.row_payment_sum_yen
        || reconciliation.difference_yen !== expected.difference_yen
        || reconciliation.result !== expected.result
        || reconciliation.reason_codes.join(',') !== expected.reason_codes.join(',')
        || (input.official_total_yen !== null && input.official_total_yen < 0
            && !input.warnings.includes('NEGATIVE_TOTAL'))) {
        throw new Error('INVALID_RECONCILIATION');
    }
    return input;
}
