-- =====================================================================
-- RK Imports — esquema inicial da plataforma de gestão
-- Supabase / Postgres 15+
--
-- Conteúdo:
--   1. Proprietários (exatamente 2, acesso idêntico e total)
--   2. Auditoria automática (created_by/updated_by + tabela audit_log)
--   3. Produtos e estoque único (IMEI para smartphones, quantidade p/ acessórios)
--   4. Clientes, vendas com vários itens e baixa automática de estoque
--   5. Despesas
--   6. Views e RPCs do dashboard
--   7. RLS: só os proprietários acessam; anônimos bloqueados
--   8. Realtime
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. Utilitários
-- ---------------------------------------------------------------------

-- Flag interna de transação usada pelos triggers para permitir alterações
-- de estoque que só podem acontecer via movimentação/venda.
create or replace function public._stock_flag_on()
returns text language plpgsql set search_path = '' as $$
declare v_prev text := coalesce(current_setting('rk.stock_sync', true), 'off');
begin
  perform set_config('rk.stock_sync', 'on', true);
  return v_prev;
end $$;

create or replace function public._stock_flag_restore(p_prev text)
returns void language plpgsql set search_path = '' as $$
begin
  perform set_config('rk.stock_sync', coalesce(nullif(p_prev, ''), 'off'), true);
end $$;

create or replace function public._stock_flag_is_on()
returns boolean language sql stable set search_path = '' as $$
  select coalesce(current_setting('rk.stock_sync', true), 'off') = 'on'
$$;

-- ---------------------------------------------------------------------
-- 1. Proprietários
-- ---------------------------------------------------------------------
create table public.owners (
  user_id      uuid primary key references auth.users(id) on delete restrict,
  display_name text not null check (length(trim(display_name)) > 0),
  email        text not null unique,
  created_at   timestamptz not null default now()
);

comment on table public.owners is
  'Os dois sócios proprietários. Ambos têm permissões idênticas e acesso total. Sem hierarquia.';

-- Limite rígido: no máximo 2 proprietários.
create or replace function public.tg_owners_limit()
returns trigger language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtext('rk_owners_limit'));
  if (select count(*) from public.owners) >= 2 then
    raise exception 'A plataforma aceita exatamente dois proprietários.';
  end if;
  return new;
end $$;

create trigger owners_limit
  before insert on public.owners
  for each row execute function public.tg_owners_limit();

-- O usuário logado é um dos proprietários?
-- SECURITY DEFINER para poder ler public.owners sem recursão de RLS.
create or replace function public.is_owner()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.owners o where o.user_id = auth.uid())
$$;

