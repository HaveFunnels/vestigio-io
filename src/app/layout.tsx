import { BrandingProvider } from "@/components/BrandingProvider";
import JsonLd from "@/components/SEO/JsonLd";
import { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, JetBrains_Mono, Fraunces } from "next/font/google";
import localFont from "next/font/local";
import { getLocale, getMessages, getNow, getTimeZone } from "next-intl/server";
import IntlProviderClient from "@/components/IntlProviderClient";
import "../styles/globals.css";

// Satoshi — body face. `preload: false` instead of the prior `true`:
// a single localFont() with preload:true emits a <link rel="preload">
// for EVERY src entry (10 weights × ~25KB = ~250KB), competing with
// HTML/JS for mobile cold-load bandwidth. Hero + SocialProofStrip +
// Counter use only 400 normal, 500 (font-medium), and 700
// (font-semibold snaps to 700 since Satoshi has no 600) — preloading
// the other 7 weights is pure waste on first paint.
//
// With preload:false the @font-face blocks still ship (text renders
// in Satoshi as soon as CSS demand triggers the fetch). `display:
// swap` already covers the brief render window with system-ui — no
// FOIT, just a sub-second FOUT for users on cold cache.
//
// Tradeoff: hero text shows in fallback for ~100-300ms before swap
// to Satoshi on a 3G cold load. Acceptable for the ~200KB cold-load
// bandwidth win.
const satoshi = localFont({
	src: [
		{ path: "../fonts/Satoshi-Light.woff2",       weight: "300", style: "normal" },
		{ path: "../fonts/Satoshi-LightItalic.woff2", weight: "300", style: "italic" },
		{ path: "../fonts/Satoshi-Regular.woff2",     weight: "400", style: "normal" },
		{ path: "../fonts/Satoshi-Italic.woff2",      weight: "400", style: "italic" },
		{ path: "../fonts/Satoshi-Medium.woff2",      weight: "500", style: "normal" },
		{ path: "../fonts/Satoshi-MediumItalic.woff2",weight: "500", style: "italic" },
		{ path: "../fonts/Satoshi-Bold.woff2",        weight: "700", style: "normal" },
		{ path: "../fonts/Satoshi-BoldItalic.woff2",  weight: "700", style: "italic" },
		{ path: "../fonts/Satoshi-Black.woff2",       weight: "900", style: "normal" },
		{ path: "../fonts/Satoshi-BlackItalic.woff2", weight: "900", style: "italic" },
	],
	variable: "--font-satoshi",
	display: "swap",
	preload: false,
	// Explicit (was the implicit default): emit an Arial-based fallback
	// face with size-adjust/ascent-override/descent-override tuned to
	// Satoshi's metrics, so when Satoshi swaps in (FOUT window),
	// surrounding text doesn't reflow. Belt + suspenders for CLS
	// during the swap — without this, dropping preload would risk a
	// visible layout shift on every cold load.
	adjustFontFallback: "Arial",
	fallback: ["system-ui", "-apple-system", "Segoe UI", "Roboto", "sans-serif"],
});

// JetBrains Mono — used exclusively for numbers across the dashboard
// (counters, deltas, percentages, durations). Loaded via next/font so
// the file lives on the same domain as the app, FOIT is suppressed
// during swap, and the resulting CSS variable hooks straight into the
// Tailwind `font-mono` family. Satoshi (loaded above via
// next/font/local) stays the default sans for prose; this is the
// second face for tabular numbers.
const jetbrainsMono = JetBrains_Mono({
	subsets: ["latin"],
	variable: "--font-jetbrains-mono",
	display: "swap",
});

// Geist — Vercel's grotesk with sharp angular terminals and tight
// metrics. Recommended by the taste-skill guidelines as the top pick
// for premium headline typography. Used exclusively for the hero h1
// via the `font-display` Tailwind utility; the rest of the site stays
// on Satoshi for body + JetBrains Mono for numbers.
const geist = Geist({
	subsets: ["latin"],
	variable: "--font-display",
	display: "swap",
});

// Fraunces — variable serif used exclusively for the Monthly Strategy
// Plan editorial surfaces (display headlines + long-form narrative).
// Reaches Tailwind via the `font-serif` family (see tailwind.config.ts).
// Loaded lazy via display:swap so it doesn't block LCP on non-plan
// routes; preload disabled because <1% of pageviews use it.
// Console (sistema visual de 2026-12-19, REPLICAR-UI.md): Geist Mono para
// número e código, Cal Sans para título. Só o console os usa; preload
// desligado para a homepage não pagar por eles.
const geistMono = Geist_Mono({
	subsets: ["latin"],
	variable: "--font-next-geist-mono",
	display: "swap",
	preload: false,
});

