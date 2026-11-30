# RK Imports — Plataforma de gestão

Sistema para os **dois sócios proprietários** da RK Imports: vendas, estoque (IMEI e quantidade), despesas, dashboard compartilhado em tempo real e auditoria de quem fez cada operação.

- **Banco:** Supabase (projeto `rk-imports`, região São Paulo) — esquema em `supabase/migrations/`
- **App:** HTML + JavaScript puro (sem build). Arquivos: `index.html`, `app.js`, `styles.css`, `config.js`

## O que já está pronto

| Requisito | Como foi feito |
|---|---|
| 2 logins de proprietário, permissões idênticas | Supabase Auth + tabela `owners` (limite rígido de 2, sem hierarquia nem perfil de vendedor) |
| Auditoria automática | Colunas `created_by/updated_by` preenchidas por trigger + tabela `audit_log` (somente leitura) com quem, quando, operação e antes/depois |
| Dashboard em tempo real | RPC `dashboard_summary` + Supabase Realtime: faturamento, lucro bruto, lucro líquido estimado, nº de vendas, ticket médio, mais vendidos, estoque, desempenho por sócio; filtros por período e responsável |
| Estoque único | Tabela `products` com `control = imei` (smartphones, IMEI único em `product_units`) ou `quantidade` (acessórios); baixa e estorno automáticos |
| Venda com vários itens | RPC `create_sale`: cliente, itens, quantidade, preço, custo, desconto, pagamento, data; lucro calculado; responsável = usuário logado |
| RLS | Só os 2 proprietários leem/escrevem; usuários anônimos ou não autorizados são bloqueados |

Regras de proteção do banco:
- O mesmo IMEI nunca fica em duas vendas ativas (índice único + trava na venda).
- O saldo de estoque só muda por movimentação; não dá para "digitar" o saldo.
- Vendas não são apagadas: são **canceladas** (o estoque volta automaticamente) e o cancelamento fica registrado.
- Movimentações de estoque e o log de auditoria são imutáveis.

## Passo a passo para colocar no ar

### 1. Configurar o Auth (Supabase Dashboard → Authentication)
1. **Sign In / Providers → Email**: desative **"Allow new users to sign up"** (ninguém se cadastra sozinho).
2. **URL Configuration → Site URL**: coloque o endereço onde o app vai ficar (ex.: `https://rk-imports.vercel.app`). Adicione também esse endereço em *Redirect URLs*.

### 2. Criar os dois logins
1. **Authentication → Users → Invite user**: convide o e-mail de cada sócio.
   Cada um recebe um link, abre o app e **define a própria senha** (ninguém mais conhece).
2. No **SQL Editor**, vincule os dois como proprietários (troque os e-mails e nomes):
   ```sql
   select public.add_owner('socio1@exemplo.com', 'Nome do Sócio 1');
   select public.add_owner('socio2@exemplo.com', 'Nome do Sócio 2');
   ```
   Um terceiro `add_owner` é recusado pelo banco.

### 3. Publicar o app
Os arquivos são estáticos. Opções:
- **Vercel / Netlify:** suba a pasta (sem comando de build, diretório de saída = raiz).
- **Teste local:** qualquer servidor estático, por exemplo `npx serve .` ou `python -m http.server`.
  (Abrir o `index.html` direto com duplo clique não funciona por causa dos módulos JS.)

O `config.js` já aponta para o projeto `rk-imports`. A chave ali é a *publishable*, que pode ficar no front-end porque todo o acesso passa pela RLS.

## Telas
- **Dashboard** — indicadores, desempenho por proprietário, mais vendidos, faturamento por dia, estoque baixo. Atualiza sozinho quando o outro sócio registra algo.
- **Nova venda** — vários itens; bipe/digite o IMEI para adicionar o smartphone; lucro calculado na hora.
- **Vendas** — lista filtrável; abrir uma venda permite editar, cancelar item ou cancelar a venda, e mostra o histórico de quem mexeu.
- **Estoque** — produtos, entrada de IMEIs/quantidades, status dos IMEIs (reservado, defeito…), movimentações com autor.
- **Despesas**, **Clientes**, **Auditoria** (filtro por sócio, área e período; mostra antes/depois de cada alteração).

## Cálculos
- **Total da venda** = Σ (qtd × preço − desconto do item) − desconto geral
- **Lucro bruto** = total − Σ (qtd × custo)
- **Lucro líquido estimado** (dashboard) = lucro bruto − taxas de cartão − despesas do período
- Custo do smartphone = custo do IMEI cadastrado na entrada; acessório = custo padrão do produto (editável na venda).

## Mudanças futuras no banco
Sempre como **nova migração aditiva** em `supabase/migrations/` (nunca recriar tabelas nem apagar dados).