-- Vincula um usuário do Supabase Auth como proprietário.
-- Rodar no SQL Editor (como postgres), depois de convidar o usuário em
-- Authentication > Users > Invite user. Não é exposto à API.
create or replace function public.add_owner(p_email text, p_display_name text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  select u.id into v_id from auth.users u where lower(u.email) = lower(trim(p_email));
  if v_id is null then
    raise exception 'Usuário % não encontrado em Authentication > Users. Convide-o primeiro.', p_email;
  end if;
  insert into public.owners (user_id, display_name, email)
  values (v_id, trim(p_display_name), lower(trim(p_email)));
  return v_id;
end $$;

-- ---------------------------------------------------------------------
-- 2. Auditoria
-- ---------------------------------------------------------------------

-- Preenche created_* / updated_* automaticamente com o usuário logado.
create or replace function public.tg_set_audit_fields()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.updated_at := new.created_at;
    new.updated_by := new.created_by;
  else
    new.created_at := old.created_at;
    new.created_by := old.created_by;
    new.updated_at := now();
    new.updated_by := coalesce(auth.uid(), new.updated_by);
  end if;
  return new;
end $$;

-- Versão para tabelas só de inserção (movimentações).
create or replace function public.tg_set_created_fields()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.created_at := now();
  new.created_by := coalesce(auth.uid(), new.created_by);
  return new;
end $$;

create table public.audit_log (
  id             bigint generated always as identity primary key,
  happened_at    timestamptz not null default now(),
  actor_id       uuid references auth.users(id) on delete restrict,
  table_name     text not null,
  record_id      uuid,
  action         text not null check (action in ('INSERT', 'UPDATE', 'DELETE')),
  operation      text not null,
  changed_fields text[],
  old_data       jsonb,
  new_data       jsonb
);

create index audit_log_happened_at_idx on public.audit_log (happened_at desc);
create index audit_log_actor_idx       on public.audit_log (actor_id, happened_at desc);
create index audit_log_record_idx      on public.audit_log (table_name, record_id);

comment on table public.audit_log is
  'Registro automático (por triggers) de quem fez cada operação. Somente leitura para os proprietários.';

-- Trigger genérico de log. SECURITY DEFINER: grava no audit_log mesmo sem
-- política de INSERT para os usuários.
create or replace function public.tg_audit_log()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_old    jsonb;
  v_new    jsonb;
  v_row    jsonb;
  v_fields text[];
  v_op     text;
begin
  if tg_op <> 'INSERT' then v_old := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then v_new := to_jsonb(new); end if;
  v_row := coalesce(v_new, v_old);

  if tg_op = 'UPDATE' then
    select array_agg(k order by k) into v_fields
    from jsonb_object_keys(v_new) as k
    where k not in ('updated_at', 'updated_by')
      and (v_new -> k) is distinct from (v_old -> k);

    -- Nada mudou de fato.
    if v_fields is null then return null; end if;
    -- Saldo de estoque já é auditado pela movimentação correspondente.
    if tg_table_name = 'products' and v_fields = array['stock_qty'] then return null; end if;
  end if;

  v_op := case tg_table_name
    when 'sales' then case
      when tg_op = 'INSERT' then 'venda_registrada'
      when tg_op = 'UPDATE' and v_new->>'status' = 'cancelada' and v_old->>'status' <> 'cancelada'
        then 'venda_cancelada'
      when tg_op = 'UPDATE' then 'venda_editada'
      else 'venda_excluida' end
    when 'sale_items' then case
      when tg_op = 'INSERT' then 'item_venda_adicionado'
      when tg_op = 'UPDATE' and (v_new->>'canceled')::boolean and not (v_old->>'canceled')::boolean
        then 'item_venda_cancelado'
      when tg_op = 'UPDATE' then 'item_venda_editado'
      else 'item_venda_excluido' end
    when 'products' then case tg_op
      when 'INSERT' then 'produto_cadastrado'
      when 'UPDATE' then 'produto_editado'
      else 'produto_excluido' end
    when 'product_units' then case
      when tg_op = 'INSERT' then 'imei_cadastrado'
      when tg_op = 'UPDATE' and v_new->>'status' is distinct from v_old->>'status'
        then 'imei_status_' || (v_new->>'status')
      when tg_op = 'UPDATE' then 'imei_editado'
      else 'imei_excluido' end
    when 'stock_movements' then 'estoque_' || coalesce(v_row->>'type', 'movimentacao')
    when 'expenses' then case
      when tg_op = 'INSERT' then 'despesa_registrada'
      when tg_op = 'UPDATE' and (v_new->>'canceled')::boolean and not (v_old->>'canceled')::boolean
        then 'despesa_cancelada'
      when tg_op = 'UPDATE' then 'despesa_editada'
      else 'despesa_excluida' end
    when 'customers' then case tg_op
      when 'INSERT' then 'cliente_cadastrado'
      when 'UPDATE' then 'cliente_editado'
      else 'cliente_excluido' end
    when 'owners' then 'proprietario_' || lower(tg_op)
    else lower(tg_table_name) || '_' || lower(tg_op)
  end;

  insert into public.audit_log
    (actor_id, table_name, record_id, action, operation, changed_fields, old_data, new_data)
  values
    (auth.uid(), tg_table_name,
     case when tg_table_name = 'owners' then (v_row->>'user_id')::uuid else (v_row->>'id')::uuid end,
     tg_op, v_op, v_fields, v_old, v_new);

  return null;
end $$;

create trigger owners_audit
  after insert or update or delete on public.owners
  for each row execute function public.tg_audit_log();

-- ---------------------------------------------------------------------
-- 3. Clientes
-- ---------------------------------------------------------------------
create table public.customers (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(trim(name)) > 0),
  phone      text,
  cpf        text,
  email      text,
  notes      text,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete restrict,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete restrict
);
create unique index customers_phone_uq on public.customers (phone) where phone is not null;
create index customers_name_idx on public.customers (lower(name));

-- ---------------------------------------------------------------------
-- 4. Produtos e estoque único
-- ---------------------------------------------------------------------
create type public.stock_control as enum ('imei', 'quantidade');

create table public.products (
  id            uuid primary key default gen_random_uuid(),
  name          text not null check (length(trim(name)) > 0),
  category      text not null default 'smartphone',
  brand         text,
  model         text,
  storage       text,
  color         text,
  condition     text not null default 'novo' check (condition in ('novo', 'seminovo', 'usado')),
  control       public.stock_control not null,
  sku           text unique,
  default_cost  numeric(12,2) not null default 0 check (default_cost >= 0),
  default_price numeric(12,2) not null default 0 check (default_price >= 0),
  -- Saldo para produtos controlados por quantidade. Para IMEI o saldo é
  -- a contagem de unidades 'em_estoque' (ver v_stock).
  stock_qty     integer not null default 0 check (stock_qty >= 0),
  min_stock     integer not null default 0 check (min_stock >= 0),
  active        boolean not null default true,
  notes         text,
  created_at    timestamptz not null default now(),
  created_by    uuid references auth.users(id) on delete restrict,
  updated_at    timestamptz not null default now(),
  updated_by    uuid references auth.users(id) on delete restrict
);
create index products_name_idx on public.products (lower(name));

-- Unidades individuais (smartphones) controladas por IMEI.
create table public.product_units (
  id             uuid primary key default gen_random_uuid(),
  product_id     uuid not null references public.products(id) on delete restrict,
  imei           text not null unique check (imei ~ '^[0-9]{15}$'),
  imei2          text unique check (imei2 is null or imei2 ~ '^[0-9]{15}$'),
  serial         text,
  battery_health smallint check (battery_health between 0 and 100),
  cost           numeric(12,2) not null check (cost >= 0),
  status         text not null default 'em_estoque'
                 check (status in ('em_estoque', 'vendido', 'reservado', 'defeito', 'devolvido_fornecedor')),
  sale_item_id   uuid,  -- FK adicionada após criar sale_items
  notes          text,
  created_at     timestamptz not null default now(),
  created_by     uuid references auth.users(id) on delete restrict,
  updated_at     timestamptz not null default now(),
  updated_by     uuid references auth.users(id) on delete restrict
);
create index product_units_product_status_idx on public.product_units (product_id, status);

