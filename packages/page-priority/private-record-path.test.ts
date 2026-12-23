import { describe, expect, it } from "vitest";
import { isPrivateRecordPath } from "./index";

describe("isPrivateRecordPath", () => {
	it.each([
		"https://casamontelle.com/order/3f2b8c1e-9a4d-4c7e-8b21-0d5e6f7a8b9c",
		"https://loja.com/checkout/order-received/18233/?key=wc_order_x",
		"https://loja.com/minha-conta/pedidos/100234",
		"https://shop.com/checkouts/cn/Z2NwLXVzLWVhc3QxOjAxSjY",
		"https://app.com/reset-password/a81bc81bdead4e5dabff",
		"https://app.com/invoices/inv_9f3k2l1m",
	])("rejects %s", (url) => expect(isPrivateRecordPath(url)).toBe(true));

	it.each([
		"https://casamontelle.com/checkout",
		"https://casamontelle.com/products/tenis-500",
		"https://loja.com/pedidos",
		"https://loja.com/pedidos/como-funciona",
		"https://loja.com/compras/black-friday-2026",
		"https://clinica.com/agendamentos/primeira-consulta",
		"https://app.com/pricing",
		"https://casamontelle.com/",
	])("keeps %s", (url) => expect(isPrivateRecordPath(url)).toBe(false));
});
