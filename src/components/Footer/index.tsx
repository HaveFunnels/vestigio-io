"use client";

// Footer da home (2026-12-26). Spec: "Driftbar Meadow Footer" do Motion
// Sites, com a marca Vestigio: papel claro, bloco da marca e três colunas
// de links em cima; campina ao anoitecer em vídeo embaixo; a palavra
// "Vestigio" em vidro fosco afundando numa névoa esmeralda. As medidas e
// a resposta a cada largura ficam em Footer.module.css.
//
// O vídeo e o pôster são servidos daqui (public/videos, public/images):
// a CSP da home só aceita media-src 'self'.

import { useEffect, useRef } from "react";
import Image from "next/image";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useBranding, useFeatureFlags } from "@/components/BrandingProvider";
import s from "./Footer.module.css";

const INDEX_VERTICALS = [
	{ slug: "ecommerce", key: "ecommerce" },
	{ slug: "saas-b2b", key: "saas_b2b" },
	{ slug: "infoprodutos", key: "infoprodutos" },
] as const;

const Footer = () => {
	const branding = useBranding();
	const flags = useFeatureFlags();
	const t = useTranslations("footer");
	const year = new Date().getFullYear();
	const logoSrc = branding.logo_dark?.dataUrl;

	// `autoplay` costuma bastar; alguns navegadores só começam depois de um
	// play() explícito quando o vídeo entra na página fora da tela.
	const videoRef = useRef<HTMLVideoElement>(null);
	useEffect(() => {
		videoRef.current?.play().catch(() => {});
	}, []);

	return (
		<footer className={s.footer}>
			<div className={s.stage} aria-hidden="true">
				<video
					ref={videoRef}
					className={s.video}
					src="/videos/footer-meadow.mp4"
					poster="/images/footer-meadow-poster.jpg"
					autoPlay
					muted
					loop
					playsInline
					preload="auto"
				/>
			</div>

			<p className={s.wordmark} aria-hidden="true">
				Vestigio
			</p>
			<div className={s.fog} aria-hidden="true" />

			<div className={s.content}>
				<div className={s.brand}>
					<Link href="/" className={s.brandLogo} aria-label={t("home_aria")}>
						{logoSrc ? (
							<img src={logoSrc} alt="Vestigio" />
						) : (
							<Image src="/images/logo/logo.png" alt="Vestigio" width={120} height={24} priority={false} />
						)}
					</Link>
					<h2 className={s.brandTitle}>{t("title")}</h2>
					<p className={s.brandText}>{t("text")}</p>
					<Link href="/audit" className={s.brandCta} data-vtg-cta="footer-primary">
						<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
							<path d="M5 12h14M13 6l6 6-6 6" />
						</svg>
						{t("cta")}
					</Link>
					<p className={s.brandCopy}>{t("copyright", { year })}</p>
					<ul className={s.brandStatus} aria-label={t("status_aria")}>
						<li className={s.chip}>
							<span className={s.chipDot} aria-hidden="true" />
							{t("chip_ready")}
						</li>
						<li className={s.chip}>
							<svg viewBox="0 0 24 24" aria-hidden="true">
								<path d="M20 11a8 8 0 1 0-2.3 5.7" />
								<path d="M20 4v7h-7" />
							</svg>
							{t("chip_monthly")}
						</li>
						<li className={s.chip}>
							<svg viewBox="0 0 24 24" aria-hidden="true">
								<path d="M12 3l7 3v5c0 4.6-3 8.5-7 10-4-1.5-7-5.4-7-10V6Z" />
								<path d="m9 12 2 2 4-4" />
							</svg>
							{t("chip_guarantee")}
						</li>
					</ul>
				</div>

				<nav className={`${s.col} ${s.colMenu}`} aria-label={t("menu.title")}>
					<h3 className={s.colTitle}>{t("menu.title")}</h3>
					<ul className={s.colList}>
						<li><Link href="/#product-tour">{t("menu.how_it_works")}</Link></li>
						<li><Link href="/pricing">{t("menu.pricing")}</Link></li>
						<li><Link href="/vestigio-index">{t("menu.index")}</Link></li>
						{flags.blog_enabled && <li><Link href="/blog">{t("menu.blog")}</Link></li>}
						<li><Link href="/auth/signin">{t("menu.sign_in")}</Link></li>
					</ul>
				</nav>

				<nav className={s.col} aria-label={t("essentials.title")}>
					<h3 className={s.colTitle}>{t("essentials.title")}</h3>
					<ul className={s.colList}>
						<li><Link href="/support">{t("essentials.support")}</Link></li>
						<li><Link href="/audit">{t("essentials.free_diagnostic")}</Link></li>
						<li><Link href="/privacy">{t("essentials.privacy")}</Link></li>
						<li><Link href="/terms">{t("essentials.terms")}</Link></li>
						<li><Link href="/refund-policy">{t("essentials.refund")}</Link></li>
					</ul>
				</nav>

				<nav className={s.col} aria-label={t("index.title")}>
					<h3 className={s.colTitle}>{t("index.title")}</h3>
					<ul className={s.colList}>
						{INDEX_VERTICALS.map((v) => (
							<li key={v.slug}><Link href={`/vestigio-index/${v.slug}`}>{t(`index.${v.key}`)}</Link></li>
						))}
						<li><Link href="/vestigio-index">{t("index.all")}</Link></li>
					</ul>
				</nav>
			</div>
		</footer>
	);
};

export default Footer;