-- ---------------------------------------------------------------------
-- 5. Vendas
-- ---------------------------------------------------------------------
create table public.sales (
  id             uuid primary key default gen_random_uuid(),
  number         bigint generated always as identity unique,
  sold_at        timestamptz not null default now(),
  -- Responsável: preenchido automaticamente com o usuário logado.
  seller_id      uuid not null default auth.uid() references public.owners(user_id) on delete restrict,
  customer_id    uuid references public.customers(id) on delete restrict,
  customer_name  text,
  payment_method text not null default 'pix'
                 check (payment_method in ('pix', 'dinheiro', 'debito', 'credito', 'boleto', 'transferencia', 'misto', 'outro')),
  installments   smallint not null default 1 check (installments between 1 and 24),
  discount       numeric(12,2) not null default 0 check (discount >= 0),  -- desconto geral da venda
  fee            numeric(12,2) not null default 0 check (fee >= 0),       -- taxa de maquininha/cartão
  status         text not null default 'concluida' check (status in ('concluida', 'cancelada')),
  canceled_at    timestamptz,
  canceled_by    uuid references auth.users(id) on delete restrict,
  cancel_reason  text,
  notes          text,
  created_at     timestamptz not null default now(),
  created_by     uuid references auth.users(id) on delete restrict,
  updated_at     timestamptz not null default now(),
  updated_by     uuid references auth.users(id) on delete restrict
);
create index sales_sold_at_idx on public.sales (sold_at desc);
create index sales_seller_idx  on public.sales (seller_id, sold_at desc);

create table public.sale_items (
  id          uuid primary key default gen_random_uuid(),
  sale_id     uuid not null references public.sales(id) on delete restrict,
  product_id  uuid not null references public.products(id) on delete restrict,
  unit_id     uuid references public.product_units(id) on delete restrict,
  quantity    integer not null default 1 check (quantity > 0),
  unit_price  numeric(12,2) not null check (unit_price >= 0),
  unit_cost   numeric(12,2) not null check (unit_cost >= 0),
  discount    numeric(12,2) not null default 0 check (discount >= 0),
  total       numeric(12,2) generated always as (quantity * unit_price - discount) stored,
  cost_total  numeric(12,2) generated always as (quantity * unit_cost) stored,
  profit      numeric(12,2) generated always as (quantity * unit_price - discount - quantity * unit_cost) stored,
  canceled    boolean not null default false,
  canceled_at timestamptz,
  canceled_by uuid references auth.users(id) on delete restrict,
  created_at  timestamptz not null default now(),
  created_by  uuid references auth.users(id) on delete restrict,
  updated_at  timestamptz not null default now(),
  updated_by  uuid references auth.users(id) on delete restrict,
  constraint sale_items_discount_le_gross check (discount <= quantity * unit_price),
  constraint sale_items_imei_qty_one     check (unit_id is null or quantity = 1)
);
create index sale_items_sale_idx    on public.sale_items (sale_id);
create index sale_items_product_idx on public.sale_items (product_id);
-- O mesmo IMEI não pode estar em duas vendas ativas.
create unique index sale_items_unit_active_uq
  on public.sale_items (unit_id) where unit_id is not null and not canceled;

alter table public.product_units
  add constraint product_units_sale_item_fk
  foreign key (sale_item_id) references public.sale_items(id) on delete restrict;

-- ---------------------------------------------------------------------
-- 6. Movimentações de estoque (imutáveis)
-- ---------------------------------------------------------------------
create table public.stock_movements (
  id           uuid primary key default gen_random_uuid(),
  product_id   uuid not null references public.products(id) on delete restrict,
  unit_id      uuid references public.product_units(id) on delete restrict,
  type         text not null check (type in ('entrada', 'saida_venda', 'estorno_venda', 'ajuste', 'perda')),
  quantity     integer not null check (quantity <> 0),  -- positivo entra, negativo sai
  unit_cost    numeric(12,2) check (unit_cost >= 0),
  sale_id      uuid references public.sales(id) on delete restrict,
  sale_item_id uuid references public.sale_items(id) on delete restrict,
  notes        text,
  created_at   timestamptz not null default now(),
  created_by   uuid references auth.users(id) on delete restrict
);
create index stock_movements_product_idx on public.stock_movements (product_id, created_at desc);
create index stock_movements_created_idx on public.stock_movements (created_at desc);

-- ---------------------------------------------------------------------
-- 7. Despesas
-- ---------------------------------------------------------------------
create table public.expenses (
  id             uuid primary key default gen_random_uuid(),
  description    text not null check (length(trim(description)) > 0),
  category       text not null default 'geral',
  amount         numeric(12,2) not null check (amount > 0),
  spent_at       date not null default ((now() at time zone 'America/Sao_Paulo')::date),
  payment_method text,
  responsible_id uuid not null default auth.uid() references public.owners(user_id) on delete restrict,
  canceled       boolean not null default false,
  notes          text,
  created_at     timestamptz not null default now(),
  created_by     uuid references auth.users(id) on delete restrict,
  updated_at     timestamptz not null default now(),
  updated_by     uuid references auth.users(id) on delete restrict
);
create index expenses_spent_at_idx on public.expenses (spent_at desc);

