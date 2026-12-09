
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { diskStore } from './import-store.js';

function protection(operation: 'init' | 'encode' | 'decode', input?: Buffer): Buffer {
    const script = fileURLToPath(new URL('../scripts/protect-store.ps1', import.meta.url));
    const result = spawnSync('pwsh.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', script, operation],
        { input, maxBuffer: 32_000_100, timeout: 30000, windowsHide: true });
    if (result.status !== 0) throw new Error('LOCAL_PROTECTION_UNAVAILABLE');
    return result.stdout;
}

export function windowsStore() {
    const root = process.env.LOCALAPPDATA;
    if (process.platform !== 'win32' || !root || protection('init').toString() !== 'READY') {
        throw new Error('LOCAL_PROTECTION_UNAVAILABLE');
    }
    return diskStore(join(root, 'CardPaymentPlanner-Phase1.1'), {
        encode: input => protection('encode', input),
        decode: input => protection('decode', input),
    });
}
