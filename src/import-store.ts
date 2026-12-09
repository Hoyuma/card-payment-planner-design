
import { createHash, randomUUID } from 'node:crypto';
import { linkSync, lstatSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateSnapshot } from './snapshot.js';
import type { Entry } from './csv-import.js';

const accountKey = (entry: Entry) => [entry.snapshot.provider, entry.snapshot.billing_account_id, entry.snapshot.billing_month].join('/');
const priorities = (entry: Entry) => {
    if (entry.snapshot.billing_status === 'confirmed') return entry.acquisition === 'manual_csv' ? 3 : 2;
    return entry.snapshot.billing_status === 'unconfirmed' ? 1 : 0;
};

export function accountId(alias: string, provider: Entry['snapshot']['provider'] = 'paypay'): string {
    const hash = createHash('sha256').update(provider + '/billing-account/' + alias.trim().toLowerCase()).digest('hex');
    return [hash.slice(0, 8), hash.slice(8, 12), '5' + hash.slice(13, 16),
        '8' + hash.slice(17, 20), hash.slice(20, 32)].join('-');
}

function currentAmountReason(entry: Entry, previous: Entry | undefined) {
    if (entry.snapshot.official_total_yen === null) return 'missing_total';
    if (entry.snapshot.coverage.scope !== 'billing_account' || entry.acquisition === 'prediction') return 'ineligible';
    if (!previous) return 'selected';
    const observed = entry.observed_at ? Date.parse(entry.observed_at) : -Infinity;
    const last = previous.observed_at ? Date.parse(previous.observed_at) : -Infinity;
    const priority = priorities(entry);
    const oldPriority = priorities(previous);
    if (observed > last && priority >= oldPriority
        || observed === last && Number.isFinite(observed) && priority > oldPriority) return 'selected';
    if (!Number.isFinite(observed)) return 'unknown_observation';
    if (observed < last) return 'older_observation';
    if (priority < oldPriority) return 'lower_priority';
    if (observed === last) return 'same_observation';
    return 'ineligible';
}

function evaluateSelection(history: readonly Entry[], candidate?: Entry) {
    const totals = new Map<string, Entry>();
    let reason: ReturnType<typeof currentAmountReason> | 'superseded' = 'ineligible';
    const ordered = [...history].sort((a, b) => a.snapshot.captured_at.localeCompare(b.snapshot.captured_at)
        || a.snapshot.snapshot_id.localeCompare(b.snapshot.snapshot_id));
    for (const entry of ordered) {
        const key = accountKey(entry);
        const decision = currentAmountReason(entry, totals.get(key));
        if (entry === candidate) reason = decision;
        if (decision === 'selected') totals.set(key, entry);
    }
    if (candidate && reason === 'selected' && totals.get(accountKey(candidate)) !== candidate) reason = 'superseded';
    return { totals, reason };
}

export function selection(history: readonly Entry[]) {
    return [...evaluateSelection(history).totals.values()];
}

export function previewSelection(history: readonly Entry[], entry: Entry) {
    return evaluateSelection([...history, entry], entry).reason;
}

export function hasDuplicate(entries: readonly Entry[], entry: Entry): boolean {
    return entry.fingerprint !== null && entries.some(previous =>
        previous.fingerprint === entry.fingerprint && accountKey(previous) === accountKey(entry));
}

function fileKey(entry: Entry): string {
    return createHash('sha256')
        .update(accountKey(entry) + '/' + (entry.fingerprint ?? entry.snapshot.snapshot_id))
        .digest('hex') + '.record';
}

export interface Store {
    read(): Entry[];
    append(entry: Entry): 'saved' | 'duplicate';
}
export function memoryStore(): Store {
    const entries: Entry[] = [];
    return {
        read: () => structuredClone(entries),
        append(entry) {
            validateSnapshot(entry.snapshot);
            if (hasDuplicate(entries, entry)) return 'duplicate';
            entries.push(structuredClone(entry));
            return 'saved';
        },
    };
}

interface Codec {
    encode(input: Buffer): Buffer;
    decode(input: Buffer): Buffer;
}

export function diskStore(directory: string, codec: Codec): Store {
    const known = new Map<string, { entry: Entry; signature: string }>();
    return {
        read() {
            const names = readdirSync(directory).filter(name => /^[a-f0-9]{64}\.record$/.test(name));
            for (const name of known.keys()) if (!names.includes(name)) known.delete(name);
            return names.map(name => {
                const path = join(directory, name);
                const stat = lstatSync(path);
                if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32_000_000) throw new Error('INVALID_STORE');
                const signature = [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('/');
                const cached = known.get(name);
                if (cached?.signature === signature) return structuredClone(cached.entry);
                const entry: Entry = JSON.parse(codec.decode(readFileSync(path)).toString('utf8'));
                validateSnapshot(entry.snapshot);
                if (fileKey(entry) !== name) throw new Error('INVALID_STORE');
                known.set(name, { signature, entry });
                return structuredClone(entry);
            });
        },
        append(entry) {
            validateSnapshot(entry.snapshot);
            const temp = join(directory, '.' + randomUUID() + '.pending');
            const final = join(directory, fileKey(entry));
            const encoded = codec.encode(Buffer.from(JSON.stringify(entry), 'utf8'));
            if (encoded.length > 32_000_000) throw new Error('STORE_SIZE');
            try {
                writeFileSync(temp, encoded, { flag: 'wx', flush: true });
                // NTFS hard links publish a fully written encrypted file without replacing an existing record.
                linkSync(temp, final);
                return 'saved';
            } catch (error) {
                if (entry.fingerprint && (error as NodeJS.ErrnoException).code === 'EEXIST') return 'duplicate';
                throw error;
            } finally {
                try { unlinkSync(temp); } catch { /* An encrypted, unpublished temporary file is ignored on read. */ }
            }
        },
    };
}
