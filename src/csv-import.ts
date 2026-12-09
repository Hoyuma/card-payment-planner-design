
import { createHash, randomUUID } from 'node:crypto';
import { parse } from 'csv-parse/sync';
import { reconcile, safeYen, validateSnapshot, type Snapshot, type StatementRow } from './snapshot.js';
import type { BrowserProvider } from './policy.js';

export const maxCsvBytes = 10_000_000;
export type Acquisition = 'browser' | 'automatic_csv' | 'manual_csv' | 'manual_amount' | 'prediction';
export type TotalOrigin = 'provider_display_direct' | 'provider_display_user_transcribed' | 'provider_csv';
export interface Entry {
    snapshot: Snapshot;
    acquisition: Acquisition;
    observed_at: string | null;
    total_origin: TotalOrigin | null;
    alias: string;
    note: string | null;
    fingerprint: string | null;
    payment_date_origin: 'provider_csv' | 'provider_display_user_transcribed' | null;
}

const fields = ['date', 'merchant', 'original', 'payment', 'kind', 'month', 'total', 'due'] as const;
type Field = typeof fields[number];
export interface Profile {
    headers: string[];
    columns: Partial<Record<Field, string>>;
    complete: boolean;
    canonicalKinds: boolean;
}
export const demoProfile: Profile = {
    headers: ['demo_month', 'demo_date', 'demo_merchant', 'demo_purchase_yen', 'demo_payment_yen',
        'demo_kind', 'demo_total_yen', 'demo_due'],
    columns: { month: 'demo_month', date: 'demo_date', merchant: 'demo_merchant', original: 'demo_purchase_yen',
        payment: 'demo_payment_yen', kind: 'demo_kind', total: 'demo_total_yen', due: 'demo_due' },
    complete: true,
    canonicalKinds: true,
};
const paypayCardHeaders = [
    '利用日/キャンセル日', '利用店名・商品名', '利用者', '決済方法', '支払区分', '利用金額',
    '手数料', '支払総額', '当月支払金額', '翌月以降繰越金額', '調整額', '当月お支払日',
];
const isPaypayCardHeader = (headers: string[]) => headers.length === paypayCardHeaders.length
    && paypayCardHeaders.every((label, index) => headers[index] === label);
const paypayCardColumns: Profile['columns'] = {
    date: '利用日/キャンセル日', merchant: '利用店名・商品名', original: '利用金額',
    payment: '当月支払金額', due: '当月お支払日',
};

export function readProfile(input: unknown): Profile {
    if (!input || typeof input !== 'object') throw new Error('INVALID_PROFILE');
    const { headers, columns, complete } = input as Profile;
    if (!Array.isArray(headers) || headers.length < 2 || headers.length > 100
        || headers.some(value => typeof value !== 'string' || !value.trim() || value.length > 200)
        || new Set(headers).size !== headers.length || !columns || typeof columns !== 'object'
        || Array.isArray(columns) || !Object.keys(columns).every(key => fields.includes(key as Field))
        || !Object.values(columns).every(label => headers.includes(label))
        || Object.values(columns).length !== new Set(Object.values(columns)).size
        || !columns.date || !columns.merchant || (!columns.original && !columns.payment)
        || typeof complete !== 'boolean' || headers.some(header => header.startsWith('demo_'))) {
        throw new Error('INVALID_PROFILE');
    }
    return { headers, columns, complete, canonicalKinds: false };
}

export function decodeCsv(bytes: Uint8Array, encoding: unknown = 'auto') {
    if (!bytes.length || bytes.length > maxCsvBytes) throw new Error('CSV_SIZE');
    if (encoding !== 'auto' && encoding !== 'utf-8' && encoding !== 'shift_jis') throw new Error('CSV_ENCODING');
    const bom = bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191;
    if (bom && encoding === 'shift_jis') throw new Error('CSV_ENCODING');
    const choices = encoding === 'auto' ? (bom ? ['utf-8'] : ['utf-8', 'shift_jis']) : [encoding];
    const decoded: { text: string; encoding: string }[] = [];
    for (const candidate of choices) {
        try {
            const text = new TextDecoder(candidate, { fatal: true }).decode(bytes);
            if (!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffd]/u.test(text)) {
                decoded.push({ text, encoding: candidate });
            }
        } catch {
            // An invalid byte sequence cannot match this encoding.
        }
    }
    if (!decoded.length) throw new Error('CSV_ENCODING');
    if (decoded.length === 2 && decoded[0]!.text !== decoded[1]!.text) throw new Error('CSV_ENCODING_AMBIGUOUS');
    return decoded[0]!;
}