-- =====================================================================
-- Regras de negócio (triggers)
-- =====================================================================

-- Produtos: saldo só muda por movimentação; tipo de controle travado após uso.
create or replace function public.tg_products_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if not public._stock_flag_is_on() then
      new.stock_qty := 0;  -- estoque inicial entra por movimentação 'entrada'
    end if;
  else
    if new.stock_qty is distinct from old.stock_qty and not public._stock_flag_is_on() then
      raise exception 'O saldo de estoque só muda por movimentação (entrada, venda, ajuste ou perda).';
    end if;
    if new.control <> old.control
       and exists (select 1 from public.stock_movements m where m.product_id = old.id) then
      raise exception 'Não é possível mudar o tipo de controle de um produto que já tem movimentações.';
    end if;
  end if;
  return new;
end $$;

-- Movimentações: aplicam o saldo em produtos por quantidade.
create or replace function public.tg_stock_movements_apply()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_control public.stock_control;
  v_cost    numeric;
  v_name    text;
  v_prev    text;
begin
  select p.control, p.default_cost, p.name into v_control, v_cost, v_name
  from public.products p where p.id = new.product_id;

  if v_control is null then
    raise exception 'Produto não encontrado.';
  end if;

  if v_control = 'imei' then
    -- Smartphones: movimentações são geradas automaticamente pelas unidades (IMEI).
    if not public._stock_flag_is_on() then
      raise exception 'Smartphones entram no estoque pelo cadastro do IMEI e saem pela venda.';
    end if;
    if new.unit_id is null then
      raise exception 'Movimentação de smartphone exige o IMEI.';
    end if;
    return new;
  end if;

  -- Produtos por quantidade
  if new.unit_id is not null then
    raise exception 'Produto por quantidade não usa IMEI.';
  end if;
  if new.type in ('saida_venda', 'estorno_venda') and not public._stock_flag_is_on() then
    raise exception 'Movimentações de venda são automáticas.';
  end if;
  if new.type = 'entrada' and new.quantity < 0 then
    raise exception 'Entrada deve ter quantidade positiva.';
  end if;
  if new.type = 'perda' and new.quantity > 0 then
    raise exception 'Perda deve ter quantidade negativa.';
  end if;

  new.unit_cost := coalesce(new.unit_cost, v_cost);

  v_prev := public._stock_flag_on();
  update public.products p
     set stock_qty = p.stock_qty + new.quantity
   where p.id = new.product_id
     and p.stock_qty + new.quantity >= 0;
  if not found then
    raise exception 'Estoque insuficiente para "%".', v_name;
  end if;
  perform public._stock_flag_restore(v_prev);

  return new;
end $$;

-- Unidades IMEI: validação.
create or replace function public.tg_product_units_guard()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_control public.stock_control;
  v_cost    numeric;
begin
  select p.control, p.default_cost into v_control, v_cost
  from public.products p where p.id = new.product_id;

  if v_control is distinct from 'imei' then
    raise exception 'Só produtos com controle por IMEI aceitam unidades com IMEI.';
  end if;

  if tg_op = 'INSERT' then
    new.cost := coalesce(new.cost, v_cost);
    if new.status = 'vendido' or new.sale_item_id is not null then
      raise exception 'Uma unidade nova não pode entrar como vendida.';
    end if;
  else
    if (new.status = 'vendido') is distinct from (old.status = 'vendido')
       and not public._stock_flag_is_on() then
      raise exception 'O status "vendido" só muda pela venda (registrar ou cancelar).';
    end if;
    if new.sale_item_id is distinct from old.sale_item_id and not public._stock_flag_is_on() then
      raise exception 'Vínculo com a venda é automático.';
    end if;
    if new.product_id <> old.product_id and old.status = 'vendido' then
      raise exception 'Não é possível trocar o produto de uma unidade vendida.';
    end if;
  end if;
  return new;
end $$;

-- Unidades IMEI: geram as movimentações de estoque.
create or replace function public.tg_product_units_movements()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_prev    text;
  v_sale_id uuid;
begin
  v_prev := public._stock_flag_on();

  if tg_op = 'INSERT' then
    if new.status = 'em_estoque' then
      insert into public.stock_movements (product_id, unit_id, type, quantity, unit_cost, notes)
      values (new.product_id, new.id, 'entrada', 1, new.cost, 'IMEI ' || new.imei);
    end if;

  elsif new.status is distinct from old.status then
    if old.status = 'em_estoque' and new.status = 'vendido' then
      select si.sale_id into v_sale_id from public.sale_items si where si.id = new.sale_item_id;
      insert into public.stock_movements (product_id, unit_id, type, quantity, unit_cost, sale_id, sale_item_id, notes)
      values (new.product_id, new.id, 'saida_venda', -1, new.cost, v_sale_id, new.sale_item_id, 'IMEI ' || new.imei);

    elsif old.status = 'vendido' and new.status = 'em_estoque' then
      select si.sale_id into v_sale_id from public.sale_items si where si.id = old.sale_item_id;
      insert into public.stock_movements (product_id, unit_id, type, quantity, unit_cost, sale_id, sale_item_id, notes)
      values (new.product_id, new.id, 'estorno_venda', 1, new.cost, v_sale_id, old.sale_item_id, 'IMEI ' || new.imei);

    elsif old.status = 'em_estoque' then
      insert into public.stock_movements (product_id, unit_id, type, quantity, unit_cost, notes)
      values (new.product_id, new.id, 'ajuste', -1, new.cost,
              'IMEI ' || new.imei || ': em_estoque → ' || new.status);

    elsif new.status = 'em_estoque' then
      insert into public.stock_movements (product_id, unit_id, type, quantity, unit_cost, notes)
      values (new.product_id, new.id, 'ajuste', 1, new.cost,
              'IMEI ' || new.imei || ': ' || old.status || ' → em_estoque');
    end if;
  end if;

  perform public._stock_flag_restore(v_prev);
  return null;
