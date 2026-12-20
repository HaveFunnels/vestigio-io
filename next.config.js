const createNextIntlPlugin = require('next-intl/plugin');

const withNextIntl = createNextIntlPlugin();

/** @type {import('next').NextConfig} */
const nextConfig = {
	output: "standalone",
	eslint: {
		// Skip ESLint during builds — lint separately in CI
		ignoreDuringBuilds: true,
	},
	typescript: {
		// Skip type checking during builds — check separately in CI
		ignoreBuildErrors: true,
	},
	// Tree-shake icon and date libraries at import time. Without this, every
	// `import { Foo } from "@phosphor-icons/react"` pulls the full barrel
	// export into the standalone bundle (~57MB phosphor, ~38MB lucide, ~24MB
	// date-fns locally). Next.js rewrites these to direct module-level imports
	// per the optimizePackageImports allowlist — see Wave 18z (docs/ROADMAP.md)
	// for the ~80-100MB image-size win this targets.
	experimental: {
		// Turbopack ignora o bloco `webpack` abaixo. Em `next dev --turbopack` a
		// mesma cadeia ("use client" page → console-data → mcp-client → McpServer
		// → workers/verification → playwright) chegava ao bundle do navegador e
		// parava em "Unknown module type" (um .ttf dentro de playwright-core) e
		// "Can't resolve 'tls'". O mesmo contorno, na linguagem do Turbopack: no
		// alvo browser, playwright, playwright-core e os built-ins do Node (com e
		// sem o esquema `node:`) apontam para o shim vazio. O servidor não muda.
		//
		// Fica em experimental.turbo, e não na chave `turbopack`, de propósito:
		// o plugin do next-intl 3.x grava o alias dele em experimental.turbo, e
		// uma chave `turbopack` de nível superior faz o Next ignorar esse bloco
		// inteiro (o sintoma era "Couldn't find next-intl config file").
		turbo: {
			resolveAlias: Object.fromEntries(
				[
					'playwright', 'playwright-core',
					'fs', 'child_process', 'http2', 'net', 'tls', 'dns', 'readline', 'inspector', 'worker_threads', 'vm',
					'node:crypto', 'node:path', 'node:fs', 'node:dns/promises', 'node:worker_threads', 'node:https',
					'node:http', 'node:dns', 'node:vm', 'node:util', 'node:url', 'node:os', 'node:net',
				].map((id) => [id, { browser: './scripts/webpack-node-scheme-shim.js' }]),
			),
		},
		optimizePackageImports: [
			"@phosphor-icons/react",
			"lucide-react",
			"date-fns",
		],
	},
	// Exclude Node.js-only modules from client bundles.
	// playwright/playwright-core are transitively imported via:
	//   "use client" page → console-data → mcp-client → McpServer → workers/verification → playwright
	// These modules only execute server-side. Marking them as external prevents
	// webpack from trying to bundle them for the browser.
	// Externalize packages that depend on Node.js builtins (stream, crypto, dns, net)
	// to prevent webpack from trying to bundle them for the client
	// esbuild is required at runtime by apps/audit-runner/recompute-pool.ts
	// (bundles the worker-thread entry on first spawn). The require is
	// reachable from API routes (trigger-audit -> run-cycle -> pool),
	// but only fires when RECOMPUTE_USE_WORKER_THREADS=1 in the worker
	// service. Marking esbuild external keeps webpack from trying to
	// parse its .d.ts files (which contain TypeScript-only syntax).
	//
	// OpenTelemetry SDK depends on @grpc/grpc-js which uses Node builtins
	// (tls, net, zlib). Externalizing the OTel packages + grpc-js keeps
	// webpack from trying to bundle these Node-only modules into the
	// runtime artifact.
	serverExternalPackages: [
		'sanity', 'next-sanity', '@sanity/client', '@sanity/image-url', '@sanity/asset-utils',
		'ioredis', 'esbuild',
		'@opentelemetry/sdk-node',
		'@opentelemetry/exporter-trace-otlp-http',
		'@opentelemetry/exporter-metrics-otlp-http',
		'@opentelemetry/sdk-metrics',
		'@opentelemetry/instrumentation-http',
		'@opentelemetry/instrumentation-undici',
		'@opentelemetry/instrumentation-ioredis',
		'@prisma/instrumentation',
		'@grpc/grpc-js',
	],
	webpack: (config, { isServer, webpack }) => {
		if (!isServer) {
			config.resolve.fallback = {
				...config.resolve.fallback,
				fs: false,
				child_process: false,
				http2: false,
				net: false,
				tls: false,
				dns: false,
				readline: false,
				inspector: false,
			};
			// Treat playwright as empty module in client bundles
			config.resolve.alias = {
				...config.resolve.alias,
				'playwright': false,
				'playwright-core': false,
			};

			// Wave 18e — `node:*` scheme imports (e.g. `node:dns/promises`
			// from packages/url-normalize/ssrf.ts) bypass `resolve.fallback`
			// entirely because webpack treats `node:` as a URI scheme, not
			// a module id. Server-only modules (workers/ingestion/*,
			// apps/mcp/bootstrap) that transitively use them leak into the
			// client bundle via dynamic-import chains through /app/maps →
			// console-data. Rewrite every `node:*` request to a shim that
			// exports {} so the chain resolves without pulling anything
			// meaningful. Server bundle is unaffected (this guard is
			// inside `!isServer`).
			config.plugins.push(
				new webpack.NormalModuleReplacementPlugin(
					/^node:/,
					require.resolve('./scripts/webpack-node-scheme-shim.js'),
				),
			);
		}
		return config;
	},
	images: {
		remotePatterns: [
			{
				protocol: "https",
				hostname: "cdn.sanity.io",
				port: "",
			},
			{
				protocol: "https",
				hostname: "lh3.googleusercontent.com",
				port: "",
			},
			{
				protocol: "https",
				hostname: "avatars.githubusercontent.com",
				port: "",
			},
			{
				protocol: "https",
				hostname: "pub-b7fd9c30cdbf439183b75041f5f71b92.r2.dev",
				port: "",
			},
		],
	},

	async headers() {
		const sharedSecurityHeaders = [
			{
				key: "X-Content-Type-Options",
				value: "nosniff",
			},
			{
				key: "Referrer-Policy",
				value: "strict-origin-when-cross-origin",
			},
			{
				key: "X-DNS-Prefetch-Control",
				value: "on",
			},
			{
				key: "Strict-Transport-Security",
				value: "max-age=31536000; includeSubDomains",
			},
			{
				key: "Permissions-Policy",
				value: "camera=(), microphone=(), geolocation=()",
			},
		];

		const baseCspDirectives = [
			"default-src 'self'",
			"script-src 'self' 'unsafe-inline' 'unsafe-eval' https://challenges.cloudflare.com https://cdn.sanity.io https://*.paddle.com https://*.facebook.net https://*.google-analytics.com https://*.googletagmanager.com https://static.cloudflareinsights.com https://sdk.mercadopago.com https://*.mercadopago.com https://http2.mlstatic.com",
			"style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.sanity.io",
			"img-src 'self' data: blob: https://cdn.sanity.io https://*.googleusercontent.com https://*.githubusercontent.com https://*.r2.cloudflarestorage.com https://cdn.vestigio.io https://www.google.com https://*.gstatic.com https://*.mercadolibre.com https://*.mercadolivre.com https://*.mercadopago.com https://*.mlstatic.com",
			"media-src 'self' https://cdn.vestigio.io",
			"font-src 'self' https://fonts.gstatic.com",
			"connect-src 'self' https://app.vestigio.io https://audit.vestigio.io https://cdn.vestigio.io https://evt.vestigio.io https://www.vestigio.io https://vestigio.io https://*.sanity.io https://*.paddle.com https://*.google-analytics.com wss://*.sanity.io https://cdn.vestigio.io https://api.mercadopago.com https://*.mercadopago.com https://*.mercadolibre.com https://api.mercadolibre.com",
			"frame-src 'self' https://challenges.cloudflare.com https://*.paddle.com https://*.sanity.io https://*.mercadopago.com https://*.mercadolibre.com",
			"object-src 'none'",
			"base-uri 'self'",
			"form-action 'self'",
		];

		// Studio CSP: extends base with core.sanity-cdn.com (bridge script)
		const studioCspDirectives = [
			"default-src 'self'",
			"script-src 'self' 'unsafe-inline' 'unsafe-eval' https://challenges.cloudflare.com https://cdn.sanity.io https://core.sanity-cdn.com https://*.paddle.com https://*.facebook.net https://*.google-analytics.com https://*.googletagmanager.com https://static.cloudflareinsights.com https://sdk.mercadopago.com https://*.mercadopago.com https://http2.mlstatic.com",
			"style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.sanity.io",
			"img-src 'self' data: blob: https://cdn.sanity.io https://*.googleusercontent.com https://*.githubusercontent.com https://*.r2.cloudflarestorage.com https://cdn.vestigio.io https://www.google.com https://*.gstatic.com https://*.mercadolibre.com https://*.mercadolivre.com https://*.mercadopago.com https://*.mlstatic.com",
			"media-src 'self' https://cdn.vestigio.io",
			"font-src 'self' https://fonts.gstatic.com",
			"connect-src 'self' https://app.vestigio.io https://audit.vestigio.io https://cdn.vestigio.io https://evt.vestigio.io https://www.vestigio.io https://vestigio.io https://*.sanity.io https://core.sanity-cdn.com https://*.paddle.com https://*.google-analytics.com wss://*.sanity.io https://cdn.vestigio.io https://api.mercadopago.com https://*.mercadopago.com https://*.mercadolibre.com https://api.mercadolibre.com",
			"frame-src 'self' https://challenges.cloudflare.com https://*.paddle.com https://*.sanity.io https://*.mercadopago.com https://*.mercadolibre.com",
			"object-src 'none'",
			"base-uri 'self'",
			"form-action 'self'",
		];

		return [
			// Sanity Studio: frame-ancestors 'self' + core.sanity-cdn.com for bridge script
			{
				source: "/studio/:path*",
				headers: [
					...sharedSecurityHeaders,
					{
						key: "X-Frame-Options",
						value: "SAMEORIGIN",
					},
					{
						key: "Content-Security-Policy",
						value: [...studioCspDirectives, "frame-ancestors 'self'"].join("; "),
					},
				],
			},
			// Everything else: strict frame-ancestors 'none'
			{
				source: "/((?!studio).*)",
				headers: [
					...sharedSecurityHeaders,
					{
						key: "X-Frame-Options",
						value: "DENY",
					},
					{
						key: "Content-Security-Policy",
						value: [...baseCspDirectives, "frame-ancestors 'none'"].join("; "),
					},
				],
			},
			// Versioned snippet — immutable. /snippet/v<X.Y>/vestigio.js is
			// frozen once per version (scripts/publish-snippet-version.mjs)
			// and never rewritten, so it can be cached forever and pinned
			// with a Subresource Integrity hash on a checkout payment page.
			// crossorigin="anonymous" on that <script> makes the browser
			// send a CORS request, so ACAO must be present. CORP lets the
			// cross-origin subresource load without an embedder policy
			// blocking it. This rule is listed BEFORE the latest rule so
			// the version segment matches here, not there.
			{
				source: "/snippet/:v(v\\d+\\.\\d+)/:file*",
				headers: [
					{ key: "Cache-Control", value: "public, max-age=31536000, immutable" },
					{ key: "Access-Control-Allow-Origin", value: "*" },
					{ key: "Cross-Origin-Resource-Policy", value: "cross-origin" },
				],
			},
			// Latest snippet — short TTL so hot fixes reach the storefront
			// within minutes. The storefront is not a payment page, so it
			// uses this unversioned URL; only the checkout pins a version.
			{
				source: "/snippet/vestigio.js",
				headers: [
					{ key: "Cache-Control", value: "public, max-age=300, must-revalidate" },
					{ key: "Access-Control-Allow-Origin", value: "*" },
				],
			},
		];
	},
	// Preserve external links + ads pointing at the old funnel path.
	// The mini-audit lived at /lp/audit/* through Wave 22; C22 moved
	// it to /audit/* to align with the new "single landing at /"
	// information architecture. 301 here keeps SEO, paid traffic, and
	// any embedded /lp/audit links in customer-facing emails/comms
	// working without code changes elsewhere.
	async redirects() {
		return [
			{
				source: "/lp/audit",
				destination: "/audit",
				permanent: true,
			},
			{
				source: "/lp/audit/:path*",
				destination: "/audit/:path*",
				permanent: true,
			},
		];
	},
};

module.exports = withNextIntl(nextConfig);
