
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { request } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { decodeCsv, demoProfile, inspectCsv, inspectCsvStructure, prepareCsv, prepareManual, prepareProviderCsv, readProfile } from '../dist/csv-import.js';
import { accountId, diskStore, hasDuplicate, memoryStore, selection } from '../dist/import-store.js';
import { windowsStore } from '../dist/windows-store.js';
import { startImportUi } from '../dist/import-ui.js';
import { policy } from '../dist/policy.js';

const csv = readFileSync(new URL('../fixtures/synthetic/phase1.1-paypay.csv', import.meta.url));
const paypayBill = Buffer.from(
    '利用日/キャンセル日,利用店名・商品名,利用者,決済方法,支払区分,利用金額,手数料,支払総額,当月支払金額,翌月以降繰越金額,調整額,当月お支払日\n'
    + '2026/12/04,架空店舗,架空利用者,カード,分割,9000,300,9300,3100,6200,0,2027/1/27\n',
);
const form = { alias: 'main', month: '2027-01', due: '', total: '', observed: '2025-12-10T11:00:00+09:00',
    status: 'unconfirmed', note: '', confirmMonth: true, confirmAccount: true };
const id = accountId('main');
const load = (body = csv, values = {}, profile = demoProfile, encoding = 'utf-8') =>
    prepareCsv(body, encoding, profile, { ...form, ...values }, id).entry;
const manual = (values = {}) => prepareManual({ ...form, total: '10000', ...values }, id);
function stamp(entry, timestamp) {
    entry.snapshot.captured_at = timestamp;
    return entry;
}

test('browser provider list excludes PayPay and collect points to the import UI', () => {
    assert.deepEqual(Object.keys(policy), ['smbc', 'rakuten']);
    const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
    const result = spawnSync(process.execPath, [cli, 'collect', '--provider', 'paypay', '--account', 'main'], { encoding: 'utf8' });
    assert.equal(result.status, 8);
    assert.match(result.stderr, /PAYPAY_MANUAL_ONLY.*import-ui/);
});

test('valid CSV retains repeated purchases, monthly installment and signed refund', () => {
    const entry = load();
    assert.equal(entry.acquisition, 'manual_csv');
    assert.equal(entry.total_origin, 'provider_csv');
    assert.equal(entry.snapshot.rows.length, 4);
    assert.equal(entry.snapshot.rows[0].merchant, entry.snapshot.rows[1].merchant);
    assert.notEqual(entry.snapshot.rows[0].row_id, entry.snapshot.rows[1].row_id);
    assert.equal(entry.snapshot.rows[2].original_amount_yen, 12000);
    assert.equal(entry.snapshot.rows[2].payment_amount_yen, 4000);
    assert.equal(entry.snapshot.rows[3].payment_amount_yen, -500);
    assert.equal(entry.snapshot.reconciliation.row_payment_sum_yen, 9500);
    assert.equal(entry.snapshot.reconciliation.result, 'matched');
});

test('UTF-8 BOM, CP932 and ambiguous non-BOM input are handled', () => {
    assert.equal(decodeCsv(Buffer.concat([Buffer.from('efbbbf', 'hex'), csv])).encoding, 'utf-8');
    const cp932 = Buffer.concat([Buffer.from('date,shop,yen\n2026-12-04,'), Buffer.from('93fa967b', 'hex'), Buffer.from(',500\n')]);
    assert.equal(inspectCsv(cp932, 'auto').encoding, 'shift_jis');
    const profile = readProfile({ headers: ['date', 'shop', 'yen'], columns: { date: 'date', merchant: 'shop', original: 'yen' }, complete: false });
    const entry = load(cp932, {}, profile, 'auto');
    assert.equal(entry.snapshot.rows[0].merchant, '日本');
    assert.equal(entry.snapshot.rows[0].payment_amount_yen, null);
    assert.equal(entry.snapshot.official_total_yen, null);
    assert.throws(() => decodeCsv(Buffer.from('c2a5', 'hex')), /CSV_ENCODING_AMBIGUOUS/);
});