end $$;

-- Vendas: responsável automático, cancelamento.
create or replace function public.tg_sales_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.seller_id := coalesce(auth.uid(), new.seller_id);
    new.status := 'concluida';
    new.canceled_at := null;
    new.canceled_by := null;
    return new;
  end if;

  if old.status = 'cancelada' then
    raise exception 'Venda cancelada não pode ser alterada.';
  end if;

  if new.status = 'cancelada' then
    new.canceled_at := now();
    new.canceled_by := coalesce(auth.uid(), new.canceled_by);
  else
    new.canceled_at := null;
    new.canceled_by := null;
    new.cancel_reason := null;
  end if;
  return new;
end $$;

create or replace function public.tg_sales_after_cancel()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status = 'cancelada' and old.status <> 'cancelada' then
    -- Cancela os itens; o trigger dos itens devolve o estoque.
    update public.sale_items si
       set canceled = true
     where si.sale_id = new.id and not si.canceled;
  end if;
  return null;
end $$;

-- Itens: validação, custo padrão, trava de IMEI.
create or replace function public.tg_sale_items_guard()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_sale_status text;
  v_control     public.stock_control;
  v_def_cost    numeric;
  v_unit        record;
begin
  select s.status into v_sale_status from public.sales s where s.id = new.sale_id for update;

  select p.control, p.default_cost into v_control, v_def_cost
  from public.products p where p.id = new.product_id;

  if tg_op = 'INSERT' then
    if v_sale_status is distinct from 'concluida' then
      raise exception 'Não é possível adicionar itens a uma venda cancelada.';
    end if;
    new.canceled := false;
    new.canceled_at := null;
    new.canceled_by := null;

    if v_control = 'imei' then
      if new.unit_id is null then
        raise exception 'Informe o IMEI do smartphone vendido.';
      end if;
      select u.* into v_unit from public.product_units u where u.id = new.unit_id for update;
      if not found then
        raise exception 'IMEI não encontrado.';
      end if;
      if v_unit.product_id <> new.product_id then
        raise exception 'O IMEI informado não pertence a este produto.';
      end if;
      if v_unit.status <> 'em_estoque' then
        raise exception 'O IMEI % não está disponível (status: %).', v_unit.imei, v_unit.status;
      end if;
      new.quantity := 1;
      new.unit_cost := coalesce(new.unit_cost, v_unit.cost);
    else
      if new.unit_id is not null then
        raise exception 'Produto por quantidade não usa IMEI.';
      end if;
      new.unit_cost := coalesce(new.unit_cost, v_def_cost);
    end if;
    return new;
  end if;

  -- UPDATE
  if old.canceled then
    raise exception 'Item cancelado não pode ser alterado.';
  end if;
  if new.sale_id <> old.sale_id
     or new.product_id <> old.product_id
     or new.unit_id is distinct from old.unit_id then
    raise exception 'Para trocar produto ou IMEI, cancele o item e adicione outro.';
  end if;
  if v_sale_status = 'cancelada' and not new.canceled then
    raise exception 'Venda cancelada não pode ser alterada.';
  end if;
  if v_control = 'imei' and new.quantity <> 1 then
    raise exception 'Smartphone (IMEI) tem sempre quantidade 1.';
  end if;
  if new.canceled then
    new.canceled_at := now();
    new.canceled_by := auth.uid();
  end if;
  return new;
end $$;

-- Itens: baixa e estorno automáticos de estoque.
create or replace function public.tg_sale_items_stock()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_prev    text;
  v_control public.stock_control;
  v_delta   integer;
begin
  select p.control into v_control from public.products p where p.id = new.product_id;
  v_prev := public._stock_flag_on();

  if tg_op = 'INSERT' then
    if v_control = 'imei' then
      update public.product_units
         set status = 'vendido', sale_item_id = new.id
       where id = new.unit_id;
    else
      insert into public.stock_movements (product_id, type, quantity, unit_cost, sale_id, sale_item_id)
      values (new.product_id, 'saida_venda', -new.quantity, new.unit_cost, new.sale_id, new.id);
    end if;

  elsif new.canceled and not old.canceled then
    if v_control = 'imei' then
      update public.product_units
         set status = 'em_estoque', sale_item_id = null
       where id = old.unit_id;
    else
      insert into public.stock_movements (product_id, type, quantity, unit_cost, sale_id, sale_item_id, notes)
      values (old.product_id, 'estorno_venda', old.quantity, old.unit_cost, old.sale_id, old.id, 'Cancelamento');
    end if;

  elsif v_control = 'quantidade' and new.quantity <> old.quantity then
    v_delta := old.quantity - new.quantity;  -- >0 devolve, <0 retira
    insert into public.stock_movements (product_id, type, quantity, unit_cost, sale_id, sale_item_id, notes)
    values (new.product_id,
            case when v_delta > 0 then 'estorno_venda' else 'saida_venda' end,
            v_delta, new.unit_cost, new.sale_id, new.id, 'Edição de quantidade');
  end if;

  perform public._stock_flag_restore(v_prev);
  return null;
