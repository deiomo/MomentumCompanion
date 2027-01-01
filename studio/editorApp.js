// Momentum Companion Master Studio & God-Mode Editor Controller.
// Designed specifically for zero-code visual editing, live testing, and 1-click file/folder export.

import {
    MASTER_CONFIG,
    FACTORY_MASTER_CONFIG,
    applyMasterConfig,
    computeMasterDiff,
    deepClone,
    deepMerge,
    serializeMasterConfigSource,
    parseMasterOverridesFromSource,
    applyMasterVisualStyles,
} from '../modules/masterConfig.js';
import { STUDIO_SECTIONS } from './editorSchema.js';
import { buildZipBlob } from './zipWriter.js';
import {
    GodModeSandbox,
    SCENARIO_PRESETS,
    BATTLE_CLASSES,
    PARTY_BUFFS,
    NSFW_PARTY_BUFFS,
    PARTY_DEBUFFS,
    NSFW_PARTY_DEBUFFS,
    ENEMY_STATUSES,
    NSFW_ENEMY_STATUSES,
    STAT_KEYS,
    STAT_LABELS,
    STAT_BUILDS,
    STAT_BUILD_LABELS,
    MIN_STAT_VALUE,
    statBudgetForLv,
    maxStatForLv,
    unspentStatPoints,
    detectStatBuild,
    describeMemberBuildTraits,
    innateDefMitigation,
    defGuardMultiplier,
    spdDefenseMomentumBonus,
    spdFleeBonus,
    memberEffectiveStats,
    memberFightPower,
    getMemberLv,
    buildShopView,
    PROMPT_SECTION_DEFS,
    RULE_PHASES,
    getPromptSectionDefaults,
    buildDefaultTrackerInstructions,
    rulePhases,
    triggerEncounter,
    triggerDefense,
    triggerResult,
} from './sandboxEngine.js';
import { STATUS_INFO } from '../modules/engine/rules.js';

const STORAGE_DRAFT_KEY = 'momentum_master_studio_draft_v1';
const STORAGE_SNAPSHOTS_KEY = 'momentum_master_studio_snapshots_v1';

// ---------- Path Helpers ----------

function getByPath(obj, path) {
    const parts = String(path).split('.');
    let cur = obj;
    for (const p of parts) {
        if (cur == null) return undefined;
        cur = cur[p];
    }
    return cur;
}

function setByPath(obj, path, value) {
    const parts = String(path).split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
        const k = parts[i];
        if (cur[k] == null || typeof cur[k] !== 'object') cur[k] = {};
        cur = cur[k];
    }
    cur[parts[parts.length - 1]] = value;
}

function valuesEqual(a, b) {
    if (Object.is(a, b)) return true;
    if (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-6) return true;
    return JSON.stringify(a) === JSON.stringify(b);
}

function countDiffLeaves(diffObj) {
    if (!diffObj || typeof diffObj !== 'object') return 0;
    if (Array.isArray(diffObj)) return 1;
    let total = 0;
    for (const v of Object.values(diffObj)) {
        if (v && typeof v === 'object' && !Array.isArray(v)) total += countDiffLeaves(v);
        else total += 1;
    }
    return total;
}

function el(tag, className = '', text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

// ---------- Studio State ----------

const state = {
    activeSection: 'overview',
    searchQuery: '',
    onlyModified: false,
    promptSubTab: 'core', // core | length | tracker | gates
    flavorSubTab: 'ui', // ui | sfw | nsfw | statuses
    statusSearch: '',
    nsfwSearch: '',
    visualSkinTab: 'classic', // classic | slate | duskfall
    fxRimThemeTab: 'classic',
    godSubTab: 'party', // party | battle | codex | xray
    previewMode: 'normal', // normal | wide | collapsed
    benchResult: null,
    dirHandle: null,
    folderName: '',
    history: [],
    future: [],
    config: deepClone(MASTER_CONFIG),
};

const sandbox = new GodModeSandbox();
let toastTimer = null;
let historyTimer = null;

function showToast(message) {
    let node = document.querySelector('.mcs-toast');
    if (!node) {
        node = el('div', 'mcs-toast');
        document.body.appendChild(node);
    }
    node.textContent = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.remove(), 2800);
}

// ---------- Configuration Sync & Undo/Redo ----------

function loadSavedDraft() {
    try {
        const raw = localStorage.getItem(STORAGE_DRAFT_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
            state.config = deepMerge(FACTORY_MASTER_CONFIG, parsed);
            applyMasterConfig(parsed);
        }
    } catch {
        // Ignore malformed localStorage
    }
}

function saveDraftDebounced() {
    try {
        const diff = computeMasterDiff(state.config, FACTORY_MASTER_CONFIG) ?? {};
        localStorage.setItem(STORAGE_DRAFT_KEY, JSON.stringify(diff));
    } catch {
        // Ignore quota issues
    }
}

function pushUndoSnapshot(prevClone) {
    clearTimeout(historyTimer);
    if (!state._pendingPrev) state._pendingPrev = prevClone;
    historyTimer = setTimeout(() => {
        if (state._pendingPrev) {
            state.history.push(state._pendingPrev);
            if (state.history.length > 50) state.history.shift();
            state.future = [];
            state._pendingPrev = null;
            updateTopBarIndicators();
        }
    }, 260);
}

function commitConfigUpdate(mutator, { reRenderMain = false, reloadScenario = false } = {}) {
    const before = deepClone(state.config);
    mutator(state.config);
    pushUndoSnapshot(before);
    const diff = computeMasterDiff(state.config, FACTORY_MASTER_CONFIG) ?? {};
    applyMasterConfig(diff);
    applyMasterVisualStyles(document);
    saveDraftDebounced();
    if (reloadScenario) sandbox.loadScenario(sandbox.scenario);
    else {
        sandbox.syncAmbientFx();
        renderDock();
    }
    updateTopBarIndicators();
    updateSidebarBadges();
    if (reRenderMain) renderMainPane();
}

function undo() {
    if (!state.history.length) return;
    state.future.push(deepClone(state.config));
    state.config = state.history.pop();
    const diff = computeMasterDiff(state.config, FACTORY_MASTER_CONFIG) ?? {};
    applyMasterConfig(diff);
    applyMasterVisualStyles(document);
    saveDraftDebounced();
    renderAll();
    showToast('Undid last change');
}

function redo() {
    if (!state.future.length) return;
    state.history.push(deepClone(state.config));
    state.config = state.future.pop();
    const diff = computeMasterDiff(state.config, FACTORY_MASTER_CONFIG) ?? {};
    applyMasterConfig(diff);
    applyMasterVisualStyles(document);
    saveDraftDebounced();
    renderAll();
    showToast('Redid change');
}

// ---------- File Import / Export / Direct Folder Save ----------

function getEmbeddedMasterConfigTemplate() {
    return globalThis.__MOMENTUM_RAW_SOURCES__?.['modules/masterConfig.js'] || '';
}

function getEmbeddedManifestTemplate() {
    try {
        return JSON.parse(globalThis.__MOMENTUM_RAW_MANIFEST__ || '{}');
    } catch {
        return {
            display_name: 'Momentum Companion',
            loading_order: 10,
            requires: [],
            optional: [],
            js: 'index.js',
            css: 'style.css',
            author: 'deiomo',
            version: '1.1.1',
            generate_interceptor: 'momentumInterceptor',
        };
    }
}

function buildExportedMasterConfigJs() {
    const diff = computeMasterDiff(state.config, FACTORY_MASTER_CONFIG) ?? {};
    const template = getEmbeddedMasterConfigTemplate();
    if (template) return serializeMasterConfigSource(template, diff);
    return `export const MASTER_OVERRIDES = ${JSON.stringify(diff, null, 4)};\n`;
}

function buildExportedManifestJson() {
    const base = getEmbeddedManifestTemplate();
    const m = state.config.manifest || {};
    const merged = {
        ...base,
        display_name: m.display_name || base.display_name || 'Momentum Companion',
        version: m.version || base.version || '1.1.1',
        author: m.author || base.author || 'deiomo',
        loading_order: Number(m.loading_order ?? base.loading_order ?? 10),
    };
    return JSON.stringify(merged, null, 4) + '\n';
}

function buildHowToApplyReadme() {
    const diff = computeMasterDiff(state.config, FACTORY_MASTER_CONFIG) ?? {};
    const count = countDiffLeaves(diff);
    return [
        'MOMENTUM COMPANION — MASTER EDITOR EXPORT',
        '=========================================',
        `Exported at: ${new Date().toLocaleString()}`,
        `Active customizations: ${count}`,
        '',
        'HOW TO APPLY THESE CHANGES (NO CODING NEEDED):',
        '',
        'Option A — Local SillyTavern Folder:',
        '1. Open your MomentumCompanion extension folder on your computer.',
        '2. Drag and replace `manifest.json` and the `modules` folder (`modules/masterConfig.js`) inside it.',
        '3. Refresh SillyTavern in your browser — every tweak is now live!',
        '',
        'Option B — Updating GitHub Directly in Your Web Browser:',
        '1. Go to https://github.com/deiomo/MomentumCompanion',
        '2. Open the `modules` folder, click "Add file" -> "Upload files", and drop `masterConfig.js` in.',
        '3. (If you changed the version number) also upload `manifest.json` to the main repo folder.',
        '4. Click "Commit changes". Everyone who updates the extension will get your new refinements!',
        '',
    ].join('\n');
}

function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2500);
}

function downloadZipBundle() {
    const zipBlob = buildZipBlob([
        { path: 'modules/masterConfig.js', content: buildExportedMasterConfigJs() },
        { path: 'manifest.json', content: buildExportedManifestJson() },
        { path: 'HOW-TO-APPLY.txt', content: buildHowToApplyReadme() },
    ]);
    const ver = (state.config.manifest?.version || 'custom').replace(/[^a-zA-Z0-9._-]/g, '');
    downloadBlob(zipBlob, `MomentumCompanion-v${ver}-Updated.zip`);
    showToast('Downloaded MomentumCompanion-Updated.zip!');
}

function downloadSingleMasterConfig() {
    const blob = new Blob([buildExportedMasterConfigJs()], { type: 'text/javascript;charset=utf-8' });
    downloadBlob(blob, 'masterConfig.js');
    showToast('Downloaded masterConfig.js (drop into modules/ folder)!');
}

