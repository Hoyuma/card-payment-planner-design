
'use strict';
const get = id => document.getElementById(id);
const session = window.location.hash.slice(1);
history.replaceState(null, '', '/');
const fileInput = get('file');
const formElement = get('inputs');
let operation = 'csv';
let mode;
let selectedFile;
let inspected;
let pendingToken;
let busy = false;

const stateNames = { confirmed: '確定', unconfirmed: '未確定', unknown: '不明' };
const providerNames = { smbc: '三井住友カード', rakuten: '楽天カード', paypay: 'PayPayカード' };
const sourceNames = { manual_csv: '公式CSV手動取込', manual_amount: '予定額手入力' };
const totalNames = { provider_csv: 'CSVの請求額', provider_display_user_transcribed: 'アプリ表示の転記' };
const errors = {
    CSV_SIZE: 'CSVは1ファイル、10 MB以内にしてください。',
    CSV_ENCODING: 'この文字コードでCSVを読み取れません。',
    CSV_ENCODING_AMBIGUOUS: '文字コードをUTF-8またはCP932から指定してください。',
    CSV_FORMAT: 'CSVの構造または行数を確認してください。',
    CSV_PROVIDER_FORMAT: '選択したカード会社の確認済み形式と一致しません。カード会社と確定請求CSVを確認してください。',
    CSV_PROVIDER_MISMATCH: '楽天カードの形式です。カード会社で楽天カードを選択してください。',
    INVALID_PROFILE: '利用日、店舗、利用額または当月支払額の列を確認してください。',
    CSV_HEADERS_UNVERIFIED: '検証した列名と一致しません。',
    CSV_INSPECTION_REQUIRED: '先に「列名と件数を確認」を押してください。',
    CSV_COLUMN_CONFIRMATION_REQUIRED: '列と金額の意味を照合したら、「公式の確定請求CSVと照合し、列と金額の意味を確認した」にチェックしてください。',
    PAYPAY_TRANSACTION_HISTORY: 'これはPayPayの取引履歴CSVです。アプリの「カード」→「請求明細」で確定月を選び、「明細出力」からCSVを取得してください。',
    MONTH_MISMATCH: 'CSVの支払月と指定した月が一致しません。',
    MONTH_CONFIRMATION: '支払月を指定し、公式アプリの表示と照合してください。',
    ACCOUNT_CONFIRMATION: '匿名別名は先頭が英字の英字・ハイフン・アンダースコア24文字以内です。対象も確認してください。',
    OBSERVATION_REQUIRED: '確認日時を指定してください。',
    INVALID_OBSERVATION: '確認日時が有効か確認してください。',
    INVALID_YEN: '金額を整数円で入力してください。',
    INVALID_DATE: '日付の形式を確認してください。',
    INVALID_SCHEMA: 'CSVまたは入力値の日付と項目を確認してください。',
    INVALID_STATEMENT: '支払日と支払月が一致するか確認してください。',
    INCONSISTENT_CSV: 'CSV内に複数の支払月、支払日、または異なる請求総額があります。',
    CSV_SUPPLEMENT_CONFLICT: '入力した金額・支払日がCSVと一致しません。',
    SENSITIVE_COLUMN: '利用先にカード番号らしき値があります。列の割り当てを確認してください。',
    LOCAL_STORAGE_FAILURE: 'ローカル記録を読み書きできませんでした。',
    PREVIEW_REQUIRED: 'もう一度プレビューしてください。',
};
errors.DEMO_CSV_ONLY = 'この画面は架空CSV用です。PowerShellで import-ui --memory を起動してカード請求明細を照合してください。';