function readCsvRecords(bytes: Uint8Array, encoding: unknown, allowMixedWidths = false) {
    const decoded = decodeCsv(bytes, encoding);
    if (/^\s*</u.test(decoded.text)) throw new Error('CSV_FORMAT');
    try {
        const records = parse(decoded.text, { max_record_size: 8192, to: 10002, relax_column_count: allowMixedWidths }) as string[][];
        return { records, encoding: decoded.encoding };
    } catch {
        throw new Error('CSV_FORMAT');
    }
}

export function inspectCsvStructure(bytes: Uint8Array, encoding: unknown) {
    const decoded = readCsvRecords(bytes, encoding, true);
    if (!decoded.records.length || decoded.records.length > 10001
        || decoded.records.some(row => row.length > 100)) throw new Error('CSV_FORMAT');
    return {
        encoding: decoded.encoding,
        records: decoded.records.map((row, index) => ({
            record: index + 1,
            columns: row.length,
            firstField: !row[0]?.trim() ? 'blank'
                : /^\d{4}(?:-\d{1,2}-|\/\d{1,2}\/)\d{1,2}$/u.test(row[0].trim()) ? 'date_like' : 'other',
            populatedColumns: row.flatMap((field, column) => field.trim() ? [column + 1] : []),
        })),
    };
}

function readCsv(bytes: Uint8Array, encoding: unknown) {
    const { records, encoding: used } = readCsvRecords(bytes, encoding);
    const headers = records.shift();
    if (!headers || headers.length < 2 || headers.length > 100 || headers.some(header => !header.trim())
        || new Set(headers).size !== headers.length || records.length > 10000) throw new Error('CSV_FORMAT');
    const labels = headers.map(header => header.normalize('NFKC').trim());
    if (['取引日', '出金金額(円)', '入金金額(円)', '取引内容', '取引先'].every(label => labels.includes(label))) {
        throw new Error('PAYPAY_TRANSACTION_HISTORY');
    }
    return { headers, records, encoding: used };
}

export function inspectCsv(bytes: Uint8Array, encoding: unknown) {
    const { headers, records, encoding: used } = readCsv(bytes, encoding);
    if (isRakutenHeader(headers)) throw new Error('CSV_PROVIDER_MISMATCH');
    return { headers, count: records.length, encoding: used,
        suggestedColumns: isPaypayCardHeader(headers) ? paypayCardColumns : null };
}

function string(value: unknown): string {
    if (typeof value !== 'string') throw new Error('INVALID_INPUT');
    return value.trim();
}
function date(value: string): string | null {
    if (!value) return null;
    const match = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})$/.exec(value);
    if (!match) throw new Error('INVALID_DATE');
    return match[1] + '-' + match[3]!.padStart(2, '0') + '-' + match[4]!.padStart(2, '0');
}
function month(value: string): string {
    const match = /^([1-9]\d{3})[-/](0?[1-9]|1[0-2])$/.exec(value);
    if (!match) throw new Error('INVALID_MONTH');
    return match[1] + '-' + match[2]!.padStart(2, '0');
}
function amount(value: string): number | null {
    if (!value) return null;
    const normalized = value.normalize('NFKC').replace(/^¥/, '');
    if (!/^-?(?:0|[1-9][0-9]*|[1-9][0-9]{0,2}(?:,[0-9]{3})+)$/.test(normalized)) throw new Error('INVALID_YEN');
    return safeYen(BigInt(normalized.replaceAll(',', '')));
}
function same<T>(values: T[]): T | null {
    if (new Set(values).size > 1) throw new Error('INCONSISTENT_CSV');
    return values[0] ?? null;
}