function downloadPresetJson() {
    const diff = computeMasterDiff(state.config, FACTORY_MASTER_CONFIG) ?? {};
    const payload = {
        format: 'momentum-master-preset-v1',
        exportedAt: new Date().toISOString(),
        overrides: diff,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    downloadBlob(blob, 'momentum-studio-preset.json');
    showToast('Exported JSON preset!');
}

async function importTextContent(filename, text) {
    const lower = filename.toLowerCase();
    if (lower.endsWith('masterconfig.js')) {
        const parsed = parseMasterOverridesFromSource(text);
        if (!parsed) throw new Error('Could not find MASTER_OVERRIDES block in masterConfig.js');
        commitConfigUpdate((cfg) => {
            const next = deepMerge(FACTORY_MASTER_CONFIG, parsed);
            Object.assign(cfg, next);
        }, { reRenderMain: true, reloadScenario: true });
        showToast(`Loaded ${countDiffLeaves(parsed)} tweaks from masterConfig.js!`);
        return true;
    }
    if (lower.endsWith('manifest.json')) {
        const m = JSON.parse(text);
        commitConfigUpdate((cfg) => {
            if (m.display_name) cfg.manifest.display_name = m.display_name;
            if (m.version) cfg.manifest.version = m.version;
            if (m.author) cfg.manifest.author = m.author;
            if (Number.isFinite(m.loading_order)) cfg.manifest.loading_order = m.loading_order;
        }, { reRenderMain: true });
        showToast(`Loaded manifest.json (v${m.version || '?'})`);
        return true;
    }
    if (lower.endsWith('.json')) {
        const data = JSON.parse(text);
        const overrides = data.overrides && typeof data.overrides === 'object' ? data.overrides : data;
        commitConfigUpdate((cfg) => {
            const next = deepMerge(FACTORY_MASTER_CONFIG, overrides);
            Object.assign(cfg, next);
        }, { reRenderMain: true, reloadScenario: true });
        showToast('Imported preset JSON!');
        return true;
    }
    return false;
}

async function openExtensionFolderDirect() {
    if (typeof window.showDirectoryPicker !== 'function') {
        document.getElementById('mcs-hidden-file-input')?.click();
        return;
    }
    try {
        const dir = await window.showDirectoryPicker({ mode: 'readwrite' });
        state.dirHandle = dir;
        state.folderName = dir.name;
        let loadedAny = false;
        try {
            const manifestHandle = await dir.getFileHandle('manifest.json');
            const manifestFile = await manifestHandle.getFile();
            await importTextContent('manifest.json', await manifestFile.text());
            loadedAny = true;
        } catch { /* optional */ }
        try {
            const modDir = await dir.getDirectoryHandle('modules');
            const mcHandle = await modDir.getFileHandle('masterConfig.js');
            const mcFile = await mcHandle.getFile();
            await importTextContent('masterConfig.js', await mcFile.text());
            loadedAny = true;
        } catch { /* fresh repo without overrides yet */ }
        updateTopBarIndicators();
        renderMainPane();
        showToast(loadedAny ? `Connected folder "${dir.name}"!` : `Connected "${dir.name}" (ready for 1-click Save)`);
    } catch (err) {
        if (err?.name !== 'AbortError') showToast(`Could not open folder: ${err.message}`);
    }
}

async function saveDirectlyToFolder() {
    if (typeof window.showDirectoryPicker !== 'function') {
        openExportModal();
        return;
    }
    try {
        if (!state.dirHandle) {
            state.dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
            state.folderName = state.dirHandle.name;
        }
        const dir = state.dirHandle;
        const manifestHandle = await dir.getFileHandle('manifest.json', { create: true });
        const mw = await manifestHandle.createWritable();
        await mw.write(buildExportedManifestJson());
        await mw.close();

        const modDir = await dir.getDirectoryHandle('modules', { create: true });
        const mcHandle = await modDir.getFileHandle('masterConfig.js', { create: true });
        const mcw = await mcHandle.createWritable();
        await mcw.write(buildExportedMasterConfigJs());
        await mcw.close();

        updateTopBarIndicators();
        showToast(`Saved directly into "${dir.name}"! Refresh SillyTavern to test.`);
    } catch (err) {
        if (err?.name !== 'AbortError') showToast(`Folder save failed: ${err.message}`);
    }
}

// ---------- Field Control Renderer ----------

function createFieldNode(field) {
    const curVal = getByPath(state.config, field.path);
    const facVal = getByPath(FACTORY_MASTER_CONFIG, field.path);
    const modified = !valuesEqual(curVal, facVal);

    if (state.onlyModified && !modified) return null;
    if (state.searchQuery) {
        const q = state.searchQuery.toLowerCase();
        const hay = `${field.label} ${field.help || ''} ${field.path}`.toLowerCase();
        if (!hay.includes(q)) return null;
    }

    const box = el('div', `mcs-field${modified ? ' is-modified' : ''}`);
    const top = el('div', 'mcs-field-top');
    top.append(el('span', 'mcs-field-label', field.label));

    const badges = el('div', 'mcs-field-badges');
    if (modified) {
        badges.append(el('span', 'mcs-mod-tag', 'EDITED'));
        const rst = el('button', 'mcs-reset-link', '↺ Reset');
        rst.type = 'button';
        rst.title = `Restore factory default (${JSON.stringify(facVal)})`;
        rst.addEventListener('click', () => {
            commitConfigUpdate((cfg) => setByPath(cfg, field.path, deepClone(facVal)), { reRenderMain: true });
        });
        badges.append(rst);
    }
    top.append(badges);
    box.append(top);

    const syncModifiedStyle = (nextVal) => {
        const isMod = !valuesEqual(nextVal, facVal);
        box.classList.toggle('is-modified', isMod);
    };

    if (field.type === 'toggle') {
        const row = el('div', 'mcs-toggle-row');
        const help = el('span', 'mcs-field-help', field.help || '');
        const sw = el('label', 'mcs-switch');
        const inp = document.createElement('input');
        inp.type = 'checkbox';
        inp.checked = Boolean(curVal);
        inp.addEventListener('change', () => {
            commitConfigUpdate((cfg) => setByPath(cfg, field.path, inp.checked), { reRenderMain: true });
        });
        sw.append(inp, el('span', 'mcs-switch-track'));
        row.append(help, sw);
        box.append(row);
        return box;
    }

    if (field.help) box.append(el('div', 'mcs-field-help', field.help));

    if (field.type === 'slider') {
        const scale = field.scale || 1;
        const row = el('div', 'mcs-slider-row');
        const range = document.createElement('input');
        range.type = 'range';
        range.className = 'mcs-range';
        range.min = String(field.min ?? 0);
        range.max = String(field.max ?? 100);
        range.step = String(field.step ?? 1);
        range.value = String(curVal ?? facVal ?? 0);

        const numWrap = el('div', 'mcs-num-wrap');
        const num = document.createElement('input');
        num.type = 'number';
        num.className = 'mcs-num-input';
        num.step = String((field.step ?? 1) * scale);
        const formatNum = (v) => Number((Number(v) * scale).toFixed(2));
        num.value = String(formatNum(curVal ?? 0));

        // Live flee % helper readout
        const extraHint = el('span', 'mcs-unit', field.unit || '');
        const updateFleeHint = (v) => {
            if (field.path.includes('fleeMinRoll')) {
                const pct = Math.round(((7 - Math.min(6, Math.max(1, v))) / 6) * 100);
                extraHint.textContent = `on 1d6 (${pct}%)`;
            }
        };
        updateFleeHint(curVal);

        range.addEventListener('input', () => {
            const raw = Number(range.value);
            num.value = String(formatNum(raw));
            updateFleeHint(raw);
            syncModifiedStyle(raw);
            commitConfigUpdate((cfg) => setByPath(cfg, field.path, raw));
        });
        range.addEventListener('change', () => renderMainPane());

        num.addEventListener('change', () => {
            const parsed = Number(num.value) / scale;
            if (!Number.isFinite(parsed)) return;
            range.value = String(parsed);
            updateFleeHint(parsed);
            commitConfigUpdate((cfg) => setByPath(cfg, field.path, parsed), { reRenderMain: true });
        });

        numWrap.append(num, extraHint);
        row.append(range, numWrap);
        box.append(row);
    } else if (field.type === 'number') {
        const inp = document.createElement('input');
        inp.type = 'number';
        inp.className = 'mcs-input';
        if (field.min !== undefined) inp.min = String(field.min);
        if (field.max !== undefined) inp.max = String(field.max);
        if (field.step !== undefined) inp.step = String(field.step);
        inp.value = String(curVal ?? 0);
        inp.addEventListener('change', () => {
            const v = Number(inp.value);
            if (Number.isFinite(v)) commitConfigUpdate((cfg) => setByPath(cfg, field.path, v), { reRenderMain: true });
        });
        box.append(inp);
    } else if (field.type === 'pair') {
        const arr = Array.isArray(curVal) ? curVal : [0, 0];
        const row = el('div', 'mcs-pair-row');
        const makeHalf = (idx, placeholder) => {
            const wrap = el('div', 'mcs-num-wrap');
            wrap.style.flex = '1';
            const label = el('span', 'mcs-unit', placeholder);
            const inp = document.createElement('input');
            inp.type = 'number';
            inp.className = 'mcs-num-input';
            inp.style.width = '100%';
            inp.value = String(arr[idx] ?? 0);
            inp.addEventListener('change', () => {
                const next = [...(getByPath(state.config, field.path) || [0, 0])];
                next[idx] = Number(inp.value) || 0;
                if (next[1] < next[0]) next[1] = next[0];
                commitConfigUpdate((cfg) => setByPath(cfg, field.path, next), { reRenderMain: true });
            });
            wrap.append(label, inp, el('span', 'mcs-unit', field.unit || ''));
            return wrap;
        };
        row.append(makeHalf(0, 'Min'), el('span', 'mcs-unit', 'to'), makeHalf(1, 'Max'));
        box.append(row);
    } else if (field.type === 'select') {
        const sel = document.createElement('select');
        sel.className = 'mcs-select';
        for (const opt of field.options || []) {
            const o = document.createElement('option');
            o.value = opt.value;
            o.textContent = opt.label;
            if (opt.value === curVal) o.selected = true;
            sel.append(o);
        }
        sel.addEventListener('change', () => {
            commitConfigUpdate((cfg) => {
                setByPath(cfg, field.path, sel.value);
                if (field.path === 'defaults.engine.hudSkin') sandbox.previewSkin = sel.value;
                if (field.path === 'defaults.visualFx.theme') sandbox.previewFxTheme = sel.value;
            }, { reRenderMain: true });
        });
        box.append(sel);
    } else if (field.type === 'textarea') {
        const ta = document.createElement('textarea');
        ta.className = 'mcs-textarea';
        ta.rows = 3;
        ta.value = String(curVal ?? '');
        ta.addEventListener('input', () => {
            syncModifiedStyle(ta.value);
            commitConfigUpdate((cfg) => setByPath(cfg, field.path, ta.value));
        });
        ta.addEventListener('change', () => renderMainPane());
        box.append(ta);
    } else {
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'mcs-input';
        inp.value = String(curVal ?? '');
        inp.placeholder = facVal === '' ? '(Blank / Automatic)' : String(facVal ?? '');
        inp.addEventListener('input', () => {
            syncModifiedStyle(inp.value);
            commitConfigUpdate((cfg) => setByPath(cfg, field.path, inp.value));
        });
        inp.addEventListener('change', () => renderMainPane());
        box.append(inp);
    }

    return box;
}

// ---------- Specialized Visual Widgets ----------

function renderBalancePresetsAndBenchmark() {
    const card = el('div', 'mcs-card');
    const head = el('div', 'mcs-card-head');
    const left = el('div');
    left.append(
        el('h3', 'mcs-card-title', '⚡ 1-Click Balance Recipes & 600-Fight Simulator'),
        el('p', 'mcs-card-subtitle', 'Try a pre-tuned balance feel or run 600 simulated battles right now to see how many rounds fights take.'),
    );
    const runBtn = el('button', 'mcs-btn mcs-btn-teal', '▶ Test My Balance (600 Fights)');
    runBtn.type = 'button';
    runBtn.addEventListener('click', () => {
        const diff = computeMasterDiff(state.config, FACTORY_MASTER_CONFIG) ?? {};
        state.benchResult = sandbox.runBalanceBenchmark(diff);
        renderMainPane();
        showToast('Simulated 600 battles with your current numbers!');
    });
    head.append(left, runBtn);
    card.append(head);

    const recipes = [
        {
            name: '↺ Original Momentum Balance',
            apply: (cfg) => {
                cfg.balance = deepClone(FACTORY_MASTER_CONFIG.balance);
            },
        },
        {
            name: '🌿 Story-Friendly / Breezy',
            apply: (cfg) => {
                cfg.balance = deepClone(FACTORY_MASTER_CONFIG.balance);
                cfg.balance.party.defaultPcMaxHp = 28;
                cfg.balance.party.hpPerLv = 6;
                cfg.balance.enemies.attackPower['NORMAL BATTLE'] = 0.22;
                cfg.balance.enemies.attackPower['MINI-BOSS'] = 0.32;
                cfg.balance.enemies.attackPower.BOSS = 0.46;
                cfg.balance.momentum.gain.hit = 20;
                cfg.balance.momentum.ultimateMinLevel = 1;
            },
        },
        {
            name: '🩸 Gritty Nocturne Hardcore',
            apply: (cfg) => {
                cfg.balance = deepClone(FACTORY_MASTER_CONFIG.balance);
                cfg.balance.enemies.enemyHp['NORMAL BATTLE'] = [16, 26];
                cfg.balance.enemies.enemyHp['MINI-BOSS'] = [42, 60];
                cfg.balance.enemies.enemyHp.BOSS = [120, 175];
                cfg.balance.enemies.attackPower['NORMAL BATTLE'] = 0.38;
                cfg.balance.enemies.attackPower['MINI-BOSS'] = 0.52;
                cfg.balance.enemies.attackPower.BOSS = 0.72;
            },
        },
        {
            name: '⚡ Fast High-Momentum Arcade',
            apply: (cfg) => {
                cfg.balance = deepClone(FACTORY_MASTER_CONFIG.balance);
                cfg.balance.momentum.gain = { miss: 10, glancing: 18, hit: 25, critical: 35, full: 5, clean: 25, counter: 35 };
                cfg.balance.momentum.ultimateMinLevel = 1;
                cfg.balance.enemies.enemyHp['NORMAL BATTLE'] = [8, 15];
                cfg.balance.enemies.enemyHp['MINI-BOSS'] = [24, 36];
            },
        },
    ];

    const bar = el('div', 'mcs-pill-bar');
    for (const r of recipes) {
        const b = el('button', 'mcs-btn mcs-btn-sm', r.name);
        b.type = 'button';
        b.addEventListener('click', () => {
            commitConfigUpdate(r.apply, { reRenderMain: true, reloadScenario: true });
            showToast(`Applied "${r.name}"!`);
        });
        bar.append(b);
    }
    card.append(bar);

    if (state.benchResult) {
        const grid = el('div', 'mcs-bench-grid');
        for (const [label, cur] of Object.entries(state.benchResult.current)) {
            const base = state.benchResult.baseline[label];
            const delta = Number((cur.avgRounds - base.avgRounds).toFixed(2));
            const cell = el('div', 'mcs-bench-cell');
            cell.append(
                el('div', 'mcs-field-help', label),
                el('div', 'mcs-bench-val', `${cur.avgRounds} rounds`),
                el(
                    'div',
                    'mcs-bench-delta',
                    delta === 0
                        ? `Matches original (${base.avgRounds}r) · ${cur.winRate}% win`
                        : `${delta > 0 ? '+' : ''}${delta}r vs original (${base.avgRounds}r) · ${cur.winRate}% win`,
                ),
            );
            grid.append(cell);
        }
        card.append(grid);
    }
    return card;
}

function renderSkillTierCards() {
    const wrap = el('div', 'mcs-tier-cards');
    wrap.style.marginBottom = '14px';
    const tiers = state.config.balance.momentum.tiers;
    tiers.forEach((t, idx) => {
        const card = el('div', 'mcs-tier-card');
        card.append(el('h4', '', `Tier ${idx + 1}: ${t.name} Skill`));
        const makeRow = (label, key, step = 1, scale = 1, unit = '') => {
            const r = el('div', 'mcs-toggle-row');
            r.append(el('span', 'mcs-field-help', label));
            const nw = el('div', 'mcs-num-wrap');
            const inp = document.createElement('input');
            inp.type = 'number';
            inp.className = 'mcs-num-input';
            inp.step = String(step * scale);
            inp.value = String(Number(((t[key] ?? 0) * scale).toFixed(2)));
            inp.addEventListener('change', () => {
                const v = Number(inp.value) / scale;
                if (!Number.isFinite(v)) return;
                commitConfigUpdate((cfg) => {
                    cfg.balance.momentum.tiers[idx][key] = v;
                }, { reRenderMain: true });
            });
            nw.append(inp, el('span', 'mcs-unit', unit));
            r.append(nw);
            return r;
        };
        card.append(
            makeRow('Momentum Cost', 'cost', 5, 1, 'M'),
            makeRow('Damage Multiplier', 'damage', 0.1, 1, '×'),
            makeRow('Single-Ally Heal', 'heal', 0.05, 100, '% HP'),
            makeRow('Whole-Party Heal', 'party', 0.05, 100, '% HP'),
            makeRow('Talk/Persuade Resolve', 'resolve', 5, 1, '%'),
        );
        wrap.append(card);
    });
    return wrap;
}

function renderGearTierCards() {
    const wrap = el('div', 'mcs-tier-cards');
    wrap.style.marginBottom = '14px';
    const tiers = state.config.balance.economy.gearTierRanges;
    for (const key of ['common', 'uncommon', 'rare', 'epic']) {
        const g = tiers[key];
        const card = el('div', 'mcs-tier-card');
        card.append(el('h4', '', `${key.toUpperCase()} Gear`));
        const pairRow = (label, prop, unit) => {
            const r = el('div', 'mcs-toggle-row');
            r.append(el('span', 'mcs-field-help', label));
            const pair = el('div', 'mcs-pair-row');
            [0, 1].forEach((i) => {
                const nw = el('div', 'mcs-num-wrap');
                const inp = document.createElement('input');
                inp.type = 'number';
                inp.className = 'mcs-num-input';
                inp.style.width = '38px';
                inp.value = String(g[prop][i]);
                inp.addEventListener('change', () => {
                    commitConfigUpdate((cfg) => {
                        cfg.balance.economy.gearTierRanges[key][prop][i] = Math.max(0, Math.trunc(Number(inp.value) || 0));
                    }, { reRenderMain: true });
                });
                nw.append(inp);
                pair.append(nw);
            });
            pair.append(el('span', 'mcs-unit', unit));
            r.append(pair);
            return r;
        };
        card.append(
            pairRow('Weapon Bonus', 'weaponAtk', 'ATK'),
            pairRow('Armor Bonus', 'armorDef', 'DEF'),
            pairRow('Accessory Bonus', 'accStat', 'STAT'),
        );
        wrap.append(card);
    }
    return wrap;
}

// ---------- Page 4: AI Prompts & Rule Gates ----------

function renderPromptsPage(container) {
    const tabs = [
        { id: 'core', label: '1. Core Story & Combat Prompts (9)' },
        { id: 'length', label: '2. Battle Length & Paragraph Density (13)' },
        { id: 'tracker', label: '3. World Tracker / Codex AI Prompt' },
        { id: 'gates', label: '4. Preset Rule Gates (18 Phases)' },
    ];
    const bar = el('div', 'mcs-pill-bar');
    for (const t of tabs) {
        const b = el('button', `mcs-pill${state.promptSubTab === t.id ? ' is-active' : ''}`, t.label);
        b.type = 'button';
        b.addEventListener('click', () => {
            state.promptSubTab = t.id;
            renderMainPane();
        });
        bar.append(b);
    }
    container.append(bar);

    if (state.promptSubTab === 'core') {
        // Compute factory defaults while temporarily ignoring engineSections overrides so users always see true defaults
        const savedSections = deepClone(state.config.prompts.engineSections);
        applyMasterConfig({ ...computeMasterDiff(state.config, FACTORY_MASTER_CONFIG), prompts: { ...state.config.prompts, engineSections: {} } });
        const builtInDefaults = getPromptSectionDefaults(sandbox.state);
        applyMasterConfig(computeMasterDiff({ ...state.config, prompts: { ...state.config.prompts, engineSections: savedSections } }, FACTORY_MASTER_CONFIG) ?? {});

        for (const def of PROMPT_SECTION_DEFS) {
            const customVal = state.config.prompts.engineSections[def.key] || '';
            const isMod = Boolean(customVal.trim());
            if (state.onlyModified && !isMod) continue;
            if (state.searchQuery) {
                const q = state.searchQuery.toLowerCase();
                if (!`${def.label} ${def.description} ${customVal} ${builtInDefaults[def.key]}`.toLowerCase().includes(q)) continue;
            }

            const card = el('div', 'mcs-card');
            const head = el('div', 'mcs-card-head');
            const left = el('div');
            left.append(
                el('h3', 'mcs-card-title', `${def.label} (${def.phase})`),
                el('p', 'mcs-card-subtitle', def.description),
            );
            const right = el('div', 'mcs-field-badges');
            if (isMod) {
                right.append(el('span', 'mcs-mod-tag', 'CUSTOM DEFAULT'));
                const rst = el('button', 'mcs-btn mcs-btn-sm', '↺ Reset to Original');
                rst.type = 'button';
                rst.addEventListener('click', () => {
                    commitConfigUpdate((cfg) => {
                        cfg.prompts.engineSections[def.key] = '';
                    }, { reRenderMain: true });
                });
                right.append(rst);
            }
            head.append(left, right);
            card.append(head);

            const ta = document.createElement('textarea');
            ta.className = 'mcs-textarea';
            ta.rows = def.isExtra ? 3 : 6;
            ta.value = isMod ? customVal : (builtInDefaults[def.key] || '');
            ta.placeholder = def.isExtra ? 'Optional extra instructions to append in plain English…' : '';
            ta.addEventListener('input', () => {
                const trimmed = ta.value.trim();
                const matchesBuiltIn = trimmed === (builtInDefaults[def.key] || '').trim();
                commitConfigUpdate((cfg) => {
                    cfg.prompts.engineSections[def.key] = matchesBuiltIn ? '' : ta.value;
                });
            });
            ta.addEventListener('change', () => renderMainPane());
            card.append(ta);
            container.append(card);
        }
    } else if (state.promptSubTab === 'length') {
        const card1 = el('div', 'mcs-card');
        card1.append(el('div', 'mcs-card-head', ''), el('h3', 'mcs-card-title', 'Battle Response Length Prompts'));
        const grid1 = el('div', 'mcs-fields-grid is-single-col');
        for (const key of Object.keys(FACTORY_MASTER_CONFIG.prompts.responseLength)) {
            const node = createFieldNode({
                path: `prompts.responseLength.${key}`,
                label: `Response Length: ${key.replace('_', ' ').toUpperCase()}`,
                type: 'textarea',
                help: 'Injected during combat when this response length mode is chosen.',
            });
            if (node) grid1.append(node);
        }
        card1.append(grid1);

        const card2 = el('div', 'mcs-card');
        card2.append(el('h3', 'mcs-card-title', 'Battle Paragraph Density Prompts'));
        const grid2 = el('div', 'mcs-fields-grid is-single-col');
        for (const key of Object.keys(FACTORY_MASTER_CONFIG.prompts.paragraphDensity)) {
            const node = createFieldNode({
                path: `prompts.paragraphDensity.${key}`,
                label: `Paragraph Density: ${key.toUpperCase()}`,
                type: 'textarea',
                help: 'Controls sentence-per-paragraph pacing in battle.',
            });
            if (node) grid2.append(node);
        }
        card2.append(grid2);
        container.append(card1, card2);
    } else if (state.promptSubTab === 'tracker') {
        const card = el('div', 'mcs-card');
        const builtInTracker = buildDefaultTrackerInstructions({});
        const curOverride = state.config.prompts.tracker.systemPromptOverride || '';
        const head = el('div', 'mcs-card-head');
        head.append(
            el('div', '', ''),
            curOverride
                ? (() => {
                      const b = el('button', 'mcs-btn mcs-btn-sm', '↺ Restore Default Tracker Prompt');
                      b.type = 'button';
                      b.addEventListener('click', () => {
                          commitConfigUpdate((cfg) => {
                              cfg.prompts.tracker.systemPromptOverride = '';
                          }, { reRenderMain: true });
                      });
                      return b;
                  })()
                : el('span', 'mcs-unit', 'Using standard JSON schema prompt'),
        );
        head.firstChild.append(
            el('h3', 'mcs-card-title', 'World Tracker / Codex AI System Prompt'),
            el('p', 'mcs-card-subtitle', 'Sent to the background Tracker AI that updates NPCs, Locations, Scene Time/Zone, and News.'),
        );
        card.append(head);

        const ta = document.createElement('textarea');
        ta.className = 'mcs-textarea';
        ta.rows = 12;
        ta.value = curOverride || builtInTracker;
        ta.addEventListener('input', () => {
            const matches = ta.value.trim() === builtInTracker.trim();
            commitConfigUpdate((cfg) => {
                cfg.prompts.tracker.systemPromptOverride = matches ? '' : ta.value;
            });
        });
        card.append(ta);

        const extraGrid = el('div', 'mcs-fields-grid');
        extraGrid.style.marginTop = '14px';
        const trackerFields = [
            { path: 'prompts.tracker.extraInstructions', label: 'Extra Plain-English Rules for Tracker AI', type: 'textarea', help: 'Safely appended to the end of the tracker prompt without touching the JSON example!' },
            { path: 'prompts.tracker.maxMentionedNpcs', label: 'Full Notes Sent for Mentioned NPCs', type: 'slider', min: 1, max: 15, step: 1, unit: 'NPCs', help: 'How many named NPCs get deep profile notes in the story prompt (default 4).' },
            { path: 'prompts.tracker.maxMentionedPlaces', label: 'Full Notes Sent for Mentioned Places', type: 'slider', min: 1, max: 10, step: 1, unit: 'places', help: 'How many named locations get deep notes in the story prompt (default 2).' },
            { path: 'prompts.tracker.maxKnownMajors', label: 'Max Major NPCs Listed in World Block', type: 'slider', min: 10, max: 150, step: 5, unit: 'NPCs', help: 'Caps the Known Major NPCs roster sent to the story AI (default 50).' },
            { path: 'prompts.tracker.fieldLength', label: 'Max Characters Per Codex Profile Field', type: 'slider', min: 120, max: 1600, step: 40, unit: 'chars', help: 'Maximum text length stored per profile trait/note (default 600).' },
            { path: 'prompts.tracker.listLength', label: 'Max Entries Per Bond/Memory/Secret List', type: 'slider', min: 3, max: 24, step: 1, unit: 'items', help: 'Maximum items kept in each NPC’s bonds/memories/secrets list (default 8).' },
        ];
        for (const f of trackerFields) {
            const n = createFieldNode(f);
            if (n) extraGrid.append(n);
        }
        card.append(extraGrid);
        container.append(card);
    } else {
        const card = el('div', 'mcs-card');
        card.append(
            el('h3', 'mcs-card-title', 'Preset Rule Gate Controls'),
            el('p', 'mcs-card-subtitle', 'Momentum presets wrap conditional sections in <!-- Momentum rules: phase --> blocks. Control how each phase is trimmed.'),
        );
        const ecchiNode = createFieldNode({
            path: 'prompts.ruleGates.ecchiChance',
            label: 'Ecchi / Spice Phase Roll Frequency (Story Turns)',
            type: 'slider',
            min: 0,
            max: 1,
            step: 0.05,
            scale: 100,
            unit: '%',
            help: 'When rule trimming is on, how often the "ecchi" preset block is included on story turns (~17% default).',
        });
        if (ecchiNode) {
            ecchiNode.style.marginBottom = '14px';
            card.append(ecchiNode);
        }

        const grid = el('div', 'mcs-fields-grid');
        for (const phase of RULE_PHASES) {
            const keep = state.config.prompts.ruleGates.alwaysKeepPhases.includes(phase);
            const drop = state.config.prompts.ruleGates.forceDisablePhases.includes(phase);
            const mode = keep ? 'keep' : drop ? 'drop' : 'auto';

            const box = el('div', `mcs-field${mode !== 'auto' ? ' is-modified' : ''}`);
            box.append(el('div', 'mcs-field-label', `Phase: "${phase}"`));
            const sel = document.createElement('select');
            sel.className = 'mcs-select';
            for (const [val, label] of [
                ['auto', 'Automatic (Send only when needed)'],
                ['keep', 'Always Keep (Never trim)'],
                ['drop', 'Always Trim / Disable'],
            ]) {
                const o = document.createElement('option');
                o.value = val;
                o.textContent = label;
                if (val === mode) o.selected = true;
                sel.append(o);
            }
            sel.addEventListener('change', () => {
                commitConfigUpdate((cfg) => {
                    cfg.prompts.ruleGates.alwaysKeepPhases = cfg.prompts.ruleGates.alwaysKeepPhases.filter((p) => p !== phase);
                    cfg.prompts.ruleGates.forceDisablePhases = cfg.prompts.ruleGates.forceDisablePhases.filter((p) => p !== phase);
                    if (sel.value === 'keep') cfg.prompts.ruleGates.alwaysKeepPhases.push(phase);
                    if (sel.value === 'drop') cfg.prompts.ruleGates.forceDisablePhases.push(phase);
                }, { reRenderMain: true });
            });
            box.append(sel);
            grid.append(box);
        }
        card.append(grid);
        container.append(card);
    }
}

// ---------- Page 5 Custom Top Widget: Encounter Flavors, NSFW Themes & Status Tooltips ----------

function renderWeightedListEditor({ title, subtitle, listPath }) {
    const card = el('div', 'mcs-card');
    const items = getByPath(state.config, listPath) || [];
    const totalWeight = items.reduce((s, it) => s + Math.max(0, Number(it.weight) || 0), 0) || 1;

    const head = el('div', 'mcs-card-head');
    const left = el('div');
    left.append(el('h3', 'mcs-card-title', title), el('p', 'mcs-card-subtitle', subtitle));
    const actions = el('div', 'mcs-field-badges');
    const addBtn = el('button', 'mcs-btn mcs-btn-sm mcs-btn-teal', '+ Add Entry');
    addBtn.type = 'button';
    addBtn.addEventListener('click', () => {
        commitConfigUpdate((cfg) => {
            getByPath(cfg, listPath).unshift({ text: 'New encounter theme', weight: 1 });
        }, { reRenderMain: true });
    });
    const rstBtn = el('button', 'mcs-btn mcs-btn-sm', '↺ Reset List');
    rstBtn.type = 'button';
    rstBtn.addEventListener('click', () => {
        commitConfigUpdate((cfg) => {
            setByPath(cfg, listPath, deepClone(getByPath(FACTORY_MASTER_CONFIG, listPath)));
        }, { reRenderMain: true });
    });
    actions.append(addBtn, rstBtn);
    head.append(left, actions);
    card.append(head);

    if (listPath.includes('nsfwThemes')) {
        const search = document.createElement('input');
        search.type = 'text';
        search.className = 'mcs-input';
        search.style.marginBottom = '10px';
        search.placeholder = 'Filter NSFW themes…';
        search.value = state.nsfwSearch;
        search.addEventListener('input', () => {
            state.nsfwSearch = search.value;
            renderMainPane();
        });
        card.append(search);
    }

    const listEl = el('div', 'mcs-weight-list');
    items.forEach((entry, idx) => {
        if (listPath.includes('nsfwThemes') && state.nsfwSearch) {
            if (!entry.text.toLowerCase().includes(state.nsfwSearch.toLowerCase())) return;
        }
        const row = el('div', 'mcs-weight-row');
        const txt = document.createElement('input');
        txt.type = 'text';
        txt.className = 'mcs-input';
        txt.value = entry.text;
        txt.addEventListener('change', () => {
            commitConfigUpdate((cfg) => {
                getByPath(cfg, listPath)[idx].text = txt.value;
            }, { reRenderMain: true });
        });

        const nw = el('div', 'mcs-num-wrap');
        const wInp = document.createElement('input');
        wInp.type = 'number';
        wInp.className = 'mcs-num-input';
        wInp.min = '0';
        wInp.value = String(entry.weight);
        wInp.addEventListener('change', () => {
            commitConfigUpdate((cfg) => {
                getByPath(cfg, listPath)[idx].weight = Math.max(0, Number(wInp.value) || 0);
            }, { reRenderMain: true });
        });
        nw.append(el('span', 'mcs-unit', 'wt'), wInp);

        const pct = (((Number(entry.weight) || 0) / totalWeight) * 100).toFixed(1);
        const del = el('button', 'mcs-btn mcs-btn-sm mcs-btn-danger', '×');
        del.type = 'button';
        del.title = 'Remove entry';
        del.addEventListener('click', () => {
            commitConfigUpdate((cfg) => {
                getByPath(cfg, listPath).splice(idx, 1);
            }, { reRenderMain: true });
        });

        row.append(txt, nw, el('span', 'mcs-pct-badge', `${pct}%`), del);
        listEl.append(row);
    });
    card.append(listEl);
    return card;
}

function renderStatusTooltipsEditor() {
    const card = el('div', 'mcs-card');
    const head = el('div', 'mcs-card-head');
    head.append(
        el('div', '', ''),
        (() => {
            const b = el('button', 'mcs-btn mcs-btn-sm', '↺ Reset All Status Texts');
            b.type = 'button';
            b.addEventListener('click', () => {
                commitConfigUpdate((cfg) => {
                    cfg.prompts.flavor.statusInfoOverrides = {};
                }, { reRenderMain: true });
            });
            return b;
        })(),
    );
    head.firstChild.append(
        el('h3', 'mcs-card-title', 'HUD Status Effect Descriptions'),
        el('p', 'mcs-card-subtitle', 'Edit the tooltip explanation shown when players hover or tap any status chip on the HUD.'),
    );
    card.append(head);

    const search = document.createElement('input');
    search.type = 'text';
    search.className = 'mcs-input';
    search.style.marginBottom = '12px';
    search.placeholder = 'Search status (e.g. SHIELDED, STUNNED, EXPOSED, GUARDED, AROUSED)…';
    search.value = state.statusSearch;
    search.addEventListener('input', () => {
        state.statusSearch = search.value;
        renderMainPane();
    });
    card.append(search);

    const grid = el('div', 'mcs-fields-grid');
    for (const [statusName, defaultDesc] of Object.entries(STATUS_INFO)) {
        const custom = state.config.prompts.flavor.statusInfoOverrides?.[statusName] || '';
        if (state.onlyModified && !custom) continue;
        if (state.statusSearch && !`${statusName} ${defaultDesc} ${custom}`.toLowerCase().includes(state.statusSearch.toLowerCase())) {
            continue;
        }
        const box = el('div', `mcs-field${custom ? ' is-modified' : ''}`);
        const top = el('div', 'mcs-field-top');
        top.append(el('span', 'mcs-field-label', statusName));
        if (custom) {
            const rst = el('button', 'mcs-reset-link', '↺ Reset');
            rst.type = 'button';
            rst.addEventListener('click', () => {
                commitConfigUpdate((cfg) => {
                    delete cfg.prompts.flavor.statusInfoOverrides[statusName];
                }, { reRenderMain: true });
            });
            top.append(rst);
        }
        box.append(top);
        const inp = document.createElement('textarea');
        inp.className = 'mcs-textarea';
        inp.rows = 2;
        inp.value = custom || defaultDesc;
        inp.addEventListener('change', () => {
            const val = inp.value.trim();
            commitConfigUpdate((cfg) => {
                if (!val || val === defaultDesc) delete cfg.prompts.flavor.statusInfoOverrides[statusName];
                else cfg.prompts.flavor.statusInfoOverrides[statusName] = val;
            }, { reRenderMain: true });
        });
        box.append(inp);
        grid.append(box);
    }
    card.append(grid);
    return card;
}

// ---------- Page 6: Visuals, Skins & FX Studio ----------

function makeColorField(label, path, help = '') {
    const cur = getByPath(state.config, path) || '#000000';
    const fac = getByPath(FACTORY_MASTER_CONFIG, path) || '#000000';
    const mod = !valuesEqual(cur, fac);
    const box = el('div', `mcs-field${mod ? ' is-modified' : ''}`);
    const top = el('div', 'mcs-field-top');
    top.append(el('span', 'mcs-field-label', label));
    if (mod) {
        const rst = el('button', 'mcs-reset-link', '↺ Reset');
        rst.type = 'button';
        rst.addEventListener('click', () => {
            commitConfigUpdate((cfg) => setByPath(cfg, path, fac), { reRenderMain: true });
        });
        top.append(rst);
    }
    box.append(top);
    if (help) box.append(el('div', 'mcs-field-help', help));

    const row = el('div', 'mcs-color-row');
    const picker = document.createElement('input');
    picker.type = 'color';
    picker.className = 'mcs-color-swatch';
    picker.value = /^#[0-9a-f]{6}$/i.test(cur) ? cur : '#111111';

    const txt = document.createElement('input');
    txt.type = 'text';
    txt.className = 'mcs-input';
    txt.value = cur;

    picker.addEventListener('input', () => {
        txt.value = picker.value;
        commitConfigUpdate((cfg) => setByPath(cfg, path, picker.value));
    });
    picker.addEventListener('change', () => renderMainPane());
    txt.addEventListener('change', () => {
        if (/^#[0-9a-f]{6}$/i.test(txt.value.trim())) picker.value = txt.value.trim();
        commitConfigUpdate((cfg) => setByPath(cfg, path, txt.value.trim()), { reRenderMain: true });
    });

    row.append(picker, txt);
    box.append(row);
    return box;
}

function renderVisualsPage(container) {
    // 1. Layout & Sizing Card
    const layoutCard = el('div', 'mcs-card');
    layoutCard.append(
        el('h3', 'mcs-card-title', 'HUD Sizing, Typography Scale & Bar Thickness'),
        el('p', 'mcs-card-subtitle', 'Adjusts the overall proportions of the HUD across all skins.'),
    );
    const layGrid = el('div', 'mcs-fields-grid');
    for (const f of [
        { path: 'visuals.hudLayout.hudFontScale', label: 'HUD Text & UI Scale', type: 'slider', min: 75, max: 135, step: 2, unit: '%', help: 'Scales all HUD text and buttons up or down.' },
        { path: 'visuals.hudLayout.floatingDefaultWidth', label: 'Floating Window Default Width', type: 'slider', min: 300, max: 760, step: 10, unit: 'px', help: 'Starting pixel width when undocked on desktop (default 440px).' },
        { path: 'visuals.hudLayout.barHeightPx', label: 'Combat HP & Momentum Bar Height', type: 'slider', min: 4, max: 18, step: 1, unit: 'px', help: 'Thickness of HP, Resolve, and Momentum bars in battle (default 7px).' },
        { path: 'visuals.hudLayout.statusBarHeightPx', label: 'Party Drawer Gauge Height', type: 'slider', min: 6, max: 22, step: 1, unit: 'px', help: 'Thickness of gauges inside Party & Inventory (default 10px).' },
        { path: 'visuals.hudLayout.cardGapPx', label: 'Spacing Between Combatant Cards', type: 'slider', min: 2, max: 16, step: 1, unit: 'px', help: 'Grid gap between enemy and ally cards (default 6px).' },
        { path: 'visuals.hudLayout.hudPaddingPx', label: 'HUD Outer Frame Padding', type: 'slider', min: 4, max: 24, step: 1, unit: 'px', help: 'Inner breathing room around the HUD (default 10px).' },
    ]) {
        const n = createFieldNode(f);
        if (n) layGrid.append(n);
    }
    layoutCard.append(layGrid);
    container.append(layoutCard);

    // 2. Per-Skin Color & Font Designer
    const skinCard = el('div', 'mcs-card');
    const head = el('div', 'mcs-card-head');
    head.append(
        el('div', '', ''),
        (() => {
            const b = el('button', 'mcs-btn mcs-btn-sm', `↺ Reset "${state.visualSkinTab}" Skin`);
            b.type = 'button';
            b.addEventListener('click', () => {
                commitConfigUpdate((cfg) => {
                    cfg.visuals.skins[state.visualSkinTab] = deepClone(FACTORY_MASTER_CONFIG.visuals.skins[state.visualSkinTab]);
                }, { reRenderMain: true });
            });
            return b;
        })(),
    );
    head.firstChild.append(
        el('h3', 'mcs-card-title', 'HUD Skin Palette & Font Designer'),
        el('p', 'mcs-card-subtitle', 'Pick a skin below — the Live HUD Preview on the right switches to it automatically so you see every color change live!'),
    );
    skinCard.append(head);

    const skinTabs = el('div', 'mcs-pill-bar');
    for (const [id, label] of [
        ['classic', '🕹 VOHAD Classic'],
        ['slate', '🪟 Momentum Slate'],
        ['duskfall', '🌙 Duskfall'],
    ]) {
        const b = el('button', `mcs-pill${state.visualSkinTab === id ? ' is-active' : ''}`, label);
        b.type = 'button';
        b.addEventListener('click', () => {
            state.visualSkinTab = id;
            sandbox.previewSkin = id;
            renderAll();
        });
        skinTabs.append(b);
    }
    skinCard.append(skinTabs);

    // Quick 1-click color recipes for the active skin
    const recipeBar = el('div', 'mcs-pill-bar');
    const skinRecipes = [
        { name: '🔥 Crimson Ember', patch: { bg: '#13090c', text: '#fff5f5', accent: '#f59e0b', cardBg: '#221015', cardBorder: '#7f1d1d', outerBorder: '#f59e0b', partyHpBar: '#fbbf24', enemyHpBar: '#ef4444', momentumBar: '#fb923c' } },
        { name: '🌲 Emerald Forest', patch: { bg: '#091410', text: '#ecfdf5', accent: '#34d399', cardBg: '#10241c', cardBorder: '#1f4e3d', outerBorder: '#34d399', partyHpBar: '#34d399', enemyHpBar: '#f87171', momentumBar: '#fde047' } },
        { name: '☀️ Warm Parchment Dark', patch: { bg: '#181410', text: '#f8f0e3', accent: '#e7b963', cardBg: '#241e17', cardBorder: '#574837', outerBorder: '#c9a259', partyHpBar: '#68c48d', enemyHpBar: '#df6857', momentumBar: '#63b3ed' } },
        { name: '❄️ Arctic Cyber', patch: { bg: '#07111a', text: '#e6f6ff', accent: '#38bdf8', cardBg: '#0d1e2e', cardBorder: '#1e4463', outerBorder: '#38bdf8', partyHpBar: '#2dd4bf', enemyHpBar: '#fb7185', momentumBar: '#38bdf8' } },
    ];
    for (const rec of skinRecipes) {
        const rb = el('button', 'mcs-btn mcs-btn-sm', rec.name);
        rb.type = 'button';
        rb.addEventListener('click', () => {
            commitConfigUpdate((cfg) => {
                Object.assign(cfg.visuals.skins[state.visualSkinTab], rec.patch);
            }, { reRenderMain: true });
        });
        recipeBar.append(rb);
    }
    skinCard.append(recipeBar);

    const sk = `visuals.skins.${state.visualSkinTab}`;
    const skinGrid = el('div', 'mcs-fields-grid');
    skinGrid.append(
        makeColorField('HUD Surface Background', `${sk}.bg`),
        makeColorField('Primary Text Color', `${sk}.text`),
        makeColorField('Accent & Ally Highlight', `${sk}.accent`),
        makeColorField('Gold & NPC Accent', `${sk}.gold`),
        makeColorField('Card Background', `${sk}.cardBg`),
        makeColorField('Card Border & Dividers', `${sk}.cardBorder`),
        makeColorField('Outer Frame Border', `${sk}.outerBorder`),
        makeColorField('Party HP Bar Fill', `${sk}.partyHpBar`),
        makeColorField('Enemy HP Bar Fill', `${sk}.enemyHpBar`),
        makeColorField('Momentum Bar Fill', `${sk}.momentumBar`),
        makeColorField('Enemy Resolve Bar Fill', `${sk}.resolveBar`),
        makeColorField('XP Bar Fill', `${sk}.xp`),
    );
    for (const f of [
        { path: `${sk}.outerRadiusPx`, label: 'HUD Outer Corner Rounding', type: 'slider', min: 0, max: 24, step: 1, unit: 'px', help: '0px = sharp retro corners; 12px+ = modern rounded window.' },
        { path: `${sk}.cardRadiusPx`, label: 'Inner Card Corner Rounding', type: 'slider', min: 0, max: 18, step: 1, unit: 'px', help: 'Corner radius for enemy & party cards.' },
        {
            path: `${sk}.fontFamily`,
            label: 'HUD Font Style',
            type: 'select',
            options: [
                { value: "'Cascadia Mono', 'Lucida Console', Consolas, 'Courier New', ui-monospace, monospace", label: 'Retro Monospace (Classic RPG)' },
                { value: 'system-ui, -apple-system, sans-serif', label: 'Clean Modern Sans-Serif' },
                { value: "Georgia, 'Times New Roman', serif", label: 'Storybook Fantasy Serif' },
                { value: "'Trebuchet MS', 'Segoe UI', sans-serif", label: 'Crisp Tactical Humanist' },
            ],
            help: 'Typography used across this HUD skin.',
        },
    ]) {
        const n = createFieldNode(f);
        if (n) skinGrid.append(n);
    }
    skinCard.append(skinGrid);
    container.append(skinCard);

    // 3. Visual FX Timings, Screen Shake & Rim Glows
    const fxCard = el('div', 'mcs-card');
    const fxHead = el('div', 'mcs-card-head');
    fxHead.append(
        el('div', '', ''),
        (() => {
            const row = el('div', 'mcs-field-badges');
            const b1 = el('button', 'mcs-btn mcs-btn-sm mcs-btn-teal', '✦ Preview Flash');
            b1.type = 'button';
            b1.addEventListener('click', () => {
                document.body.dataset.momentumTheme = sandbox.previewFxTheme;
                triggerEncounter();
            });
            const b2 = el('button', 'mcs-btn mcs-btn-sm mcs-btn-teal', '💥 Preview Shake');
            b2.type = 'button';
            b2.addEventListener('click', () => {
                document.body.dataset.momentumTheme = sandbox.previewFxTheme;
                triggerDefense();
            });
            const b3 = el('button', 'mcs-btn mcs-btn-sm mcs-btn-teal', '🏆 Preview Victory');
            b3.type = 'button';
            b3.addEventListener('click', () => {
                document.body.dataset.momentumTheme = sandbox.previewFxTheme;
                triggerResult('victory');
            });
            row.append(b1, b2, b3);
            return row;
        })(),
    );
    fxHead.firstChild.append(
        el('h3', 'mcs-card-title', 'Screen Animations, Shake Intensity & Particle Counts'),
        el('p', 'mcs-card-subtitle', 'Test every visual effect right on this screen with the preview buttons.'),
    );
    fxCard.append(fxHead);

    const fxGrid = el('div', 'mcs-fields-grid');
    for (const f of [
        { path: 'visuals.fx.shakeScale', label: 'Defense Screen Shake Intensity', type: 'slider', min: 0, max: 2.5, step: 0.1, unit: '×', help: '0× turns off shake movement; 1.0× is normal; 2.0× is a heavy impact jolt.' },
        { path: 'visuals.fx.encounterMs', label: 'Encounter Opening Flash Duration', type: 'slider', min: 300, max: 3500, step: 50, unit: 'ms', help: 'How long the battle-start animation plays (1300ms).' },
        { path: 'visuals.fx.defenseMs', label: 'Defense Slash & Shake Duration', type: 'slider', min: 200, max: 2000, step: 50, unit: 'ms', help: 'How long the impact slash & jolt lasts (650ms).' },
        { path: 'visuals.fx.resultMs', label: 'Victory / Outcome Banner Duration', type: 'slider', min: 600, max: 5000, step: 100, unit: 'ms', help: 'How long Victory/Escaped/Truce stays on screen (2300ms).' },
        { path: 'visuals.fx.encounterBurstCount', label: 'Encounter Burst Shards', type: 'slider', min: 0, max: 60, step: 2, unit: 'shards', help: 'Number of flying shards on battle start (14).' },
        { path: 'visuals.fx.victoryBurstCount', label: 'Victory Celebration Shards', type: 'slider', min: 0, max: 80, step: 2, unit: 'shards', help: 'Number of celebratory particles on Victory (28).' },
        { path: 'visuals.fx.ambientParticles.NORMAL BATTLE', label: 'Ambient Edge Particles: Normal', type: 'slider', min: 0, max: 50, step: 2, unit: 'motes', help: 'Floating margin particles during Normal Battles.' },
        { path: 'visuals.fx.ambientParticles.BOSS', label: 'Ambient Edge Particles: Boss', type: 'slider', min: 0, max: 60, step: 2, unit: 'motes', help: 'Floating margin particles during Boss Battles.' },
    ]) {
        const n = createFieldNode(f);
        if (n) fxGrid.append(n);
    }
    fxGrid.append(
        makeColorField('Banner Text: Victory', 'visuals.fx.outcomeColors.victory'),
        makeColorField('Banner Text: Escaped', 'visuals.fx.outcomeColors.escape'),
        makeColorField('Banner Text: Truce', 'visuals.fx.outcomeColors.truce'),
        makeColorField('Banner Text: Surrendered', 'visuals.fx.outcomeColors.surrender'),
    );
    fxCard.append(fxGrid);
    container.append(fxCard);

    // 4. Custom CSS Box
    const cssCard = el('div', 'mcs-card');
    cssCard.append(
        el('h3', 'mcs-card-title', 'Optional Extra Custom CSS'),
        el('p', 'mcs-card-subtitle', 'If you ever paste a CSS snippet from a friend or theme, put it here and it will load automatically in SillyTavern.'),
    );
    const cssNode = createFieldNode({
        path: 'visuals.customCss',
        label: 'Extra CSS Rules',
        type: 'textarea',
        help: 'Leave blank unless you want custom CSS overrides.',
    });
    if (cssNode) cssCard.append(cssNode);
    container.append(cssCard);
}

// ---------- Page 7: God-Mode Debugger & Live Sandbox ----------

function renderGodModePage(container) {
    const tabs = [
        { id: 'party', label: '🛡 Party, Stats & Gear God-Mode' },
        { id: 'battle', label: '⚔ Battle, Enemies & Event Simulator' },
        { id: 'codex', label: '🌍 Codex, NPCs & Scene Editor' },
        { id: 'xray', label: '🔬 AI Prompt X-Ray & Audio/FX Bench' },
    ];
    const bar = el('div', 'mcs-pill-bar');
    for (const t of tabs) {
        const b = el('button', `mcs-pill${state.godSubTab === t.id ? ' is-active' : ''}`, t.label);
        b.type = 'button';
        b.addEventListener('click', () => {
            state.godSubTab = t.id;
            renderMainPane();
        });
        bar.append(b);
    }
    container.append(bar);

    const st = sandbox.state;

    if (state.godSubTab === 'party') {
        const topCard = el('div', 'mcs-card');
        const head = el('div', 'mcs-card-head');
        head.append(
            el('h3', 'mcs-card-title', 'Party Resources & Quick Gear Spawner'),
            (() => {
                const row = el('div', 'mcs-field-badges');
                const healAll = el('button', 'mcs-btn mcs-btn-sm mcs-btn-teal', '💚 Full Heal & 100M All');
                healAll.type = 'button';
                healAll.addEventListener('click', () => {
                    for (const m of st.party) {
                        m.hp = m.maxHp;
                        m.downed = false;
                        m.momentum = MASTER_CONFIG.balance.momentum.maxMomentum;
                        m.statuses = {};
                    }
                    sandbox.notify();
                    renderMainPane();
                });
                const addAlly = el('button', 'mcs-btn mcs-btn-sm', '+ Add Companion');
                addAlly.type = 'button';
                addAlly.addEventListener('click', () => {
                    const names = ['Rin', 'Sal', 'Mira', 'Dante', 'Nyx'];
                    const pick = names.find((n) => !st.party.some((m) => m.name === n)) || `Ally ${st.party.length}`;
                    sandbox.sendEngineMessage(`<!-- RPG_JOIN ${JSON.stringify({ name: pick, level: st.level })} -->`);
                    sandbox.notify();
                    renderMainPane();
                });
                const shopBtn = el('button', 'mcs-btn mcs-btn-sm', '🛒 Open Live Shop Screen');
                shopBtn.type = 'button';
                shopBtn.addEventListener('click', () => openShopPreviewModal());
                row.append(healAll, addAlly, shopBtn);
                return row;
            })(),
        );
        topCard.append(head);

        // Economy & Quick Give row
        const ecoRow = el('div', 'mcs-fields-grid');
        const goldBox = el('div', 'mcs-field');
        goldBox.append(el('span', 'mcs-field-label', 'Party Money & Currency'));
        const gPair = el('div', 'mcs-pair-row');
        const gInp = document.createElement('input');
        gInp.type = 'number';
        gInp.className = 'mcs-input';
        gInp.value = String(st.gold ?? 0);
        gInp.addEventListener('change', () => {
            st.gold = Math.max(0, Number(gInp.value) || 0);
            sandbox.notify();
        });
        const cInp = document.createElement('input');
        cInp.type = 'text';
        cInp.className = 'mcs-input';
        cInp.placeholder = 'Currency (e.g. Gold)';
        cInp.value = st.currency || '';
        cInp.addEventListener('input', () => {
            st.currency = cInp.value;
            sandbox.notify();
        });
        gPair.append(gInp, cInp);
        goldBox.append(gPair);

        const giveBox = el('div', 'mcs-field');
        giveBox.append(el('span', 'mcs-field-label', '1-Click Spawn Items Into Bag'));
        const giveBtns = el('div', 'mcs-pill-bar');
        giveBtns.style.marginBottom = '0';
        for (const [lbl, payload] of [
            ['+ Epic Greatsword', { item: 'Sunfire Greatsword', slot: 'weapon', tier: 'epic', inflict: 'BURNING', equip: true }],
            ['+ Sniper Rifle', { item: 'Rail Carbine', slot: 'ranged', tier: 'rare', equip: true }],
            ['+ Heavy Armor', { item: 'Aegis Plate', slot: 'armor', tier: 'rare', equip: true }],
            ['+ 3 Potions', { item: 'Hi-Potion', heal: true, qty: 3 }],
            ['+ 2 Firebombs', { item: 'Molotov Firebomb', slot: 'item', offense: 'area', inflict: 'BURNING', qty: 2 }],
        ]) {
            const b = el('button', 'mcs-btn mcs-btn-sm', lbl);
            b.type = 'button';
            b.addEventListener('click', () => {
                sandbox.sendEngineMessage(`<!-- RPG_GIVE ${JSON.stringify(payload)} -->`);
                sandbox.notify();
                showToast(`Spawned ${payload.item}!`);
            });
            giveBtns.append(b);
        }
        giveBox.append(giveBtns);
        ecoRow.append(goldBox, giveBox);
        topCard.append(ecoRow);
        container.append(topCard);

        // Per Party Member God-Mode Card
        st.party.forEach((member, idx) => {
            const mCard = el('div', 'mcs-card');
            const mHead = el('div', 'mcs-card-head');
            mHead.append(
                el('h3', 'mcs-card-title', `${member.pc ? '★ Hero' : 'Companion'}: ${member.name} (LV ${member.level ?? st.level})`),
                !member.pc
                    ? (() => {
                          const rm = el('button', 'mcs-btn mcs-btn-sm mcs-btn-danger', 'Remove Ally');
                          rm.type = 'button';
                          rm.addEventListener('click', () => {
                              st.party.splice(idx, 1);
                              sandbox.notify();
                              renderMainPane();
                          });
                          return rm;
                      })()
                    : el('span', 'mcs-unit', 'Player Character'),
            );
            mCard.append(mHead);

            const mGrid = el('div', 'mcs-fields-grid');
            // Name & Level
            const nlBox = el('div', 'mcs-field');
            nlBox.append(el('span', 'mcs-field-label', 'Name & Level'));
            const nlRow = el('div', 'mcs-pair-row');
            const nInp = document.createElement('input');
            nInp.type = 'text';
            nInp.className = 'mcs-input';
            nInp.value = member.name;
            nInp.addEventListener('input', () => {
                member.name = nInp.value || 'Hero';
                sandbox.notify();
            });
            const lvInp = document.createElement('input');
            lvInp.type = 'number';
            lvInp.className = 'mcs-input';
            lvInp.style.width = '88px';
            lvInp.min = '1';
            lvInp.value = String(member.level ?? st.level);
            lvInp.addEventListener('change', () => {
                const lv = Math.max(1, Math.trunc(Number(lvInp.value) || 1));
                sandbox.applyEngineFix({ op: 'lv', target: member.name, value: lv });
                sandbox.notify();
                renderMainPane();
            });
            nlRow.append(nInp, lvInp);
            nlBox.append(nlRow);

            // HP / Max HP
            const hpBox = el('div', 'mcs-field');
            hpBox.append(el('span', 'mcs-field-label', `HP (${member.hp} / ${member.maxHp})`));
            const hpRow = el('div', 'mcs-slider-row');
            const hpRange = document.createElement('input');
            hpRange.type = 'range';
            hpRange.className = 'mcs-range';
            hpRange.min = '0';
            hpRange.max = String(member.maxHp);
            hpRange.value = String(member.hp);
            const maxInp = document.createElement('input');
            maxInp.type = 'number';
            maxInp.className = 'mcs-input';
            maxInp.style.width = '82px';
            maxInp.value = String(member.maxHp);
            hpRange.addEventListener('input', () => {
                member.hp = Number(hpRange.value);
                member.downed = member.hp <= 0;
                hpBox.firstChild.textContent = `HP (${member.hp} / ${member.maxHp})`;
                sandbox.notify();
            });
            maxInp.addEventListener('change', () => {
                member.maxHp = Math.max(1, Math.trunc(Number(maxInp.value) || 20));
                member.hp = Math.min(member.hp, member.maxHp);
                sandbox.notify();
                renderMainPane();
            });
            hpRow.append(hpRange, maxInp);
            hpBox.append(hpRow);

            // Momentum & Position
            const momBox = el('div', 'mcs-field');
            momBox.append(el('span', 'mcs-field-label', `Momentum (${member.momentum}M) & Position`));
            const momRow = el('div', 'mcs-slider-row');
            const momRange = document.createElement('input');
            momRange.type = 'range';
            momRange.className = 'mcs-range';
            momRange.min = '0';
            momRange.max = String(MASTER_CONFIG.balance.momentum.maxMomentum);
            momRange.value = String(member.momentum);
            momRange.addEventListener('input', () => {
                member.momentum = Number(momRange.value);
                momBox.firstChild.textContent = `Momentum (${member.momentum}M) & Position`;
                sandbox.notify();
            });
            const posSel = document.createElement('select');
            posSel.className = 'mcs-select';
            posSel.style.width = '110px';
            for (const p of ['near', 'far', 'cover']) {
                const o = document.createElement('option');
                o.value = p;
                o.textContent = p.toUpperCase();
                if ((member.pos || 'near') === p) o.selected = true;
                posSel.append(o);
            }
            posSel.addEventListener('change', () => {
                member.pos = posSel.value;
                sandbox.notify();
            });
            momRow.append(momRange, posSel);
            momBox.append(momRow);

            mGrid.append(nlBox, hpBox, momBox);
            mCard.append(mGrid);

            // STR / VIT / DEF / SPD God-Mode Build & Stat Allocator (works even mid-battle via force: true!)
            const mLv = getMemberLv(member, st);
            const effStats = memberEffectiveStats(st, member);
            const budget = statBudgetForLv(mLv);
            const cap = maxStatForLv(mLv);
            const unspent = unspentStatPoints(effStats, mLv);
            const activeBuild = detectStatBuild(effStats, mLv);
            const buildTraits = describeMemberBuildTraits(effStats, mLv)?.traits || [];
            const atkBonus = memberFightPower(st, member);
            const innateDefPct = Math.round(innateDefMitigation(effStats.def, mLv) * 100);
            const guardPct = Math.round(defGuardMultiplier(effStats.def, mLv) * 100);
            const dodgeBonus = spdDefenseMomentumBonus(effStats.spd, mLv, 'clean');
            const fleeMod = spdFleeBonus(effStats.spd, mLv);

            const statsPanel = el('div', 'mcs-field');
            statsPanel.style.marginTop = '12px';
            const statsTop = el('div', 'mcs-field-top');
            statsTop.append(
                el('span', 'mcs-field-label', `Character Stats & Build (God-Mode Override · Unspent: ${unspent} / ${budget} · Max/Stat: ${cap})`),
                el('div', 'mcs-field-badges'),
            );
            for (const bKey of STAT_BUILDS) {
                const bLbl = STAT_BUILD_LABELS[bKey] || bKey;
                const pb = el('button', `mcs-btn mcs-btn-sm${activeBuild === bKey ? ' mcs-btn-teal' : ''}`, bLbl);
                pb.type = 'button';
                pb.addEventListener('click', () => {
                    sandbox.applyEngineFix({ op: 'stats', target: member.name, build: bKey, force: true });
                    sandbox.notify();
                    renderMainPane();
                });
                statsTop.lastChild.append(pb);
            }
            statsPanel.append(statsTop);

            const statCardsRow = el('div', 'mcs-tier-cards');
            statCardsRow.style.marginTop = '6px';
            statCardsRow.style.marginBottom = '8px';
            for (const sKey of STAT_KEYS) {
                const val = effStats[sKey] ?? 2;
                const sCell = el('div', 'mcs-tier-card');
                sCell.style.padding = '8px 10px';
                const row = el('div', 'mcs-toggle-row');
                row.append(el('strong', '', `${STAT_LABELS[sKey] || sKey.toUpperCase()}: ${val}`));
                const stepWrap = el('div', 'mcs-pair-row');
                const minusB = el('button', 'mcs-btn mcs-btn-sm', '−');
                minusB.type = 'button';
                minusB.disabled = val <= MIN_STAT_VALUE;
                minusB.addEventListener('click', () => {
                    sandbox.applyEngineFix({ op: 'stats', target: member.name, stat: sKey, delta: -1, force: true });
                    sandbox.notify();
                    renderMainPane();
                });
                const plusB = el('button', 'mcs-btn mcs-btn-sm', '+');
                plusB.type = 'button';
                plusB.disabled = val >= cap || unspent <= 0;
                plusB.addEventListener('click', () => {
                    sandbox.applyEngineFix({ op: 'stats', target: member.name, stat: sKey, delta: 1, force: true });
                    sandbox.notify();
                    renderMainPane();
                });
                stepWrap.append(minusB, plusB);
                row.append(stepWrap);
                sCell.append(row);
                statCardsRow.append(sCell);
            }
            statsPanel.append(statCardsRow);

            const mathLine = [
                `Basic Strike: 1d6+${atkBonus}`,
                `Innate DEF: ${innateDefPct >= 0 ? `-${innateDefPct}% dmg` : `+${Math.abs(innateDefPct)}% dmg taken`}`,
                `DEFEND Stance: ${guardPct}% dmg taken`,
                `Clean Dodge Mom: ${dodgeBonus >= 0 ? `+${dodgeBonus}M` : `${dodgeBonus}M`}`,
                `Flee Roll: ${fleeMod >= 0 ? `+${fleeMod}` : `${fleeMod}`} on 1d6`,
                `AI Build Cues: ${buildTraits.length ? buildTraits.join(', ') : 'Balanced (compact prompt)'}`,
            ].join('  ·  ');
            statsPanel.append(el('div', 'mcs-field-help', mathLine));
            mCard.append(statsPanel);

            // Status toggle chips
            const stWrap = el('div');
            stWrap.style.marginTop = '10px';
            stWrap.append(el('div', 'mcs-field-help', 'Click any status chip to toggle it on/off (2 turns):'));
            const cloud = el('div', 'mcs-chip-cloud');
            cloud.style.marginTop = '6px';
            for (const sName of [...PARTY_BUFFS, ...PARTY_DEBUFFS, ...NSFW_PARTY_BUFFS, ...NSFW_PARTY_DEBUFFS]) {
                const active = (member.statuses?.[sName] ?? 0) > 0;
                const chip = el('button', `mcs-status-chip${active ? ' is-on' : ''}`, active ? `${sName} (${member.statuses[sName]}t)` : sName);
                chip.type = 'button';
                chip.addEventListener('click', () => {
                    member.statuses ??= {};
                    if (member.statuses[sName] > 0) delete member.statuses[sName];
                    else member.statuses[sName] = 2;
                    sandbox.notify();
                    renderMainPane();
                });
                cloud.append(chip);
            }
            stWrap.append(cloud);
            mCard.append(stWrap);
            container.append(mCard);
        });
    } else if (state.godSubTab === 'battle') {
        const bCard = el('div', 'mcs-card');
        const c = st.combat;
        const head = el('div', 'mcs-card-head');
        head.append(
            el('h3', 'mcs-card-title', c ? `Active Battle · Round ${c.round}` : 'No Active Battle (Story Mode)'),
            (() => {
                const row = el('div', 'mcs-field-badges');
                if (!c) {
                    const startBtn = el('button', 'mcs-btn mcs-btn-sm mcs-btn-teal', '⚔ Start Battle Now');
                    startBtn.type = 'button';
                    startBtn.addEventListener('click', () => {
                        sandbox.sendEngineMessage('<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Shadow Stalker","level":2}]} -->');
                        sandbox.notify();
                        renderMainPane();
                    });
                    row.append(startBtn);
                } else {
                    const spawnBtn = el('button', 'mcs-btn mcs-btn-sm mcs-btn-teal', '+ Spawn Enemy');
                    spawnBtn.type = 'button';
                    spawnBtn.addEventListener('click', () => {
                        c.enemies.push({
                            name: `Reinforcement ${c.enemies.length + 1}`,
                            level: st.level,
                            hp: 24,
                            maxHp: 24,
                            line: 25,
                            resolve: 0,
                            pos: 'near',
                            state: 'active',
                            statuses: {},
                        });
                        sandbox.notify();
                        renderMainPane();
                    });
                    const winBtn = el('button', 'mcs-btn mcs-btn-sm', '🏆 Force Victory');
                    winBtn.type = 'button';
                    winBtn.addEventListener('click', () => {
                        sandbox.sendEngineMessage('<!-- RPG_END {"outcome":"victory"} -->');
                        sandbox.notify();
                        renderMainPane();
                    });
                    row.append(spawnBtn, winBtn);
                }
                return row;
            })(),
        );
        bCard.append(head);

        if (c) {
            const ctrlGrid = el('div', 'mcs-fields-grid');
            // Battle Class
            const clsBox = el('div', 'mcs-field');
            clsBox.append(el('span', 'mcs-field-label', 'Battle Class'));
            const clsSel = document.createElement('select');
            clsSel.className = 'mcs-select';
            for (const bc of BATTLE_CLASSES) {
                const o = document.createElement('option');
                o.value = bc;
                o.textContent = bc;
                if (c.cls === bc) o.selected = true;
                clsSel.append(o);
            }
            clsSel.addEventListener('change', () => {
                c.cls = clsSel.value;
                sandbox.syncAmbientFx();
                sandbox.notify();
            });
            clsBox.append(clsSel);

            // Phase & Round
            const phBox = el('div', 'mcs-field');
            phBox.append(el('span', 'mcs-field-label', 'Current Phase & Round'));
            const phRow = el('div', 'mcs-pair-row');
            const phSel = document.createElement('select');
            phSel.className = 'mcs-select';
            for (const [val, lbl] of [
                ['player', 'Player Phase'],
                ['enemy', 'Enemy Turn'],
                ['defense', 'Defense Phase'],
            ]) {
                const o = document.createElement('option');
                o.value = val;
                o.textContent = lbl;
                if (c.phase === val) o.selected = true;
                phSel.append(o);
            }
            phSel.addEventListener('change', () => {
                c.phase = phSel.value;
                if (c.phase === 'player') c.acted = [];
                if (c.phase === 'defense' && (!c.attacks || !c.attacks.length)) {
                    const foe = c.enemies.find((e) => e.state === 'active') || c.enemies[0];
                    if (foe) {
                        sandbox.sendEngineMessage(`<!-- RPG_ATTACK ${JSON.stringify({ attacker: foe.name, name: 'Fierce Lunge', target: st.party[0].name })} -->`);
                    }
                }
                sandbox.notify();
                renderMainPane();
            });
            const rdInp = document.createElement('input');
            rdInp.type = 'number';
            rdInp.className = 'mcs-input';
            rdInp.style.width = '84px';
            rdInp.min = '1';
            rdInp.value = String(c.round);
            rdInp.addEventListener('change', () => {
                c.round = Math.max(1, Math.trunc(Number(rdInp.value) || 1));
                sandbox.notify();
            });
            phRow.append(phSel, rdInp);
            phBox.append(phRow);
            ctrlGrid.append(clsBox, phBox);
            bCard.append(ctrlGrid);
        }
        container.append(bCard);

        // Enemy God-Mode Cards
        if (c) {
            c.enemies.forEach((foe, fIdx) => {
                const fCard = el('div', 'mcs-card');
                const fHead = el('div', 'mcs-card-head');
                fHead.append(
                    el('h3', 'mcs-card-title', `⚔ Enemy: ${foe.name} (${foe.state})`),
                    (() => {
                        const rm = el('button', 'mcs-btn mcs-btn-sm mcs-btn-danger', 'Delete Enemy');
                        rm.type = 'button';
                        rm.addEventListener('click', () => {
                            c.enemies.splice(fIdx, 1);
                            sandbox.notify();
                            renderMainPane();
                        });
                        return rm;
                    })(),
                );
                fCard.append(fHead);

                const fGrid = el('div', 'mcs-fields-grid');
                const nBox = el('div', 'mcs-field');
                nBox.append(el('span', 'mcs-field-label', 'Enemy Name & Level'));
                const nRow = el('div', 'mcs-pair-row');
                const ni = document.createElement('input');
                ni.type = 'text';
                ni.className = 'mcs-input';
                ni.value = foe.name;
                ni.addEventListener('input', () => {
                    foe.name = ni.value || 'Enemy';
                    sandbox.notify();
                });
                const li = document.createElement('input');
                li.type = 'number';
                li.className = 'mcs-input';
                li.style.width = '84px';
                li.value = String(foe.level ?? 1);
                li.addEventListener('change', () => {
                    foe.level = Math.max(1, Number(li.value) || 1);
                    sandbox.notify();
                });
                nRow.append(ni, li);
                nBox.append(nRow);

                const hpBox = el('div', 'mcs-field');
                hpBox.append(el('span', 'mcs-field-label', `HP (${foe.hp} / ${foe.maxHp})`));
                const hpRow = el('div', 'mcs-slider-row');
                const hr = document.createElement('input');
                hr.type = 'range';
                hr.className = 'mcs-range';
                hr.min = '0';
                hr.max = String(foe.maxHp);
                hr.value = String(foe.hp);
                const hMax = document.createElement('input');
                hMax.type = 'number';
                hMax.className = 'mcs-input';
                hMax.style.width = '82px';
                hMax.value = String(foe.maxHp);
                hr.addEventListener('input', () => {
                    foe.hp = Number(hr.value);
                    foe.state = foe.hp <= 0 ? 'defeated' : 'active';
                    hpBox.firstChild.textContent = `HP (${foe.hp} / ${foe.maxHp})`;
                    sandbox.notify();
                });
                hMax.addEventListener('change', () => {
                    foe.maxHp = Math.max(1, Number(hMax.value) || 20);
                    foe.hp = Math.min(foe.hp, foe.maxHp);
                    sandbox.notify();
                    renderMainPane();
                });
                hpRow.append(hr, hMax);
                hpBox.append(hpRow);

                const resBox = el('div', 'mcs-field');
                resBox.append(el('span', 'mcs-field-label', `Resolve (${foe.resolve ?? 0}%) — 100% unlocks Surrender`));
                const rr = document.createElement('input');
                rr.type = 'range';
                rr.className = 'mcs-range';
                rr.min = '0';
                rr.max = '100';
                rr.value = String(foe.resolve ?? 0);
                rr.addEventListener('input', () => {
                    foe.resolve = Number(rr.value);
                    resBox.firstChild.textContent = `Resolve (${foe.resolve}%) — 100% unlocks Surrender`;
                    sandbox.notify();
                });
                resBox.append(rr);

                fGrid.append(nBox, hpBox, resBox);
                fCard.append(fGrid);

                const cloud = el('div', 'mcs-chip-cloud');
                cloud.style.marginTop = '10px';
                for (const sName of [...ENEMY_STATUSES, ...NSFW_ENEMY_STATUSES]) {
                    const active = (foe.statuses?.[sName] ?? 0) > 0;
                    const chip = el('button', `mcs-status-chip${active ? ' is-on' : ''}`, active ? `${sName} (${foe.statuses[sName]}t)` : sName);
                    chip.type = 'button';
                    chip.addEventListener('click', () => {
                        foe.statuses ??= {};
                        if (foe.statuses[sName] > 0) delete foe.statuses[sName];
                        else foe.statuses[sName] = 2;
                        sandbox.notify();
                        renderMainPane();
                    });
                    cloud.append(chip);
                }
                fCard.append(cloud);
                container.append(fCard);
            });
        }

        // Raw Tag & AI Reply Simulator
        const tagCard = el('div', 'mcs-card');
        tagCard.append(
            el('h3', 'mcs-card-title', '1-Click Combat Event & Tag Tester'),
            el('p', 'mcs-card-subtitle', 'Click a quick event or paste any AI reply containing <!-- RPG_... --> tags to test how the engine processes it.'),
        );
        const quickRow = el('div', 'mcs-pill-bar');
        const targetFoe = st.combat?.enemies?.find((e) => e.state === 'active')?.name || 'Enemy';
        for (const [lbl, msg, isUser] of [
            ['⚔ Hero Critical Hit', `[FIGHT → ${targetFoe}]`, true],
            ['🔥 AI Resolves Crit', '<!-- RPG_FIGHT {"verdict":"critical"} -->', false],
            ['✨ Skill Fizzled / Immune', '<!-- RPG_SKILL {"name":"Arc Slash","effect":"damage","verdict":"fizzle"} -->', false],
            ['⚡ Enemy Telegraphs Sweep', `<!-- RPG_ATTACK {"attacker":${JSON.stringify(targetFoe)},"name":"Whirlwind Cleave","target":"ALL"} -->`, false],
            ['🛡 Clean Counter Defense', `<!-- RPG_DEFEND {"target":${JSON.stringify(st.party[0].name)},"verdict":"counter","move":"sidestep & riposte","varied":true} -->`, false],
            ['💬 TALK Breakthrough', `<!-- RPG_TALK {"target":${JSON.stringify(targetFoe)},"verdict":"breakthrough"} -->`, false],
            ['💨 Enemy Flees Battle', `<!-- RPG_LEAVE {"name":${JSON.stringify(targetFoe)}} -->`, false],
            ['🛒 Spawn Merchant Shop', '<!-- RPG_SHOP {"name":"Night Market Apothecary","location":"Lantern Alley Market","region":"Old Quarter","merchant":"Sera","stock":[{"name":"Elixir","price":45,"qty":2,"staple":true,"heal":true},{"name":"Smoke Bomb","price":20,"qty":4,"staple":true,"offense":"area","inflict":"BLINDED"}]} -->', false],
            ['🏕 Full Camp Rest', '<!-- RPG_REST {} -->', false],
        ]) {
            const b = el('button', 'mcs-btn mcs-btn-sm', lbl);
            b.type = 'button';
            b.addEventListener('click', () => {
                sandbox.sendEngineMessage(msg, isUser);
                sandbox.notify();
                renderMainPane();
            });
            quickRow.append(b);
        }
        tagCard.append(quickRow);

        const rawTa = document.createElement('textarea');
        rawTa.className = 'mcs-textarea';
        rawTa.rows = 3;
        rawTa.placeholder = 'Paste an AI message or tag here, e.g. <!-- RPG_GIVE {"item":"Silver Key"} -->';
        const sendRaw = el('button', 'mcs-btn mcs-btn-teal', '▶ Run Through Engine');
        sendRaw.type = 'button';
        sendRaw.style.marginTop = '8px';
        sendRaw.addEventListener('click', () => {
            if (!rawTa.value.trim()) return;
            sandbox.sendEngineMessage(rawTa.value, false, 'Processed custom AI message');
            rawTa.value = '';
            sandbox.notify();
            renderMainPane();
        });
        tagCard.append(rawTa, sendRaw);
        container.append(tagCard);
    } else if (state.godSubTab === 'codex') {
        const scCard = el('div', 'mcs-card');
        scCard.append(
            el('h3', 'mcs-card-title', 'Live Scene & World State'),
            el('p', 'mcs-card-subtitle', 'Changes here update both the HUD Scene Badges and the [Momentum WORLD] AI prompt preview.'),
        );
        const scGrid = el('div', 'mcs-fields-grid');
        const sc = sandbox.world.scene;
        for (const [key, label] of [
            ['location', 'Current Location'],
            ['time', 'Clock Time'],
            ['weather', 'Weather / Atmosphere'],
        ]) {
            const b = el('div', 'mcs-field');
            b.append(el('span', 'mcs-field-label', label));
            const inp = document.createElement('input');
            inp.type = 'text';
            inp.className = 'mcs-input';
            inp.value = sc[key] || '';
            inp.addEventListener('input', () => {
                sc[key] = inp.value;
                st.scene[key] = inp.value;
                sandbox.notify();
            });
            b.append(inp);
            scGrid.append(b);
        }
        for (const [key, label, opts] of [
            ['zone', 'Encounter Zone', ['Dangerous', 'Safe']],
            ['activity', 'Current Activity', ['Exploring', 'Conversation', 'Resting']],
        ]) {
            const b = el('div', 'mcs-field');
            b.append(el('span', 'mcs-field-label', label));
            const sel = document.createElement('select');
            sel.className = 'mcs-select';
            for (const oVal of opts) {
                const o = document.createElement('option');
                o.value = oVal;
                o.textContent = oVal;
                if (sc[key] === oVal) o.selected = true;
                sel.append(o);
            }
            sel.addEventListener('change', () => {
                sc[key] = sel.value;
                st.scene[key] = sel.value;
                sandbox.notify();
            });
            b.append(sel);
            scGrid.append(b);
        }
        scCard.append(scGrid);
        container.append(scCard);

        // NPC Codex Editor
        const npcCard = el('div', 'mcs-card');
        const nHead = el('div', 'mcs-card-head');
        nHead.append(
            el('h3', 'mcs-card-title', `Codex NPCs (${sandbox.world.npcs.length})`),
            (() => {
                const b = el('button', 'mcs-btn mcs-btn-sm mcs-btn-teal', '+ Add NPC');
                b.type = 'button';
                b.addEventListener('click', () => {
                    sandbox.world.npcs.push({
                        name: `New Character ${sandbox.world.npcs.length + 1}`,
                        tier: 'major',
                        major: true,
                        role: 'Wanderer',
                        appearance: '',
                        statusWhere: sc.location || 'Nearby',
                        statusFeel: 'Curious',
                        bonds: [],
                    });
                    sandbox.notify();
                    renderMainPane();
                });
                return b;
            })(),
        );
        npcCard.append(nHead);

        sandbox.world.npcs.forEach((npc, idx) => {
            const row = el('div', 'mcs-field');
            row.style.marginBottom = '10px';
            const top = el('div', 'mcs-field-top');
            top.append(el('span', 'mcs-field-label', `${npc.name} (${npc.major ? 'MAJOR' : 'MINOR'})`));
            const rm = el('button', 'mcs-reset-link', 'Delete');
            rm.type = 'button';
            rm.addEventListener('click', () => {
                sandbox.world.npcs.splice(idx, 1);
                sandbox.notify();
                renderMainPane();
            });
            top.append(rm);
            row.append(top);

            const g = el('div', 'mcs-fields-grid');
            for (const [k, ph] of [
                ['name', 'Name'],
                ['role', 'Role / Occupation'],
                ['appearance', 'Appearance (hair, eyes, build, scars, outfit)'],
                ['statusWhere', 'Whereabouts'],
                ['statusFeel', 'Current Emotion'],
            ]) {
                const i = document.createElement('input');
                i.type = 'text';
                i.className = 'mcs-input';
                i.placeholder = ph;
                i.value = npc[k] || '';
                i.addEventListener('input', () => {
                    npc[k] = i.value;
                    sandbox.notify();
                });
                g.append(i);
            }
            row.append(g);
            npcCard.append(row);
        });
        container.append(npcCard);
    } else {
        // Prompt X-Ray + Audio/FX Test Bench
        const audioCard = el('div', 'mcs-card');
        audioCard.append(
            el('h3', 'mcs-card-title', '🔊 Battle Audio & Visual FX Test Bench'),
            el('p', 'mcs-card-subtitle', 'Test synthesized sound cues at your configured default volume, or load a local MP3/OGG track to preview battle music.'),
        );
        const cueBar = el('div', 'mcs-pill-bar');
        for (const [lbl, cue, fxFn] of [
            ['✦ Encounter Cue + Flash', 'encounter', () => triggerEncounter()],
            ['💥 Defense Impact + Shake', 'encounter', () => triggerDefense()],
            ['🏆 Victory Fanfare + Banner', 'victory', () => triggerResult('victory')],
            ['💨 Escape Cue + Banner', 'escape', () => triggerResult('escape')],
            ['🤝 Truce Cue + Banner', 'truce', () => triggerResult('truce')],
            ['💀 Game Over Shatter', 'gameover', () => triggerResult('gameover')],
        ]) {
            const b = el('button', 'mcs-btn mcs-btn-sm mcs-btn-teal', lbl);
            b.type = 'button';
            b.addEventListener('click', () => {
                document.body.dataset.momentumTheme = sandbox.previewFxTheme;
                sandbox.playSynthCue(cue);
                fxFn();
            });
            cueBar.append(b);
        }
        audioCard.append(cueBar);

        const uploadRow = el('div', 'mcs-pair-row');
        const fileInp = document.createElement('input');
        fileInp.type = 'file';
        fileInp.accept = 'audio/*';
        fileInp.className = 'mcs-input';
        const audioEl = document.createElement('audio');
        audioEl.controls = true;
        audioEl.style.height = '34px';
        fileInp.addEventListener('change', () => {
            const f = fileInp.files?.[0];
            if (!f) return;
            if (sandbox.customAudioUrl) URL.revokeObjectURL(sandbox.customAudioUrl);
            sandbox.customAudioUrl = URL.createObjectURL(f);
            audioEl.src = sandbox.customAudioUrl;
            audioEl.volume = Math.max(0, Math.min(1, Number(state.config.defaults?.audio?.volume ?? 0.5)));
            audioEl.play().catch(() => {});
        });
        uploadRow.append(fileInp, audioEl);
        audioCard.append(uploadRow);
        container.append(audioCard);

        const enginePrompt = sandbox.getLiveEnginePrompt();
        const worldPrompt = sandbox.getLiveWorldPrompt();
        const activeGatePhases = [...rulePhases(st, sandbox.draftInput, { trimDirector: true })].join(', ');

        const xrayCard = el('div', 'mcs-card');
        xrayCard.append(
            el('h3', 'mcs-card-title', `Live [MOMENTUM ENGINE] Prompt (~${Math.ceil(enginePrompt.length / 4)} tokens)`),
            el('p', 'mcs-card-subtitle', `Active Rule-Gate Phases for this turn: ${activeGatePhases || 'none'}`),
        );
        const pTa = document.createElement('textarea');
        pTa.className = 'mcs-textarea';
        pTa.rows = 11;
        pTa.readOnly = true;
        pTa.value = enginePrompt;
        xrayCard.append(pTa);

        const wTitle = el('h3', 'mcs-card-title', `Live [Momentum WORLD] Block (~${Math.ceil((worldPrompt || '').length / 4)} tokens)`);
        wTitle.style.margin = '16px 0 8px';
        const wTa = document.createElement('textarea');
        wTa.className = 'mcs-textarea';
        wTa.rows = 7;
        wTa.readOnly = true;
        wTa.value = worldPrompt || '(Empty)';
        xrayCard.append(wTitle, wTa);
        container.append(xrayCard);
    }
}

// ---------- Modals (Export & Snapshots) ----------

function closeModal() {
    document.querySelector('.mcs-modal-backdrop')?.remove();
}

function openExportModal() {
    closeModal();
    const diff = computeMasterDiff(state.config, FACTORY_MASTER_CONFIG) ?? {};
    const count = countDiffLeaves(diff);

    const backdrop = el('div', 'mcs-modal-backdrop');
    backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeModal();
    });
    const modal = el('div', 'mcs-modal');
    modal.append(
        el('h2', '', '⬇ Save & Export Your Refined Extension'),
        el('p', 'mcs-page-desc', `You currently have ${count} customization${count === 1 ? '' : 's'} active. Choose whichever option feels easiest — zero coding needed!`),
    );

    const box1 = el('div', 'mcs-step-box');
    box1.style.marginTop = '14px';
    box1.append(
        el('h4', 'mcs-card-title', 'Option 1 (Recommended): Download Ready-to-Use .ZIP Package'),
        el('p', 'mcs-field-help', 'Contains modules/masterConfig.js, manifest.json, and a 3-step HOW-TO-APPLY note. Just unzip into your MomentumCompanion folder!'),
    );
    const btnZip = el('button', 'mcs-btn mcs-btn-primary', '⬇ Download Updated Extension Files (.zip)');
    btnZip.type = 'button';
    btnZip.style.marginTop = '8px';
    btnZip.addEventListener('click', downloadZipBundle);
    box1.append(btnZip);

    const box2 = el('div', 'mcs-step-box');
    box2.append(
        el('h4', 'mcs-card-title', 'Option 2: Single-File Drag & Drop for GitHub.com'),
        el('p', 'mcs-field-help', 'Downloads masterConfig.js by itself. On GitHub, open the "modules" folder -> "Upload files" -> drag masterConfig.js in -> Commit!'),
    );
    const row2 = el('div', 'mcs-field-badges');
    row2.style.marginTop = '8px';
    const btnSingle = el('button', 'mcs-btn mcs-btn-teal', '⬇ Download masterConfig.js');
    btnSingle.type = 'button';
    btnSingle.addEventListener('click', downloadSingleMasterConfig);
    const btnManifest = el('button', 'mcs-btn', '⬇ Download manifest.json');
    btnManifest.type = 'button';
    btnManifest.addEventListener('click', () => {
        downloadBlob(new Blob([buildExportedManifestJson()], { type: 'application/json' }), 'manifest.json');
        showToast('Downloaded manifest.json!');
    });
    row2.append(btnSingle, btnManifest);
    box2.append(row2);

    const box3 = el('div', 'mcs-step-box');
    box3.append(
        el('h4', 'mcs-card-title', 'Option 3: 1-Click Direct Folder Save (Desktop Chrome / Edge)'),
        el('p', 'mcs-field-help', 'Pick your MomentumCompanion folder on your PC and this editor will write the updated files directly inside it.'),
    );
    const btnDir = el('button', 'mcs-btn', state.folderName ? `💾 Overwrite directly into "${state.folderName}"` : '📂 Pick Folder & Save Directly');
    btnDir.type = 'button';
    btnDir.style.marginTop = '8px';
    btnDir.addEventListener('click', async () => {
        await saveDirectlyToFolder();
        closeModal();
    });
    box3.append(btnDir);

    const footer = el('div', 'mcs-toggle-row');
    footer.style.marginTop = '14px';
    const btnPreset = el('button', 'mcs-btn mcs-btn-sm', 'Export Backup Preset (.json)');
    btnPreset.type = 'button';
    btnPreset.addEventListener('click', downloadPresetJson);
    const btnClose = el('button', 'mcs-btn', 'Close');
    btnClose.type = 'button';
    btnClose.addEventListener('click', closeModal);
    footer.append(btnPreset, btnClose);

    modal.append(box1, box2, box3, footer);
    backdrop.append(modal);
    document.body.appendChild(backdrop);
}