test('format changes, mandatory fields, oversized files and HTML are rejected', () => {
    assert.throws(() => readProfile({ headers: ['date', 'shop'], columns: { date: 'date', merchant: 'shop' }, complete: false }), /INVALID_PROFILE/);
    assert.throws(() => load(Buffer.from(csv.toString().replace('demo_merchant', 'different'))), /CSV_HEADERS_UNVERIFIED/);
    assert.throws(() => load(Buffer.from('<html>\nunsafe,body')), /CSV_FORMAT/);
    assert.throws(() => load(Buffer.from('unknown,invalid\nbad"quoted,field\n')), /CSV_FORMAT/);
    assert.throws(() => load(Buffer.alloc(10000001)), /CSV_SIZE/);
    assert.throws(() => load(Buffer.from(csv.toString().replace(/2026-12-04/g, '2026-02-30'))), /INVALID_SCHEMA/);
});

test('PayPay transaction history is rejected during inspection and import', () => {
    const history = Buffer.from('取引日,出金金額（円）,入金金額（円）,取引内容,取引先\n');
    assert.throws(() => inspectCsv(history, 'utf-8'), /PAYPAY_TRANSACTION_HISTORY/);
    assert.throws(() => load(history), /PAYPAY_TRANSACTION_HISTORY/);
});

function smbcBill() {
    // 93fa967b encodes 日本 in Windows-31J.
    return Buffer.concat([
        Buffer.from('example-addressee,example-account,example-card\r\n2026/11/01,'),
        Buffer.from('93fa967b', 'hex'),
        Buffer.from(',1200,0,0,1200,\r\n,'),
        Buffer.from('81a6838a837b95a582a282a88e7895a582a28a7a816995d98dcf8be0816a8142', 'hex'), // ※リボ払いお支払い額（弁済金）。
        Buffer.from(',,,,300,balance-note\r\n,example-note,,,,,\r\n2026/11/02,example-shop,800,0,0,800,\r\n,,,,,2300,\r\n'),
    ]);
}

test('synthetic SMBC CSV uses the dated payments and the labelled revolving amount to reconcile the footer', () => {
    const mixed = smbcBill();
    assert.equal(decodeCsv(mixed, 'auto').encoding, 'shift_jis');
    assert.throws(() => inspectCsv(mixed, 'auto'), /CSV_FORMAT/);
    const structure = inspectCsvStructure(mixed, 'auto');
    assert.equal(structure.encoding, 'shift_jis');
    assert.deepEqual(structure.records.map(row => [row.columns, row.firstField]), [
        [3, 'other'], [7, 'date_like'], [7, 'blank'], [7, 'blank'], [7, 'date_like'], [7, 'blank'],
    ]);
    assert.deepEqual(structure.records[2].populatedColumns, [2, 6, 7]);
    assert.deepEqual(structure.records.at(-1).populatedColumns, [6]);
    const snapshot = prepareProviderCsv(mixed, 'auto', 'smbc', form, accountId(form.alias, 'smbc'), true).entry.snapshot;
    assert.equal(snapshot.provider, 'smbc');
    assert.equal(snapshot.official_total_yen, 2300);
    assert.deepEqual(snapshot.rows.map(row => row.payment_amount_yen), [1200, 300, 800]);
    assert.equal(snapshot.rows[1].kind, 'revolving');
    assert.equal(snapshot.reconciliation.result, 'matched');
    assert.throws(() => prepareProviderCsv(mixed, 'auto', 'smbc', { ...form, total: '2000' }, id, true), /CSV_SUPPLEMENT_CONFLICT/);
    const tooWide = Buffer.concat([mixed.subarray(0, -2), Buffer.from(',extra\r\n')]);
    assert.throws(() => prepareProviderCsv(tooWide, 'auto', 'smbc', form, id, true), /CSV_PROVIDER_FORMAT/);
});