export interface Form {
    alias: string;
    month: string;
    due: string;
    total: string;
    observed: string;
    status: string;
    note: string;
    confirmMonth: boolean;
    confirmAccount: boolean;
}

function base(form: Form, accountId: string, acquisition: 'manual_csv' | 'manual_amount', provider: Snapshot['provider'] = 'paypay') {
    const alias = string(form.alias);
    if (!/^[A-Za-z][A-Za-z_-]{0,23}$/.test(alias) || form.confirmAccount !== true) throw new Error('ACCOUNT_CONFIRMATION');
    const observed = string(form.observed) || null;
    if (observed && (!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(observed)
        || !Number.isFinite(Date.parse(observed)) || Date.parse(observed) > Date.now() + 300_000)) {
        throw new Error('INVALID_OBSERVATION');
    }
    // Check that the time's local calendar component was not rolled into another date.
    if (observed) {
        const day = observed.slice(0, 10);
        const parsedDay = new Date(day + 'T00:00:00Z');
        if (!Number.isFinite(+parsedDay) || parsedDay.toISOString().slice(0, 10) !== day) throw new Error('INVALID_OBSERVATION');
    }
    const note = string(form.note) || null;
    if (note && (note.length > 200 || /(?:\d[ -]?){12,}|\p{Cc}/u.test(note))) throw new Error('INVALID_NOTE');
    const status = acquisition === 'manual_csv' ? 'confirmed' : form.status;
    if (status !== 'confirmed' && status !== 'unconfirmed' && status !== 'unknown') throw new Error('INVALID_STATUS');
    return {
        alias: alias.toLowerCase(), acquisition, observed_at: observed, note,
        snapshot: {
            schema_version: 1, snapshot_id: randomUUID(), run_id: randomUUID(), provider,
            billing_account_id: accountId, billing_status: status, currency: 'JPY',
            captured_at: new Date().toISOString(), adapter_version: '0.2.0',
        } satisfies Partial<Snapshot>,
    };
}

function finish(draft: Omit<Snapshot, 'warnings' | 'reconciliation'>) {
    const reconciliation = reconcile(draft as Omit<Snapshot, 'reconciliation'>);
    const warnings: Snapshot['warnings'] = [...reconciliation.reason_codes];
    if (draft.official_total_yen !== null && draft.official_total_yen < 0) warnings.push('NEGATIVE_TOTAL');
    return validateSnapshot({ ...draft, reconciliation, warnings });
}

export function prepareManual(form: Form, accountId: string): Entry {
    const entry = base(form, accountId, 'manual_amount');
    if (!entry.observed_at) throw new Error('OBSERVATION_REQUIRED');
    const total = amount(string(form.total));
    const due = date(string(form.due));
    return {
        ...entry, fingerprint: null, payment_date_origin: due ? 'provider_display_user_transcribed' : null,
        total_origin: total === null ? null : 'provider_display_user_transcribed',
        snapshot: finish({
            ...entry.snapshot, source: 'manual', total_source: total === null ? null : 'manual',
            payment_date: due, billing_month: month(string(form.month)), official_total_yen: total,
            rows: [], coverage: { rows: 'not_available', scope: 'billing_account', expected_rows: null,
                captured_rows: 0, pages_seen: 0, terminal_verified: false },
        }),
    };
}

function csvRow(transactionDate: string, merchant: string, original: number | null, payment: number | null,
    kind: StatementRow['kind'] = 'unknown'): StatementRow {
    if (/(?:\d[ -]?){12,}/u.test(merchant.normalize('NFKC'))) throw new Error('SENSITIVE_COLUMN');
    if (original === null && payment === null && !transactionDate && !merchant) throw new Error('EMPTY_DETAIL');
    return {
        row_id: randomUUID(), card_id: null, provider_row_id: null, source: 'official_csv',
        transaction_date: date(transactionDate), merchant: merchant || null, kind,
        original_amount_yen: original, payment_amount_yen: payment,
        amount_kind: payment !== null ? 'payment_due' : original !== null ? 'purchase_only' : 'unknown',
        installment_total: null, installment_current: null,
    };
}

