"use client";

// ConsoleChrome — liga o sistema visual do console (REPLICAR-UI.md,
// 2026-12-19) enquanto o shell de /app está montado:
//
//   1. `html[data-app="console"]`, que é o seletor de tudo em
//      src/styles/console.css (tokens, fontes, peças). A homepage nunca o
//      recebe, então segue com os tokens de globals.css.
//   2. O ambiente: a cor de base com três manchas suaves atrás de tudo,
//      que é o que o vidro distorce.
//   3. O toaster de vidro e o ritmo rápido dos componentes de vidro
//      (produto de trabalho).
//
// O atributo é aplicado também por um script inline no layout do servidor
// (src/app/app/layout.tsx) para a primeira pintura já sair no sistema
// novo; aqui garantimos a remoção ao sair do console por navegação de
// cliente.

import { useLayoutEffect } from "react";
import { setGlassTempo } from "@/components/liquid-glass/engine";
import { GlassToaster } from "@/components/liquid-glass/glass-toast";

setGlassTempo("quick");

export const CONSOLE_APP_ATTR_SCRIPT =
	"document.documentElement.dataset.app='console'";

export default function ConsoleChrome() {
	useLayoutEffect(() => {
		const root = document.documentElement;
		root.dataset.app = "console";
		return () => {
			delete root.dataset.app;
		};
	}, []);

	return (
		<>
			<div className="ambient" aria-hidden="true" />
			<GlassToaster gather={false} side="top" align="center" />
		</>
	);
}
