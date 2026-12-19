"use client";

// Sheet — a folha de detalhes do sistema visual do console. Todo detalhe
// abre numa <dialog> nativa: de baixo no celular, pela direita no
// computador, nunca uma página nova (src/styles/console.css, `.sheet`).
//
//   {open && <Sheet title="Pedido 1042" close={() => setOpen(false)}>…</Sheet>}
//
// Fecha no ×, clicando fora ou com Esc (o `close` do <dialog>). O título
// vai em Cal Sans 1.5rem. `wide` dá 720px no computador para tabelas.

import { useEffect, useRef, type ReactNode } from "react";

export function Sheet({
	title,
	close,
	wide = false,
	children,
}: {
	title: string;
	close: () => void;
	wide?: boolean;
	children: ReactNode;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	useEffect(() => {
		const el = ref.current;
		if (el && !el.open) el.showModal();
	}, []);
	return (
		<dialog
			ref={ref}
			className={wide ? "sheet sheet-wide" : "sheet"}
			aria-label={title}
			onClose={close}
			onClick={(e) => {
				if (e.target === e.currentTarget) close();
			}}
		>
			<div className="sheet-body">
				<header className="sheet-head">
					<h2>{title}</h2>
					<button type="button" className="sheet-x" onClick={close} aria-label="Fechar">
						×
					</button>
				</header>
				<div className="sheet-content">{children}</div>
			</div>
		</dialog>
	);
}