end $$;

-- ---------------------------------------------------------------------
-- Ligação dos triggers
-- ---------------------------------------------------------------------
-- created_by/updated_by
create trigger customers_audit_fields     before insert or update on public.customers     for each row execute function public.tg_set_audit_fields();
create trigger products_audit_fields      before insert or update on public.products      for each row execute function public.tg_set_audit_fields();
create trigger product_units_audit_fields before insert or update on public.product_units for each row execute function public.tg_set_audit_fields();
create trigger sales_audit_fields         before insert or update on public.sales         for each row execute function public.tg_set_audit_fields();
create trigger sale_items_audit_fields    before insert or update on public.sale_items    for each row execute function public.tg_set_audit_fields();
create trigger expenses_audit_fields      before insert or update on public.expenses      for each row execute function public.tg_set_audit_fields();
create trigger stock_movements_created    before insert           on public.stock_movements for each row execute function public.tg_set_created_fields();

-- regras de negócio
create trigger products_guard            before insert or update on public.products      for each row execute function public.tg_products_guard();
create trigger stock_movements_apply     before insert           on public.stock_movements for each row execute function public.tg_stock_movements_apply();
create trigger product_units_guard       before insert or update on public.product_units for each row execute function public.tg_product_units_guard();
create trigger product_units_movements   after  insert or update on public.product_units for each row execute function public.tg_product_units_movements();
create trigger sales_guard               before insert or update on public.sales         for each row execute function public.tg_sales_guard();
create trigger sales_after_cancel        after  update           on public.sales         for each row execute function public.tg_sales_after_cancel();
create trigger sale_items_guard          before insert or update on public.sale_items    for each row execute function public.tg_sale_items_guard();
create trigger sale_items_stock          after  insert or update on public.sale_items    for each row execute function public.tg_sale_items_stock();

-- log de auditoria
create trigger customers_audit       after insert or update or delete on public.customers       for each row execute function public.tg_audit_log();
create trigger products_audit        after insert or update or delete on public.products        for each row execute function public.tg_audit_log();
create trigger product_units_audit   after insert or update or delete on public.product_units   for each row execute function public.tg_audit_log();
create trigger sales_audit           after insert or update or delete on public.sales           for each row execute function public.tg_audit_log();
create trigger sale_items_audit      after insert or update or delete on public.sale_items      for each row execute function public.tg_audit_log();
create trigger stock_movements_audit after insert or update or delete on public.stock_movements for each row execute function public.tg_audit_log();
create trigger expenses_audit        after insert or update or delete on public.expenses        for each row execute function public.tg_audit_log();

-- =====================================================================
-- Views (respeitam RLS: security_invoker)
-- =====================================================================
create view public.v_stock with (security_invoker = true) as
select
  p.id, p.name, p.category, p.brand, p.model, p.storage, p.color, p.condition,
  p.control, p.sku, p.default_cost, p.default_price, p.min_stock, p.active, p.notes,
  p.created_at, p.created_by, p.updated_at, p.updated_by,
  case when p.control = 'imei' then coalesce(u.available, 0)::integer else p.stock_qty end as available,
  case when p.control = 'imei' then coalesce(u.cost_value, 0) else p.stock_qty * p.default_cost end as stock_cost_value,
  case when p.control = 'imei' then coalesce(u.available, 0) * p.default_price else p.stock_qty * p.default_price end as stock_price_value
from public.products p
left join (
  select pu.product_id, count(*) as available, sum(pu.cost) as cost_value
  from public.product_units pu
  where pu.status = 'em_estoque'
  group by pu.product_id
) u on u.product_id = p.id;

create view public.v_sales with (security_invoker = true) as
select
  s.id, s.number, s.sold_at, s.seller_id, o.display_name as seller_name,
  s.customer_id, coalesce(c.name, s.customer_name) as customer_display, c.phone as customer_phone,
  s.customer_name, s.payment_method, s.installments, s.discount, s.fee, s.status,
  s.canceled_at, s.canceled_by, s.cancel_reason, s.notes,
  s.created_at, s.created_by, s.updated_at, s.updated_by,
  coalesce(i.items_count, 0)::integer        as items_count,
  coalesce(i.gross, 0)                       as gross,
  coalesce(i.items_discount, 0)              as items_discount,
  coalesce(i.net, 0) - s.discount            as total,
  coalesce(i.cost, 0)                        as cost_total,
  coalesce(i.net, 0) - s.discount - coalesce(i.cost, 0)          as gross_profit,
  coalesce(i.net, 0) - s.discount - coalesce(i.cost, 0) - s.fee  as net_profit