function openSnapshotsModal() {
    closeModal();
    const readSnaps = () => {
        try {
            return JSON.parse(localStorage.getItem(STORAGE_SNAPSHOTS_KEY) || '[]');
        } catch {
            return [];
        }
    };
    const writeSnaps = (list) => localStorage.setItem(STORAGE_SNAPSHOTS_KEY, JSON.stringify(list));

    const backdrop = el('div', 'mcs-modal-backdrop');
    backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeModal();
    });
    const modal = el('div', 'mcs-modal');
    modal.append(
        el('h2', '', '★ Saved Snapshots & Presets'),
        el('p', 'mcs-page-desc', 'Save different versions of your tweaks (e.g. "Tougher Bosses", "Neon Theme") and switch between them anytime.'),
    );

    const saveRow = el('div', 'mcs-pair-row');
    saveRow.style.margin = '14px 0';
    const nameInp = document.createElement('input');
    nameInp.type = 'text';
    nameInp.className = 'mcs-input';
    nameInp.placeholder = 'Snapshot name (e.g. My Balanced v1.2)…';
    const saveBtn = el('button', 'mcs-btn mcs-btn-teal', '+ Save Snapshot');
    saveBtn.type = 'button';
    saveBtn.addEventListener('click', () => {
        const name = nameInp.value.trim() || `Snapshot ${new Date().toLocaleTimeString()}`;
        const list = readSnaps();
        list.unshift({
            name,
            at: new Date().toLocaleString(),
            overrides: computeMasterDiff(state.config, FACTORY_MASTER_CONFIG) ?? {},
        });
        writeSnaps(list.slice(0, 30));
        openSnapshotsModal();
        showToast(`Saved snapshot "${name}"!`);
    });
    saveRow.append(nameInp, saveBtn);
    modal.append(saveRow);

    const snaps = readSnaps();
    if (!snaps.length) {
        modal.append(el('div', 'mcs-step-box', 'No saved snapshots yet. Give your current setup a name above!'));
    } else {
        snaps.forEach((sn, idx) => {
            const row = el('div', 'mcs-step-box mcs-toggle-row');
            const info = el('div');
            info.append(
                el('div', 'mcs-field-label', sn.name),
                el('div', 'mcs-field-help', `${sn.at} · ${countDiffLeaves(sn.overrides)} tweaks`),
            );
            const btns = el('div', 'mcs-field-badges');
            const loadB = el('button', 'mcs-btn mcs-btn-sm mcs-btn-teal', 'Load');
            loadB.type = 'button';
            loadB.addEventListener('click', () => {
                commitConfigUpdate((cfg) => {
                    Object.assign(cfg, deepMerge(FACTORY_MASTER_CONFIG, sn.overrides));
                }, { reRenderMain: true, reloadScenario: true });
                closeModal();
                showToast(`Loaded "${sn.name}"!`);
            });
            const delB = el('button', 'mcs-btn mcs-btn-sm mcs-btn-danger', 'Delete');
            delB.type = 'button';
            delB.addEventListener('click', () => {
                const next = readSnaps();
                next.splice(idx, 1);
                writeSnaps(next);
                openSnapshotsModal();
            });
            btns.append(loadB, delB);
            row.append(info, btns);
            modal.append(row);
        });
    }

    const foot = el('div', 'mcs-toggle-row');
    foot.style.marginTop = '14px';
    const resetAll = el('button', 'mcs-btn mcs-btn-danger', '↺ Reset Entire Extension to Factory Defaults');
    resetAll.type = 'button';
    resetAll.addEventListener('click', () => {
        commitConfigUpdate((cfg) => {
            Object.assign(cfg, deepClone(FACTORY_MASTER_CONFIG));
        }, { reRenderMain: true, reloadScenario: true });
        closeModal();
        showToast('Restored all original factory defaults!');
    });
    const closeB = el('button', 'mcs-btn', 'Close');
    closeB.type = 'button';
    closeB.addEventListener('click', closeModal);
    foot.append(resetAll, closeB);

    modal.append(foot);
    backdrop.append(modal);
    document.body.appendChild(backdrop);
}

