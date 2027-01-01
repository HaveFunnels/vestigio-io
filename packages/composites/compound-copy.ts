import type { CatalogLocale } from '../decision/action-title-catalog';
import type { CompoundType } from './compound-findings';

// ──────────────────────────────────────────────
// What a compound finding says, in the four languages the product speaks.
//
// The sentences used to be written inside each detector: five in
// English, fifteen in Portuguese, whatever the account's language. They
// live here so a detector cannot ship a sentence that exists in only
// one of them.
//
// Two rules for anyone editing:
//   1. A detector only knows that findings exist side by side. Say that,
//      not that one caused the other.
//   2. No money and no rates. The action already carries its value in the
//      account's currency, and these strings cannot know which one it is.
//
// {finding} is the localized title of the finding that opens the chain.
// ──────────────────────────────────────────────

export interface CompoundCopy {
  narrative: string;
  steps: string[];
  /** Chain links that are not findings of their own, by finding_key. */
  links: Record<string, string>;
}

export const COMPOUND_COPY: Record<CompoundType, Record<CatalogLocale, CompoundCopy>> = {
  security_revenue_chain: {
    en: {
      narrative: 'There is a problem to fix at a sensitive point of the purchase: "{finding}". Sales tracking also has gaps, so you cannot see how much this problem costs.',
      steps: ['Fix this problem first: {finding}', 'Close the gaps in sales tracking', 'Make a test purchase and check that it shows up with its source'],
      links: { attribution_blind: 'You cannot tell how much each campaign brings in' },
    },
    'pt-BR': {
      narrative: 'Há um problema a corrigir num ponto sensível da compra: "{finding}". A medição de vendas também tem falhas, então não dá para ver quanto esse problema custa.',
      steps: ['Corrija primeiro este problema: {finding}', 'Complete a medição de vendas', 'Faça uma compra de teste e confira se ela aparece com a origem certa'],
      links: { attribution_blind: 'Não dá para saber quanto cada campanha traz' },
    },
    es: {
      narrative: 'Hay un problema por corregir en un punto sensible de la compra: "{finding}". La medición de ventas también tiene fallas, así que no se puede ver cuánto cuesta ese problema.',
      steps: ['Corrige primero este problema: {finding}', 'Completa la medición de ventas', 'Haz una compra de prueba y verifica que aparezca con su origen correcto'],
      links: { attribution_blind: 'No se puede saber cuánto aporta cada campaña' },
    },
    de: {
      narrative: 'An einer sensiblen Stelle des Kaufs gibt es ein Problem: "{finding}". Auch die Umsatzmessung hat Lücken, deshalb ist nicht sichtbar, wie viel dieses Problem kostet.',
      steps: ['Beheben Sie zuerst dieses Problem: {finding}', 'Schließen Sie die Lücken in der Umsatzmessung', 'Machen Sie einen Testkauf und prüfen Sie, ob er mit der richtigen Quelle erscheint'],
      links: { attribution_blind: 'Es ist nicht erkennbar, wie viel jede Kampagne einbringt' },
    },
  },

  ad_promise_reality_behavior: {
    en: {
      narrative: 'The ad promises one thing and the page it opens says another. People who came for the promise do not find it and leave.',
      steps: ['Repeat the ad\'s promise at the top of the page it opens', 'Show the advertised offer without making people scroll or search', 'Compare how many visitors move forward before and after the change'],
      links: {
        behavioral_bounce: 'Few visitors reach checkout, or visits last only seconds',
        ad_spend_wasted: 'Part of the ad spend brings in people who do not find what they came for',
      },
    },
    'pt-BR': {
      narrative: 'O anúncio promete uma coisa e a página que ele abre diz outra. Quem veio pela promessa não a encontra e vai embora.',
      steps: ['Repita a promessa do anúncio no topo da página que ele abre', 'Mostre a oferta anunciada sem que a pessoa precise rolar ou procurar', 'Compare quantos visitantes avançam antes e depois da mudança'],
      links: {
        behavioral_bounce: 'Poucos visitantes chegam ao checkout, ou as visitas duram só alguns segundos',
        ad_spend_wasted: 'Parte da verba de anúncios traz pessoas que não encontram o que vieram buscar',
      },
    },
    es: {
      narrative: 'El anuncio promete una cosa y la página que abre dice otra. Quien llegó por la promesa no la encuentra y se va.',
      steps: ['Repite la promesa del anuncio en la parte superior de la página que abre', 'Muestra la oferta anunciada sin que la persona tenga que desplazarse o buscar', 'Compara cuántos visitantes avanzan antes y después del cambio'],
      links: {
        behavioral_bounce: 'Pocos visitantes llegan al checkout, o las visitas duran solo unos segundos',
        ad_spend_wasted: 'Parte del gasto en anuncios trae personas que no encuentran lo que buscaban',
      },
    },
    de: {
      narrative: 'Die Anzeige verspricht etwas anderes, als die verlinkte Seite zeigt. Wer wegen des Versprechens kommt, findet es nicht und geht.',
      steps: ['Wiederholen Sie das Versprechen der Anzeige ganz oben auf der verlinkten Seite', 'Zeigen Sie das beworbene Angebot, ohne dass man scrollen oder suchen muss', 'Vergleichen Sie, wie viele Besucher vor und nach der Änderung weitergehen'],
      links: {
        behavioral_bounce: 'Wenige Besucher erreichen den Checkout, oder Besuche dauern nur Sekunden',
        ad_spend_wasted: 'Ein Teil des Werbebudgets bringt Menschen, die nicht finden, was sie gesucht haben',
      },
    },
  },

  trust_hesitation_revenue: {
    en: {
      narrative: 'At the moment of deciding to pay, the page gives the buyer little reason to feel safe. People with doubts at that point tend to put off the purchase.',
      steps: ['Show next to the payment button who you are, how to reach you and what happens if something goes wrong', 'State the guarantee or refund terms in one sentence, with a link to the full text', 'Place real customer reviews near the decision', 'Compare how many people complete payment before and after'],
      links: {
        hesitation_abandonment: 'Buyers with doubts put off the purchase',
        trust_attributed_revenue_loss: 'Part of the sales stop at the payment step',
      },
    },
    'pt-BR': {
      narrative: 'Na hora de decidir o pagamento, a página dá poucos motivos para o comprador se sentir seguro. Quem tem dúvida nesse ponto costuma deixar a compra para depois.',
      steps: ['Mostre ao lado do botão de pagamento quem é você, como falar com você e o que acontece se algo der errado', 'Diga a garantia ou a regra de reembolso em uma frase, com link para o texto completo', 'Coloque avaliações reais de clientes perto da decisão', 'Compare quantas pessoas concluem o pagamento antes e depois'],
      links: {
        hesitation_abandonment: 'Comprador com dúvida deixa a compra para depois',
        trust_attributed_revenue_loss: 'Parte das vendas para na etapa de pagamento',
      },
    },
    es: {
      narrative: 'En el momento de decidir el pago, la página da pocos motivos para que el comprador se sienta seguro. Quien tiene dudas en ese punto suele dejar la compra para después.',
      steps: ['Muestra junto al botón de pago quién eres, cómo contactarte y qué pasa si algo sale mal', 'Explica la garantía o el reembolso en una frase, con un enlace al texto completo', 'Coloca opiniones reales de clientes cerca de la decisión', 'Compara cuántas personas completan el pago antes y después'],
      links: {
        hesitation_abandonment: 'El comprador con dudas deja la compra para después',
        trust_attributed_revenue_loss: 'Parte de las ventas se detiene en el paso de pago',
      },
    },
    de: {
      narrative: 'Im Moment der Zahlungsentscheidung gibt die Seite Käufern wenig Anlass, sich sicher zu fühlen. Wer hier zweifelt, verschiebt den Kauf oft.',
      steps: ['Zeigen Sie neben dem Zahlungsbutton, wer Sie sind, wie man Sie erreicht und was bei Problemen passiert', 'Nennen Sie Garantie oder Erstattung in einem Satz, mit Link zum vollständigen Text', 'Platzieren Sie echte Kundenbewertungen nahe der Entscheidung', 'Vergleichen Sie, wie viele Personen die Zahlung vorher und nachher abschließen'],
      links: {
        hesitation_abandonment: 'Käufer mit Zweifeln verschieben den Kauf',
        trust_attributed_revenue_loss: 'Ein Teil der Verkäufe endet beim Zahlungsschritt',
      },
    },
  },

  post_purchase_chain: {
    en: {
      narrative: 'What happens after payment is not clear: the confirmation or the refund terms leave questions open. People who do not know what comes next are more likely to ask for their money back or dispute the charge.',
      steps: ['Show on the confirmation what happens next and when', 'Explain in simple words how to ask for a refund', 'Send a message after the purchase with the next step and a contact', 'Follow refund requests and disputes after the change'],
      links: {
        customer_uncertainty: 'The customer does not know what happens after paying',
        disputes_refunds: 'More risk of refund requests and disputes',
      },
    },
    'pt-BR': {
      narrative: 'O que acontece depois do pagamento não está claro: a confirmação ou as regras de reembolso deixam perguntas em aberto. Quem não sabe o que vem a seguir tem mais chance de pedir o dinheiro de volta ou contestar a cobrança.',
      steps: ['Mostre na confirmação o que acontece agora e em quanto tempo', 'Explique em palavras simples como pedir reembolso', 'Envie uma mensagem depois da compra com o próximo passo e um contato', 'Acompanhe os pedidos de reembolso e as contestações depois da mudança'],
      links: {
        customer_uncertainty: 'O cliente não sabe o que acontece depois de pagar',
        disputes_refunds: 'Mais risco de pedidos de reembolso e contestações',
      },
    },
    es: {
      narrative: 'Lo que pasa después del pago no está claro: la confirmación o las reglas de reembolso dejan preguntas abiertas. Quien no sabe qué sigue tiene más probabilidad de pedir su dinero de vuelta o disputar el cargo.',
      steps: ['Muestra en la confirmación qué pasa ahora y en cuánto tiempo', 'Explica con palabras simples cómo pedir un reembolso', 'Envía un mensaje después de la compra con el siguiente paso y un contacto', 'Sigue las solicitudes de reembolso y las disputas después del cambio'],
      links: {
        customer_uncertainty: 'El cliente no sabe qué pasa después de pagar',
        disputes_refunds: 'Más riesgo de solicitudes de reembolso y disputas',
      },
    },
    de: {
      narrative: 'Was nach der Zahlung passiert, ist nicht klar: Die Bestätigung oder die Erstattungsregeln lassen Fragen offen. Wer nicht weiß, wie es weitergeht, verlangt eher sein Geld zurück oder bestreitet die Abbuchung.',
      steps: ['Zeigen Sie in der Bestätigung, was als Nächstes passiert und wann', 'Erklären Sie in einfachen Worten, wie man eine Erstattung beantragt', 'Senden Sie nach dem Kauf eine Nachricht mit dem nächsten Schritt und einem Kontakt', 'Verfolgen Sie Erstattungsanfragen und Zahlungsstreitfälle nach der Änderung'],
      links: {
        customer_uncertainty: 'Der Kunde weiß nicht, was nach der Zahlung passiert',
        disputes_refunds: 'Höheres Risiko für Erstattungsanfragen und Zahlungsstreitfälle',
      },
    },
  },

  brand_impersonation_revenue: {
    en: {
      narrative: 'There are signs of someone using your brand outside your site: "{finding}". People looking for you can end up in the wrong place.',
      steps: ['Open the addresses found and confirm which ones are not yours', 'Report the fake ones to the domain registrar and the hosting provider', 'Tell customers which addresses are official', 'Keep watching for new domains similar to yours'],
      links: { trust_erosion: 'People looking for your brand can end up in the wrong place' },
    },
    'pt-BR': {
      narrative: 'Há sinais de alguém usando sua marca fora do seu site: "{finding}". Quem procura por você pode parar no lugar errado.',
      steps: ['Abra os endereços encontrados e confirme quais não são seus', 'Denuncie os falsos ao registrador do domínio e à hospedagem', 'Avise seus clientes quais são os endereços oficiais', 'Continue acompanhando novos domínios parecidos com o seu'],
      links: { trust_erosion: 'Quem procura pela sua marca pode parar no lugar errado' },
    },
    es: {
      narrative: 'Hay señales de que alguien usa tu marca fuera de tu sitio: "{finding}". Quien te busca puede terminar en el lugar equivocado.',
      steps: ['Abre las direcciones encontradas y confirma cuáles no son tuyas', 'Denuncia las falsas ante el registrador del dominio y el proveedor de hosting', 'Informa a tus clientes cuáles son las direcciones oficiales', 'Sigue vigilando los dominios nuevos parecidos al tuyo'],
      links: { trust_erosion: 'Quien busca tu marca puede terminar en el lugar equivocado' },
    },
    de: {
      narrative: 'Es gibt Anzeichen, dass jemand Ihre Marke außerhalb Ihrer Website nutzt: "{finding}". Wer Sie sucht, kann an der falschen Stelle landen.',
      steps: ['Öffnen Sie die gefundenen Adressen und prüfen Sie, welche nicht Ihnen gehören', 'Melden Sie die gefälschten beim Domain-Registrar und beim Hosting-Anbieter', 'Teilen Sie Ihren Kunden mit, welche Adressen offiziell sind', 'Beobachten Sie weiterhin neue Domains, die Ihrer ähneln'],
      links: { trust_erosion: 'Wer Ihre Marke sucht, kann an der falschen Stelle landen' },
    },
  },

  security_trust_double_exposure: {
    en: {
      narrative: 'Checkout has a security problem, and the page also gives the buyer little reassurance. They are two separate problems at the same step.',
      steps: ['Fix the security problem at checkout', 'Show the guarantee, contact and purchase terms next to the payment', 'Compare how many people complete payment before and after'],
      links: { double_exposure_revenue_loss: 'Two problems at the step where the buyer pays' },
    },
    'pt-BR': {
      narrative: 'O checkout tem um problema de segurança, e a página também faz pouco para tranquilizar o comprador. São dois problemas diferentes na mesma etapa.',
      steps: ['Corrija o problema de segurança no checkout', 'Mostre garantia, contato e regras da compra ao lado do pagamento', 'Compare quantas pessoas concluem o pagamento antes e depois'],
      links: { double_exposure_revenue_loss: 'Dois problemas na etapa em que o comprador paga' },
    },
    es: {
      narrative: 'El checkout tiene un problema de seguridad, y la página también hace poco para tranquilizar al comprador. Son dos problemas distintos en el mismo paso.',
      steps: ['Corrige el problema de seguridad en el checkout', 'Muestra la garantía, el contacto y las reglas de la compra junto al pago', 'Compara cuántas personas completan el pago antes y después'],
      links: { double_exposure_revenue_loss: 'Dos problemas en el paso donde el comprador paga' },
    },
    de: {
      narrative: 'Der Checkout hat ein Sicherheitsproblem, und die Seite beruhigt Käufer auch kaum. Das sind zwei verschiedene Probleme im selben Schritt.',
      steps: ['Beheben Sie das Sicherheitsproblem im Checkout', 'Zeigen Sie Garantie, Kontakt und Kaufbedingungen neben der Zahlung', 'Vergleichen Sie, wie viele Personen die Zahlung vorher und nachher abschließen'],
      links: { double_exposure_revenue_loss: 'Zwei Probleme in dem Schritt, in dem der Käufer zahlt' },
    },
  },

  security_chargeback_compound: {
    en: {
      narrative: 'There is a security problem, and what happens after the purchase or how to get a refund is unclear. If something goes wrong, the buyer has little to turn to before disputing the charge with the card issuer.',
      steps: ['Fix the security problem', 'Publish a clear refund policy that is easy to find', 'Show a support contact before and after the purchase'],
      links: { chargeback_escalation: 'The buyer may go straight to the card issuer' },
    },
    'pt-BR': {
      narrative: 'Há um problema de segurança, e o pós-compra ou o reembolso não está claro. Se algo der errado, o comprador tem pouco a que recorrer antes de contestar a cobrança no cartão.',
      steps: ['Corrija o problema de segurança', 'Publique uma política de reembolso clara e fácil de achar', 'Mostre um contato de suporte antes e depois da compra'],
      links: { chargeback_escalation: 'O comprador pode ir direto ao cartão contestar a cobrança' },
    },
    es: {
      narrative: 'Hay un problema de seguridad, y la poscompra o el reembolso no están claros. Si algo sale mal, el comprador tiene poco a qué recurrir antes de disputar el cargo con su tarjeta.',
      steps: ['Corrige el problema de seguridad', 'Publica una política de reembolso clara y fácil de encontrar', 'Muestra un contacto de soporte antes y después de la compra'],
      links: { chargeback_escalation: 'El comprador puede ir directo a su tarjeta a disputar el cargo' },
    },
    de: {
      narrative: 'Es gibt ein Sicherheitsproblem, und der Ablauf nach dem Kauf oder die Erstattung ist unklar. Geht etwas schief, hat der Käufer kaum eine Anlaufstelle, bevor er die Abbuchung bei seiner Kartenfirma bestreitet.',
      steps: ['Beheben Sie das Sicherheitsproblem', 'Veröffentlichen Sie eine klare, leicht auffindbare Erstattungsrichtlinie', 'Zeigen Sie vor und nach dem Kauf einen Support-Kontakt'],
      links: { chargeback_escalation: 'Der Käufer wendet sich womöglich direkt an seine Kartenfirma' },
    },
  },

  copy_conversion_paralysis: {
    en: {
      narrative: 'The page does not make the next step clear, and its customer proof does not convince. The visitor is missing both what to do and why to trust you.',
      steps: ['Say on the main button exactly what happens on click', 'Swap generic praise for real testimonials with a name and a concrete result', 'Compare how many visitors click the button before and after'],
      links: { conversion_paralysis: 'The visitor does not know what to do or why to trust you' },
    },
    'pt-BR': {
      narrative: 'A página não deixa claro o próximo passo, e a prova de clientes não convence. Faltam ao visitante as duas coisas: o que fazer e por que confiar.',
      steps: ['Diga no botão principal exatamente o que acontece ao clicar', 'Troque elogios genéricos por depoimentos reais, com nome e resultado concreto', 'Compare quantos visitantes clicam no botão antes e depois'],
      links: { conversion_paralysis: 'O visitante não sabe o que fazer nem por que confiar' },
    },
    es: {
      narrative: 'La página no deja claro el siguiente paso, y la prueba de clientes no convence. Al visitante le faltan ambas cosas: qué hacer y por qué confiar.',
      steps: ['Di en el botón principal exactamente qué pasa al hacer clic', 'Cambia los elogios genéricos por testimonios reales, con nombre y un resultado concreto', 'Compara cuántos visitantes hacen clic en el botón antes y después'],
      links: { conversion_paralysis: 'El visitante no sabe qué hacer ni por qué confiar' },
    },
    de: {
      narrative: 'Die Seite macht den nächsten Schritt nicht klar, und die Kundenbelege überzeugen nicht. Dem Besucher fehlt beides: was zu tun ist und warum er vertrauen soll.',
      steps: ['Sagen Sie auf dem Hauptbutton genau, was beim Klick passiert', 'Ersetzen Sie allgemeines Lob durch echte Kundenstimmen mit Namen und konkretem Ergebnis', 'Vergleichen Sie, wie viele Besucher den Button vorher und nachher anklicken'],
      links: { conversion_paralysis: 'Der Besucher weiß nicht, was er tun und warum er vertrauen soll' },
    },
  },

  copy_pricing_confusion: {
    en: {
      narrative: 'The message does not convince, and the price is hard to understand. The buyer reaches the price without knowing what justifies it.',
      steps: ['Explain what the customer gets before showing the price', 'Show the full price, with what is included', 'If there is more than one option, show the difference between them side by side'],
      links: { double_confusion_drop: 'The buyer does not see what justifies the price' },
    },
    'pt-BR': {
      narrative: 'A mensagem não convence e o preço é difícil de entender. O comprador chega ao preço sem saber o que o justifica.',
      steps: ['Explique o que o cliente recebe antes de mostrar o preço', 'Mostre o preço completo, com o que está incluído', 'Se houver mais de uma opção, mostre a diferença entre elas lado a lado'],
      links: { double_confusion_drop: 'O comprador não vê o que justifica o preço' },
    },
    es: {
      narrative: 'El mensaje no convence y el precio es difícil de entender. El comprador llega al precio sin saber qué lo justifica.',
      steps: ['Explica qué recibe el cliente antes de mostrar el precio', 'Muestra el precio completo, con lo que incluye', 'Si hay más de una opción, muestra la diferencia entre ellas lado a lado'],
      links: { double_confusion_drop: 'El comprador no ve qué justifica el precio' },
    },
    de: {
      narrative: 'Die Botschaft überzeugt nicht, und der Preis ist schwer zu verstehen. Der Käufer kommt zum Preis, ohne zu wissen, was ihn rechtfertigt.',
      steps: ['Erklären Sie, was der Kunde bekommt, bevor Sie den Preis zeigen', 'Zeigen Sie den vollständigen Preis und was enthalten ist', 'Zeigen Sie bei mehreren Optionen die Unterschiede nebeneinander'],
      links: { double_confusion_drop: 'Der Käufer sieht nicht, was den Preis rechtfertigt' },
    },
  },

  vertical_saas_trial_trust: {
    en: {
      narrative: 'People evaluating the product do not find what they need to decide, and the site\'s message does not help them see the value.',
      steps: ['Show the product in use, with real screens or a short video', 'Offer a way to try it before paying, or explain the risk-free terms', 'Say in one sentence what the customer can do with the product'],
      links: { saas_barrier_compound: 'The person cannot tell whether the product works for them' },
    },
    'pt-BR': {
      narrative: 'Quem avalia o produto não encontra o que precisa para decidir, e a mensagem do site não ajuda a enxergar o valor.',
      steps: ['Mostre o produto em uso, com telas reais ou um vídeo curto', 'Ofereça uma forma de testar antes de pagar, ou explique as condições sem risco', 'Diga em uma frase o que o cliente consegue fazer com o produto'],
      links: { saas_barrier_compound: 'A pessoa não consegue saber se o produto serve para ela' },
    },
    es: {
      narrative: 'Quien evalúa el producto no encuentra lo que necesita para decidir, y el mensaje del sitio no ayuda a ver el valor.',
      steps: ['Muestra el producto en uso, con pantallas reales o un video corto', 'Ofrece una forma de probarlo antes de pagar, o explica las condiciones sin riesgo', 'Di en una frase qué puede hacer el cliente con el producto'],
      links: { saas_barrier_compound: 'La persona no puede saber si el producto le sirve' },
    },
    de: {
      narrative: 'Wer das Produkt prüft, findet nicht, was er für die Entscheidung braucht, und die Botschaft der Website macht den Wert nicht klar.',
      steps: ['Zeigen Sie das Produkt im Einsatz, mit echten Ansichten oder einem kurzen Video', 'Bieten Sie einen Test vor der Zahlung an oder erklären Sie die risikofreien Bedingungen', 'Sagen Sie in einem Satz, was der Kunde mit dem Produkt tun kann'],
      links: { saas_barrier_compound: 'Die Person kann nicht erkennen, ob das Produkt zu ihr passt' },
    },
  },

  vertical_ecommerce_size_returns: {
    en: {
      narrative: 'The buyer cannot tell whether the product will fit, and the return rules are not clear. Some give up, and some buy the wrong size.',
      steps: ['Publish a size guide with real measurements on the product page', 'Put the exchange and return rules on the same page', 'Follow returns by product after the change'],
      links: { return_cost_escalation: 'More purchases abandoned or returned because of size' },
    },
    'pt-BR': {
      narrative: 'O comprador não consegue saber se o produto vai servir, e a regra de devolução não está clara. Parte desiste, e parte compra o tamanho errado.',
      steps: ['Publique um guia de tamanhos com medidas reais na página do produto', 'Coloque a regra de troca e devolução na mesma página', 'Acompanhe as devoluções por produto depois da mudança'],
      links: { return_cost_escalation: 'Mais desistências e devoluções por causa do tamanho' },
    },
    es: {
      narrative: 'El comprador no puede saber si el producto le va a quedar, y la regla de devolución no está clara. Algunos desisten y otros compran la talla equivocada.',
      steps: ['Publica una guía de tallas con medidas reales en la página del producto', 'Coloca la regla de cambio y devolución en la misma página', 'Sigue las devoluciones por producto después del cambio'],
      links: { return_cost_escalation: 'Más compras abandonadas o devueltas por la talla' },
    },
    de: {
      narrative: 'Der Käufer kann nicht erkennen, ob das Produkt passt, und die Rückgaberegeln sind nicht klar. Manche geben auf, andere kaufen die falsche Größe.',
      steps: ['Veröffentlichen Sie auf der Produktseite eine Größentabelle mit echten Maßen', 'Zeigen Sie die Regeln für Umtausch und Rückgabe auf derselben Seite', 'Verfolgen Sie die Rückgaben je Produkt nach der Änderung'],
      links: { return_cost_escalation: 'Mehr abgebrochene Käufe und Rückgaben wegen der Größe' },
    },
  },

  vertical_food_friction_chain: {
    en: {
      narrative: 'The menu asks for a sign-up before it opens, and it is not clear where you deliver. Those are two obstacles before the customer even chooses what to order.',
      steps: ['Open the menu without asking for a sign-up', 'Show the delivery area before the order', 'Compare how many visitors place an order before and after'],
      links: { food_order_abandonment: 'The customer gives up before choosing what to order' },
    },
    'pt-BR': {
      narrative: 'O cardápio pede cadastro antes de abrir, e não está claro onde você entrega. São dois obstáculos antes de o cliente escolher o que pedir.',
      steps: ['Abra o cardápio sem exigir cadastro', 'Mostre a área de entrega antes do pedido', 'Compare quantos visitantes fazem um pedido antes e depois'],
      links: { food_order_abandonment: 'O cliente desiste antes de escolher o que pedir' },
    },
    es: {
      narrative: 'El menú pide registro antes de abrirse, y no está claro dónde entregas. Son dos obstáculos antes de que el cliente elija qué pedir.',
      steps: ['Abre el menú sin exigir registro', 'Muestra la zona de entrega antes del pedido', 'Compara cuántos visitantes hacen un pedido antes y después'],
      links: { food_order_abandonment: 'El cliente desiste antes de elegir qué pedir' },
    },
    de: {
      narrative: 'Die Speisekarte verlangt eine Anmeldung, und es ist nicht klar, wohin Sie liefern. Das sind zwei Hürden, bevor der Kunde überhaupt etwas auswählt.',
      steps: ['Zeigen Sie die Speisekarte ohne Anmeldung', 'Zeigen Sie das Liefergebiet vor der Bestellung', 'Vergleichen Sie, wie viele Besucher vorher und nachher bestellen'],
      links: { food_order_abandonment: 'Der Kunde gibt auf, bevor er etwas auswählt' },
    },
  },

  performance_conversion_bleed: {
    en: {
      narrative: 'Pages that sell are slow, and there is another problem on the way to the purchase. The wait adds to an obstacle that already exists.',
      steps: ['Lighten the images and scripts that delay the pages that sell', 'Fix the other problem on the way to the purchase', 'Compare speed and purchases before and after'],
      links: { speed_revenue_multiplier: 'The wait adds to an obstacle that already exists' },
    },
    'pt-BR': {
      narrative: 'Páginas que vendem estão lentas, e há outro problema no caminho da compra. A espera se soma a um obstáculo que já existe.',
      steps: ['Reduza imagens e scripts que atrasam as páginas que vendem', 'Corrija o outro problema no caminho da compra', 'Compare velocidade e compras antes e depois'],
      links: { speed_revenue_multiplier: 'A espera se soma a um obstáculo que já existe' },
    },
    es: {
      narrative: 'Las páginas que venden están lentas, y hay otro problema en el camino de compra. La espera se suma a un obstáculo que ya existe.',
      steps: ['Aligera las imágenes y los scripts que retrasan las páginas que venden', 'Corrige el otro problema en el camino de compra', 'Compara velocidad y compras antes y después'],
      links: { speed_revenue_multiplier: 'La espera se suma a un obstáculo que ya existe' },
    },
    de: {
      narrative: 'Seiten, die verkaufen, sind langsam, und auf dem Weg zum Kauf gibt es ein weiteres Problem. Die Wartezeit kommt zu einer bestehenden Hürde hinzu.',
      steps: ['Verkleinern Sie Bilder und Skripte, die die Verkaufsseiten bremsen', 'Beheben Sie das andere Problem auf dem Weg zum Kauf', 'Vergleichen Sie Geschwindigkeit und Käufe vorher und nachher'],
      links: { speed_revenue_multiplier: 'Die Wartezeit kommt zu einer bestehenden Hürde hinzu' },
    },
  },

  mobile_revenue_compound: {
    en: {
      narrative: 'On a phone, it is hard to reach the purchase, and there is another problem at the form or checkout. They are two obstacles on the same path.',
      steps: ['Open the site on a phone and clear the way to the main button', 'Fix the form or checkout for touch', 'Go through the whole path on a real phone'],
      links: { mobile_revenue_blocked: 'Two obstacles in the purchase made by phone' },
    },
    'pt-BR': {
      narrative: 'No celular é difícil chegar até a compra, e há outro problema no formulário ou no checkout. São dois obstáculos no mesmo caminho.',
      steps: ['Abra o site no celular e libere o caminho até o botão principal', 'Ajuste o formulário ou o checkout para o toque', 'Faça o caminho inteiro em um celular de verdade'],
      links: { mobile_revenue_blocked: 'Dois obstáculos na compra feita pelo celular' },
    },
    es: {
      narrative: 'En el celular es difícil llegar a la compra, y hay otro problema en el formulario o en el checkout. Son dos obstáculos en el mismo camino.',
      steps: ['Abre el sitio en el celular y despeja el camino hasta el botón principal', 'Ajusta el formulario o el checkout para pantallas táctiles', 'Recorre el camino completo en un celular real'],
      links: { mobile_revenue_blocked: 'Dos obstáculos en la compra hecha desde el celular' },
    },
    de: {
      narrative: 'Auf dem Handy ist der Weg zum Kauf schwierig, und am Formular oder Checkout gibt es ein weiteres Problem. Das sind zwei Hürden auf demselben Weg.',
      steps: ['Öffnen Sie die Website auf dem Handy und machen Sie den Weg zum Hauptbutton frei', 'Passen Sie Formular oder Checkout an die Touch-Bedienung an', 'Gehen Sie den ganzen Weg auf einem echten Handy durch'],
      links: { mobile_revenue_blocked: 'Zwei Hürden beim Kauf über das Handy' },
    },
  },

  stale_content_trust_erosion: {
    en: {
      narrative: 'More than one part of the site looks out of date. A visitor who notices it may wonder whether the business is still active.',
      steps: ['Update the dates, prices and numbers on the pages that sell', 'Add recent customer testimonials', 'Set a day each month to review these pages'],
      links: { perceived_abandonment: 'The visitor may wonder whether the business is still active' },
    },
    'pt-BR': {
      narrative: 'Mais de uma parte do site parece desatualizada. O visitante que percebe isso pode duvidar de que a empresa continua ativa.',
      steps: ['Atualize datas, preços e números nas páginas que vendem', 'Inclua depoimentos recentes de clientes', 'Reserve um dia por mês para revisar essas páginas'],
      links: { perceived_abandonment: 'O visitante pode duvidar de que a empresa continua ativa' },
    },
    es: {
      narrative: 'Más de una parte del sitio parece desactualizada. El visitante que lo nota puede dudar de que la empresa siga activa.',
      steps: ['Actualiza fechas, precios y números en las páginas que venden', 'Agrega testimonios recientes de clientes', 'Reserva un día al mes para revisar estas páginas'],
      links: { perceived_abandonment: 'El visitante puede dudar de que la empresa siga activa' },
    },
    de: {
      narrative: 'Mehr als ein Teil der Website wirkt veraltet. Wer das bemerkt, fragt sich vielleicht, ob das Unternehmen noch aktiv ist.',
      steps: ['Aktualisieren Sie Daten, Preise und Zahlen auf den Verkaufsseiten', 'Ergänzen Sie aktuelle Kundenstimmen', 'Planen Sie einen Tag im Monat, um diese Seiten zu prüfen'],
      links: { perceived_abandonment: 'Der Besucher fragt sich vielleicht, ob das Unternehmen noch aktiv ist' },
    },
  },

  freshness_brand_decay: {
    en: {
      narrative: 'The site has outdated content, and the brand does not appear consistently outside it. People who find you elsewhere may not be sure they reached the official site.',
      steps: ['Update the dates and information on the site', 'Use the same name, logo and description everywhere the brand appears', 'Link your social profiles to the site and the site to them'],
      links: { brand_decay_compound: 'People may not be sure they reached the official site' },
    },
    'pt-BR': {
      narrative: 'O site tem conteúdo desatualizado, e a marca não aparece de forma consistente fora dele. Quem encontra você em outro lugar pode não ter certeza de que chegou ao site oficial.',
      steps: ['Atualize as datas e informações do site', 'Use o mesmo nome, logo e descrição em todo lugar onde a marca aparece', 'Ligue seus perfis sociais ao site e o site a eles'],
      links: { brand_decay_compound: 'A pessoa pode não ter certeza de que chegou ao site oficial' },
    },
    es: {
      narrative: 'El sitio tiene contenido desactualizado, y la marca no aparece de forma consistente fuera de él. Quien te encuentra en otro lugar puede no estar seguro de haber llegado al sitio oficial.',
      steps: ['Actualiza las fechas y la información del sitio', 'Usa el mismo nombre, logo y descripción en todos los lugares donde aparece la marca', 'Enlaza tus perfiles sociales con el sitio y el sitio con ellos'],
      links: { brand_decay_compound: 'La persona puede no estar segura de haber llegado al sitio oficial' },
    },
    de: {
      narrative: 'Die Website hat veraltete Inhalte, und die Marke tritt außerhalb nicht einheitlich auf. Wer Sie anderswo findet, ist womöglich nicht sicher, auf der offiziellen Website zu sein.',
      steps: ['Aktualisieren Sie Daten und Informationen auf der Website', 'Verwenden Sie überall denselben Namen, dasselbe Logo und dieselbe Beschreibung', 'Verlinken Sie Ihre Social-Media-Profile mit der Website und umgekehrt'],
      links: { brand_decay_compound: 'Die Person ist womöglich nicht sicher, auf der offiziellen Website zu sein' },
    },
  },

  invisible_commercial_pages: {
    en: {
      narrative: 'Pages that sell are hard to find in search, and there is another problem on the way to the purchase. Fewer people arrive, and those who do meet an obstacle.',
      steps: ['Add the pages that sell to the sitemap and link to them from the menu or the homepage', 'Fix the problem on the way to the purchase', 'Ask Google to index these pages and check that they appear'],
      links: { invisible_and_broken: 'Fewer people arrive, and those who do meet an obstacle' },
    },
    'pt-BR': {
      narrative: 'Páginas que vendem são difíceis de achar na busca, e há outro problema no caminho da compra. Chega menos gente, e quem chega encontra um obstáculo.',
      steps: ['Inclua as páginas que vendem no sitemap e coloque links para elas no menu ou na página inicial', 'Corrija o problema no caminho da compra', 'Peça ao Google para indexar essas páginas e confira se elas aparecem'],
      links: { invisible_and_broken: 'Chega menos gente, e quem chega encontra um obstáculo' },
    },
    es: {
      narrative: 'Las páginas que venden son difíciles de encontrar en la búsqueda, y hay otro problema en el camino de compra. Llega menos gente, y quien llega encuentra un obstáculo.',
      steps: ['Incluye las páginas que venden en el sitemap y enlázalas desde el menú o la página principal', 'Corrige el problema en el camino de compra', 'Pide a Google que indexe estas páginas y verifica que aparezcan'],
      links: { invisible_and_broken: 'Llega menos gente, y quien llega encuentra un obstáculo' },
    },
    de: {
      narrative: 'Seiten, die verkaufen, sind in der Suche schwer zu finden, und auf dem Weg zum Kauf gibt es ein weiteres Problem. Es kommen weniger Menschen, und wer kommt, trifft auf eine Hürde.',
      steps: ['Nehmen Sie die Verkaufsseiten in die Sitemap auf und verlinken Sie sie im Menü oder auf der Startseite', 'Beheben Sie das Problem auf dem Weg zum Kauf', 'Lassen Sie diese Seiten von Google indexieren und prüfen Sie, ob sie erscheinen'],
      links: { invisible_and_broken: 'Es kommen weniger Menschen, und wer kommt, trifft auf eine Hürde' },
    },
  },

  seo_conversion_misalignment: {
    en: {
      narrative: 'The site is poorly presented where people discover it, and the page they open does not convince either. Both halves of the path need work.',
      steps: ['Rewrite the title and description shown in search and in shared links', 'Make the page deliver right away what that text promises', 'Compare clicks from search and purchases before and after'],
      links: { seo_copy_disconnect: 'Few reasons to click, and few to stay' },
    },
    'pt-BR': {
      narrative: 'O site aparece mal onde as pessoas o descobrem, e a página que elas abrem também não convence. As duas metades do caminho precisam de ajuste.',
      steps: ['Reescreva o título e a descrição que aparecem na busca e nos links compartilhados', 'Faça a página entregar logo no início o que esse texto promete', 'Compare cliques vindos da busca e compras antes e depois'],
      links: { seo_copy_disconnect: 'Poucos motivos para clicar e poucos para ficar' },
    },
    es: {
      narrative: 'El sitio se presenta mal donde las personas lo descubren, y la página que abren tampoco convence. Las dos mitades del camino necesitan ajustes.',
      steps: ['Reescribe el título y la descripción que aparecen en la búsqueda y en los enlaces compartidos', 'Haz que la página entregue desde el inicio lo que ese texto promete', 'Compara los clics desde la búsqueda y las compras antes y después'],
      links: { seo_copy_disconnect: 'Pocos motivos para hacer clic y pocos para quedarse' },
    },
    de: {
      narrative: 'Die Website präsentiert sich dort schlecht, wo Menschen sie entdecken, und die geöffnete Seite überzeugt auch nicht. Beide Hälften des Weges brauchen Arbeit.',
      steps: ['Schreiben Sie Titel und Beschreibung für Suche und geteilte Links neu', 'Lassen Sie die Seite gleich am Anfang einlösen, was dieser Text verspricht', 'Vergleichen Sie Klicks aus der Suche und Käufe vorher und nachher'],
      links: { seo_copy_disconnect: 'Wenig Gründe zu klicken und wenig Gründe zu bleiben' },
    },
  },

  exposed_infrastructure_risk: {
    en: {
      narrative: 'An internal area of the site is open to the public, and there is also a security problem. Together they make it easier for someone outside to reach what they should not.',
      steps: ['Remove public access to internal areas', 'Require a login and limit who can get in', 'Fix the security problem', 'Check the access logs for strange activity'],
      links: { infrastructure_takeover_risk: 'Easier for someone outside to reach what they should not' },
    },
    'pt-BR': {
      narrative: 'Uma área interna do site está aberta ao público, e há também um problema de segurança. Juntos, eles facilitam o acesso de alguém de fora ao que não deveria ver.',
      steps: ['Retire o acesso público às áreas internas', 'Exija login e limite quem pode entrar', 'Corrija o problema de segurança', 'Confira nos registros de acesso se houve atividade estranha'],
      links: { infrastructure_takeover_risk: 'Fica mais fácil alguém de fora chegar ao que não deveria ver' },
    },
    es: {
      narrative: 'Un área interna del sitio está abierta al público, y además hay un problema de seguridad. Juntos facilitan que alguien de fuera llegue a lo que no debería ver.',
      steps: ['Quita el acceso público a las áreas internas', 'Exige inicio de sesión y limita quién puede entrar', 'Corrige el problema de seguridad', 'Revisa en los registros de acceso si hubo actividad extraña'],
      links: { infrastructure_takeover_risk: 'Es más fácil que alguien de fuera llegue a lo que no debería ver' },
    },
    de: {
      narrative: 'Ein interner Bereich der Website ist öffentlich zugänglich, und es gibt zusätzlich ein Sicherheitsproblem. Zusammen erleichtern sie Außenstehenden den Zugang zu Dingen, die sie nicht sehen sollten.',
      steps: ['Entfernen Sie den öffentlichen Zugang zu internen Bereichen', 'Verlangen Sie eine Anmeldung und begrenzen Sie den Zugang', 'Beheben Sie das Sicherheitsproblem', 'Prüfen Sie die Zugriffsprotokolle auf ungewöhnliche Aktivität'],
      links: { infrastructure_takeover_risk: 'Außenstehende gelangen leichter an Dinge, die sie nicht sehen sollten' },
    },
  },

  subdomain_trust_fragmentation: {
    en: {
      narrative: 'The address where people pay has a weakness, and the page gives the buyer little reassurance. Anyone who notices something odd at that point has nothing to settle the doubt.',
      steps: ['Keep the payment on your main domain or on a single, recognizable address', 'Use the same look at every payment step', 'Show the guarantee, contact and purchase terms at that step'],
      links: { trust_fragmentation_at_payment: 'Nothing settles the buyer\'s doubt at the moment of paying' },
    },
    'pt-BR': {
      narrative: 'O endereço onde as pessoas pagam tem uma fragilidade, e a página faz pouco para tranquilizar o comprador. Quem estranha algo nesse ponto não encontra nada que tire a dúvida.',
      steps: ['Mantenha o pagamento no seu domínio principal ou em um único endereço reconhecível', 'Use o mesmo visual em todas as etapas do pagamento', 'Mostre garantia, contato e regras da compra nessa etapa'],
      links: { trust_fragmentation_at_payment: 'Nada tira a dúvida do comprador na hora de pagar' },
    },
    es: {
      narrative: 'La dirección donde las personas pagan tiene una debilidad, y la página hace poco para tranquilizar al comprador. Quien nota algo extraño en ese punto no encuentra nada que resuelva su duda.',
      steps: ['Mantén el pago en tu dominio principal o en una única dirección reconocible', 'Usa la misma apariencia en todos los pasos del pago', 'Muestra la garantía, el contacto y las reglas de la compra en ese paso'],
      links: { trust_fragmentation_at_payment: 'Nada resuelve la duda del comprador al momento de pagar' },
    },
    de: {
      narrative: 'Die Adresse, auf der bezahlt wird, hat eine Schwachstelle, und die Seite beruhigt Käufer kaum. Wem hier etwas seltsam vorkommt, der findet nichts, was den Zweifel ausräumt.',
      steps: ['Halten Sie die Zahlung auf Ihrer Hauptdomain oder auf einer einzigen, erkennbaren Adresse', 'Verwenden Sie in allen Zahlungsschritten dasselbe Erscheinungsbild', 'Zeigen Sie in diesem Schritt Garantie, Kontakt und Kaufbedingungen'],
      links: { trust_fragmentation_at_payment: 'Nichts räumt den Zweifel des Käufers beim Bezahlen aus' },
    },
  },
};

/** How the product will know the action worked. */
export const COMPOUND_VERIFICATION_NOTE: Record<CatalogLocale, string> = {
  en: 'The next analysis checks each of the linked problems again. This action closes when they are fixed.',
  'pt-BR': 'A próxima análise confere de novo cada um dos problemas ligados. Esta ação se encerra quando eles forem corrigidos.',
  es: 'El próximo análisis vuelve a revisar cada uno de los problemas vinculados. Esta acción se cierra cuando estén corregidos.',
  de: 'Die nächste Analyse prüft jedes der verknüpften Probleme erneut. Diese Maßnahme wird geschlossen, wenn sie behoben sind.',
};
