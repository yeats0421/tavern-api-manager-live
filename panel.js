import { cancelStatusCheck, eventSource, event_types, getRequestHeaders, isGenerating } from '../../../../script.js';
import { extension_settings } from '../../../extensions.js';
import { oai_settings } from '../../../openai.js';
import * as secrets from '../../../secrets.js';
import { textgenerationwebui_settings } from '../../../textgen-settings.js';

const providerNames = {
    api_key_openai: 'OpenAI',
    api_key_claude: 'Claude / Anthropic',
    api_key_makersuite: 'Gemini / Google AI Studio',
    api_key_vertexai: 'Google Vertex AI',
    vertexai_service_account_json: 'Vertex AI 服务账号',
    api_key_openrouter: 'OpenRouter',
    api_key_custom: '自定义（OpenAI 兼容）',
    api_key_generic: '通用（OpenAI 兼容）',
    api_key_deepseek: 'DeepSeek',
    api_key_siliconflow: 'SiliconFlow / 硅基流动',
    api_key_azure_openai: 'Azure OpenAI',
    api_key_xai: 'xAI / Grok',
    api_key_zai: 'Z.ai / 智谱',
    api_key_moonshot: 'Moonshot / Kimi',
    api_key_minimax: 'MiniMax',
    api_key_novel: 'NovelAI',
    api_key_horde: 'AI Horde',
};

const siteErrors = {
    login: '请登录酒馆后重试。',
    plugin: '站点插件尚未启动。升级后请重启酒馆。',
    site: '站点信息有变化，请重新打开面板后重试。',
    'site-changed': '密钥选用状态有变化，请再点一次导入。',
    settings: '酒馆暂时无法读写站点。',
    key: '酒馆找不到这条站点绑定的密钥。',
    origin: '这把密钥已绑定其他域名。请使用该域名对应的密钥。',
    fields: '请检查站名和 API 地址。自动查余额需要 HTTPS 地址。',
    'key-format': '请检查密钥格式，密钥内应没有空格或换行。',
    'new-key': '请填写这个地址对应的 API 密钥。',
    'key-rejected': '站点没有接受这把密钥，请到站内检查密钥状态。',
    'wallet-unavailable': '站点未返回钱包余额。支持 New API 的站点可检查「允许查询用户额度」。',
    'wallet-forbidden': '站点拒绝了余额查询。请检查该密钥的权限或站点的访问限制。',
    'wallet-timeout': '酒馆连接站点超时。请稍后重试，或点「打开站点」查看钱包。',
    'wallet-dns': '酒馆无法解析站点域名。请检查手机当前的网络或 DNS。',
    'wallet-private-dns': '酒馆解析到了非公网地址。请检查当前 VPN 或 DNS 的解析设置。',
    'wallet-tls': '酒馆无法验证站点的 HTTPS 证书。可以先在浏览器打开该站点查看。',
    'wallet-connect': '酒馆未能连上站点的余额接口。可以点「打开站点」查看钱包。',
    'wallet-web-response': '余额接口返回了网页或跳转。请点「打开站点」查看钱包。',
    'wallet-upstream': '站点的余额接口暂时出错。请稍后重试。',
    rate: '查询太频繁，请稍后重试。',
    network: '查询失败，请稍后重试。',
};

function providerName(key) {
    return providerNames[key] ?? key.replace(/^api_key_/, '').replaceAll('_', ' ').toUpperCase();
}

function element(tag, className, label = '') {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = label;
    return node;
}

function button(label, className = 'tam-button') {
    const node = element('button', className, label);
    node.type = 'button';
    return node;
}

function getCredentials() {
    return Object.entries(secrets.secret_state ?? {}).flatMap(([provider, items]) =>
        (Array.isArray(items) ? items : []).filter(item => typeof item?.id === 'string').map(item => ({
            provider,
            id: item.id,
            label: (typeof item.label === 'string' && item.label.trim()) || '未命名密钥',
            active: item.active === true,
        })),
    );
}

function endpointOrigin(value) {
    try {
        const url = new URL(value);
        return ['http:', 'https:'].includes(url.protocol) ? url.origin : '';
    } catch {
        return '';
    }
}