function rakutenBill(orphan = false) {
    const headers = ['利用日', '利用店名・商品名', '利用者', '支払方法', '利用金額', '手数料/利息',
        '支払総額', '支払月', '支払金額欄', '当月請求額', '繰越残高欄', '請求欄'];
    const body = [
        headers,
        ['2026/11/01', '架空店舗', '架空利用者', '一括', '1000', '0', '1000', '12月', '1000', '1000', '0', ''],
        ['', '架空店舗の続き', '', '', '', '', '', '', '', '', '', ''],
        ['2026/11/02', '架空リボ利用', '架空利用者', 'リボ払い', '5000', '', '', '2026/12', '', '', '', ''],
        ['2026/11/03', '架空の0円請求', '架空利用者', '一括', '100', '0', '100', '2026/12', '100', '0', '0', ''],
    ];
    if (orphan) body.splice(1, 1);
    return Buffer.from('\uFEFF' + body.map(row => row.join(',')).join('\r\n') + '\r\n');
}

test('synthetic Rakuten CSV joins continuation rows while preserving missing payments and zero', () => {
    const bytes = rakutenBill();
    assert.throws(() => inspectCsv(bytes, 'auto'), /CSV_PROVIDER_MISMATCH/);
    assert.deepEqual(inspectCsvStructure(bytes, 'auto').records.slice(2).map(row => row.populatedColumns),
        [[2], [1, 2, 3, 4, 5, 8], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]]);

    const rakutenId = accountId(form.alias, 'rakuten');
    const entry = prepareProviderCsv(bytes, 'auto', 'rakuten', { ...form, total: '1000' }, rakutenId, true).entry;
    const { snapshot } = entry;
    assert.equal(snapshot.provider, 'rakuten');
    assert.equal(snapshot.rows[0].merchant, '架空店舗 架空店舗の続き');
    assert.equal(entry.total_origin, 'provider_display_user_transcribed');
    assert.deepEqual(snapshot.rows.map(row => row.payment_amount_yen), [1000, null, 0]);
    assert.equal(snapshot.rows[1].amount_kind, 'purchase_only');
    assert.equal(snapshot.reconciliation.result, 'not_comparable');
    assert.throws(() => prepareProviderCsv(rakutenBill(true), 'auto', 'rakuten', form, rakutenId, true), /CSV_PROVIDER_FORMAT/);
    assert.throws(() => prepareProviderCsv(bytes, 'auto', 'rakuten', { ...form, confirmMonth: false }, rakutenId, true), /MONTH_CONFIRMATION/);
});

test('CSV structure CLI reports only shape and suppresses cell values and paths on errors', () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'cpp-csv-structure-'));
    const path = join(sandbox, 'private-example.csv');
    const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
    const run = () => spawnSync(process.execPath, [cli, 'inspect-csv-structure', path, 'utf-8'], { encoding: 'utf8' });
    try {
        writeFileSync(path, 'synthetic-date,synthetic-shop,synthetic-total\r\n2026/11/02,"架空,店舗\n続き",987654\r\n');
        const result = run();
        assert.equal(result.status, 0);
        assert.equal(result.stderr, '');
        assert.deepEqual(JSON.parse(result.stdout), { encoding: 'utf-8', records: [
            { record: 1, columns: 3, firstField: 'other', populatedColumns: [1, 2, 3] },
            { record: 2, columns: 3, firstField: 'date_like', populatedColumns: [1, 2, 3] },
        ] });

        writeFileSync(path, 'date,shop\n2026/11/02,"synthetic-unclosed-cell\n');
        const malformed = run();
        assert.equal(malformed.status, 2);
        assert.equal(malformed.stdout, '');
        assert.equal(malformed.stderr.trim(), 'CSV_FORMAT');
    } finally {
        rmSync(sandbox, { recursive: true, force: true });
    }
});