const calSans = localFont({
	src: "../../node_modules/@fontsource/cal-sans/files/cal-sans-latin-400-normal.woff2",
	weight: "400",
	style: "normal",
	variable: "--font-next-cal",
	display: "swap",
	preload: false,
});

const fraunces = Fraunces({
	subsets: ["latin"],
	variable: "--font-fraunces",
	display: "swap",
	preload: false,
});

// Viewport — exported explicitly with width + initialScale so the
// mobile-friendly meta tag always lands in the HTML, even if Next's
// implicit default ever changes. The previous viewport export only
// set `viewportFit: "cover"`, which made SEO auditors miss the
// width=device-width hint and flag the site as not mobile-friendly.
export const viewport: Viewport = {
	width: "device-width",
	initialScale: 1,
	viewportFit: "cover",
};

export const metadata: Metadata = {
	metadataBase: new URL("https://vestigio.io"),
	icons: [
		{
			rel: "icon",
			url: "/images/favicon-light.ico",
			media: "(prefers-color-scheme: light)",
		},
		{
			rel: "icon",
			url: "/images/favicon-dark.ico",
			media: "(prefers-color-scheme: dark)",
		},
	],
	title: {
		default: "Vestigio — Descubra onde seu site perde dinheiro",
		template: "%s | Vestigio",
	},
	description:
		"Vestigio mostra exatamente onde seu site perde receita, quanto custa, e o que corrigir primeiro.",
	alternates: {
		canonical: "/",
		languages: {
			"en": "/",
			"pt-BR": "/",
			"es": "/",
			"de": "/",
		},
	},
	openGraph: {
		type: "website",
		siteName: "Vestigio",
		title: "Vestigio — Descubra onde seu site perde dinheiro",
		description:
			"Descubra quanto dinheiro seu site perde entre o clique e a conversão. Diagnóstico gratuito em 60 segundos.",
	},
	twitter: {
		card: "summary_large_image",
		title: "Vestigio — Descubra onde seu site perde dinheiro",
		description:
			"Descubra quanto dinheiro seu site perde entre o clique e a conversão. Diagnóstico gratuito em 60 segundos.",
	},
};

export default async function RootLayout({
	children,
}: {
	children: React.ReactNode;
}) {
	// Resolve i18n primitives on the server. Passing now + timeZone
	// explicitly is REQUIRED when NextIntlClientProvider is rendered
	// from a "use client" boundary — otherwise the client instantiates
	// formatters with its own Date()/timeZone and the SSR vs client
	// output diverge (React error #418: hydration mismatch). next-intl
	// docs: when in client components, pass locale/messages/now/timeZone.
	const [locale, messages, now, timeZone] = await Promise.all([
		getLocale(),
		getMessages(),
		getNow(),
		getTimeZone(),
	]);

	// The engine's texts reach the browser already inside the findings and
	// the plan, so no component reads them: sending the section would add
	// hundreds of kilobytes to every page, the homepage included.
	const { engine: _engine, ...clientMessages } = messages;

	return (
		<html lang={locale} className={`dark ${satoshi.variable} ${jetbrainsMono.variable} ${geist.variable} ${geistMono.variable} ${calSans.variable} ${fraunces.variable}`} suppressHydrationWarning={true}>
			<head>
				{/* Preconnect to CDN — eliminates DNS+TLS on first video/image load */}
				{process.env.NEXT_PUBLIC_CDN_URL && (
					<>
						<link rel="preconnect" href={process.env.NEXT_PUBLIC_CDN_URL} />
						<link rel="dns-prefetch" href={process.env.NEXT_PUBLIC_CDN_URL} />
					</>
				)}
			</head>
			<body className="flex min-h-screen flex-col bg-surface-shell font-satoshi text-content">
				<JsonLd />
				{/* IntlProviderClient is a "use client" wrapper around
				    NextIntlClientProvider — needed because we pass the
				    non-fatal onError + getMessageFallback callbacks, and
				    Next.js refuses to serialize functions across the
				    RSC→client boundary. See that file for details. */}
				<IntlProviderClient locale={locale} messages={clientMessages} now={now} timeZone={timeZone}>
					<BrandingProvider>
						{children}
					</BrandingProvider>
				</IntlProviderClient>
			</body>
		</html>
	);
}