function csvEntry(bytes: Uint8Array, entry: ReturnType<typeof base>, form: Form, rows: StatementRow[], complete: boolean,
    csvMonth: string | null, csvTotal: number | null, csvDue: string | null): Entry {
    const selected = string(form.month);
    if (!csvMonth && (form.confirmMonth !== true || !selected)) throw new Error('MONTH_CONFIRMATION');
    if (csvMonth && selected && csvMonth !== month(selected)) throw new Error('MONTH_MISMATCH');
    const inputTotal = amount(string(form.total));
    const inputDue = date(string(form.due));
    if ((csvTotal !== null && inputTotal !== null && csvTotal !== inputTotal)
        || (csvDue && inputDue && csvDue !== inputDue)) throw new Error('CSV_SUPPLEMENT_CONFLICT');
    const total = csvTotal ?? inputTotal;
    return {
        ...entry, fingerprint: createHash('sha256').update(bytes).digest('hex'),
        total_origin: csvTotal !== null ? 'provider_csv' : inputTotal !== null ? 'provider_display_user_transcribed' : null,
        payment_date_origin: csvDue ? 'provider_csv' : inputDue ? 'provider_display_user_transcribed' : null,
        snapshot: finish({
            ...entry.snapshot, billing_month: csvMonth ?? month(selected), payment_date: csvDue ?? inputDue,
            source: 'official_csv', total_source: csvTotal !== null ? 'official_csv' : inputTotal !== null ? 'manual' : null,
            official_total_yen: total, rows, coverage: {
                rows: complete ? 'complete' : 'partial', scope: 'billing_account', expected_rows: complete ? rows.length : null,
                captured_rows: rows.length, pages_seen: 1, terminal_verified: complete,
            },
        }),
    };
}

const smbcRevolvingLabel = /^\p{P}*リボ払いお支払い額\(弁済金\)\p{P}*$/u;
const rakutenRequiredHeaders = [
    [0, '利用日'], [1, '利用店名・商品名'], [2, '利用者'], [3, '支払方法'], [4, '利用金額'],
    [5, '手数料/利息'], [6, '支払総額'], [7, '支払月'], [9, '当月請求額'],
] as const;
const isRakutenHeader = (header: string[]) => header.length === 12
    && rakutenRequiredHeaders.every(([index, label]) => header[index]?.trim().normalize('NFKC') === label);