test('observed PayPay card header suggests columns and uses the payment date for the month', () => {
    const inspection = inspectCsv(paypayBill, 'utf-8');
    const profile = readProfile({ headers: inspection.headers, columns: inspection.suggestedColumns, complete: false });
    const entry = load(paypayBill, { month: '', confirmMonth: false }, profile);
    assert.equal(entry.snapshot.billing_month, '2027-01');
    assert.equal(entry.snapshot.rows[0].payment_amount_yen, 3100);
    assert.equal(entry.snapshot.rows[0].original_amount_yen, 9000);
    assert.equal(entry.snapshot.official_total_yen, null);
    assert.throws(() => load(paypayBill, { month: '2027-02' }, profile), /MONTH_MISMATCH/);
});

test('file month must agree with the form, and files lacking it require confirmation', () => {
    assert.throws(() => load(csv, { month: '2027-02' }), /MONTH_MISMATCH/);
    assert.throws(() => load(Buffer.from(csv.toString().replace('2027-01,2026-12-04', '2027-02,2026-12-04'))), /INCONSISTENT_CSV/);
    assert.equal(load(csv, { month: '' }).snapshot.billing_month, '2027-01');
    const profile = readProfile({ headers: ['date', 'shop', 'yen'], columns: { date: 'date', merchant: 'shop', payment: 'yen' }, complete: false });
    const noMonth = Buffer.from('date,shop,yen\n2026-12-04,Demo,500\n');
    assert.throws(() => load(noMonth, { confirmMonth: false }, profile), /MONTH_CONFIRMATION/);
    assert.equal(load(noMonth, {}, profile).snapshot.billing_month, '2027-01');
    assert.throws(() => load(csv, { confirmAccount: false }), /ACCOUNT_CONFIRMATION/);
});

test('missing payment values and manually supplied official total retain provenance', () => {
    const profile = readProfile({ headers: ['date', 'shop', 'yen'], columns: { date: 'date', merchant: 'shop', original: 'yen' }, complete: true });
    const entry = load(Buffer.from('date,shop,yen\n2026-12-04,Demo,500\n'), { total: '０', due: '2027-01-27' }, profile);
    assert.equal(entry.snapshot.official_total_yen, 0);
    assert.equal(entry.snapshot.total_source, 'manual');
    assert.equal(entry.snapshot.reconciliation.result, 'not_comparable');
    assert.equal(entry.total_origin, 'provider_display_user_transcribed');
    assert.equal(entry.payment_date_origin, 'provider_display_user_transcribed');
    assert.throws(() => load(csv, { total: '1' }), /CSV_SUPPLEMENT_CONFLICT/);
});

test('manual registration updates with observation time and retains entries and notes', () => {
    const store = memoryStore();
    const first = stamp(manual({ note: '架空の確認メモ' }), '2025-12-10T04:00:00.000Z');
    const latest = stamp(manual({ total: '12,000', observed: '2025-12-10T14:00:00+09:00' }), '2025-12-10T06:00:00.000Z');
    store.append(first);
    store.append(latest);
    assert.equal(store.read().length, 2);
    assert.equal(store.read()[0].note, '架空の確認メモ');
    assert.deepEqual(selection(store.read()).map(e => e.snapshot.official_total_yen), [12000]);
    assert.equal(latest.snapshot.coverage.rows, 'not_available');
    assert.equal(latest.snapshot.rows.length, 0);
    assert.throws(() => manual({ observed: '' }), /OBSERVATION_REQUIRED/);
    assert.equal(manual({ total: '' }).snapshot.official_total_yen, null);
});

