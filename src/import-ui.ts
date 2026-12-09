
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { demoProfile, inspectCsv, inspectProviderCsv, maxCsvBytes, prepareCsv, prepareManual, prepareProviderCsv, readProfile,
    type Entry, type Form } from './csv-import.js';
import { accountId, hasDuplicate, previewSelection, selection, type Store } from './import-store.js';
import { summarize } from './fixtures.js';

type Mode = 'demo' | 'memory' | 'protected';
const asset = (name: string) => readFileSync(new URL('../ui/' + name, import.meta.url));
const codes = new Set([
    'CSV_SIZE', 'CSV_ENCODING', 'CSV_ENCODING_AMBIGUOUS', 'CSV_FORMAT', 'INVALID_PROFILE',
    'CSV_HEADERS_UNVERIFIED', 'CSV_PROVIDER_FORMAT', 'CSV_PROVIDER_MISMATCH', 'PAYPAY_TRANSACTION_HISTORY',
    'CSV_SUPPLEMENT_CONFLICT', 'INCONSISTENT_CSV', 'MONTH_CONFIRMATION',
    'MONTH_MISMATCH', 'ACCOUNT_CONFIRMATION', 'INVALID_MONTH', 'INVALID_DATE', 'INVALID_YEN',
    'INVALID_OBSERVATION', 'OBSERVATION_REQUIRED', 'INVALID_NOTE', 'INVALID_STATUS', 'INVALID_INPUT',
    'EMPTY_DETAIL', 'INVALID_SCHEMA', 'INVALID_STATEMENT', 'YEN_OVERFLOW', 'PREVIEW_REQUIRED', 'SENSITIVE_COLUMN', 'DEMO_CSV_ONLY',
]);

function clean(entry: Entry) {
    const { snapshot } = entry;
    const paymentSum = snapshot.rows.length && snapshot.rows.every(row => row.amount_kind === 'payment_due')
        ? snapshot.rows.reduce((sum, row) => sum + BigInt(row.payment_amount_yen!), 0n).toString()
        : null;
    return {
        id: snapshot.snapshot_id, provider: snapshot.provider, month: snapshot.billing_month, alias: entry.alias, amount: snapshot.official_total_yen,
        due: snapshot.payment_date, state: snapshot.billing_status, acquisition: entry.acquisition,
        paymentDateOrigin: entry.payment_date_origin, totalOrigin: entry.total_origin, observed: entry.observed_at,
        saved: snapshot.captured_at, notes: entry.note, coverage: snapshot.coverage.rows,
        count: snapshot.rows.length, reconciliation: snapshot.reconciliation, paymentSum, warnings: snapshot.warnings,
    };
}

function body(req: IncomingMessage, max: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size <= max) chunks.push(chunk);
            else {
                reject(new Error('CSV_SIZE'));
                req.destroy();
            }
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });
}

function csvProvider(value: unknown, mode: Mode) {
    if (value === undefined || value === 'paypay') return 'paypay';
    if (mode !== 'demo' && (value === 'smbc' || value === 'rakuten')) return value;
    throw new Error('INVALID_INPUT');
}