// ---------- Main Layout Rendering ----------

function sectionChangeCount(sec) {
    const diff = computeMasterDiff(state.config, FACTORY_MASTER_CONFIG) ?? {};
    if (sec.id === 'overview') return countDiffLeaves(diff.manifest) + countDiffLeaves(diff.defaults);
    if (sec.id === 'balance') {
        return (
            countDiffLeaves(diff.balance?.party) +
            countDiffLeaves(diff.balance?.stats) +
            countDiffLeaves(diff.balance?.enemies) +
            countDiffLeaves(diff.balance?.momentum) +
            countDiffLeaves(diff.balance?.combat)
        );
    }
    if (sec.id === 'economy') {
        return (
            countDiffLeaves(diff.balance?.economy) +
            countDiffLeaves(diff.balance?.diplomacy) +
            countDiffLeaves(diff.balance?.encounters)
        );
    }
    if (sec.id === 'prompts') {
        return (
            countDiffLeaves(diff.prompts?.engineSections) +
            countDiffLeaves(diff.prompts?.responseLength) +
            countDiffLeaves(diff.prompts?.paragraphDensity) +
            countDiffLeaves(diff.prompts?.tracker) +
            countDiffLeaves(diff.prompts?.ruleGates)
        );
    }
    if (sec.id === 'wording') return countDiffLeaves(diff.uiText) + countDiffLeaves(diff.prompts?.flavor);
    if (sec.id === 'visuals') return countDiffLeaves(diff.visuals);
    return 0;
}

