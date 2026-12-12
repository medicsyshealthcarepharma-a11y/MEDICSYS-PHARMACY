import { readFileSync } from 'node:fs';
import http from 'node:http';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { cloudflare } from '@cloudflare/vite-plugin';

const require = createRequire(import.meta.url);

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const RAZORPAY_API_BASE = 'https://api.razorpay.com';
const MAX_DEV_PROXY_BODY_BYTES = 32 * 1024;

/**
 * Starts a local IPv4-only proxy for external HTTPS APIs (Turnstile & Razorpay) during `vite dev`.
 * Local `workerd` on Windows can fail with IPv6 ENETUNREACH when resolving dual-stack
 * domains, whereas Node's fetch handles IPv4 fallback cleanly.
 */
function startDevExternalApiProxy() {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const reqUrl = String(req.url || '');
      const method = String(req.method || 'GET').toUpperCase();

      const isTurnstile = method === 'POST' && reqUrl === '/siteverify';
      const isRazorpayOrderPost = method === 'POST' && reqUrl === '/razorpay/v1/orders';
      const isRazorpayOrderGet =
        method === 'GET' && /^\/razorpay\/v1\/orders\/order_[A-Za-z0-9]+$/.test(reqUrl);

      if (!isTurnstile && !isRazorpayOrderPost && !isRazorpayOrderGet) {
        res.writeHead(404).end();
        return;
      }

      const chunks = [];
      let totalBytes = 0;
      if (method !== 'GET' && method !== 'HEAD') {
        for await (const chunk of req) {
          totalBytes += chunk.length;
          if (totalBytes > MAX_DEV_PROXY_BODY_BYTES) {
            res.writeHead(413).end();
            return;
          }
          chunks.push(chunk);
        }
      }

      try {
        const targetUrl = isTurnstile
          ? TURNSTILE_VERIFY_URL
          : `${RAZORPAY_API_BASE}${reqUrl.slice('/razorpay'.length)}`;

        const headers = { 'Content-Type': 'application/json' };
        if (!isTurnstile && req.headers.authorization) {
          headers.Authorization = String(req.headers.authorization);
        }

        const upstream = await fetch(targetUrl, {
          method,
          headers,
          body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
        });
        const bodyText = await upstream.text();
        res.writeHead(upstream.status, { 'Content-Type': 'application/json' });
        res.end(bodyText);
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            success: false,
            'error-codes': ['internal-error'],
            error: { description: err?.message || 'Dev proxy fetch failed' },
            detail: err?.message || 'Dev proxy fetch failed',
          })
        );
      }
    });

    server.unref();
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const base = `http://127.0.0.1:${addr.port}`;
      resolve({
        turnstileUrl: `${base}/siteverify`,
        razorpayBaseUrl: `${base}/razorpay`,
        close: () => server.close(),
      });
    });
  });
}

function buildLucideExportMap() {
  const map = new Map();
  try {
    const pkgPath = require.resolve('lucide-react/package.json');
    const esmIndexPath = join(dirname(pkgPath), 'dist', 'esm', 'lucide-react.mjs');
    const source = readFileSync(esmIndexPath, 'utf8');
    const exportRegex = /^export\s*\{([^}]+)\}\s*from\s*'\.\/icons\/([^']+\.mjs)';/gm;
    let match;
    while ((match = exportRegex.exec(source)) !== null) {
      const iconFile = match[2];
      for (const spec of match[1].split(',')) {
        const aliasMatch = spec.trim().match(/^default\s+as\s+([A-Za-z0-9_$]+)$/);
        if (aliasMatch) {
          map.set(aliasMatch[1], `lucide-react/dist/esm/icons/${iconFile}`);
        }
      }
    }
  } catch {
    // Fall back gracefully if package layout changes
  }
  return map;
}

/**
 * Rewrites named `lucide-react` barrel imports inside `src/` to direct per-icon ESM modules
 * during production builds so Rolldown avoids walking 2,000+ unused icon files.
 */
function createLucideDirectImportPlugin() {
  let exportMap = null;
  const importStmtRegex = /import\s*\{([\s\S]*?)\}\s*from\s*['"]lucide-react['"];?/g;

  return {
    name: 'medicsys-lucide-direct-imports',
    apply: 'build',
    enforce: 'pre',
    buildStart() {
      if (!exportMap) {
        exportMap = buildLucideExportMap();
      }
    },
    transform(code, id) {
      if (!exportMap || exportMap.size === 0) return null;
      const cleanId = id.split('?')[0];
      if (!cleanId.includes('/src/') && !cleanId.includes('\\src\\')) return null;
      if (!code.includes('lucide-react')) return null;

      let changed = false;
      const rewritten = code.replace(importStmtRegex, (fullMatch, specifiersRaw) => {
        const specs = specifiersRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (specs.length === 0) return fullMatch;

        const replacements = [];
        for (const spec of specs) {
          const parts = spec.split(/\s+as\s+/);
          const importedName = parts[0].trim();
          const localName = (parts[1] || parts[0]).trim();
          const targetModule = exportMap.get(importedName);
          if (!targetModule) {
            return fullMatch;
          }
          replacements.push(`import ${localName} from '${targetModule}';`);
        }

        changed = true;
        return replacements.join('\n');
      });

      return changed ? { code: rewritten, map: null } : null;
    },
  };
}

export default defineConfig(async ({ command, isPreview }) => {
  const isDevServer = command === 'serve' && !isPreview;
  const devProxy = isDevServer ? await startDevExternalApiProxy() : null;

  const plugins = [
    createLucideDirectImportPlugin(),
    react(),
    cloudflare(
      devProxy
        ? {
            config: (workerConfig) => ({
              vars: {
                ...(workerConfig.vars || {}),
                DEV_TURNSTILE_VERIFY_URL: devProxy.turnstileUrl,
                DEV_RAZORPAY_API_BASE: devProxy.razorpayBaseUrl,
              },
            }),
          }
        : undefined
    ),
  ];

  if (devProxy) {
    plugins.push({
      name: 'close-dev-external-api-proxy',
      configureServer(server) {
        server.httpServer?.once('close', () => devProxy.close());
      },
    });
  }

  const clientEnvironmentConfig = {
    build: {
      target: 'es2022',
      minify: 'oxc',
      cssMinify: 'lightningcss',
      reportCompressedSize: false,
      chunkSizeWarningLimit: 500,
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'vendor-react',
                test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              },
              {
                name: 'vendor-qr',
                test: /[\\/]node_modules[\\/](jsqr|qrcode)[\\/]/,
              },
              {
                name: 'vendor-icons',
                test: /[\\/]node_modules[\\/]lucide-react[\\/]/,
              },
            ],
          },
        },
      },
    },
  };

  return {
    plugins,
    environments: {
      client: clientEnvironmentConfig,
    },
    builder: {
      async buildApp(builder) {
        const buildableEnvs = Object.values(builder.environments).filter(
          (environment) => !environment.isBuilt
        );
        await Promise.all(buildableEnvs.map((environment) => builder.build(environment)));
      },
    },
    build: {
      target: 'es2022',
      cssMinify: 'lightningcss',
      reportCompressedSize: false,
      chunkSizeWarningLimit: 500,
    },
  };
});
