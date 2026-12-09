import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserProviders, collectionExitCode, policy, providers, type BrowserProvider, type Provider } from './policy.js';
import { loadFixtures, summarize } from './fixtures.js';
import { writeDemo } from './demo-output.js';
import { startImportUi } from './import-ui.js';
import { memoryStore } from './import-store.js';
import { windowsStore } from './windows-store.js';
import { inspectCsvStructure, maxCsvBytes } from './csv-import.js';

const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));

async function inspectCsvFile(path: string, encoding: string) {
    const file = await open(path, 'r');
    try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > maxCsvBytes) throw new Error('CSV_SIZE');
        const bytes = Buffer.alloc(stat.size + 1);
        let length = 0;
        while (length < bytes.length) {
            const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
            if (!bytesRead) break;
            length += bytesRead;
        }
        if (length > stat.size) throw new Error('CSV_SIZE');
        return inspectCsvStructure(bytes.subarray(0, length), encoding);
    } finally {
        await file.close();
    }
}

async function run([command, ...args]: string[]): Promise<number> {
    if (command === 'inspect-csv-structure') {
        const [path, encoding = 'auto'] = args;
        if (!path || args.length > 2) return 2;
        try {
            print(await inspectCsvFile(path, encoding));
            return 0;
        } catch (error) {
            const code = error instanceof Error && ['CSV_SIZE', 'CSV_ENCODING', 'CSV_ENCODING_AMBIGUOUS', 'CSV_FORMAT'].includes(error.message)
                ? error.message : 'CSV_READ_FAILED';
            console.error(code);
            return 2;
        }
    }
    if (command === 'collect') {
        const [providerFlag, provider, accountFlag, account] = args;
        if (args.length !== 4 || providerFlag !== '--provider' || accountFlag !== '--account'
            || !providers.includes(provider as Provider) || !account || !/^[a-zA-Z0-9_-]{1,40}$/.test(account)) return 2;
        if (!browserProviders.includes(provider as BrowserProvider)) {
            console.error('PAYPAY_MANUAL_ONLY: import-ui で確定CSVを取り込むか、予定額を入力してください。');
            return 8;
        }
        const state = policy[provider as BrowserProvider].web_dom;
        console.error(state === 'APPROVED' ? 'ADAPTER_UNVERIFIED'
            : 'COLLECTION_BLOCKED: POLICY_' + state + '。公式の手動エクスポート可否を確認してください。');
        return collectionExitCode(state);
    }
    if (command === 'import' || command === 'import-manual') {
        console.error('IMPORT_UI_REQUIRED: import-ui を使用してください。');
        return 8;
    }
    if (command === 'import-ui') {
        if (args.length > 1 || (args.length === 1 && args[0] !== '--memory' && args[0] !== '--local')) return 2;
        const mode = args[0] === '--local' ? 'protected' : args[0] === '--memory' ? 'memory' : 'demo';
        try {
            const ui = await startImportUi(mode === 'protected' ? windowsStore() : memoryStore(), mode);
            console.log(ui.url);
            process.once('SIGINT', () => ui.close());
            process.once('SIGTERM', () => ui.close());
            return 0;
        } catch {
            console.error('LOCAL_UI_START_FAILED');
            return 7;
        }
    }
    if (command === 'summary' && args.length === 0) {
        print({ synthetic: true, months: summarize(loadFixtures()) });
        return 0;
    }
    if (args.length !== 0) return 2;
    switch (command) {
        case 'doctor': {
            const target = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'CardPaymentPlanner');
            print({ os: process.platform, node: process.version, supported_node: process.versions.node.startsWith('24.'),
                intended_data_root: '%LOCALAPPDATA%/CardPaymentPlanner', data_root_exists: target ? existsSync(target) : null,
                real_storage: 'import-ui --local (Windows CurrentUser DPAPI and restricted ACL)', playwright: 'deferred', policy });
            return process.versions.node.startsWith('24.') ? 0 : 8;
        }
        case 'test-fixtures': {
            const tests = ['phase1a.test.mjs', 'phase1.1.test.mjs'].map(file =>
                fileURLToPath(new URL('../tests/' + file, import.meta.url)));
            return spawnSync(process.execPath, ['--test', ...tests], { stdio: 'inherit' }).status ?? 8;
        }
        case 'export-fixtures':
            try {
                print({ synthetic: true, directory: writeDemo() });
                return 0;
            } catch {
                console.error('SYNTHETIC_EXPORT_FAILED');
                return 7;
            }
        case 'report':
            print({ phase: '1.1', policy, providers: Object.fromEntries(providers.map(provider => [
                provider, { live: 'NOT_TESTED', structure: 'UNVERIFIED' },
            ])) });
            return 0;
        default:
            console.error('Usage: doctor | test-fixtures | summary | export-fixtures | report | import-ui [--memory|--local] | inspect-csv-structure PATH [auto|utf-8|shift_jis] | collect --provider ID --account ALIAS');
            return 2;
    }
}

try {
    process.exitCode = await run(process.argv.slice(2));
} catch {
    console.error('INVALID_OFFLINE_DATA');
    process.exitCode = 2;
}