function updateTopBarIndicators() {
    const diff = computeMasterDiff(state.config, FACTORY_MASTER_CONFIG) ?? {};
    const total = countDiffLeaves(diff);
    const pill = document.getElementById('mcs-diff-pill');
    if (pill) {
        pill.textContent = total === 0 ? 'Factory Defaults' : `${total} tweak${total === 1 ? '' : 's'} active`;
        pill.classList.toggle('has-changes', total > 0);
        pill.classList.toggle('is-filtering', state.onlyModified);
    }
    const verEl = document.getElementById('mcs-brand-sub');
    if (verEl) {
        verEl.textContent = `v${state.config.manifest?.version || '1.1.1'}${state.folderName ? ` · 📁 ${state.folderName}` : ' · Standalone Visual Studio'}`;
    }
    const undoBtn = document.getElementById('mcs-undo-btn');
    const redoBtn = document.getElementById('mcs-redo-btn');
    if (undoBtn) undoBtn.disabled = state.history.length === 0;
    if (redoBtn) redoBtn.disabled = state.future.length === 0;
    const directBtn = document.getElementById('mcs-direct-save-btn');
    if (directBtn && state.folderName) directBtn.textContent = `💾 Save to "${state.folderName}"`;
}

function updateSidebarBadges() {
    for (const sec of STUDIO_SECTIONS) {
        const badge = document.getElementById(`mcs-nav-count-${sec.id}`);
        if (!badge) continue;
        const cnt = sectionChangeCount(sec);
        badge.textContent = cnt > 0 ? String(cnt) : '';
        badge.style.display = cnt > 0 ? 'inline-block' : 'none';
    }
}