export async function startImportUi(store: Store, mode: Mode) {
    const csrf = randomBytes(32).toString('hex');
    let pending: { token: string; entry: Entry; expires: number } | undefined;
    let revision = 0;
    let origin: string;
    const html = asset('index.html');
    const js = asset('app.js');
    const css = asset('style.css');
    const server = createServer({ maxHeaderSize: 32768, requestTimeout: 15000, headersTimeout: 10000 },
        (req, res) => { void route(req, res); });

    async function route(req: IncomingMessage, res: ServerResponse) {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('Content-Security-Policy',
            "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
        const send = (status: number, value: unknown) => {
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(value));
        };
        if (req.headers.host !== new URL(origin).host) return send(403, { error: 'REQUEST_REJECTED' });
        if (req.method === 'GET') {
            const assets: Record<string, [Buffer, string]> = {
                '/': [html, 'text/html'], '/app.js': [js, 'text/javascript'], '/style.css': [css, 'text/css'],
            };
            const resource = Object.hasOwn(assets, req.url ?? '') ? assets[req.url!] : undefined;
            if (!resource) return send(404, { error: 'NOT_FOUND' });
            res.writeHead(200, { 'Content-Type': resource[1] + '; charset=utf-8' });
            res.end(resource[0]);
            return;
        }
        if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['x-cpp-session'] !== csrf) {
            return send(403, { error: 'REQUEST_REJECTED' });
        }
        try {
            const length = Number(req.headers['content-length']);
            if (!Number.isSafeInteger(length) || length < 0 || length > maxCsvBytes) return send(413, { error: 'CSV_SIZE' });
            switch (req.url) {
                case '/api/state': {
                    if (length !== 0) return send(400, { error: 'INVALID_INPUT' });
                    const history = store.read();
                    const selected = selection(history);
                    const summaries = summarize(selected.map(entry => entry.snapshot));
                    return send(200, { mode, selected: selected.map(clean), summaries: summaries.map(({ month, subtotal_yen, missing_providers }) =>
                        ({ month, subtotal_yen, missing_providers })), history: history.map(clean) });
                }
                case '/api/inspect': {
                    pending = undefined;
                    revision++;
                    if (req.headers['content-type'] !== 'application/octet-stream') return send(415, { error: 'INVALID_INPUT' });
                    const provider = csvProvider(req.headers['x-cpp-provider'], mode);
                    const bytes = await body(req, maxCsvBytes);
                    const encoding = req.headers['x-cpp-encoding'] ?? 'auto';
                    return send(200, provider === 'paypay' ? inspectCsv(bytes, encoding) : inspectProviderCsv(bytes, encoding, provider));
                }
                case '/api/manual':
                case '/api/csv': {
                    pending = undefined;
                    const requestRevision = ++revision;
                    const csv = req.url === '/api/csv';
                    if (req.headers['content-type'] !== (csv ? 'application/octet-stream' : 'application/json')
                        || (!csv && length > 4096)) return send(415, { error: 'INVALID_INPUT' });
                    const bytes = await body(req, csv ? maxCsvBytes : 4096);
                    if (revision !== requestRevision) throw new Error('PREVIEW_REQUIRED');
                    const metadata = csv ? req.headers['x-cpp-form'] : bytes.toString('utf8');
                    if (typeof metadata !== 'string' || metadata.length > 24000) throw new Error('INVALID_INPUT');
                    const { form, profile, encoding, provider: requestedProvider, complete } = JSON.parse(csv ? decodeURIComponent(metadata) : metadata) as
                        { form: Form; profile: unknown; encoding: unknown; provider: unknown; complete: unknown };
                    const provider = csvProvider(csv ? requestedProvider : undefined, mode);
                    const id = typeof form?.alias === 'string' ? accountId(form.alias, provider) : '';
                    let parsed: { entry: Entry; encoding: string; headers?: string[] } | null = null;
                    if (csv) {
                        try {
                            if (provider === 'paypay') {
                                parsed = prepareCsv(bytes, encoding, mode === 'demo' ? demoProfile : readProfile(profile), form, id);
                            } else {
                                if (typeof complete !== 'boolean') throw new Error('INVALID_INPUT');
                                parsed = prepareProviderCsv(bytes, encoding, provider, form, id, complete);
                            }
                        } catch (error) {
                            if (mode === 'demo' && error instanceof Error && error.message === 'CSV_HEADERS_UNVERIFIED') {
                                throw new Error('DEMO_CSV_ONLY');
                            }
                            throw error;
                        }
                    }
                    const entry = parsed?.entry ?? prepareManual(form, id);
                    const history = store.read();
                    const duplicate = hasDuplicate(history, entry);
                    const token = duplicate ? null : randomBytes(24).toString('hex');
                    if (token) pending = { token, entry, expires: Date.now() + 10 * 60 * 1000 };
                    const selectionReason = duplicate ? 'duplicate' : previewSelection(history, entry);
                    return send(200, { token, duplicate, selected: selectionReason === 'selected', selectionReason,
                        record: clean(entry), headers: parsed?.headers,
                        encoding: parsed?.encoding, rows: entry.snapshot.rows.slice(0, 30) });
                }
                case '/api/cancel':
                    if (length !== 0) return send(400, { error: 'INVALID_INPUT' });
                    pending = undefined;
                    revision++;
                    return send(200, { status: 'cancelled' });
                case '/api/commit': {
                    if (req.headers['content-type'] !== 'application/json' || length > 256) {
                        return send(400, { error: 'INVALID_INPUT' });
                    }
                    const { token } = JSON.parse((await body(req, 256)).toString('utf8'));
                    const preview = pending;
                    if (!preview || token !== preview.token || preview.expires <= Date.now()) throw new Error('PREVIEW_REQUIRED');
                    pending = undefined;
                    // Stamp the write time at commit, independently of the earlier source observation.
                    preview.entry.snapshot.captured_at = new Date().toISOString();
                    return send(200, { status: store.append(preview.entry) });
                }
                default:
                    return send(404, { error: 'NOT_FOUND' });
            }
        } catch (error) {
            const code = error instanceof Error ? error.message : '';
            if (codes.has(code) || error instanceof SyntaxError || error instanceof URIError) {
                return send(code === 'PREVIEW_REQUIRED' ? 409 : 400, { error: codes.has(code) ? code : 'INVALID_INPUT' });
            }
            return send(500, { error: 'LOCAL_STORAGE_FAILURE' });
        }
    }

    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
            resolve();
        });
    });
    return { origin: origin!, url: origin! + '/#' + csrf, close: () => {
        pending = undefined;
        server.close();
        server.closeAllConnections();
    } };
}