const notice = (text, error = false) => {
    get('message').textContent = text;
    get('message').classList.toggle('error', error);
};
async function api(path, payload, binary = false, form = undefined) {
    const headers = { 'X-CPP-Session': session };
    let body = '';
    if (binary) {
        headers['Content-Type'] = 'application/octet-stream';
        headers['X-CPP-Encoding'] = get('encoding').value;
        headers['X-CPP-Provider'] = get('provider').value;
        if (form) headers['X-CPP-Form'] = encodeURIComponent(JSON.stringify(form));
        body = payload;
    } else if (payload !== undefined) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(payload);
    }
    const response = await fetch('/api/' + path, { method: 'POST', headers, body, cache: 'no-store',
        credentials: 'omit', redirect: 'error' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    return data;
}
function table(container, columns, rows) {
    const node = document.createElement('table');
    const head = node.createTHead().insertRow();
    for (const column of columns) {
        const cell = document.createElement('th');
        cell.scope = 'col';
        cell.textContent = column;
        head.append(cell);
    }
    const list = node.createTBody();
    for (const values of rows) {
        const row = list.insertRow();
        for (const value of values) row.insertCell().textContent = value ?? '—';
    }
    container.replaceChildren(node);
}
const yen = value => value === null ? '不明' : Number(value).toLocaleString('ja-JP') + ' 円';
const bits = record => [record.month, providerNames[record.provider], record.alias, yen(record.amount), stateNames[record.state],
    sourceNames[record.acquisition], record.observed ?? '不明'];
const labels = ['支払月', 'カード会社', '請求単位', '金額', '状態', '取得元', '確認日時'];
async function refresh() {
    const state = await api('state');
    mode = state.mode;
    get('mode').textContent = {
        demo: '架空データでの検証。保存はこの起動中のメモリに限定されます。',
        memory: 'ローカル検証。データはこの起動中のメモリに限定されます。',
        protected: 'Windowsユーザーで暗号化してローカルに保存します。',
    }[mode];
    get('profile-section').hidden = mode === 'demo';
    get('provider-field').hidden = mode === 'demo';
    table(get('current'), labels, state.selected.map(bits));
    for (const summary of state.summaries) {
        const line = document.createElement('p');
        line.textContent = summary.month + ' の既知小計 ' + yen(summary.subtotal_yen)
            + ' / 未取得 ' + summary.missing_providers.map(provider => providerNames[provider]).join('、');
        get('current').append(line);
    }
    const historyRows = [...state.history].sort((a, b) => b.saved.localeCompare(a.saved)).map(record =>
        [...bits(record), record.saved, record.coverage === 'not_available' ? '明細未取得' : record.count, record.notes]);
    table(get('history'), [...labels, '入力・取込日時', '明細', '備考'], historyRows);
}
function clearPreview() {
    pendingToken = null;
    get('preview').hidden = true;
    get('details').replaceChildren();
    get('rows').replaceChildren();
}
function resetProfile() {
    inspected = null;
    get('verified').checked = false;
    get('complete').checked = false;
    get('mapping').replaceChildren();
    get('file-info').textContent = '';
    clearPreview();
}
function choose(files) {
    resetProfile();
    selectedFile = null;
    get('chosen').textContent = '';
    if (files.length !== 1 || !/\.csv$/i.test(files[0].name) || files[0].size < 1 || files[0].size > 10000000) {
        fileInput.value = '';
        notice(errors.CSV_SIZE, true);
        return;
    }
    selectedFile = files[0];
    get('chosen').textContent = selectedFile.name;
    notice('');
}
fileInput.addEventListener('change', () => choose(fileInput.files));
const drop = get('drop');
drop.addEventListener('dragover', event => { event.preventDefault(); drop.classList.add('dragging'); });
drop.addEventListener('dragleave', () => drop.classList.remove('dragging'));
drop.addEventListener('drop', event => {
    event.preventDefault();
    drop.classList.remove('dragging');
    fileInput.value = '';
    choose(event.dataTransfer.files);
});
get('encoding').addEventListener('change', resetProfile);
get('provider').addEventListener('change', () => {
    resetProfile();
    get('month-confirm').checked = false;
    notice('');
});
function changeOperation(value) {
    operation = value;
    clearPreview();
    get('csv-section').hidden = value !== 'csv';
    get('month-field').hidden = value !== 'csv';
    get('state-field').hidden = value === 'csv';
    get('month').required = value === 'manual';
    get('observed').required = value === 'manual';
    get('show-csv').setAttribute('aria-pressed', String(value === 'csv'));
    get('show-manual').setAttribute('aria-pressed', String(value === 'manual'));
    notice('');
}
get('show-csv').addEventListener('click', () => { if (!busy) changeOperation('csv'); });
get('show-manual').addEventListener('click', () => { if (!busy) changeOperation('manual'); });
formElement.addEventListener('input', clearPreview);

const roleLabels = {
    date: '利用日', merchant: '利用先', original: '利用額', payment: '当月支払額',
    month: '支払月', total: '請求単位の公式合計', due: '支払日',
};
async function action(work) {
    if (busy) return;
    busy = true;
    formElement.inert = true;
    try { await work(); }
    catch (error) { notice(errors[error.message] || '入力またはローカル接続を確認してください。', true); }
    finally { busy = false; formElement.inert = false; }
}
get('inspect').addEventListener('click', () => void action(async () => {
    if (!selectedFile) throw new Error('CSV_SIZE');
    resetProfile();
    const data = await api('inspect', selectedFile, true);
    inspected = data;
    const columns = data.headers?.join('、') ?? providerNames[get('provider').value] + 'の確認済み形式';
    get('file-info').textContent = data.encoding + ' / ' + data.count + ' 件 / ' + columns;
    for (const [key, title] of data.headers ? Object.entries(roleLabels) : []) {
        const label = document.createElement('label');
        label.textContent = title;
        const select = document.createElement('select');
        select.id = 'map-' + key;
        select.add(new Option('指定なし', ''));
        for (const name of data.headers) select.add(new Option(name, name));
        select.value = data.suggestedColumns?.[key] ?? '';
        label.append(select);
        get('mapping').append(label);
    }
    notice(data.headers ? '列を割り当て、公式画面と照合してください。' : '支払月・支払日・公式請求額を公式画面と照合してください。');
}));
formElement.addEventListener('submit', event => {
    event.preventDefault();
    void action(async () => {
        clearPreview();
        const time = get('observed').value;
        const form = {
            alias: get('alias').value, month: get('month').value, due: get('due').value, total: get('total').value,
            observed: time ? new Date(time).toISOString() : '', status: get('state').value, note: get('note').value,
            confirmMonth: get('month-confirm').checked, confirmAccount: get('account-confirm').checked,
        };
        let preview;
        if (operation === 'csv') {
            if (!selectedFile) throw new Error('CSV_SIZE');
            let profile;
            if (mode !== 'demo') {
                if (!inspected) throw new Error('CSV_INSPECTION_REQUIRED');
                if (!get('verified').checked) throw new Error('CSV_COLUMN_CONFIRMATION_REQUIRED');
                if (inspected.headers) {
                    const columns = {};
                    for (const key of Object.keys(roleLabels)) {
                        const value = get('map-' + key).value;
                        if (value) columns[key] = value;
                    }
                    profile = { headers: inspected.headers, columns, complete: get('complete').checked };
                }
            }
            preview = await api('csv', selectedFile, true, { form, profile, encoding: get('encoding').value,
                provider: get('provider').value, complete: get('complete').checked });
        } else {
            preview = await api('manual', { form });
        }
        pendingToken = preview.token;
        get('preview').hidden = false;
        get('commit').disabled = !pendingToken;
        const record = preview.record;
        const detail = get('details');
        detail.textContent = '';
        for (const line of [
            bits(record).filter(Boolean).join(' / '),
            '支払日 ' + (record.due ?? '不明') + ' / 合計の出所 ' + (totalNames[record.totalOrigin] ?? '不明'),
            '明細 ' + (record.coverage === 'not_available' ? '未取得' : record.count + ' 件') + ' / 全行の当月支払額 ' + (record.paymentSum === null ? '不明' : record.paymentSum + ' 円'),
            '照合 ' + ({ matched: '一致', mismatch: '不一致（差額 ' + record.reconciliation.difference_yen + ' 円）', not_comparable: '比較不可' }[record.reconciliation.result]),
            record.coverage === 'partial' ? '明細の完全性は未確認です。' : '',
            record.amount < 0 ? '負の請求表示です。' : '',
            record.notes || '',
            preview.encoding ? [preview.encoding, preview.headers?.join('、')].filter(Boolean).join(' / ') : '',
        ]) {
            if (!line) continue;
            const paragraph = document.createElement('p');
            paragraph.textContent = line;
            detail.append(paragraph);
        }
        if (preview.rows.length) table(get('rows'), ['利用日', '利用先（最大30行）', '利用額', '当月支払額'],
            preview.rows.map(row => [row.transaction_date, row.merchant, yen(row.original_amount_yen), yen(row.payment_amount_yen)]));
        const reason = {
            selected: '保存すると、この金額が現在額に反映される見込みです。',
            missing_total: '公式請求額が未入力のため、現在額に反映されません。公式アプリの請求額を確認してください。',
            unknown_observation: '確認日時が不明のため、既存の現在額を維持します。公式アプリで請求額を確認した日時を入力してください。',
            older_observation: '確認日時が現在額の記録より古いため、既存の現在額を維持します。履歴と公式アプリで確認した日時を照合してください。',
            lower_priority: '請求状態または取得方法の優先度が既存の記録より低いため、既存の現在額を維持します。公式アプリの確定状態と履歴の取得方法を確認してください。',
            same_observation: '確認日時と優先度が同じため、既存の現在額を維持します。履歴と今回の確認日時を照合してください。',
            ineligible: '現在額として採用できない記録です。公式請求額と請求単位を確認してください。',
            superseded: '履歴内の別の記録が現在額に採用されます。履歴の確認日時と確定状態を確認してください。',
            duplicate: 'この請求単位・月には同じCSVを取り込み済みです。請求額や確認日時を変更しても再保存できません。',
        }[preview.selectionReason];
        notice(reason);
        if (preview.encoding && pendingToken) {
            const warning = document.createElement('p');
            warning.textContent = '保存前に公式アプリと請求額・確認日時を照合してください。同じCSVの再取込で保存内容を訂正することはできません。修正する場合は取り消して入力し直してください。';
            detail.append(warning);
        }
    });
});
get('commit').addEventListener('click', () => void action(async () => {
    if (!pendingToken) return;
    const result = await api('commit', { token: pendingToken });
    clearPreview();
    notice(result.status === 'duplicate' ? '取り込み済みです。' : mode === 'protected' ? '端末に保存しました。' : 'この起動中の履歴に追加しました。');
    await refresh();
}));
get('cancel').addEventListener('click', () => void action(async () => {
    await api('cancel');
    clearPreview();
    notice('取り消しました。');
}));
void action(refresh);