function renderSidebar() {
    const nav = document.getElementById('mcs-sidebar');
    if (!nav) return;
    nav.replaceChildren();

    let lastGroup = '';
    for (const sec of STUDIO_SECTIONS) {
        if (sec.group !== lastGroup) {
            lastGroup = sec.group;
            nav.append(el('div', 'mcs-nav-group-label', sec.group));
        }
        const btn = el('button', `mcs-nav-btn${state.activeSection === sec.id && !state.searchQuery ? ' is-active' : ''}`);
        btn.type = 'button';
        btn.id = `mcs-nav-${sec.id}`;
        const cnt = sectionChangeCount(sec);
        const badge = el('span', 'mcs-nav-count', cnt > 0 ? String(cnt) : '');
        badge.id = `mcs-nav-count-${sec.id}`;
        badge.style.display = cnt > 0 ? 'inline-block' : 'none';
        btn.append(el('span', 'mcs-nav-icon', sec.icon), el('span', '', sec.shortTitle), badge);
        btn.addEventListener('click', () => {
            state.activeSection = sec.id;
            if (state.searchQuery) {
                state.searchQuery = '';
                const sInp = document.getElementById('mcs-global-search');
                if (sInp) sInp.value = '';
            }
            renderSidebar();
            renderMainPane();
        });
        nav.append(btn);
    }

    const foot = el('div', 'mcs-sidebar-footer');
    foot.textContent = 'Tip: Drag & drop your masterConfig.js or preset .json anywhere onto this window to load it.';
    nav.append(foot);
}

