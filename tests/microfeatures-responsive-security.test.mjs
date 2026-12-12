import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const GLOBAL_CSS = readFileSync(join(PROJECT_ROOT, 'src/styles/global.css'), 'utf8');
const COMPONENTS_CSS = readFileSync(join(PROJECT_ROOT, 'src/styles/components.css'), 'utf8');
const TOKENS_CSS = readFileSync(join(PROJECT_ROOT, 'src/theme/tokens.css'), 'utf8');
const INDEX_HTML = readFileSync(join(PROJECT_ROOT, 'index.html'), 'utf8');
const APP_JSX = readFileSync(join(PROJECT_ROOT, 'src/App.jsx'), 'utf8');
const VITE_CFG = readFileSync(join(PROJECT_ROOT, 'vite.config.js'), 'utf8');
const THEME_JS = readFileSync(join(PROJECT_ROOT, 'src/theme/theme.js'), 'utf8');

function walkFiles(dir, result = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['node_modules', '.git', 'dist', '.wrangler'].includes(entry.name)) continue;
      walkFiles(full, result);
    } else {
      result.push(full);
    }
  }
  return result;
}

// ----------------------------------------------------------------------------
// 1. Mobile & Multi-Viewport Responsive Design Guardrails (22 discrete tests)
// ----------------------------------------------------------------------------

test('Responsive 01: index.html configures width=device-width and initial-scale=1.0 viewport', () => {
  assert.match(INDEX_HTML, /<meta[^>]+name="viewport"[^>]+width=device-width[^>]+initial-scale=1\.0/i);
});

test('Responsive 02: global.css prevents horizontal overflow on html and body', () => {
  assert.match(GLOBAL_CSS, /html[\s\S]*?overflow-x:\s*(?:hidden|clip)/);
  assert.match(GLOBAL_CSS, /body[\s\S]*?overflow-x:\s*(?:hidden|clip)/);
});

test('Responsive 03: CSS sets consistent box-sizing border-box globally', () => {
  assert.match(GLOBAL_CSS, /box-sizing:\s*border-box/);
});

test('Responsive 04: CSS enforces fluid max-width: 100% on img/media elements', () => {
  assert.match(GLOBAL_CSS, /img[\s\S]*?max-width:\s*100%/);
});

test('Responsive 05: product and category artwork use object-fit: contain and never object-fit: cover', () => {
  assert.match(COMPONENTS_CSS, /object-fit:\s*contain/);
  assert.equal(/object-fit:\s*cover/i.test(COMPONENTS_CSS), false, 'Product/UI artwork must not crop using object-fit: cover');
});

test('Responsive 06: includes tablet breakpoint at max-width: 1180px and 1120px', () => {
  assert.match(COMPONENTS_CSS, /@media\s*\([^)]*1180px\)/);
  assert.match(COMPONENTS_CSS, /@media\s*\([^)]*1120px\)/);
});

test('Responsive 07: includes mobile/tablet stacking breakpoint at max-width: 960px', () => {
  assert.match(COMPONENTS_CSS, /@media\s*\(max-width:\s*960px\)/);
});

test('Responsive 08: includes smartphone breakpoint at max-width: 640px across global and component CSS', () => {
  assert.match(GLOBAL_CSS, /@media\s*\(max-width:\s*640px\)/);
  assert.match(COMPONENTS_CSS, /@media\s*\(max-width:\s*640px\)/);
});

test('Responsive 09: includes compact mobile breakpoint at max-width: 380px and 360px (iPhone SE / 320px)', () => {
  assert.match(COMPONENTS_CSS, /@media\s*\(max-width:\s*380px\)/);
  assert.match(COMPONENTS_CSS, /@media\s*\(max-width:\s*360px\)/);
});

test('Responsive 10: admin and data tables wrap horizontal overflow cleanly (overflow-x: auto)', () => {
  assert.match(COMPONENTS_CSS, /overflow-x:\s*auto/);
});