function readProviderCsv(bytes: Uint8Array, encoding: unknown, provider: BrowserProvider) {
    const { records, encoding: used } = readCsvRecords(bytes, encoding, provider === 'smbc');
    const header = records.shift();
    const width = provider === 'smbc' ? 7 : 12;
    if (!header || records.length < 1 || records.length > 10000 || records.some(record => record.length !== width)) {
        throw new Error('CSV_PROVIDER_FORMAT');
    }
    const rows = records.map(record => record.map(cell => cell.trim()));

    if (provider === 'smbc') {
        const footer = rows.pop()!;
        if (header.length !== 3 || header.some(cell => !cell.trim())
            || rows.length === 0 || footer.some((cell, index) => index === 5 ? !cell : !!cell)) {
            throw new Error('CSV_PROVIDER_FORMAT');
        }
        let hasDetail = false;
        const details: StatementRow[] = [];
        for (const row of rows) {
            if (row[0]) {
                if (!row[1] || !row[5]) throw new Error('CSV_PROVIDER_FORMAT');
                hasDetail = true;
                // Column 6 is the verified payment amount. The roles of columns 3–5 are not needed.
                details.push(csvRow(row[0], row[1], null, amount(row[5]!)));
            } else if (smbcRevolvingLabel.test(row[1]!.normalize('NFKC').replace(/\s+/gu, ''))) {
                if (!row[5] || row.slice(2, 5).some(Boolean)) throw new Error('CSV_PROVIDER_FORMAT');
                details.push(csvRow('', 'リボ払いお支払い額（弁済金）', null, amount(row[5]), 'revolving'));
            } else if (row.some((cell, index) => index !== 1 && !!cell)) {
                throw new Error('CSV_PROVIDER_FORMAT');
            }
        }
        if (!hasDetail) throw new Error('CSV_PROVIDER_FORMAT');
        return { rows: details, total: amount(footer[5]!), encoding: used };
    }

    if (!isRakutenHeader(header)) {
        throw new Error('CSV_PROVIDER_FORMAT');
    }
    const details: StatementRow[] = [];
    let parent: StatementRow | undefined;
    for (const row of rows) {
        if (row[0] && row[1]) {
            const original = /^[-ー―−－]+$/u.test(row[4]!) ? null : amount(row[4]!);
            parent = csvRow(row[0], row[1], original, amount(row[9]!),
                row[3] === 'リボ払い' ? 'revolving' : 'unknown');
            details.push(parent);
        } else if (parent && row[1] && row.every((cell, index) => index === 1 || !cell)) {
            const merchant = parent.merchant + ' ' + row[1];
            if (/(?:\d[ -]?){12,}/u.test(merchant.normalize('NFKC'))) throw new Error('SENSITIVE_COLUMN');
            parent.merchant = merchant;
            parent = undefined;
        } else {
            throw new Error('CSV_PROVIDER_FORMAT');
        }
    }
    return { rows: details, total: null, encoding: used };
}

export function inspectProviderCsv(bytes: Uint8Array, encoding: unknown, provider: BrowserProvider) {
    const data = readProviderCsv(bytes, encoding, provider);
    return { count: data.rows.length, encoding: data.encoding };
}

export function prepareProviderCsv(bytes: Uint8Array, encoding: unknown, provider: BrowserProvider, form: Form,
    accountId: string, complete: boolean) {
    const data = readProviderCsv(bytes, encoding, provider);
    const entry = csvEntry(bytes, base(form, accountId, 'manual_csv', provider), form, data.rows,
        complete, null, data.total, null);
    return { entry, encoding: data.encoding };
}

export function prepareCsv(bytes: Uint8Array, encoding: unknown, profile: Profile, form: Form, accountId: string) {
    const data = readCsv(bytes, encoding);
    if (isRakutenHeader(data.headers)) throw new Error('CSV_PROVIDER_MISMATCH');
    if (data.headers.length !== profile.headers.length
        || profile.headers.some((label, index) => label !== data.headers[index])) throw new Error('CSV_HEADERS_UNVERIFIED');
    const entry = base(form, accountId, 'manual_csv');
    const mappings = new Map(Object.entries(profile.columns).map(([name, label]) => [name, data.headers.indexOf(label)]));
    const pick = (record: string[], field: Field) => record[mappings.get(field) ?? -1]?.trim() ?? '';
    const csvDue = same(data.records.map(row => pick(row, 'due')).filter(Boolean).map(date));
    const cardFormat = isPaypayCardHeader(data.headers) && profile.columns.due === paypayCardColumns.due;
    const csvMonth = same(data.records.map(row => pick(row, 'month')).filter(Boolean).map(month))
        ?? (cardFormat && csvDue ? csvDue.slice(0, 7) : null);
    const csvTotal = same(data.records.map(row => pick(row, 'total')).filter(Boolean).map(amount));
    const rows = data.records.map(record => csvRow(pick(record, 'date'), pick(record, 'merchant'),
        amount(pick(record, 'original')), amount(pick(record, 'payment')),
        profile.canonicalKinds ? (pick(record, 'kind') || 'unknown') as StatementRow['kind'] : 'unknown'));
    const result = csvEntry(bytes, entry, form, rows, profile.complete && rows.length > 0, csvMonth, csvTotal, csvDue);
    return { entry: result, encoding: data.encoding, headers: data.headers };
}