function renderStandardCards(container, cards) {
    for (const c of cards) {
        const nodes = (c.fields || []).map(createFieldNode).filter(Boolean);
        if (!nodes.length && !c.customWidget) continue;
        const card = el('div', 'mcs-card');
        const head = el('div', 'mcs-card-head');
        const left = el('div');
        left.append(el('h3', 'mcs-card-title', c.title));
        if (c.subtitle) left.append(el('p', 'mcs-card-subtitle', c.subtitle));
        head.append(left);
        card.append(head);

        if (c.customWidget === 'skillTiers' && !state.searchQuery) card.append(renderSkillTierCards());
        if (c.customWidget === 'gearTiers' && !state.searchQuery) card.append(renderGearTierCards());

        const grid = el('div', 'mcs-fields-grid');
        nodes.forEach((n) => grid.append(n));
        card.append(grid);
        container.append(card);
    }
}

function renderMainPane() {
    const main = document.getElementById('mcs-main');
    if (!main) return;
    main.replaceChildren();

    // Global Search Mode searches across EVERY section's fields at once!
    if (state.searchQuery) {
        const head = el('div', 'mcs-page-head');
        const left = el('div');
        left.append(
            el('h2', 'mcs-page-title', `Search Results for “${state.searchQuery}”`),
            el('p', 'mcs-page-desc', 'Showing matching settings across every category in Momentum Companion.'),
        );
        head.append(left);
        main.append(head);

        for (const sec of STUDIO_SECTIONS) {
            if (sec.cards?.length) renderStandardCards(main, sec.cards);
        }
        renderPromptsPage(main);
        if (main.children.length === 1) {
            main.append(el('div', 'mcs-card', 'No settings matched that search word. Try "HP", "boss", "Momentum", "flee", "color", or "button".'));
        }
        return;
    }

    const sec = STUDIO_SECTIONS.find((s) => s.id === state.activeSection) || STUDIO_SECTIONS[0];
    const head = el('div', 'mcs-page-head');
    const left = el('div');
    left.append(el('h2', 'mcs-page-title', `${sec.icon} ${sec.title}`), el('p', 'mcs-page-desc', sec.description));
    head.append(left);
    main.append(head);

    if (sec.hasBenchmark) main.append(renderBalancePresetsAndBenchmark());

    if (sec.customWidgetTop === 'flavorAndStatuses') {
        const subBar = el('div', 'mcs-pill-bar');
        for (const [id, lbl] of [
            ['ui', '🔤 HUD Buttons, Headers & Badges'],
            ['sfw', '🎲 SFW Encounter Angles'],
            ['nsfw', '🔞 Built-In NSFW Themes (44)'],
            ['statuses', `✨ HUD Status Effect Descriptions (${Object.keys(STATUS_INFO).length})`],
        ]) {
            const b = el('button', `mcs-pill${state.flavorSubTab === id ? ' is-active' : ''}`, lbl);
            b.type = 'button';
            b.addEventListener('click', () => {
                state.flavorSubTab = id;
                renderMainPane();
            });
            subBar.append(b);
        }
        main.append(subBar);

        if (state.flavorSubTab === 'sfw') {
            main.append(
                renderWeightedListEditor({
                    title: 'SFW Random Encounter Opening Angles',
                    subtitle: 'Rolled automatically so random battles start with varied motives and situations.',
                    listPath: 'prompts.flavor.encounterFlavors',
                }),
            );
            return;
        }
        if (state.flavorSubTab === 'nsfw') {
            main.append(
                renderWeightedListEditor({
                    title: 'Built-In NSFW Encounter Themes & Weights',
                    subtitle: 'Higher weight = rolled more often when NSFW Battles are turned on. "Pervert that fits within context" defaults to weight 28 (~39%).',
                    listPath: 'prompts.flavor.nsfwThemes',
                }),
            );
            return;
        }
        if (state.flavorSubTab === 'statuses') {
            main.append(renderStatusTooltipsEditor());
            return;
        }
    }

    if (sec.customPage === 'prompts') {
        renderPromptsPage(main);
        return;
    }
    if (sec.customPage === 'visuals') {
        renderVisualsPage(main);
        return;
    }
    if (sec.customPage === 'godmode') {
        renderGodModePage(main);
        return;
    }

    renderStandardCards(main, sec.cards);
}