test('confirmed CSV supersedes an earlier manual amount; older and unknown updates remain history', () => {
    const store = memoryStore();
    const previous = stamp(manual(), '2025-12-10T04:00:00.000Z');
    const confirmed = stamp(load(csv, { observed: '2025-12-11T10:00:00+09:00' }), '2025-12-11T10:00:00.000Z');
    const changed = Buffer.from(csv.toString().replaceAll('9500', '9600'));
    const older = stamp(load(changed, { observed: '2025-12-09T11:00:00+09:00' }), '2025-12-12T10:00:00.000Z');
    const unknown = stamp(load(Buffer.from(csv.toString().replaceAll('9500', '9700')), { observed: '' }), '2025-12-13T10:00:00.000Z');
    const refreshed = stamp(load(Buffer.from(csv.toString().replaceAll('9500', '9800')), {
        observed: '2025-12-14T11:00:00+09:00',
    }), '2025-12-14T10:00:00.000Z');
    for (const entry of [previous, confirmed, older, unknown]) store.append(entry);
    assert.equal(store.read().length, 4);
    assert.deepEqual(selection(store.read()).map(e => e.snapshot.official_total_yen), [9500]);
    store.append(refreshed);
    assert.deepEqual(selection(store.read()).map(e => e.snapshot.official_total_yen), [9800]);
    assert.equal(refreshed.snapshot.reconciliation.difference_yen, 300);
});

test('duplicate CSV bytes are account/month scoped and no line-level dedupe runs', () => {
    const first = load();
    const store = memoryStore();
    assert.equal(store.append(first), 'saved');
    assert.equal(store.append(load()), 'duplicate');
    const anotherMonth = load(Buffer.from(csv.toString().replaceAll('2027-01', '2027-02')), { month: '2027-02' });
    assert.equal(store.append(anotherMonth), 'saved');
    const otherAccount = prepareCsv(csv, 'utf-8', demoProfile, { ...form, alias: 'other' }, accountId('other')).entry;
    assert.equal(hasDuplicate(store.read(), otherAccount), false);
    assert.equal(store.append(otherAccount), 'saved');
    assert.equal(selection(store.read()).length, 3);
});

test('disk append failure leaves previous encrypted records untouched and duplicate is atomic', () => {
    const workspace = mkdtempSync(join(tmpdir(), 'cpp-store-test-'));
    try {
        let fail = false;
        const codec = { encode(input) { if (fail) throw Error('ENCODER_FAILURE'); return Buffer.from(input.toString('base64')); },
            decode: input => Buffer.from(input.toString(), 'base64') };
        const store = diskStore(workspace, codec);
        store.append(load());
        const before = readdirSync(workspace);
        const original = readFileSync(join(workspace, before[0]));
        assert.equal(store.append(load()), 'duplicate');
        fail = true;
        assert.throws(() => store.append(manual()), /ENCODER_FAILURE/);
        assert.deepEqual(readdirSync(workspace), before);
        assert.deepEqual(readFileSync(join(workspace, before[0])), original);
        assert.equal(store.read().length, 1);
    } finally {
        rmSync(workspace, { recursive: true, force: true });
    }
});

test('Windows private store uses DPAPI, survives reopen, and rejects a corrupt sibling record', { skip: process.platform !== 'win32' }, () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'cpp-dpapi-test-'));
    const previousPath = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = sandbox;
    try {
        const store = windowsStore();
        const entry = manual({ note: 'plaintext-marker-only-for-test' });
        store.append(entry);
        const directory = join(sandbox, 'CardPaymentPlanner-Phase1.1');
        const names = readdirSync(directory);
        assert.equal(names.length, 1);
        assert.equal(readFileSync(join(directory, names[0])).includes(Buffer.from(entry.note)), false);
        assert.deepEqual(windowsStore().read(), [entry]);
        writeFileSync(join(directory, 'a'.repeat(64) + '.record'), 'not-ciphertext');
        assert.throws(() => store.read(), /LOCAL_PROTECTION_UNAVAILABLE/);
    } finally {
        if (previousPath === undefined) delete process.env.LOCALAPPDATA;
        else process.env.LOCALAPPDATA = previousPath;
        rmSync(sandbox, { recursive: true, force: true });
    }
});

