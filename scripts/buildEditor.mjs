// Builds the standalone, 100% offline-capable single-file visual Master Editor (editor.html)
// from the live Momentum Companion engine, HUD, Visual FX, and studio/* modules.
// Zero npm dependencies required — run with: node scripts/buildEditor.mjs

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const ENTRY_REL = 'studio/editorApp.js';
const PREFIX = 'momentum-studio/';

/** Collects all transitive ES modules starting from entryRel and rewrites relative specifiers to importmap keys. */
function collectModules(entryRel) {
    const visited = new Map();

    // Matches static ES module `from './...'` and side-effect `import './...'`
    const FROM_RE = /(\b(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?)(['"])(\.\.?\/[^'"]+)\2/g;

    function visit(relPath) {
        const normalized = relPath.replace(/\\/g, '/');
        if (visited.has(normalized)) return;

        const absPath = path.resolve(ROOT, normalized);
        if (!absPath.startsWith(ROOT)) {
            throw new Error(`Refusing external SillyTavern import outside repo: ${normalized}`);
        }
        const raw = readFileSync(absPath, 'utf8');
        visited.set(normalized, ''); // placeholder to break cycles

        const dir = path.posix.dirname(normalized);
        const deps = [];
        const rewritten = raw.replace(FROM_RE, (full, head, quote, spec) => {
            const targetRel = path.posix.normalize(path.posix.join(dir, spec));
            deps.push(targetRel);
            return `${head}${quote}${PREFIX}${targetRel}${quote}`;
        });

        visited.set(normalized, rewritten);
        for (const dep of deps) visit(dep);
    }

    visit(entryRel);
    return Object.fromEntries(visited.entries());
}

function safeJsonForInlineScript(value) {
    return JSON.stringify(value)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

const modulesMap = collectModules(ENTRY_REL);
const extensionCss = readFileSync(path.join(ROOT, 'style.css'), 'utf8');
const studioCss = readFileSync(path.join(ROOT, 'studio/editorStyles.css'), 'utf8');
const rawMasterConfig = readFileSync(path.join(ROOT, 'modules/masterConfig.js'), 'utf8');
const rawManifest = readFileSync(path.join(ROOT, 'manifest.json'), 'utf8');

const html = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Momentum Master No Code Editor</title>
    <meta name="description" content="Standalone visual editor and live God-Mode debugger for Momentum Companion. Tune combat math, prompts, colors, HUD wording, and download updated extension files with zero coding." />
    <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%23171e2a'/%3E%3Ctext x='16' y='22' text-anchor='middle' font-size='18' fill='%23f5b942'%3E%E2%9C%A6%3C/text%3E%3C/svg%3E" />
    <style id="momentum-extension-base-css">
${extensionCss}
    </style>
    <style id="momentum-studio-ui-css">
${studioCss}
    </style>
</head>
<body class="mcs-body">
    <div id="mcs-app-root" class="mcs-app"></div>
    <script>
    (function () {
        const MODULES = ${safeJsonForInlineScript(modulesMap)};
        window.__MOMENTUM_RAW_SOURCES__ = {
            'modules/masterConfig.js': ${safeJsonForInlineScript(rawMasterConfig)}
        };
        window.__MOMENTUM_RAW_MANIFEST__ = ${safeJsonForInlineScript(rawManifest)};

        const imports = {};
        for (const [rel, code] of Object.entries(MODULES)) {
            const blob = new Blob([code + '\\n//# sourceURL=' + rel], { type: 'text/javascript' });
            imports[${safeJsonForInlineScript(PREFIX)} + rel] = URL.createObjectURL(blob);
        }

        const mapScript = document.createElement('script');
        mapScript.type = 'importmap';
        mapScript.textContent = JSON.stringify({ imports });
        document.head.appendChild(mapScript);

        const boot = document.createElement('script');
        boot.type = 'module';
        boot.textContent = "import '${PREFIX}${ENTRY_REL}';";
        document.body.appendChild(boot);
    })();
    </script>
</body>
</html>
`;

const outPath = path.join(ROOT, 'editor.html');
writeFileSync(outPath, html, 'utf8');
console.log(`Built ${outPath} (${Object.keys(modulesMap).length} live modules bundled, ${(Buffer.byteLength(html) / 1024).toFixed(1)} KB).`);
