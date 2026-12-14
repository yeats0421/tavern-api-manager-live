import { getRequestHeaders } from '../../../../script.js';

const folderName = decodeURIComponent(new URL('.', import.meta.url).pathname.split('/').at(-2));
let active;
let starting;
let updating = false;
let loadedRevision;

function assetUrl(path, version) {
    const url = new URL(path, import.meta.url);
    url.searchParams.set('version', version);
    return url.href;
}

async function loadAssets(version) {
    const style = document.createElement('link');
    style.rel = 'stylesheet';
    style.href = assetUrl('style.css', version);
    style.media = 'not all';
    const ready = new Promise((resolve, reject) => {
        style.addEventListener('load', resolve, { once: true });
        style.addEventListener('error', () => reject(new Error('新版样式加载失败。')), { once: true });
    });
    document.head.append(style);
    try {
        const [panel] = await Promise.all([import(assetUrl('panel.js', version)), ready]);
        if (typeof panel.mount !== 'function') throw new Error('新版面板缺少加载入口。');
        return { panel, style };
    } catch (error) {
        style.remove();
        throw error;
    }
}

function replacePanel(next, savedView, message) {
    const previous = active;
    previous?.ui.unmount();
    try {
        next.style.media = 'all';
        const ui = next.panel.mount({ onUpdate: update, savedView, message });
        if (!ui) throw new Error('请在扩展管理里停用旧版「API 与密钥」。');
        active = { ...next, ui };
        previous?.style.remove();
    } catch (error) {
        next.style.remove();
        if (previous) {
            previous.ui = previous.panel.mount({ onUpdate: update, savedView });
        }
        throw error;
    }
}

async function update() {
    if (updating || !active) return;
    updating = true;
    active.ui.setUpdating(true, '正在检查 Git 更新…');
    try {
        const discovery = await fetch('/api/extensions/discover', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
        if (!discovery.ok) throw new Error('酒馆未能读到扩展信息。');
        const extensions = await discovery.json();
        const installed = extensions.find(item => item.name === 'third-party/' + folderName);
        if (!installed) throw new Error('酒馆没有找到这个扩展。');
        const response = await fetch('/api/extensions/update', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ extensionName: folderName, global: installed.type === 'global' }),
            signal: AbortSignal.timeout(60000),
        });
        if (!response.ok) throw new Error('更新失败，请检查 Git 仓库连接后重试。');
        const result = await response.json();
        if (typeof result.shortCommitHash !== 'string' || !/^[a-f0-9]{7,40}$/i.test(result.shortCommitHash)) {
            throw new Error('酒馆未返回可识别的版本。');
        }
        if (loadedRevision === result.shortCommitHash) {
            active.ui.setUpdating(false, '已经是最新版本。');
            return;
        }

        const next = await loadAssets(result.shortCommitHash + '-' + Date.now());
        const savedView = active.ui.snapshot();
        const message = result.isUpToDate && !loadedRevision ? '已经是最新版本。' : '已更新扩展（' + result.shortCommitHash + '）。';
        replacePanel(next, savedView, message);
        loadedRevision = result.shortCommitHash;
    } catch (error) {
        active?.ui.setUpdating(false, error.message || '更新失败，请重试。');
    } finally {
        updating = false;
    }
}

export function activate() {
    starting ??= (async () => {
        const manifest = await fetch(assetUrl('manifest.json', Date.now()), { cache: 'no-store' });
        if (!manifest.ok) throw new Error('扩展清单读取失败。');
        const build = await manifest.json();
        const assets = await loadAssets(build.version + '-' + Date.now());
        replacePanel(assets);
    })().catch(error => {
        starting = null;
        console.error('API 与密钥扩展启动失败', error);
    });
    return starting;
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => void activate(), { once: true });
} else {
    void activate();
}