async function withProtectedImportUi(localAppData, run) {
    const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
    const child = spawn(process.execPath, [cli, 'import-ui', '--local'], {
        env: { ...process.env, LOCALAPPDATA: localAppData },
        stdio: ['ignore', 'pipe', 'inherit'],
        windowsHide: true,
    });
    const stopped = once(child, 'close');
    const lines = createInterface({ input: child.stdout });
    try {
        const [line] = await Promise.race([
            once(lines, 'line', { signal: AbortSignal.timeout(15000) }),
            stopped.then(([code]) => { throw new Error('Local import UI stopped before startup: ' + code); }),
        ]);
        const url = new URL(line);
        await run(async (path, body, extraHeaders) => {
            const response = await fetch(url.origin + '/api/' + path, {
                method: 'POST',
                headers: { Origin: url.origin, 'X-CPP-Session': url.hash.slice(1), ...extraHeaders },
                body,
                signal: AbortSignal.timeout(15000),
            });
            const data = await response.json();
            assert.equal(response.status, 200, JSON.stringify(data));
            return data;
        });
    } finally {
        lines.close();
        child.kill();
        await stopped;
    }
}

test('Windows PayPay manual acquisition survives CLI restarts and rejects the same confirmed CSV', { skip: process.platform !== 'win32' }, async () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'cpp-manual-acquisition-test-'));
    const json = { 'Content-Type': 'application/json' };
    const csvHeaders = { 'Content-Type': 'application/octet-stream', 'X-CPP-Encoding': 'utf-8' };
    let csvRequestHeaders;
    const commit = async (post, preview) => {
        assert.ok(preview.token);
        assert.equal((await post('commit', JSON.stringify({ token: preview.token }), json)).status, 'saved');
    };
    try {
        await withProtectedImportUi(sandbox, async post => {
            const preview = await post('manual', JSON.stringify({ form: { ...form, total: '3000' } }), json);
            assert.equal(preview.selectionReason, 'selected');
            await commit(post, preview);
        });

        await withProtectedImportUi(sandbox, async post => {
            const before = await post('state');
            assert.equal(before.mode, 'protected');
            assert.deepEqual(before.selected.map(record => [record.amount, record.state]), [[3000, 'unconfirmed']]);
            assert.equal(before.history.length, 1);

            const inspection = await post('inspect', paypayBill, csvHeaders);
            const profile = { headers: inspection.headers, columns: inspection.suggestedColumns, complete: true };
            const csvForm = { ...form, month: '', total: '3100', observed: '2025-12-11T11:00:00+09:00' };
            csvRequestHeaders = { ...csvHeaders,
                'X-CPP-Form': encodeURIComponent(JSON.stringify({ form: csvForm, profile, encoding: 'utf-8' })) };
            const preview = await post('csv', paypayBill, csvRequestHeaders);
            assert.equal(preview.selectionReason, 'selected');
            assert.equal(preview.record.month, form.month);
            assert.equal(preview.record.due, '2027-01-27');
            assert.equal(preview.record.reconciliation.result, 'matched');
            await commit(post, preview);
        });

        await withProtectedImportUi(sandbox, async post => {
            const before = await post('state');
            assert.deepEqual(before.selected.map(record => [record.amount, record.state]), [[3100, 'confirmed']]);
            assert.deepEqual(before.history.map(record => record.acquisition).sort(), ['manual_amount', 'manual_csv']);
            const duplicate = await post('csv', paypayBill, csvRequestHeaders);
            assert.equal(duplicate.selectionReason, 'duplicate');
            assert.equal(duplicate.token, null);
            assert.deepEqual(await post('state'), before);
        });
    } finally {
        rmSync(sandbox, { recursive: true, force: true });
    }
});