from public.sales s
left join public.owners o    on o.user_id = s.seller_id
left join public.customers c on c.id = s.customer_id
left join lateral (
  -- Venda cancelada mostra os valores originais (histórico).
  select count(*) as items_count,
         sum(si.quantity * si.unit_price) as gross,
         sum(si.discount)   as items_discount,
         sum(si.total)      as net,
         sum(si.cost_total) as cost
  from public.sale_items si
  where si.sale_id = s.id and (not si.canceled or s.status = 'cancelada')
) i on true;

create view public.v_audit_log with (security_invoker = true) as
select a.*, o.display_name as actor_name
from public.audit_log a
left join public.owners o on o.user_id = a.actor_id;

create view public.v_stock_movements with (security_invoker = true) as
select m.*, p.name as product_name, p.control, u.imei, o.display_name as actor_name, s.number as sale_number
from public.stock_movements m
join public.products p on p.id = m.product_id
left join public.product_units u on u.id = m.unit_id
left join public.owners o on o.user_id = m.created_by
left join public.sales s on s.id = m.sale_id;

-- =====================================================================
-- RPCs
-- =====================================================================

-- Registra uma venda com vários itens numa única transação.
-- p_sale:  { sold_at, customer_id?, customer_name?, customer_phone?, payment_method,
--            installments?, discount?, fee?, notes? }
-- p_items: [ { product_id, unit_id?, quantity?, unit_price, unit_cost?, discount? }, ... ]
create or replace function public.create_sale(p_sale jsonb, p_items jsonb)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_sale_id     uuid;
  v_customer_id uuid;
  v_item        jsonb;
  v_name        text;
  v_phone       text;
  v_total       numeric;
begin
  if not public.is_owner() then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'A venda precisa de pelo menos um item.';
  end if;

  v_name  := nullif(trim(p_sale->>'customer_name'), '');
  v_phone := nullif(regexp_replace(coalesce(p_sale->>'customer_phone', ''), '[^0-9]', '', 'g'), '');
  v_customer_id := nullif(p_sale->>'customer_id', '')::uuid;

  if v_customer_id is null and v_phone is not null then
    select c.id into v_customer_id from public.customers c where c.phone = v_phone;
    if v_customer_id is null then
      insert into public.customers (name, phone)
      values (coalesce(v_name, 'Cliente ' || v_phone), v_phone)
      returning id into v_customer_id;
    end if;
  end if;

  insert into public.sales
    (sold_at, customer_id, customer_name, payment_method, installments, discount, fee, notes)
  values (
    coalesce(nullif(p_sale->>'sold_at', '')::timestamptz, now()),
    v_customer_id,
    v_name,
    coalesce(nullif(p_sale->>'payment_method', ''), 'pix'),
    coalesce(nullif(p_sale->>'installments', '')::smallint, 1),
    coalesce(nullif(p_sale->>'discount', '')::numeric, 0),
    coalesce(nullif(p_sale->>'fee', '')::numeric, 0),
    nullif(trim(p_sale->>'notes'), '')
  )
  returning id into v_sale_id;

  for v_item in select * from jsonb_array_elements(p_items) loop
    insert into public.sale_items (sale_id, product_id, unit_id, quantity, unit_price, unit_cost, discount)
    values (
      v_sale_id,
      (v_item->>'product_id')::uuid,
      nullif(v_item->>'unit_id', '')::uuid,
      coalesce(nullif(v_item->>'quantity', '')::integer, 1),
      (v_item->>'unit_price')::numeric,
      nullif(v_item->>'unit_cost', '')::numeric,
      coalesce(nullif(v_item->>'discount', '')::numeric, 0)
    );
  end loop;

  select vs.total into v_total from public.v_sales vs where vs.id = v_sale_id;
  if v_total < 0 then
    raise exception 'O desconto geral é maior que o total dos itens.';
  end if;

  return v_sale_id;
end $$;

-- Resumo do dashboard. Período [p_from, p_to). p_seller = null → todos.
create or replace function public.dashboard_summary(
  p_from   timestamptz,
  p_to     timestamptz,
  p_seller uuid default null
)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  v_result jsonb;
  v_dfrom  date := (p_from at time zone 'America/Sao_Paulo')::date;
  v_dto    date := (p_to   at time zone 'America/Sao_Paulo')::date;