export function mount({ onUpdate, savedView, message = '' }) {
    const drawer = document.getElementById('rm_api_block');
    if (!drawer || document.getElementById('tam-launcher')) return;
    const lifetime = new AbortController();
    const subscriptions = [];

    const launcher = button('API 与密钥', 'tam-launcher');
    launcher.id = 'tam-launcher';
    launcher.setAttribute('aria-haspopup', 'dialog');
    const title = document.getElementById('title_api');
    if (title?.parentElement === drawer) title.after(launcher);
    else drawer.prepend(launcher);

    const dialog = element('dialog', 'tam-dialog');
    dialog.setAttribute('aria-labelledby', 'tam-title');
    document.body.append(dialog);

    // Static markup. Provider and profile data enter the panel through textContent.
    dialog.innerHTML = `
        <header class="tam-header">
            <h2 id="tam-title">API 与密钥</h2>
            <div class="tam-header-actions">
                <button type="button" class="tam-button tam-update">更新扩展</button>
                <button type="button" class="tam-close" aria-label="关闭">×</button>
            </div>
        </header>
        <nav class="tam-tabs" aria-label="管理类别">
            <button type="button" data-tab="sites" aria-pressed="true">站点</button>
            <button type="button" data-tab="profiles" aria-pressed="false">连接配置</button>
            <button type="button" data-tab="keys" aria-pressed="false">密钥</button>
        </nav>
        <div class="tam-toolbar">
            <input class="tam-search" type="search" aria-label="搜索" autocomplete="off">
            <button type="button" class="tam-button tam-primary"></button>
        </div>
        <div class="tam-provider" hidden>
            <label for="tam-provider-select">服务商</label>
            <select id="tam-provider-select"></select>
            <button type="button" class="tam-button" data-action="manage">打开管理</button>
        </div>
        <p class="tam-status" role="status"></p>
        <form class="tam-site-form" hidden autocomplete="off">
            <label for="tam-site-name">站名</label>
            <input id="tam-site-name" type="text" maxlength="80" placeholder="如常用中转站" required>
            <label for="tam-site-url">API 地址</label>
            <input id="tam-site-url" type="url" maxlength="1024" placeholder="https://站点域名/v1" required>
            <label for="tam-site-key">API 密钥</label>
            <input id="tam-site-key" type="password" maxlength="4096" autocomplete="new-password" autocapitalize="none" spellcheck="false">
            <label for="tam-site-model">默认模型（可选）</label>
            <input id="tam-site-model" type="text" maxlength="240" placeholder="填写模型 ID">
            <label for="tam-site-mode">余额查看方式</label>
            <select id="tam-site-mode">
                <option value="new-api">在酒馆查询（New API）</option>
                <option value="website">打开站点查看</option>
            </select>
            <div class="tam-site-actions">
                <button type="submit" class="tam-button tam-primary">保存站点</button>
                <button type="button" class="tam-button tam-cancel-site">取消</button>
                <button type="button" class="tam-button tam-remove-site" hidden>移除站点</button>
            </div>
        </form>
        <div class="tam-results"></div>
    `;

    const search = dialog.querySelector('.tam-search');
    const list = dialog.querySelector('.tam-results');
    const status = dialog.querySelector('.tam-status');
    const toolbar = dialog.querySelector('.tam-toolbar');
    const primary = toolbar.querySelector('button');
    const updateButton = dialog.querySelector('.tam-update');
    const providerBox = dialog.querySelector('.tam-provider');
    const providerSelect = dialog.querySelector('#tam-provider-select');
    const supportedProviders = Object.values(secrets.SECRET_KEYS ?? {});
    const uniqueProviders = [...new Set(supportedProviders)].sort((a, b) => providerName(a).localeCompare(providerName(b)));
    for (const provider of uniqueProviders) {
        providerSelect.add(new Option(providerName(provider), provider));
    }

    const siteForm = dialog.querySelector('.tam-site-form');
    const siteName = dialog.querySelector('#tam-site-name');
    const siteUrl = dialog.querySelector('#tam-site-url');
    const siteKey = dialog.querySelector('#tam-site-key');
    const siteModel = dialog.querySelector('#tam-site-model');
    const siteMode = dialog.querySelector('#tam-site-mode');
    const removeSite = dialog.querySelector('.tam-remove-site');

    let view = ['sites', 'profiles', 'keys'].includes(savedView?.tab) ? savedView.tab : 'sites';
    let updating = false;
    let pending = null;
    let applyingSite = null;
    let changedView = true;
    let editingSite = null;
    let savingSite = false;
    let sites = [];
    let loadingSites = false;
    let siteLoadVersion = 0;
    let sitesError = '';
    const walletResults = new Map();

    function openNativeKeyManager(provider) {
        if (!supportedProviders.includes(provider)) return;
        // The stock delegated handler opens SillyTavern's own key dialog.
        const trigger = button('', 'manage-api-keys');
        trigger.hidden = true;
        trigger.dataset.key = provider;
        dialog.close();
        document.body.append(trigger);
        trigger.click();
        trigger.remove();
    }

    function switchProfile(profile, select) {
        if (updating || pending || !Array.from(select.options).some(option => option.value === profile.id)) return;
        const spinner = document.getElementById('connection_profile_spinner');
        if (spinner && !spinner.classList.contains('hidden')) {
            status.textContent = '酒馆正在应用连接配置，请稍后再试。';
            return;
        }

        changedView = false;
        status.textContent = '正在应用「' + profile.name + '」…';
        const timeout = window.setTimeout(() => {
            pending = null;
            status.textContent = '未收到酒馆的完成反馈。请查看 API 面板里的连接状态。';
            render();
        }, 15000);
        pending = { id: profile.id, name: profile.name, secretId: profile['secret-id'], timeout };
        render();
        select.value = profile.id;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function showProfiles(query, credentials) {
        const settings = extension_settings.connectionManager;
        const select = document.getElementById('connection_profiles');
        const create = document.getElementById('create_connection_profile');
        primary.disabled = !create || !!pending;
        if (!select || !Array.isArray(settings?.profiles)) {
            list.append(element('p', 'tam-empty', '请先在酒馆扩展面板里启用「Connection Profiles」。'));
            return;
        }

        const keysById = new Map(credentials.map(key => [key.id, key]));
        let matches = 0;
        for (const profile of settings.profiles) {
            if (!profile?.id || typeof profile.name !== 'string') continue;
            const secretId = typeof profile['secret-id'] === 'string' ? profile['secret-id'] : '';
            const key = keysById.get(secretId);
            const origin = endpointOrigin(profile['api-url']);
            const fields = [profile.api, profile.model, origin].filter(value => typeof value === 'string' && value);
            const keyLabel = key?.label ?? (secretId ? '未找到绑定密钥' : '未指定密钥');
            if (![profile.name, ...fields, keyLabel].join(' ').toLocaleLowerCase().includes(query)) continue;
            matches++;
            const selected = profile.id === settings.selectedProfile;
            const row = element('article', 'tam-card');
            const details = element('div', 'tam-card-details');
            details.append(element('h3', '', profile.name), element('p', '', fields.join(' · ')));
            details.append(element('p', 'tam-muted', '密钥 · ' + keyLabel));
            const control = button(pending?.id === profile.id ? '切换中' : selected ? '重新应用' : '切换');
            control.disabled = !!pending || (!!secretId && !key);
            if (selected) details.append(element('span', 'tam-indicator', '当前配置'));
            control.addEventListener('click', () => switchProfile(profile, select));
            row.append(details, control);
            list.append(row);
        }

        if (!matches) {
            list.append(element('p', 'tam-empty', query ? '没有匹配的连接配置。' : '先在酒馆选好 API、模型和密钥，再保存当前连接。'));
        }
    }

    function showKeys(query, credentials) {
        primary.disabled = !providerSelect.options.length || !!pending;
        const matching = credentials.filter(key => [providerName(key.provider), key.provider, key.label]
            .join(' ').toLocaleLowerCase().includes(query));
        const groups = new Map();
        for (const key of matching) {
            if (!groups.has(key.provider)) groups.set(key.provider, []);
            groups.get(key.provider).push(key);
        }
        const ordered = [...groups].sort(([a], [b]) => providerName(a).localeCompare(providerName(b)));

        for (const [provider, keys] of ordered) {
            const row = element('article', 'tam-card');
            const details = element('div', 'tam-card-details');
            details.append(element('h3', '', providerName(provider)));
            for (const key of keys) {
                const label = element('div', 'tam-key-row', key.label);
                if (key.active) label.append(element('span', 'tam-indicator', '已选用'));
                details.append(label);
            }
            const manage = button('管理');
            manage.disabled = !supportedProviders.includes(provider) || !!pending;
            manage.addEventListener('click', () => openNativeKeyManager(provider));
            row.append(details, manage);
            list.append(row);
        }

        if (!matching.length) {
            const empty = credentials.length ? '没有匹配的密钥。' : '还没有可列出的密钥。可以选服务商，打开酒馆的密钥管理。';
            list.append(element('p', 'tam-empty', empty));
        }
    }

    async function siteRequest(path, data = {}) {
        let response;
        try {
            response = await fetch('/api/plugins/tavern-api-wallet' + path, {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify(data),
                signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(path === '/site/wallet' ? 18500 : 16000)]),
            });
        } catch {
            throw new Error(siteErrors.network);
        }
        const payload = await response.json().catch(() => null);
        if (!response.ok || !payload) {
            if (response.status === 404 && path === '/site/connection') {
                throw new Error('当前后端版本还没有导入接口，请先补装新版站点服务端。');
            }
            const code = response.status === 404 ? 'plugin' : payload?.code;
            if (code === 'wallet-upstream' && Number.isInteger(payload?.upstreamStatus)
                && payload.upstreamStatus >= 500 && payload.upstreamStatus <= 599) {
                throw new Error('站点的余额接口暂时出错（HTTP ' + payload.upstreamStatus + '）。');
            }
            throw new Error(Object.hasOwn(siteErrors, code) ? siteErrors[code] : siteErrors.network);
        }
        return payload;
    }

    async function loadSites() {
        const version = ++siteLoadVersion;
        loadingSites = true;
        sitesError = '';
        render();
        try {
            const result = await siteRequest('/sites');
            if (version === siteLoadVersion) sites = result.sites ?? [];
        } catch (error) {
            if (version === siteLoadVersion) sitesError = error.message;
        } finally {
            if (version === siteLoadVersion) {
                loadingSites = false;
                render();
            }
        }
    }

    function closeForm() {
        siteForm.hidden = true;
        siteKey.value = '';
        editingSite = null;
    }

    function openForm(site = null) {
        if (updating || savingSite) return;
        editingSite = site;
        siteName.value = site?.name ?? '';
        siteUrl.value = site?.apiUrl ?? '';
        siteKey.value = '';
        siteModel.value = site?.model ?? '';
        siteKey.required = !site?.hasKey;
        siteKey.placeholder = site?.hasKey ? '留空保留当前密钥' : '粘贴该站的 API 密钥';
        siteMode.value = site?.mode ?? 'new-api';
        removeSite.hidden = !site;
        siteForm.hidden = false;
        status.textContent = '';
        render();
        siteName.focus();
    }

    async function refreshWallet(site) {
        if (walletResults.get(site.id)?.loading) return;
        const lookup = { loading: true, apiUrl: site.apiUrl };
        walletResults.set(site.id, lookup);
        render();
        try {
            const body = await siteRequest('/site/wallet', { id: site.id, apiUrl: site.apiUrl });
            if (!Number.isFinite(body.amount) || typeof body.unit !== 'string') throw new Error(siteErrors.network);
            if (walletResults.get(site.id) !== lookup) return;
            const format = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: body.raw ? 0 : 6 });
            walletResults.set(site.id, {
                apiUrl: site.apiUrl,
                amount: format.format(body.amount) + ' ' + body.unit,
                checkedAt: new Date(),
            });
        } catch (error) {
            if (walletResults.get(site.id) !== lookup) return;
            walletResults.set(site.id, { apiUrl: site.apiUrl, error: error.message });
        }
        render();
    }

    function getConnectionControls(api) {
        const custom = api === 'custom';
        const nodes = {
            api: document.getElementById('main_api'),
            source: document.getElementById(custom ? 'chat_completion_source' : 'textgen_type'),
            url: document.getElementById(custom ? 'custom_api_url_text' : 'generic_api_url_text'),
            key: document.getElementById(custom ? 'api_key_custom' : 'api_key_generic'),
        };
        if (api !== 'custom' && api !== 'generic' || Object.values(nodes).some(node => !node)) {
            throw new Error('当前酒馆没有找到对应的 API 设置。');
        }
        return { ...nodes, mainValue: custom ? 'openai' : 'textgenerationwebui', custom };
    }

    function setNativeInput(input, value, event) {
        input.value = value;
        input.dispatchEvent(new Event(event, { bubbles: true }));
    }

    async function selectSiteKey(request, binding, urlInput, oldUrl) {
        try {
            return await siteRequest('/site/connection', {
                ...request,
                activate: true,
                expectedKeyId: binding.keyId,
                expectedActiveKeyId: binding.activeKeyId,
            });
        } catch (error) {
            // A request may have reached the server even if its response was lost.
            const verified = await siteRequest('/site/connection', request).catch(() => null);
            if (verified?.keyId === binding.keyId && verified.activeKeyId === binding.keyId) return verified;
            if (verified && verified.activeKeyId === binding.activeKeyId) {
                setNativeInput(urlInput, oldUrl, 'input');
                throw error;
            }
            throw new Error('暂时无法确认选中的密钥，目标连接地址已留空。重新点「导入当前配置」即可再试。');
        }
    }

    async function applySite(site) {
        if (applyingSite || updating || pending || savingSite) return;
        if (isGenerating()) {
            status.textContent = '等当前回复生成完再导入。';
            return;
        }
        applyingSite = site.id;
        status.textContent = '正在导入「' + site.name + '」…';
        render();

        try {
            const request = { id: site.id, apiUrl: site.apiUrl };
            const binding = await siteRequest('/site/connection', request);
            const controls = getConnectionControls(binding.api);
            if (typeof binding.keyId !== 'string' || !binding.keyId || binding.apiUrl !== site.apiUrl) {
                throw new Error(siteErrors.site);
            }
            if (controls.key.value.trim()) throw new Error('当前 API 输入框还有未保存的密钥，请先保存或清空。');

            const originalUrl = controls.url.value;
            const changingOrigin = endpointOrigin(originalUrl) !== endpointOrigin(binding.apiUrl);
            const customHeaders = oai_settings.custom_include_headers?.trim() ?? '';
            if (controls.custom && customHeaders && (changingOrigin || /authorization|api[-_]?key/i.test(customHeaders))) {
                throw new Error('当前自定义请求头可能带有原站凭据。请先在酒馆 API 设置里保存并清空这些请求头。');
            }
            if (isGenerating()) throw new Error('等当前回复生成完再导入。');
            const spinner = document.getElementById('connection_profile_spinner');
            if (spinner && !spinner.classList.contains('hidden')) throw new Error('酒馆正在应用连接配置，请稍后再试。');

            // Leave the target connector disconnected during the server-side key change.
            // Native source selectors can immediately trigger an outbound status request.
            cancelStatusCheck('Switching API site');
            setNativeInput(controls.url, '', 'input');
            const selected = await selectSiteKey(request, binding, controls.url, originalUrl);
            if (selected.apiUrl !== binding.apiUrl || selected.activeKeyId !== binding.keyId) {
                throw new Error('未能确认站点密钥。请重新导入。');
            }

            await secrets.readSecretState?.();
            if (controls.custom && (selected.model || changingOrigin)) {
                const model = document.getElementById('custom_model_id');
                if (model) setNativeInput(model, selected.model ?? '', 'input');
            } else if (!controls.custom && (selected.model || changingOrigin)) {
                textgenerationwebui_settings.generic_model = selected.model ?? '';
            }
            setNativeInput(controls.url, selected.apiUrl, 'input');
            const profiles = document.getElementById('connection_profiles');
            if (profiles?.value) setNativeInput(profiles, '', 'change');
            if (controls.api.value !== controls.mainValue) setNativeInput(controls.api, controls.mainValue, 'change');
            setNativeInput(controls.source, binding.api, 'change');
            status.textContent = '已把「' + site.name + '」导入当前连接。';
        } catch (error) {
            status.textContent = error.message;
        } finally {
            applyingSite = null;
            render();
        }
    }

    function showSites(query) {
        primary.disabled = savingSite || !!applyingSite || !siteForm.hidden;
        if (!siteForm.hidden) return;
        if (sitesError) {
            const retry = button('重试');
            retry.addEventListener('click', loadSites);
            list.append(element('p', 'tam-empty', sitesError), retry);
            return;
        }
        if (!sites.length) {
            const message = loadingSites ? '正在读取站点…' : '点「添加站点」，填写名称、API 地址和对应密钥。';
            list.append(element('p', 'tam-empty', message));
            return;
        }

        const matching = sites.filter(site => [site.name, site.apiUrl, site.keyLabel].join(' ').toLocaleLowerCase().includes(query));
        for (const site of matching) {
            const row = element('article', 'tam-card tam-site-card');
            const details = element('div', 'tam-card-details');
            details.append(element('h3', '', site.name), element('p', 'tam-site-url', site.apiUrl));
            details.append(element('p', 'tam-muted', site.hasKey ? '密钥 · ' + (site.keyLabel || '已保存') : '待绑定密钥'));
            if (site.model) details.append(element('p', 'tam-muted', '模型 · ' + site.model));
            if (site.linked) details.append(element('span', 'tam-indicator', '来自连接配置'));

            const cached = walletResults.get(site.id);
            const result = cached?.apiUrl === site.apiUrl ? cached : null;
            if (result?.amount) {
                const time = result.checkedAt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
                details.append(element('p', 'tam-wallet-amount', result.amount), element('p', 'tam-muted', '钱包余额 · ' + time));
            } else if (result?.error) {
                details.append(element('p', 'tam-muted', result.error));
            }

            const controls = element('div', 'tam-site-actions');
            const apply = button(applyingSite === site.id ? '导入中…' : '导入当前配置', 'tam-button tam-primary');
            apply.disabled = !site.hasKey || !!applyingSite || !!pending;
            apply.addEventListener('click', () => void applySite(site));
            controls.append(apply);
            if (site.mode === 'new-api') {
                const refresh = button(result?.loading ? '查询中' : '查余额');
                refresh.disabled = !site.hasKey || !!result?.loading;
                refresh.addEventListener('click', () => refreshWallet(site));
                controls.append(refresh);
            }
            const origin = endpointOrigin(site.apiUrl);
            if (origin) {
                const open = button('打开站点');
                open.addEventListener('click', () => window.open(origin, '_blank', 'noopener,noreferrer'));
                controls.append(open);
            }
            if (!site.linked) {
                const edit = button('编辑');
                edit.addEventListener('click', () => openForm(site));
                controls.append(edit);
            }
            row.append(details, controls);
            list.append(row);
        }
        if (!matching.length) list.append(element('p', 'tam-empty', '没有匹配的站点。'));
    }

    siteForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (savingSite) return;
        savingSite = true;
        const currentId = editingSite?.id ?? '';
        const submit = siteForm.querySelector('button');
        submit.disabled = true;
        status.textContent = '正在保存站点…';
        try {
            const pendingSave = siteRequest('/site/save', {
                id: currentId,
                name: siteName.value,
                apiUrl: siteUrl.value,
                key: siteKey.value,
                model: siteModel.value,
                mode: siteMode.value,
            });
            siteKey.value = '';
            const saved = await pendingSave;
            walletResults.delete(saved.site.id);
            status.textContent = '已保存「' + saved.site.name + '」。';
            closeForm();
            await loadSites();
            await secrets.readSecretState?.();
        } catch (error) {
            status.textContent = error.message;
        } finally {
            submit.disabled = false;
            savingSite = false;
            render();
        }
    });

    dialog.querySelector('.tam-cancel-site').addEventListener('click', () => {
        if (savingSite) return;
        closeForm();
        status.textContent = '';
        render();
    });
    removeSite.addEventListener('click', async () => {
        if (savingSite || !editingSite) return;
        if (!window.confirm('移除「' + editingSite.name + '」的站点记录？密钥会保留在酒馆的密钥列表里。')) return;
        savingSite = true;
        removeSite.disabled = true;
        try {
            const id = editingSite.id;
            await siteRequest('/site/remove', { id });
            walletResults.delete(id);
            status.textContent = '已移除站点。';
            closeForm();
            await loadSites();
        } catch (error) {
            status.textContent = error.message;
        } finally {
            savingSite = false;
            removeSite.disabled = false;
            render();
        }
    });

    function render() {
        if (!dialog.open) return;
        updateButton.disabled = updating || !!pending || !!applyingSite || savingSite || !siteForm.hidden;
        dialog.querySelector('.tam-close').disabled = !!applyingSite;
        toolbar.inert = updating || !!applyingSite;
        list.inert = updating || !!applyingSite;
        const isProfiles = view === 'profiles';
        if (changedView) {
            for (const tab of dialog.querySelectorAll('[data-tab]')) {
                tab.setAttribute('aria-pressed', String(tab.dataset.tab === view));
            }
            primary.textContent = { sites: '添加站点', profiles: '保存当前', keys: '添加密钥' }[view];
            search.placeholder = { sites: '搜索站名或地址', profiles: '搜索配置、模型或服务商', keys: '搜索服务商或密钥标签' }[view];
            providerBox.hidden = true;
            changedView = false;
        }
        list.replaceChildren();
        list.hidden = view === 'sites' && !siteForm.hidden;
        const query = search.value.trim().toLocaleLowerCase();
        const credentials = getCredentials();
        if (isProfiles) showProfiles(query, credentials);
        else if (view === 'keys') showKeys(query, credentials);
        else showSites(query);
    }

    for (const tab of dialog.querySelectorAll('[data-tab]')) {
        tab.addEventListener('click', () => {
            if (applyingSite || view === tab.dataset.tab) return;
            closeForm();
            view = tab.dataset.tab;
            changedView = true;
            if (!pending) status.textContent = '';
            search.value = '';
            if (view === 'sites') void loadSites();
            else render();
        });
    }

    launcher.addEventListener('click', () => {
        if (dialog.open) return;
        if (!pending) status.textContent = '';
        dialog.showModal();
        if (view === 'sites') void loadSites();
        else render();
        dialog.querySelector('.tam-close').focus();
    });
    dialog.querySelector('.tam-close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('cancel', event => {
        if (applyingSite) event.preventDefault();
    });
    dialog.addEventListener('close', closeForm);
    updateButton.addEventListener('click', onUpdate);
    search.addEventListener('input', render);
    primary.addEventListener('click', () => {
        if (view === 'sites') {
            openForm();
            return;
        }
        if (view === 'keys') {
            providerBox.hidden = !providerBox.hidden;
            if (!providerBox.hidden) providerSelect.focus();
            return;
        }
        const create = document.getElementById('create_connection_profile');
        if (!create) return;
        dialog.close();
        create.click();
    });
    providerBox.querySelector('button').addEventListener('click', () => {
        if (!pending) openNativeKeyManager(providerSelect.value);
    });

    const updateEvents = [
        'CONNECTION_PROFILE_CREATED', 'CONNECTION_PROFILE_UPDATED', 'CONNECTION_PROFILE_DELETED',
        'SECRET_WRITTEN', 'SECRET_EDITED', 'SECRET_DELETED', 'SECRET_ROTATED',
    ];
    function listen(name, listener) {
        const event = event_types[name];
        if (!event) return;
        eventSource.on(event, listener);
        subscriptions.push([event, listener]);
    }
    for (const name of updateEvents) {
        listen(name, () => {
            if (dialog.open && view === 'sites') void loadSites();
            else render();
        });
    }
    listen('CONNECTION_PROFILE_LOADED', name => {
        if (pending && name === pending.name && extension_settings.connectionManager?.selectedProfile === pending.id) {
            window.clearTimeout(pending.timeout);
            const keyMatched = !pending.secretId || getCredentials().some(key => key.id === pending.secretId && key.active);
            status.textContent = keyMatched
                ? '已应用「' + pending.name + '」。'
                : '酒馆已加载配置，关联密钥未选用。请在 API 面板核对。';
            pending = null;
        }
        render();
    });

    if (savedView?.open) {
        search.value = savedView.query ?? '';
        dialog.showModal();
        status.textContent = message;
        if (view === 'sites') void loadSites();
        else render();
    }

    return {
        snapshot: () => ({ open: dialog.open, tab: view, query: search.value }),
        setUpdating(value, text) {
            updating = value;
            status.textContent = text;
            updateButton.textContent = value ? '更新中…' : '更新扩展';
            render();
        },
        unmount() {
            lifetime.abort();
            if (pending) window.clearTimeout(pending.timeout);
            for (const [event, listener] of subscriptions) eventSource.removeListener(event, listener);
            if (dialog.open) dialog.close();
            dialog.remove();
            launcher.remove();
        },
    };
}