function renderDock() {
    const skinSel = document.getElementById('mcs-skin-select');
    if (skinSel && skinSel.value !== sandbox.previewSkin) skinSel.value = sandbox.previewSkin;
    const fxSel = document.getElementById('mcs-fxtheme-select');
    if (fxSel && fxSel.value !== sandbox.previewFxTheme) fxSel.value = sandbox.previewFxTheme;

    const host = document.getElementById('form_sheld');
    if (host) sandbox.renderLiveHud(host);

    const draftInp = document.getElementById('mcs-sim-draft');
    if (draftInp && document.activeElement !== draftInp) {
        draftInp.value = sandbox.draftInput || '';
    }

    const logBox = document.getElementById('mcs-sim-log');
    if (logBox) {
        logBox.replaceChildren();
        if (!sandbox.eventsLog.length) {
            logBox.append(el('div', 'mcs-log-entry', 'Click any button on the live HUD above to test commands & math!'));
        } else {
            for (const ev of sandbox.eventsLog.slice(0, 18)) {
                logBox.append(el('div', `mcs-log-entry is-${ev.kind}`, ev.text));
            }
        }
    }
}

function renderAll() {
    updateTopBarIndicators();
    renderSidebar();
    renderMainPane();
    renderDock();
}

// ---------- Bootstrapping ----------

function initStudio() {
    document.body.classList.add('mcs-body');
    loadSavedDraft();
    applyMasterVisualStyles(document);

    const app = document.getElementById('mcs-app-root');
    app.innerHTML = `
        <header class="mcs-topbar">
            <div class="mcs-brand">
                <div class="mcs-brand-mark">✦</div>
                <div>
                    <h1 class="mcs-brand-title">Momentum Master No Code Editor</h1>
                    <span class="mcs-brand-sub" id="mcs-brand-sub">v1.1.1 · Standalone Visual Studio</span>
                </div>
            </div>

            <div class="mcs-search-wrap">
                <span class="mcs-search-icon">🔍</span>
                <input id="mcs-global-search" type="search" class="mcs-search-input" placeholder="Search any rule, number, prompt, color, or button text…" />
            </div>

            <div class="mcs-top-actions">
                <button id="mcs-diff-pill" type="button" class="mcs-diff-pill" title="Click to filter to modified settings only">Factory Defaults</button>
                <button id="mcs-undo-btn" type="button" class="mcs-btn mcs-btn-sm" title="Undo (Ctrl+Z)" disabled>↶</button>
                <button id="mcs-redo-btn" type="button" class="mcs-btn mcs-btn-sm" title="Redo (Ctrl+Y)" disabled>↷</button>
                <button id="mcs-snapshots-btn" type="button" class="mcs-btn">★ Presets</button>
                <button id="mcs-load-btn" type="button" class="mcs-btn" title="Load existing MomentumCompanion folder or masterConfig.js">📂 Load</button>
                <button id="mcs-direct-save-btn" type="button" class="mcs-btn mcs-btn-teal" title="Save directly into your MomentumCompanion folder">💾 Save to Folder</button>
                <button id="mcs-export-btn" type="button" class="mcs-btn mcs-btn-primary">⬇ Download Files</button>
            </div>
            <input id="mcs-hidden-file-input" type="file" accept=".js,.json" multiple hidden />
        </header>

        <div id="mcs-workspace" class="mcs-workspace">
            <nav id="mcs-sidebar" class="mcs-sidebar" aria-label="Editor sections"></nav>
            <main id="mcs-main" class="mcs-main"></main>
            <aside id="mcs-preview-dock" class="mcs-preview-dock" aria-label="Live Momentum HUD Preview">
                <div class="mcs-dock-head">
                    <span class="mcs-dock-title">⚡ Live Interactive HUD</span>
                    <div class="mcs-field-badges">
                        <button id="mcs-wide-toggle" type="button" class="mcs-btn mcs-btn-sm" title="Expand or shrink preview column">⇄ Resize</button>
                    </div>
                </div>
                <div class="mcs-dock-body">
                    <div class="mcs-stage-frame" id="sheld">
                        <div class="mcs-stage-toolbar">
                            <select id="mcs-scenario-select" class="mcs-select" style="flex:1;min-width:170px" aria-label="Preview scenario"></select>
                            <select id="mcs-skin-select" class="mcs-select" style="width:122px" aria-label="Preview HUD skin">
                                <option value="classic">Skin: Classic</option>
                                <option value="slate">Skin: Slate</option>
                                <option value="duskfall">Skin: Duskfall</option>
                            </select>
                        </div>
                        <div class="mcs-stage-toolbar" style="margin-top:-4px">
                            <button id="mcs-fx-flash-btn" type="button" class="mcs-btn mcs-btn-sm">✦ Flash</button>
                            <button id="mcs-fx-shake-btn" type="button" class="mcs-btn mcs-btn-sm">💥 Shake</button>
                            <button id="mcs-fx-win-btn" type="button" class="mcs-btn mcs-btn-sm">🏆 Win FX</button>
                            <button id="mcs-ambient-btn" type="button" class="mcs-btn mcs-btn-sm">✨ Ambient: Off</button>
                            <select id="mcs-fxtheme-select" class="mcs-select" style="width:118px;height:27px;padding:0 6px;font-size:11.5px" aria-label="FX Theme">
                                <option value="classic">FX: Classic</option>
                                <option value="duskfall">FX: Duskfall</option>
                            </select>
                        </div>

                        <div id="chat"></div>
                        <div id="form_sheld"></div>

                        <div class="mcs-sim-chatbar">
                            <input id="mcs-sim-draft" type="text" class="mcs-input" placeholder="Click HUD buttons or type a battle move…" />
                            <button id="mcs-sim-play-btn" type="button" class="mcs-btn mcs-btn-teal">▶ Play Turn</button>
                        </div>
                    </div>

                    <div>
                        <div class="mcs-toggle-row" style="margin-bottom:6px">
                            <span class="mcs-field-label" style="font-size:12px">Engine Roll & Event Breakdown</span>
                            <button id="mcs-reset-scenario-btn" type="button" class="mcs-reset-link">↻ Restart Scenario</button>
                        </div>
                        <div id="mcs-sim-log" class="mcs-sim-log"></div>
                    </div>
                </div>
            </aside>
        </div>
    `;

    // Populate Scenario dropdown
    const scenSel = document.getElementById('mcs-scenario-select');
    for (const sc of SCENARIO_PRESETS) {
        const o = document.createElement('option');
        o.value = sc.id;
        o.textContent = sc.label;
        if (sc.id === sandbox.scenario) o.selected = true;
        scenSel.append(o);
    }
    scenSel.addEventListener('change', () => {
        sandbox.loadScenario(scenSel.value);
        if (state.activeSection === 'godmode') renderMainPane();
    });

    const skinSel = document.getElementById('mcs-skin-select');
    skinSel.value = sandbox.previewSkin;
    skinSel.addEventListener('change', () => {
        sandbox.previewSkin = skinSel.value;
        state.visualSkinTab = skinSel.value;
        renderDock();
        if (state.activeSection === 'visuals') renderMainPane();
    });

    const fxSel = document.getElementById('mcs-fxtheme-select');
    fxSel.value = sandbox.previewFxTheme;
    fxSel.addEventListener('change', () => {
        sandbox.previewFxTheme = fxSel.value;
        document.body.dataset.momentumTheme = fxSel.value;
        sandbox.syncAmbientFx();
    });

    document.getElementById('mcs-fx-flash-btn').addEventListener('click', () => {
        document.body.dataset.momentumTheme = sandbox.previewFxTheme;
        sandbox.playSynthCue('encounter');
        triggerEncounter();
    });
    document.getElementById('mcs-fx-shake-btn').addEventListener('click', () => {
        document.body.dataset.momentumTheme = sandbox.previewFxTheme;
        triggerDefense();
    });
    document.getElementById('mcs-fx-win-btn').addEventListener('click', () => {
        document.body.dataset.momentumTheme = sandbox.previewFxTheme;
        sandbox.playSynthCue('victory');
        triggerResult('victory');
    });
    const ambBtn = document.getElementById('mcs-ambient-btn');
    ambBtn.addEventListener('click', () => {
        sandbox.ambientPreviewOn = !sandbox.ambientPreviewOn;
        ambBtn.textContent = sandbox.ambientPreviewOn ? '✨ Ambient: ON' : '✨ Ambient: Off';
        ambBtn.classList.toggle('mcs-btn-teal', sandbox.ambientPreviewOn);
        sandbox.syncAmbientFx();
    });

    document.getElementById('mcs-sim-play-btn').addEventListener('click', () => {
        const inp = document.getElementById('mcs-sim-draft');
        sandbox.simulateTurnFromCommand(inp.value);
        if (state.activeSection === 'godmode') renderMainPane();
    });
    document.getElementById('mcs-sim-draft').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            sandbox.simulateTurnFromCommand(e.target.value);
            if (state.activeSection === 'godmode') renderMainPane();
        }
    });
    document.getElementById('mcs-reset-scenario-btn').addEventListener('click', () => {
        sandbox.loadScenario(sandbox.scenario);
        if (state.activeSection === 'godmode') renderMainPane();
    });

    // Top bar bindings
    const searchInp = document.getElementById('mcs-global-search');
    searchInp.addEventListener('input', () => {
        state.searchQuery = searchInp.value.trim();
        renderSidebar();
        renderMainPane();
    });

    document.getElementById('mcs-diff-pill').addEventListener('click', () => {
        state.onlyModified = !state.onlyModified;
        updateTopBarIndicators();
        renderMainPane();
    });
    document.getElementById('mcs-undo-btn').addEventListener('click', undo);
    document.getElementById('mcs-redo-btn').addEventListener('click', redo);
    document.getElementById('mcs-snapshots-btn').addEventListener('click', openSnapshotsModal);
    document.getElementById('mcs-load-btn').addEventListener('click', openExtensionFolderDirect);
    document.getElementById('mcs-direct-save-btn').addEventListener('click', saveDirectlyToFolder);
    document.getElementById('mcs-export-btn').addEventListener('click', openExportModal);

    document.getElementById('mcs-wide-toggle').addEventListener('click', () => {
        const ws = document.getElementById('mcs-workspace');
        state.previewMode = state.previewMode === 'normal' ? 'wide' : 'normal';
        ws.classList.toggle('is-preview-wide', state.previewMode === 'wide');
    });

    const hiddenFile = document.getElementById('mcs-hidden-file-input');
    hiddenFile.addEventListener('change', async () => {
        for (const f of hiddenFile.files || []) {
            try {
                await importTextContent(f.name, await f.text());
            } catch (err) {
                showToast(`Could not read ${f.name}: ${err.message}`);
            }
        }
        hiddenFile.value = '';
    });

    // Drag & Drop anywhere on window
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', async (e) => {
        e.preventDefault();
        for (const f of e.dataTransfer?.files || []) {
            try {
                const ok = await importTextContent(f.name, await f.text());
                if (!ok) showToast(`Skipped ${f.name} (drop masterConfig.js, manifest.json, or a preset .json)`);
            } catch (err) {
                showToast(`Failed to load ${f.name}: ${err.message}`);
            }
        }
    });

    // Keyboard Undo / Redo
    window.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
            if (document.activeElement?.tagName === 'TEXTAREA' || document.activeElement?.tagName === 'INPUT') return;
            e.preventDefault();
            undo();
        } else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) {
            if (document.activeElement?.tagName === 'TEXTAREA' || document.activeElement?.tagName === 'INPUT') return;
            e.preventDefault();
            redo();
        }
    });

    sandbox.onOpenCodexTab = () => {
        state.activeSection = 'godmode';
        state.godSubTab = 'codex';
        renderSidebar();
        renderMainPane();
    };
    sandbox.onOpenShopModal = () => {
        openShopPreviewModal();
    };
    sandbox.onChange = () => {
        renderDock();
    };
    sandbox.onHudFix = () => {
        if (state.activeSection === 'godmode') renderMainPane();
    };

    renderAll();
}

function openShopPreviewModal() {
    document.querySelector('.mcs-modal-backdrop')?.remove();
    const backdrop = el('div', 'mcs-modal-backdrop');
    const modal = el('div', 'mcs-modal');
    modal.style.maxWidth = '720px';
    const closeModal = () => backdrop.remove();
    backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeModal();
    });

    const head = el('div', 'mcs-card-head');
    const left = el('div');
    left.append(
        el('h3', 'mcs-card-title', '🛒 Live Persistent Shop Screen Preview'),
        el('p', 'mcs-card-subtitle', 'Runs the real Momentum Companion Shop UI (buy, sell, buyback, restock, and add/remove stock). Switch HUD scenario to Story Mode to trade!'),
    );
    const closeBtn = el('button', 'mcs-btn mcs-btn-sm', 'Close');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', closeModal);
    head.append(left, closeBtn);
    modal.append(head);

    const view = buildShopView(sandbox.state, {
        scene: sandbox.state?.scene,
        getState: () => sandbox.state,
        getScene: () => sandbox.state?.scene,
        onFix: (fixOp) => {
            sandbox.applyEngineFix(fixOp);
            sandbox.notify();
            if (state.activeSection === 'godmode') renderMainPane();
        },
    });
    modal.append(view);
    backdrop.append(modal);
    document.body.appendChild(backdrop);
}

initStudio();