test('Windows SMBC and Rakuten take separate current amounts and reject duplicates after reopening', { skip: process.platform !== 'win32' }, async () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'cpp-provider-acceptance-'));
    const json = { 'Content-Type': 'application/json' };
    const cases = [
        { provider: 'smbc', bytes: smbcBill(), amount: 2300, input: '', reconciliation: 'matched' },
        { provider: 'rakuten', bytes: rakutenBill(), amount: 1000, input: '1000', reconciliation: 'not_comparable' },
    ];
    const preview = (post, testCase) => post('csv', testCase.bytes, {
        'Content-Type': 'application/octet-stream',
        'X-CPP-Form': encodeURIComponent(JSON.stringify({ provider: testCase.provider, complete: true,
            encoding: 'auto', form: { ...form, total: testCase.input } })),
    });
    try {
        await withProtectedImportUi(sandbox, async post => {
            for (const testCase of cases) {
                const inspection = await post('inspect', testCase.bytes, {
                    'Content-Type': 'application/octet-stream', 'X-CPP-Provider': testCase.provider,
                });
                assert.deepEqual(inspection, { count: 3, encoding: testCase.provider === 'smbc' ? 'shift_jis' : 'utf-8' });
                const candidate = await preview(post, testCase);
                assert.equal(candidate.record.provider, testCase.provider);
                assert.equal(candidate.record.reconciliation.result, testCase.reconciliation);
                assert.equal(JSON.stringify(candidate).includes('example-addressee'), false);
                assert.ok(candidate.token);
                assert.equal((await post('commit', JSON.stringify({ token: candidate.token }), json)).status, 'saved');
            }
        });
        await withProtectedImportUi(sandbox, async post => {
            const before = await post('state');
            assert.deepEqual(before.selected.map(r => [r.provider, r.amount]).sort(), [['rakuten', 1000], ['smbc', 2300]]);
            assert.equal(before.history.length, 2);
            assert.equal(before.summaries[0].subtotal_yen, 3300);
            for (const testCase of cases) {
                const duplicate = await preview(post, testCase);
                assert.equal(duplicate.selectionReason, 'duplicate');
                assert.equal(duplicate.token, null);
            }
            assert.deepEqual(await post('state'), before);
        });
    } finally {
        rmSync(sandbox, { recursive: true, force: true });
    }
});

test('local UI validates request identity, preview, cancellation, commit replay and duplicate', async () => {
    const store = memoryStore();
    const ui = await startImportUi(store, 'demo');
    const token = new URL(ui.url).hash.slice(1);
    const headers = { Origin: ui.origin, 'X-CPP-Session': token };
    const url = path => ui.origin + '/api/' + path;
    const json = { ...headers, 'Content-Type': 'application/json' };
    const post = (path, suppliedHeaders, body = '') => fetch(url(path), { method: 'POST', headers: suppliedHeaders, body });
    const csvHeaders = { ...headers, 'Content-Type': 'application/octet-stream',
        'X-CPP-Form': encodeURIComponent(JSON.stringify({ form, encoding: 'utf-8' })) };
    try {
        const index = await fetch(ui.origin);
        assert.equal(index.status, 200);
        assert.match(index.headers.get('content-security-policy'), /frame-ancestors 'none'/);
        assert.equal(index.headers.get('cache-control'), 'no-store');
        assert.match(await index.text(), /type="file"/);
        assert.equal((await fetch(url('state'))).status, 404);
        const wrongHost = await new Promise((resolve, reject) => {
            const probe = request(url('state'), { method: 'POST', headers: { ...headers, Host: 'example.invalid', 'Content-Length': '0' } },
                response => { response.resume(); resolve(response.statusCode); });
            probe.on('error', reject);
            probe.end();
        });
        assert.equal(wrongHost, 403);
        assert.equal((await post('state', { ...headers, Origin: 'https://example.invalid' })).status, 403);
        assert.equal((await post('state', { Origin: ui.origin })).status, 403);
        assert.equal((await post('manual', json, JSON.stringify({ form: { ...form, alias: '../secret' } }))).status, 400);
        const first = await (await post('csv', csvHeaders, csv)).json();
        assert.equal(first.record.count, 4);
        assert.equal(Object.hasOwn(first.record, 'fingerprint'), false);
        assert.equal(store.read().length, 0);
        assert.equal((await post('cancel', headers)).status, 200);
        const commit = token => post('commit', json, JSON.stringify({ token }));
        assert.equal((await commit(first.token)).status, 409);
        const second = await (await post('csv', csvHeaders, csv)).json();
        const responses = await Promise.all([commit(second.token), commit(second.token)]);
        assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
        assert.equal(store.read().length, 1);
        const duplicate = await (await post('csv', csvHeaders, csv)).json();
        assert.equal(duplicate.token, null);
        assert.equal(duplicate.duplicate, true);
        assert.equal((await post('inspect', csvHeaders, Buffer.from('<html>'))).status, 400);
        const state = await (await post('state', headers)).json();
        assert.equal(state.selected[0].amount, 9500);
        assert.equal(state.history.length, 1);
        assert.equal(JSON.stringify(state).includes(store.read()[0].fingerprint), false);
    } finally {
        ui.close();
    }
});