begin
  if not public.is_owner() then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;

  with s as (
    select vs.* from public.v_sales vs
    where vs.status = 'concluida'
      and vs.sold_at >= p_from and vs.sold_at < p_to
      and (p_seller is null or vs.seller_id = p_seller)
  ),
  e as (
    select x.* from public.expenses x
    where not x.canceled
      and x.spent_at >= v_dfrom and x.spent_at < v_dto
      and (p_seller is null or x.responsible_id = p_seller)
  ),
  t as (
    select coalesce(sum(s.total), 0)        as revenue,
           coalesce(sum(s.cost_total), 0)   as cost,
           coalesce(sum(s.gross_profit), 0) as gross_profit,
           coalesce(sum(s.fee), 0)          as fees,
           count(*)                         as n
    from s
  ),
  ex as (select coalesce(sum(e.amount), 0) as amount from e)
  select jsonb_build_object(
    'revenue',      t.revenue,
    'cost',         t.cost,
    'gross_profit', t.gross_profit,
    'fees',         t.fees,
    'expenses',     ex.amount,
    'net_profit',   t.gross_profit - t.fees - ex.amount,
    'sales_count',  t.n,
    'avg_ticket',   case when t.n > 0 then round(t.revenue / t.n, 2) else 0 end,

    'by_owner', (
      select coalesce(jsonb_agg(to_jsonb(b) order by b.revenue desc), '[]'::jsonb)
      from (
        select o.user_id, o.display_name,
               count(s.id)                        as sales_count,
               coalesce(sum(s.total), 0)          as revenue,
               coalesce(sum(s.gross_profit), 0)   as gross_profit,
               coalesce(sum(s.fee), 0)            as fees,
               coalesce((select sum(e.amount) from e where e.responsible_id = o.user_id), 0) as expenses
        from public.owners o
        left join s on s.seller_id = o.user_id
        where p_seller is null or o.user_id = p_seller
        group by o.user_id, o.display_name
      ) b
    ),

    'top_products', (
      select coalesce(jsonb_agg(to_jsonb(tp) order by tp.qty desc, tp.revenue desc), '[]'::jsonb)
      from (
        select p.id, p.name,
               sum(si.quantity) as qty,
               sum(si.total)    as revenue,
               sum(si.profit)   as profit
        from public.sale_items si
        join s on s.id = si.sale_id
        join public.products p on p.id = si.product_id
        where not si.canceled
        group by p.id, p.name
        order by sum(si.quantity) desc, sum(si.total) desc
        limit 10
      ) tp
    ),

    'by_day', (
      select coalesce(jsonb_agg(to_jsonb(d) order by d.day), '[]'::jsonb)
      from (
        select (s.sold_at at time zone 'America/Sao_Paulo')::date as day,
               count(*) as sales_count,
               sum(s.total) as revenue,
               sum(s.gross_profit) as gross_profit
        from s
        group by 1
      ) d
    ),

    'stock', (
      select jsonb_build_object(
        'units',        coalesce(sum(vs.available), 0),
        'cost_value',   coalesce(sum(vs.stock_cost_value), 0),
        'price_value',  coalesce(sum(vs.stock_price_value), 0),
        'products_in_stock', count(*) filter (where vs.available > 0),
        'smartphones',  coalesce(sum(vs.available) filter (where vs.control = 'imei'), 0),
        'accessories',  coalesce(sum(vs.available) filter (where vs.control = 'quantidade'), 0),
        'low', (
          select coalesce(jsonb_agg(jsonb_build_object(
                   'id', l.id, 'name', l.name, 'available', l.available, 'min_stock', l.min_stock)
                   order by l.available), '[]'::jsonb)
          from public.v_stock l
          where l.active and l.min_stock > 0 and l.available <= l.min_stock
        )
      )
      from public.v_stock vs
      where vs.active
    )
  )
  into v_result
  from t, ex;

  return v_result;
end $$;

-- =====================================================================
-- RLS e permissões
-- =====================================================================
do $$
declare t text;
begin
  -- Leitura: todas as tabelas, só proprietários.
  foreach t in array array['owners','customers','products','product_units','stock_movements',
                           'sales','sale_items','expenses','audit_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using ((select public.is_owner()))',
      t || '_owners_select', t);
  end loop;

  -- Inclusão
  foreach t in array array['customers','products','product_units','stock_movements',
                           'sales','sale_items','expenses'] loop
    execute format(
      'create policy %I on public.%I for insert to authenticated with check ((select public.is_owner()))',
      t || '_owners_insert', t);
  end loop;

  -- Edição (movimentações e auditoria são imutáveis)
  foreach t in array array['customers','products','product_units','sales','sale_items','expenses'] loop
    execute format(
      'create policy %I on public.%I for update to authenticated using ((select public.is_owner())) with check ((select public.is_owner()))',
      t || '_owners_update', t);
  end loop;

  -- Exclusão: só cadastros. Vendas/itens são canceladas, não apagadas.
  -- Produtos já movimentados ficam protegidos pelas FKs (use "inativo").
  foreach t in array array['customers','products','expenses'] loop
    execute format(
      'create policy %I on public.%I for delete to authenticated using ((select public.is_owner()))',
      t || '_owners_delete', t);
  end loop;
end $$;

revoke all on table public.v_stock, public.v_sales, public.v_audit_log, public.v_stock_movements from anon;
grant select on table public.v_stock, public.v_sales, public.v_audit_log, public.v_stock_movements to authenticated;

-- Funções: nada para anônimos; só as RPCs necessárias para usuários logados.
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.is_owner() to authenticated;
grant execute on function public.create_sale(jsonb, jsonb) to authenticated;
grant execute on function public.dashboard_summary(timestamptz, timestamptz, uuid) to authenticated;
-- usadas dentro dos triggers (rodam com o papel do usuário)
grant execute on function public._stock_flag_on() to authenticated;
grant execute on function public._stock_flag_restore(text) to authenticated;
grant execute on function public._stock_flag_is_on() to authenticated;

alter default privileges in schema public revoke execute on functions from public, anon;

-- =====================================================================
-- Realtime (dashboard compartilhado ao vivo; respeita RLS)
-- =====================================================================
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime
      add table public.sales, public.sale_items, public.products, public.product_units,
                public.stock_movements, public.expenses;
  end if;
end $$;
