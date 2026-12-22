# Sourcing & Dropshipping

O motor proprietário (busca de ofertas, conectores Mercado Livre/sandbox, cálculo de margem, sincronização de preços, ordens de fornecedor e split triplo) foi movido para o **Servidor do Conglomerado** (`conglomerado-server`), que expõe esses serviços por API autenticada e webhooks.

No SaaS permanecem apenas:

- as telas **Radar de Ofertas** (`#/sourcing`) e **Pedidos Dropshipping** (`#/dropshipping`);
- o catálogo local (`totem_catalog`) com os campos de fulfillment do item;
- o client/SDK em `src/lib/conglomerado/resources/` que consome a API central;
- o espelho de eventos via `conglomerado-webhook` (ex.: `dropship.order.*`).

Consulte a documentação do serviço em `conglomerado-server/docs/`.