test('PayPay preview explains current amount selection and rejects retrying a saved CSV with corrected inputs', async () => {
    const ui = await startImportUi(memoryStore(), 'demo');
    const headers = { Origin: ui.origin, 'X-CPP-Session': new URL(ui.url).hash.slice(1) };
    const post = async (path, body, extra = {}) => {
        const response = await fetch(ui.origin + '/api/' + path, { method: 'POST', headers: { ...headers, ...extra }, body });
        const data = await response.json();
        assert.equal(response.status, 200, JSON.stringify(data));
        return data;
    };
    const json = (path, body) => post(path, JSON.stringify(body), { 'Content-Type': 'application/json' });
    const withoutTotal = Buffer.from(csv.toString().replaceAll(',9500,', ',,'));
    const previewCsv = values => post('csv', withoutTotal, {
        'Content-Type': 'application/octet-stream',
        'X-CPP-Form': encodeURIComponent(JSON.stringify({ form: { ...form, ...values }, encoding: 'utf-8' })),
    });
    const previewManual = values => json('manual', { form: { ...form, total: '10000', ...values } });
    const commit = async preview => assert.equal((await json('commit', { token: preview.token })).status, 'saved');
    const later = '2025-12-11T11:00:00+09:00';
    try {
        const initial = await previewManual({});
        assert.equal(initial.selectionReason, 'selected');
        await commit(initial);
        assert.equal((await previewCsv({ observed: later })).selectionReason, 'missing_total');
        assert.equal((await previewCsv({ total: '9500', observed: '' })).selectionReason, 'unknown_observation');
        assert.equal((await previewCsv({ total: '9500', observed: '2025-12-09T11:00:00+09:00' })).selectionReason, 'older_observation');
        assert.equal((await previewManual({})).selectionReason, 'same_observation');
        assert.equal((await previewCsv({ total: '9500' })).selectionReason, 'selected');

        const typo = await previewCsv({ total: '5900', observed: later });
        assert.equal(typo.selectionReason, 'selected');
        assert.equal(typo.record.count, 4);
        assert.equal(typo.rows[0].merchant, typo.rows[1].merchant);
        assert.notEqual(typo.rows[0].row_id, typo.rows[1].row_id);
        await commit(typo);
        assert.equal((await previewManual({ observed: '2025-12-13T11:00:00+09:00', status: 'confirmed' })).selectionReason, 'lower_priority');
        for (const corrected of [{ total: '9500', observed: later },
            { total: '5900', observed: '2025-12-12T11:00:00+09:00' }]) {
            const duplicate = await previewCsv(corrected);
            assert.equal(duplicate.selectionReason, 'duplicate');
            assert.equal(duplicate.token, null);
            assert.equal(duplicate.selected, false);
        }
        const state = await post('state');
        assert.deepEqual(state.selected.map(record => record.amount), [5900]);
        assert.deepEqual(state.history.map(record => record.amount).sort((a, b) => a - b), [5900, 10000]);
        assert.equal(state.selected[0].observed, later);
    } finally {
        ui.close();
    }
});
