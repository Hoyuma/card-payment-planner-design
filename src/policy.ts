export const providers = ['smbc', 'rakuten', 'paypay'] as const;
export type Provider = typeof providers[number];
export const browserProviders = ['smbc', 'rakuten'] as const;
export type BrowserProvider = typeof browserProviders[number];
export type Method = 'web_dom' | 'browser_csv';
export type PolicyState = 'PENDING' | 'PROHIBITED' | 'APPROVED';

export const policy: Readonly<Record<BrowserProvider, Readonly<Record<Method, PolicyState>>>> = Object.freeze({
    smbc: Object.freeze({ web_dom: 'PENDING', browser_csv: 'PENDING' }),
    rakuten: Object.freeze({ web_dom: 'PENDING', browser_csv: 'PENDING' }),
});

export function collectionExitCode(state: PolicyState): 3 | 8 {
    // Even a future approval requires a separately implemented provider adapter.
    return state === 'APPROVED' ? 8 : 3;
}
