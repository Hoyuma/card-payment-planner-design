import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { providers, browserProviders, collectionExitCode } from '../dist/policy.js';
import { loadFixture, loadFixtures, parseSyntheticCsv, summarize } from '../dist/fixtures.js';
import { reconcile, validateSnapshot } from '../dist/snapshot.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const invoke = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

for (const provider of browserProviders) {
    test(provider + ' collection is blocked with exit 3', () => {
        const result = invoke('collect', '--provider', provider, '--account', 'demo-canary');
        assert.equal(result.status, 3);
        assert.match(result.stderr, /POLICY_PENDING/);
        assert.doesNotMatch(result.stderr + result.stdout, /demo-canary/);
    });
}

test('prohibited stays blocked and approval alone cannot start acquisition', () => {
    assert.equal(collectionExitCode('PROHIBITED'), 3);
    assert.equal(collectionExitCode('APPROVED'), 8);
    assert.equal(invoke('collect', '--provider', 'unknown', '--account', 'main').status, 2);
    assert.equal(invoke('import', '--file', 'canary-that-does-not-exist').status, 8);
});

test('all fixtures validate and purchase/installment/refund reconcile to 6,500', () => {
    const [smbc, rakuten, paypay] = loadFixtures();
    assert.equal(smbc.official_total_yen, 0);
    assert.equal(rakuten.reconciliation.row_payment_sum_yen, 6500);
    assert.equal(rakuten.reconciliation.result, 'matched');
    assert.equal(rakuten.rows[0].merchant, '架空,ストアA');
    assert.match(rakuten.rows[1].merchant, /\n/);
    assert.equal(paypay.official_total_yen, null);
    assert.equal(paypay.reconciliation.result, 'not_comparable');
    assert.equal(new Set([smbc.run_id, rakuten.run_id, paypay.run_id]).size, 1);
    assert.notEqual(loadFixture('rakuten').snapshot_id, rakuten.snapshot_id);
});

test('purchase-only installment or revolving amounts never enter reconciliation', () => {
    const snapshot = loadFixture('rakuten');
    snapshot.rows[1].amount_kind = 'purchase_only';
    snapshot.rows[1].payment_amount_yen = null;
    snapshot.reconciliation = reconcile(snapshot);
    assert.equal(validateSnapshot(snapshot).reconciliation.row_payment_sum_yen, null);
});

test('partial scope and ambiguous empty results cannot be treated as complete', () => {
    const snapshot = loadFixture('smbc');
    snapshot.coverage.expected_rows = null;
    assert.throws(() => validateSnapshot(snapshot), /INVALID_STATEMENT/);
    snapshot.coverage.rows = 'partial';
    snapshot.reconciliation = reconcile(snapshot);
    assert.equal(validateSnapshot(snapshot).reconciliation.result, 'not_comparable');
});

test('invalid types, calendar date, extra fields and payment month are rejected', () => {
    const snapshot = loadFixture('rakuten');
    for (const changes of [{ official_total_yen: 2 ** 53 }, { official_total_yen: '6500' },
        { payment_date: '2027-02-30' }, { payment_date: '2027-02-28' }, { cookie: 'canary' }]) {
        assert.throws(() => validateSnapshot({ ...snapshot, ...changes }), /INVALID_/);
    }
});

test('forged reconciliation is rejected and differences retain their sign', () => {
    const snapshot = loadFixture('rakuten');
    snapshot.official_total_yen = 6000;
    assert.throws(() => validateSnapshot(snapshot), /INVALID_RECONCILIATION/);
    snapshot.reconciliation = reconcile(snapshot);
    assert.equal(validateSnapshot(snapshot).reconciliation.difference_yen, -500);
});

test('identical purchases with independent row IDs are kept', () => {
    const snapshot = loadFixture('rakuten');
    snapshot.rows.push({ ...snapshot.rows[0], row_id: randomUUID() });
    snapshot.coverage.captured_rows++;
    snapshot.coverage.expected_rows++;
    snapshot.reconciliation = reconcile(snapshot);
    assert.equal(validateSnapshot(snapshot).reconciliation.row_payment_sum_yen, 9500);
    snapshot.rows.at(-1).row_id = snapshot.rows[0].row_id;
    assert.throws(() => validateSnapshot(snapshot), /INVALID_STATEMENT/);
});

test('summary selects latest available account total and reports missing providers', () => {
    const original = loadFixture('rakuten');
    const newer = { ...original, snapshot_id: randomUUID(), captured_at: '2026-12-10T00:00:00+09:00', official_total_yen: 7000 };
    newer.reconciliation = reconcile(newer);
    const [result] = summarize([loadFixture('smbc'), original, validateSnapshot(newer), loadFixture('paypay')]);
    assert.equal(result.subtotal_yen, 7000);
    assert.deepEqual(result.missing_providers, ['paypay']);
    assert.equal(summarize([loadFixture('paypay')])[0].subtotal_yen, null);
});

test('CSV parses UTF-8 BOM and rejects foreign encoding, HTML, unknown headers, oversized data', () => {
    const fixture = readFileSync(new URL('../fixtures/synthetic/rakuten.csv', import.meta.url));
    assert.equal(parseSyntheticCsv(Buffer.concat([Buffer.from([239, 187, 191]), fixture])).length, 3);
    for (const bad of [Buffer.from([0x95, 0x5c]), Buffer.from('<html>'), Buffer.from('merchant,date'), Buffer.alloc(10_000_001)]) {
        assert.throws(() => parseSyntheticCsv(bad));
    }
    const [header, row] = fixture.toString('utf8').split('\n');
    assert.throws(() => parseSyntheticCsv(Buffer.from(header + '\n' + (row + '\n').repeat(10001))), /INVALID_FIXTURE_CSV/);
});

test('export generates UTF-8 BOM CSV and valid snapshots in an isolated directory', () => {
    const result = invoke('export-fixtures');
    assert.equal(result.status, 0, result.stderr);
    const { directory } = JSON.parse(result.stdout);
    try {
        assert.equal(readdirSync(directory).length, 6);
        const statements = readFileSync(join(directory, 'statements.csv'), 'utf8');
        assert.ok(statements.startsWith('\uFEFF'));
        assert.match(statements, /"confirmed",0,/);
        assert.match(statements, /"unknown",,"partial"/);
        assert.match(readFileSync(join(directory, 'transactions.csv'), 'utf8'), /,-500,/);
        for (const provider of providers) validateSnapshot(JSON.parse(readFileSync(join(directory, provider + '.json'), 'utf8')));
    } finally {
        rmSync(dirname(directory), { recursive: true, force: true });
    }
});