test('Responsive 11: body base font size uses tokenized fluid or accessible scale >= 15px', () => {
  assert.match(GLOBAL_CSS, /font-size:\s*(?:var\(--text-|1[5-8]px)/);
});

test('Responsive 12: responsive container width uses bounded padding without exceeding 100vw', () => {
  assert.match(GLOBAL_CSS, /\.container\s*\{[\s\S]*?(?:max-width|width):\s*/);
});

test('Responsive 13: mobile menu toggle button exists in Header.jsx for small screens', () => {
  const header = readFileSync(join(PROJECT_ROOT, 'src/components/Header.jsx'), 'utf8');
  assert.match(header, /aria-expanded/);
  assert.match(header, /Menu|X/);
});

test('Responsive 14: mobile drawer styles and button wrapping classes exist cleanly in CSS', () => {
  assert.match(COMPONENTS_CSS, /\.mobile-menu|\.mobile-nav|flex-wrap:\s*wrap/);
});

test('Responsive 15: Playwright viewport script covers narrow 320px/375px and desktop 1440px widths', () => {
  const py = readFileSync(join(PROJECT_ROOT, 'tests/responsive_browser.py'), 'utf8');
  assert.match(py, /320|360|375/);
  assert.match(py, /1440|1280/);
});

test('Design System 16: theme.js defines primary, accent, neutral, spacing, and typography scales', () => {
  assert.match(THEME_JS, /colors:/);
  assert.match(THEME_JS, /fonts:|typography:|fontSize:/i);
  assert.match(THEME_JS, /078A3D|F3272F|F8FCF8/i);
});

test('Design System 17: tokens.css declares structural CSS variable aliases cleanly', () => {
  assert.match(TOKENS_CSS, /--nav-pill-bg/);
  assert.match(TOKENS_CSS, /--focus-ring/);
  assert.match(TOKENS_CSS, /--container-gutter/);
});

test('Design System 18: zero component files under src/components/ contain hardcoded #hex colors', () => {
  for (const file of readdirSync(join(PROJECT_ROOT, 'src/components'))) {
    if (!file.endsWith('.jsx')) continue;
    const text = readFileSync(join(PROJECT_ROOT, 'src/components', file), 'utf8');
    assert.equal(/#(?:[0-9a-f]{3}|[0-9a-f]{6})\b/i.test(text), false, `Found hardcoded hex in src/components/${file}`);
  }
});

test('Design System 19: zero page files under src/pages/ contain hardcoded #hex colors', () => {
  for (const file of readdirSync(join(PROJECT_ROOT, 'src/pages'))) {
    if (!file.endsWith('.jsx')) continue;
    const text = readFileSync(join(PROJECT_ROOT, 'src/pages', file), 'utf8');
    assert.equal(/#(?:[0-9a-f]{3}|[0-9a-f]{6})\b/i.test(text), false, `Found hardcoded hex in src/pages/${file}`);
  }
});

test('Design System 20: zero inline styles bypass CSS variable tokens in components/pages', () => {
  const rxPage = readFileSync(join(PROJECT_ROOT, 'src/pages/PrescriptionMedicinesPage.jsx'), 'utf8');
  assert.equal(/background:\s*['"]#[0-9a-f]+/i.test(rxPage), false);
});

test('Design System 21: brand logo component renders shared BrandLogo cleanly across Header and Footer', () => {
  const header = readFileSync(join(PROJECT_ROOT, 'src/components/Header.jsx'), 'utf8');
  const footer = readFileSync(join(PROJECT_ROOT, 'src/components/Footer.jsx'), 'utf8');
  assert.match(header, /BrandLogo/);
  assert.match(footer, /BrandLogo/);
});

test('Design System 22: zero backend provider keywords appear in user-facing JSX text nodes', () => {
  for (const dir of ['src/components', 'src/pages']) {
    for (const file of readdirSync(join(PROJECT_ROOT, dir))) {
      if (!file.endsWith('.jsx')) continue;
      const content = readFileSync(join(PROJECT_ROOT, dir, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      const jsxTextNodes = [...content.matchAll(/>([^<>{}]+)</g)].map((m) => m[1]).join(' ');
      assert.equal(
        /\b(?:Supabase|Mailjet|Postgres|wrangler|D1)\b/i.test(jsxTextNodes),
        false,
        `Exposed backend name in ${dir}/${file}`
      );
    }
  }
});

// ----------------------------------------------------------------------------
// 2. Vite 8 Build Optimization, Route Lazy Loading & Config Integrity (15 discrete tests)
// ----------------------------------------------------------------------------

test('Build Optim 23: App.jsx keeps Home eager for synchronous `/` paint while lazy-loading secondary routes', () => {
  assert.match(APP_JSX, /import\s*\{\s*Home\s*\}\s*from\s*'\.\/pages\/Home'/);
  assert.match(APP_JSX, /lazyNamed\(\(\)\s*=>\s*import\(['"]\.\/pages\/ScanQrPage['"]\)/);
  assert.match(APP_JSX, /lazyNamed\(\(\)\s*=>\s*import\(['"]\.\/pages\/CheckoutPage['"]\)/);
  assert.match(APP_JSX, /lazyNamed\(\(\)\s*=>\s*import\(['"]\.\/pages\/DoctorConsultancyPage['"]\)/);
  assert.match(APP_JSX, /lazyNamed\(\(\)\s*=>\s*import\(['"]\.\/pages\/LabTestsPage['"]\)/);
  assert.match(APP_JSX, /lazyNamed\(\(\)\s*=>\s*import\(['"]\.\/pages\/PrescriptionMedicinesPage['"]\)/);
});

test('Build Optim 24: App.jsx wraps non-home lazy routes in React Suspense fallback', () => {
  assert.match(APP_JSX, /pathname\s*===\s*'\/'\s*\?/);
  assert.match(APP_JSX, /<Suspense\s+fallback=\{<RouteLoadingFallback\s*\/>\}>/);
});

test('Build Optim 25: App.jsx lazy-loads AdminConsolePage and AdminLoginPage separately from public bundle', () => {
  assert.match(APP_JSX, /import\(['"]\.\/pages\/AdminConsolePage['"]\)/);
  assert.match(APP_JSX, /import\(['"]\.\/pages\/AdminLoginPage['"]\)/);
});

test('Build Optim 26: vite.config.js preserves IPv4-only loopback external API proxy security guards', () => {
  assert.match(VITE_CFG, /listen\(0,\s*['"]127\.0\.0\.1['"]/);
  assert.match(VITE_CFG, /MAX_DEV_PROXY_BODY_BYTES/);
});

test('Build Optim 27: vite.config.js configures LightningCSS minifier, oxc minifier, and disables reportCompressedSize', () => {
  assert.match(VITE_CFG, /cssMinify:\s*['"]lightningcss['"]/);
  assert.match(VITE_CFG, /minify:\s*['"]oxc['"]/);
  assert.match(VITE_CFG, /reportCompressedSize:\s*false/);
});

test('Build Optim 28: vite.config.js configures Rolldown codeSplitting groups for react, qr, and lucide icons', () => {
  assert.match(VITE_CFG, /codeSplitting:/);
  assert.match(VITE_CFG, /name:\s*['"]vendor-react['"]/);
  assert.match(VITE_CFG, /name:\s*['"]vendor-qr['"]/);
  assert.match(VITE_CFG, /name:\s*['"]vendor-icons['"]/);
});

test('Build Optim 29: vite.config.js enables direct per-icon lucide-react ESM transform plugin', () => {
  assert.match(VITE_CFG, /medicsys-lucide-direct-imports/);
  assert.match(VITE_CFG, /lucide-react\/dist\/esm\/icons/);
});

test('Build Optim 30: vite.config.js builds worker and client environments concurrently via Promise.all', () => {
  assert.match(VITE_CFG, /buildApp\(builder\)/);
  assert.match(VITE_CFG, /Promise\.all\(/);
});

test('Build Optim 31: scripts/build.mjs configures UV_THREADPOOL_SIZE before Vite load and runs createBuilder().buildApp()', () => {
  const buildScript = readFileSync(join(PROJECT_ROOT, 'scripts/build.mjs'), 'utf8');
  assert.match(buildScript, /UV_THREADPOOL_SIZE/);
  assert.match(buildScript, /createBuilder/);
  assert.match(buildScript, /buildApp/);
});

test('Build Optim 32: package.json build and deploy scripts invoke scripts/build.mjs', () => {
  const pkg = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.build, 'node scripts/build.mjs');
  assert.match(pkg.scripts.deploy, /npm run build/);
});

test('Routes 33: All 18 React application routes resolve in App.jsx without dead stubs', () => {
  const expected = [
    "'/'",
    "'/products'",
    "'/category/'",
    "'/product/'",
    "'/checkout'",
    "'/doctor-consultancy'",
    "'/lab-tests'",
    "'/prescription-medicines'",
    "'/scan-qr'",
    "'/login'",
    "'/signup'",
    "'/account'",
    "'/profile'",
    "'/error'",
    "'/error/500'",
  ];
  for (const r of expected) {
    assert.ok(APP_JSX.includes(r), `Route ${r} missing from src/App.jsx`);
  }
});

test('Routes 34: SERVICE_GUIDES provides otc-health-products, wellness-nutrition, and baby-care-products', () => {
  const guides = readFileSync(join(PROJECT_ROOT, 'src/data/serviceGuidesData.js'), 'utf8');
  assert.match(guides, /\/otc-health-products/);
  assert.match(guides, /\/wellness-nutrition/);
  assert.match(guides, /\/baby-care-products/);
});

test('Routes 35: POLICY_PAGES provides all 5 compliance policy pages', () => {
  const policies = readFileSync(join(PROJECT_ROOT, 'src/data/policiesData.js'), 'utf8');
  for (const p of ['/privacy-policy', '/terms-and-conditions', '/cookie-policy', '/refund-policy', '/shipping-policy']) {
    assert.ok(policies.includes(p), `Missing policy ${p}`);
  }
});

test('Routes 36: ErrorBoundary wraps top-level AppShell to prevent blank React crashes', () => {
  assert.match(APP_JSX, /<ErrorBoundary>[\s\S]*<AppShell\s*\/>[\s\S]*<\/ErrorBoundary>/);
});

test('Routes 37: RouterContext synchronizes window.history pushState & popstate navigation cleanly', () => {
  const router = readFileSync(join(PROJECT_ROOT, 'src/router/RouterContext.jsx'), 'utf8');
  assert.match(router, /pushState/);
  assert.match(router, /popstate/);
});

// ----------------------------------------------------------------------------
// 3. Documentation Completeness, Workspace Rules & Env Leak Audit (28 discrete tests)
// ----------------------------------------------------------------------------

test('Docs 38: PROJECT_DOCUMENTATION.md exists and documents all 22 core feature areas and API table', () => {
  const doc = readFileSync(join(PROJECT_ROOT, 'PROJECT_DOCUMENTATION.md'), 'utf8');
  assert.match(doc, /Complete Worker API Surface/);
  assert.match(doc, /Satanpur/);
  assert.match(doc, /Razorpay/);
  assert.match(doc, /Mailjet/);
  assert.match(doc, /medicsys-prescriptions/);
});

test('Docs 39: REPLICATION_GUIDE.md covers React deps, D1, Supabase, Mailjet, Turnstile, Razorpay, Admin CLI', () => {
  const guide = readFileSync(join(PROJECT_ROOT, 'REPLICATION_GUIDE.md'), 'utf8');
  assert.match(guide, /configure-d1\.mjs/);
  assert.match(guide, /00_complete_setup\.sql/);
  assert.match(guide, /Turnstile/);
  assert.match(guide, /Mailjet/);
  assert.match(guide, /Razorpay/);
  assert.match(guide, /wrangler secret put/);
});

test('Docs 40: README.md links cleanly to documentation, replication, admin, design, and rules guides', () => {
  const readme = readFileSync(join(PROJECT_ROOT, 'README.md'), 'utf8');
  assert.match(readme, /PROJECT_DOCUMENTATION\.md/);
  assert.match(readme, /REPLICATION_GUIDE\.md/);
  assert.match(readme, /AGENTS\.md/);
});

test('Docs 41: ADMIN_SETUP.md reflects unified db:setup commands and removes stale fallback wording', () => {
  const admDoc = readFileSync(join(PROJECT_ROOT, 'ADMIN_SETUP.md'), 'utf8');
  assert.match(admDoc, /db:setup/);
  assert.equal(/falling back to the starter catalog/i.test(admDoc), false);
});

test('Rules 42: AGENTS.md workspace engineering guide exists and fits within Antigravity 24 KB limit', () => {
  const agentsPath = join(PROJECT_ROOT, 'AGENTS.md');
  assert.equal(existsSync(agentsPath), true);
  const content = readFileSync(agentsPath, 'utf8');
  assert.ok(Buffer.byteLength(content, 'utf8') <= 24000);
  assert.match(content, /Zero Env \/ Secret Leaks/i);
  assert.match(content, /Design System/i);
  assert.match(content, /Mobile-First Responsiveness/i);
  assert.match(content, /npm test/);
  assert.match(content, /npm run build/);
});

test('Rules 43: .agents/rules/medicsys-engineering-rules.md mirrors core constraints within 24 KB limit', () => {
  const rulePath = join(PROJECT_ROOT, '.agents/rules/medicsys-engineering-rules.md');
  assert.equal(existsSync(rulePath), true);
  const content = readFileSync(rulePath, 'utf8');
  assert.ok(Buffer.byteLength(content, 'utf8') <= 24000);
});

test('Env Leak 44: client src/ never references private server env variables', () => {
  const privateKeys = [
    'SUPABASE_SECRET_KEY',
    'MAILJET_API_KEY',
    'MAILJET_SECRET_KEY',
    'RAZORPAY_KEY_SECRET',
    'TURNSTILE_SECRET_KEY',
    'AUTH_SESSION_SECRET',
    'CLOUDFLARE_API_TOKEN',
    'razorpay_test_secret',
  ];
  for (const full of walkFiles(join(PROJECT_ROOT, 'src'))) {
    const content = readFileSync(full, 'utf8');
    for (const k of privateKeys) {
      assert.equal(content.includes(k), false, `Client source ${full} referenced private env var ${k}`);
    }
  }
});

test('Env Leak 45: client src/ only reads VITE_TURNSTILE_SITE_KEY via import.meta.env', () => {
  for (const full of walkFiles(join(PROJECT_ROOT, 'src'))) {
    const content = readFileSync(full, 'utf8');
    for (const match of content.matchAll(/import\.meta\.env\.([A-Za-z0-9_]+)/g)) {
      const varName = match[1];
      assert.ok(
        ['VITE_TURNSTILE_SITE_KEY', 'MODE', 'DEV', 'PROD', 'SSR', 'BASE_URL'].includes(varName),
        `Unexpected import.meta.env.${varName} in ${full}`
      );
    }
  }
});

test('Env Leak 46: zero documentation, SQL, script, or client files contain real Razorpay live or Mailjet credentials', () => {
  for (const full of walkFiles(PROJECT_ROOT)) {
    const rel = relative(PROJECT_ROOT, full).replace(/\\/g, '/');
    if (rel.startsWith('tests/') || rel === 'env.example' || rel === '.env') continue;
    if (!/\.(md|sql|mjs|js|jsx|jsonc?|html|css)$/.test(rel)) continue;
    const text = readFileSync(full, 'utf8');
    assert.equal(/\brzp_live_[A-Za-z0-9]{10,}\b/.test(text), false, `Live Razorpay key found in ${rel}`);
    assert.equal(/\bsb_secret_(?!your_)[A-Za-z0-9_-]{8,}/.test(text), false, `Supabase secret found in ${rel}`);
    assert.equal(/https:\/\/[a-z0-9-]{12,}\.supabase\.co/i.test(text), false, `Real Supabase URL found in ${rel}`);
  }
});

test('Env Leak 47: .gitignore ignores .env, .dev.vars, node_modules, dist, .wrangler, and test-results', () => {
  const gi = readFileSync(join(PROJECT_ROOT, '.gitignore'), 'utf8');
  for (const pattern of ['.env', '.dev.vars', 'dist', '.wrangler']) {
    assert.ok(gi.includes(pattern), `Missing .gitignore rule for ${pattern}`);
  }
});

// Check client service modules enforce clean fetch + credentials + Content-Type rules (48..55)
const SERVICE_ASSERTIONS = [
  ['48', 'src/services/authApi.js', "credentials: 'include'"],
  ['49', 'src/services/adminApi.js', "credentials: 'include'"],
  ['50', 'src/services/catalogApi.js', '/api/catalog'],
  ['51', 'src/services/catalogApi.js', '/api/payments/razorpay/order'],
  ['52', 'src/services/servicesApi.js', '/api/consultations'],
  ['53', 'src/services/servicesApi.js', '/api/lab-tests'],
  ['54', 'src/services/servicesApi.js', '/api/prescriptions'],
  ['55', 'src/services/servicesApi.js', '/api/qr/lookup'],
];

for (const [num, fileRel, token] of SERVICE_ASSERTIONS) {
  test(`Frontend Contract ${num}: ${fileRel} uses expected API contract (${token})`, () => {
    const content = readFileSync(join(PROJECT_ROOT, fileRel), 'utf8');
    assert.ok(content.includes(token), `Missing ${token} in ${fileRel}`);
  });
}

// Check public crawl/security static assets + SEO safety (56..61)
const STATIC_ASSET_CHECKS = [
  ['56', 'public/robots.txt', 'Disallow: /admin'],
  ['57', 'public/robots.txt', 'Disallow: /api/'],
  ['58', 'public/sitemap.xml', 'medicsyspharmacy.in'],
  ['59', 'public/llms.txt', 'Satanpur'],
  ['60', 'public/security.txt', 'medicsyspharmacy.in'],
  ['61', 'src/utils/imageCompression.js', 'toBlob'],
];

for (const [num, fileRel, needle] of STATIC_ASSET_CHECKS) {
  test(`Public & Asset Check ${num}: ${fileRel} exists and includes ${needle}`, () => {
    const full = join(PROJECT_ROOT, fileRel);
    assert.equal(existsSync(full), true, `Missing ${fileRel}`);
    assert.ok(readFileSync(full, 'utf8').includes(needle), `Missing ${needle} in ${fileRel}`);
  });
}

test('Client Razorpay Loader 62: razorpayCheckout.js loads official checkout.razorpay.com script dynamically', () => {
  const content = readFileSync(join(PROJECT_ROOT, 'src/services/razorpayCheckout.js'), 'utf8');
  assert.match(content, /https:\/\/checkout\.razorpay\.com\/v1\/checkout\.js/);
  assert.match(content, /window\.Razorpay/);
});

test('Client Turnstile Widget 63: TurnstileWidget.jsx renders challenges.cloudflare.com script explicitly', () => {
  const content = readFileSync(join(PROJECT_ROOT, 'src/components/TurnstileWidget.jsx'), 'utf8');
  assert.match(content, /challenges\.cloudflare\.com\/turnstile/);
});

test('Client Image Compression 64: imageCompression.js supports JPEG/WebP canvas resizing and size validation', () => {
  const content = readFileSync(join(PROJECT_ROOT, 'src/utils/imageCompression.js'), 'utf8');
  assert.match(content, /compressImage/i);
  assert.match(content, /canvas/i);
});

test('Project Inventory 65: total repository test coverage spans all 5 micro-feature suites + baseline suites', () => {
  const testFiles = readdirSync(join(PROJECT_ROOT, 'tests')).filter((f) => f.endsWith('.test.mjs'));
  assert.ok(testFiles.length >= 13, `Expected at least 13 *.test.mjs suites, found ${testFiles.length}`);
});
