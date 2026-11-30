// RK Imports — plataforma de gestão (front-end estático, sem build)
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import { Chart, registerables } from 'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

Chart.register(...registerables);

// Links de convite/recuperação chegam com #...type=invite|recovery.
// Captura antes do supabase-js limpar a URL, para pedir a definição de senha.
const AUTH_LINK_TYPE = (/type=(invite|recovery)/.exec(location.hash) || [])[1] || null;

const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const state = {
  session: null,
  owners: [],
  me: null,
  needPassword: !!AUTH_LINK_TYPE,
  view: null,
};

// Filtros compartilhados entre telas (período + responsável).
const filters = { period: 'mes', from: '', to: '', seller: '' };

// ---------------------------------------------------------------------
// Utilitários
// ---------------------------------------------------------------------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brlFmt = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const brl = (v) => brlFmt.format(Number(v || 0));
const numFmt = new Intl.NumberFormat('pt-BR');
const num = (v) => numFmt.format(Number(v || 0));
const pct = (a, b) => (Number(b) ? `${(Number(a) / Number(b) * 100).toFixed(1).replace('.', ',')}%` : '—');
const toNum = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };
const fmtDate = (v) => (v ? new Date(v.length === 10 ? v + 'T12:00:00' : v).toLocaleDateString('pt-BR') : '—');
const fmtDateTime = (v) => (v ? new Date(v).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const pad = (n) => String(n).padStart(2, '0');
const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localDateTimeInput = (d) => `${isoDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const signClass = (v) => (Number(v) < 0 ? 'neg' : Number(v) > 0 ? 'pos' : '');

function ownerName(id) {
  return state.owners.find((o) => o.user_id === id)?.display_name || (id ? 'Usuário removido' : '—');
}

async function q(promise) {
  const { data, error } = await promise;
  if (error) throw error;
  return data;
}

let toastTimer;
function toast(msg, isError = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast' + (isError ? ' error' : '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), isError ? 6000 : 3000);
}
const fail = (e) => { console.error(e); toast(e?.message || String(e), true); };

function dialog(html) {
  const d = document.createElement('dialog');
  d.innerHTML = html;
  document.body.appendChild(d);
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', (ev) => { if (ev.target.matches('[data-close]')) d.close(); });
  d.showModal();
  return d;
}

const formData = (form) => Object.fromEntries(new FormData(form).entries());

// ---------------------------------------------------------------------
// Rótulos
// ---------------------------------------------------------------------
const PAYMENT = {
  pix: 'Pix', dinheiro: 'Dinheiro', debito: 'Débito', credito: 'Crédito', boleto: 'Boleto',
  transferencia: 'Transferência', misto: 'Misto', outro: 'Outro',
};
const UNIT_STATUS = {
  em_estoque: 'Em estoque', vendido: 'Vendido', reservado: 'Reservado', defeito: 'Defeito',
  devolvido_fornecedor: 'Devolvido ao fornecedor',
};
const MOV_TYPE = { entrada: 'Entrada', saida_venda: 'Saída (venda)', estorno_venda: 'Estorno (venda)', ajuste: 'Ajuste', perda: 'Perda' };
const CATEGORIES = ['smartphone', 'acessório', 'tablet', 'smartwatch', 'áudio', 'computador', 'outro'];
const OPERATION = {
  venda_registrada: 'Venda registrada', venda_editada: 'Venda editada', venda_cancelada: 'Venda cancelada',
  item_venda_adicionado: 'Item de venda adicionado', item_venda_editado: 'Item de venda editado',
  item_venda_cancelado: 'Item de venda cancelado',
  produto_cadastrado: 'Produto cadastrado', produto_editado: 'Produto editado', produto_excluido: 'Produto excluído',
  imei_cadastrado: 'IMEI cadastrado (entrada)', imei_editado: 'IMEI editado',
  estoque_entrada: 'Estoque: entrada', estoque_saida_venda: 'Estoque: saída por venda',
  estoque_estorno_venda: 'Estoque: estorno de venda', estoque_ajuste: 'Estoque: ajuste', estoque_perda: 'Estoque: perda',
  despesa_registrada: 'Despesa registrada', despesa_editada: 'Despesa editada', despesa_cancelada: 'Despesa cancelada',
  despesa_excluida: 'Despesa excluída',
  cliente_cadastrado: 'Cliente cadastrado', cliente_editado: 'Cliente editado', cliente_excluido: 'Cliente excluído',
  monthly_goals_insert: 'Meta do mês cadastrada', monthly_goals_update: 'Meta do mês editada',
};
const opLabel = (op) => OPERATION[op] || (op?.startsWith('imei_status_') ? `IMEI → ${UNIT_STATUS[op.slice(12)] || op.slice(12)}` : op);
const options = (map, selected) => Object.entries(map).map(([v, l]) => `<option value="${esc(v)}" ${v === selected ? 'selected' : ''}>${esc(l)}</option>`).join('');
const ownerOptions = (selected, withAll = false) =>
  (withAll ? `<option value="">Todos os proprietários</option>` : '') +
  state.owners.map((o) => `<option value="${o.user_id}" ${o.user_id === selected ? 'selected' : ''}>${esc(o.display_name)}</option>`).join('');

// ---------------------------------------------------------------------
// Período
// ---------------------------------------------------------------------
const PERIODS = { hoje: 'Hoje', '7d': 'Últimos 7 dias', '30d': 'Últimos 30 dias', mes: 'Este mês', mes_ant: 'Mês anterior', ano: 'Este ano', custom: 'Personalizado' };

function periodRange() {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const add = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  switch (filters.period) {
    case 'hoje': return [today, add(today, 1)];
    case '7d': return [add(today, -6), add(today, 1)];
    case '30d': return [add(today, -29), add(today, 1)];
    case 'mes_ant': return [new Date(now.getFullYear(), now.getMonth() - 1, 1), new Date(now.getFullYear(), now.getMonth(), 1)];
    case 'ano': return [new Date(now.getFullYear(), 0, 1), new Date(now.getFullYear() + 1, 0, 1)];
    case 'custom': {
      const from = filters.from ? parse(filters.from) : today;
      const to = filters.to ? parse(filters.to) : from;
      return [from, add(to, 1)];
    }
    default: return [new Date(now.getFullYear(), now.getMonth(), 1), new Date(now.getFullYear(), now.getMonth() + 1, 1)];
  }
}

function filtersHtml({ seller = true } = {}) {
  const custom = filters.period === 'custom';
  return `
    <label>Período<select data-f="period">${options(PERIODS, filters.period)}</select></label>
    <label ${custom ? '' : 'hidden'}>De<input type="date" data-f="from" value="${esc(filters.from)}"></label>
    <label ${custom ? '' : 'hidden'}>Até<input type="date" data-f="to" value="${esc(filters.to)}"></label>
    ${seller ? `<label>Responsável<select data-f="seller">${ownerOptions(filters.seller, true)}</select></label>` : ''}`;
}

function bindFilters(root, onChange) {
  root.addEventListener('change', (ev) => {
    const key = ev.target.dataset?.f;
    if (!key) return;
    filters[key] = ev.target.value;
    if (key === 'period') {
      if (filters.period === 'custom' && !filters.from) {
        const [f, t] = [new Date(), new Date()];
        f.setDate(1);
        filters.from = isoDate(f); filters.to = isoDate(t);
        $$('[data-f="from"]', root).forEach((i) => (i.value = filters.from));
        $$('[data-f="to"]', root).forEach((i) => (i.value = filters.to));
      }
      $$('[data-f="from"], [data-f="to"]', root).forEach((i) => (i.closest('label').hidden = filters.period !== 'custom'));
    }
    onChange();
  });
}

// ---------------------------------------------------------------------
// Autenticação
// ---------------------------------------------------------------------
function renderLogin(msg = '') {
  $('#app').innerHTML = `
    <div class="login-shell">
      <aside class="login-art" aria-label="RK Imports">
        <div>
          <p class="eyebrow">Plataforma oficial</p>
          <h2 class="crm-title">CRM RK IMPORTS</h2>
          <p class="crm-sub">Gestão e Organização Empresarial.</p>
        </div>
        <div class="login-logo-stage"><img class="login-logo" src="logo.png" alt="Logo RK Imports"></div>
        <div class="foot"><span>Vendas</span><span>Estoque por IMEI</span><span>Metas</span><span>Auditoria</span></div>
      </aside>
      <div class="login">
        <div class="login-theme">${themeButtonHtml()}</div>
        <div class="card reveal">
          <div class="mobile-brand">
            <img src="logo.png" alt="Logo RK Imports">
            <div class="t">CRM RK IMPORTS</div>
            <div class="s">Gestão e Organização Empresarial.</div>
          </div>
          <p class="eyebrow">Acesso restrito aos proprietários</p>
          <h1>Seja bem-vindo!</h1>
          <p class="lead">Acompanhe suas vendas, gerencie seu estoque, organize seus clientes e tenha controle completo do desempenho da RK Imports em um só lugar.</p>
          <form id="login-form">
            <label>E-mail<input type="email" name="email" required autocomplete="username" placeholder="seu-email@exemplo.com"></label>
            <label>Senha<input type="password" name="password" required autocomplete="current-password" placeholder="••••••••"></label>
            <button class="primary" type="submit">Entrar</button>
            <button type="button" id="forgot">Esqueci minha senha</button>
            ${msg ? `<p class="neg" style="margin:0">${esc(msg)}</p>` : ''}
          </form>
        </div>
      </div>
    </div>`;
  bindThemeButtons($('#app'));
  $('#login-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const { email, password } = formData(ev.target);
    const { data, error } = await sb.auth.signInWithPassword({ email, password });
    if (error) return renderLogin('E-mail ou senha inválidos.');
    storageDel(WELCOME_KEY); // mostra a mensagem de boas-vindas a cada novo login
    state.session = data.session;
    afterAuth();
  });
  $('#forgot').addEventListener('click', async () => {
    const email = $('#login-form [name=email]').value.trim();
    if (!email) return toast('Digite seu e-mail primeiro.', true);
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
    if (error) return fail(error);
    toast('Se o e-mail for de um proprietário, você receberá um link para criar nova senha.');
  });
}

function renderSetPassword() {
  $('#app').innerHTML = `
    <div class="login" style="min-height:100vh">
      <div class="card reveal">
        <p class="eyebrow">Primeiro acesso</p>
        <h1>Defina sua senha</h1>
        <p class="muted">${esc(state.session?.user?.email || '')}</p>
        <form id="pw-form">
          <label>Nova senha<input type="password" name="p1" minlength="8" required autocomplete="new-password"></label>
          <label>Repita a senha<input type="password" name="p2" minlength="8" required autocomplete="new-password"></label>
          <button class="primary" type="submit">Salvar senha</button>
        </form>
      </div>
    </div>`;
  $('#pw-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const { p1, p2 } = formData(ev.target);
    if (p1 !== p2) return toast('As senhas não conferem.', true);
    const { error } = await sb.auth.updateUser({ password: p1 });
    if (error) return fail(error);
    state.needPassword = false;
    toast('Senha definida.');
    afterAuth();
  });
}

function renderNotAuthorized() {
  $('#app').innerHTML = `
    <div class="login" style="min-height:100vh"><div class="card reveal">
      <p class="eyebrow">Acesso negado</p>
      <h1>Acesso não autorizado</h1>
      <p>O usuário <b>${esc(state.session.user.email)}</b> não é um dos proprietários da RK Imports.</p>
      <button id="out">Sair</button>
    </div></div>`;
  $('#out').addEventListener('click', () => sb.auth.signOut());
}

async function afterAuth() {
  try {
    if (!state.session) return renderLogin();
    if (state.needPassword) return renderSetPassword();
    const isOwner = await q(sb.rpc('is_owner'));
    if (!isOwner) return renderNotAuthorized();
    state.owners = await q(sb.from('owners').select('user_id, display_name, email').order('created_at'));
    state.me = state.owners.find((o) => o.user_id === state.session.user.id);
    setupChartDefaults();
    renderShell();
    subscribeRealtime();
    if (!location.hash.startsWith('#/')) location.hash = '#/dashboard';
    else route();
  } catch (e) {
    fail(e);
  }
}

// ---------------------------------------------------------------------
// Layout e rotas
// ---------------------------------------------------------------------
const ROUTES = {
  dashboard: ['Dashboard', viewDashboard],
  'nova-venda': ['Nova venda', viewNewSale],
  vendas: ['Vendas', viewSales],
  estoque: ['Estoque', viewStock],
  despesas: ['Despesas', viewExpenses],
  clientes: ['Clientes', viewCustomers],
  auditoria: ['Auditoria', viewAudit],
};

// Ícones (traço fino, estilo Lucide) — inline para não depender de rede.
const ICON_PATHS = {
  dashboard: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  'nova-venda': '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
  vendas: '<path d="M4 3h16v18l-3-2-3 2-2-2-2 2-3-2-3 2z"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  estoque: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/>',
  despesas: '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M16 15h2"/>',
  clientes: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M21.5 20a6.5 6.5 0 0 0-4-6"/>',
  auditoria: '<path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6z"/><path d="m9 12 2 2 4-4"/>',
  logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 17l5-5-5-5M15 12H4"/>',
  revenue: '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
  profit: '<path d="M12 2v20M17 6.5C17 4.6 14.8 3.5 12 3.5S7 4.6 7 6.5 9.2 9.4 12 10s5 1.6 5 3.5-2.2 3-5 3-5-1.1-5-3"/>',
  net: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  count: '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><path d="M3 6h18M16 10a4 4 0 0 1-8 0"/>',
  ticket: '<path d="M3 9a3 3 0 0 0 0 6v3a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-3a3 3 0 0 0 0-6V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2z"/><path d="M13 5v2M13 11v2M13 17v2"/>',
  expense: '<path d="M3 7l6 6 4-4 8 8"/><path d="M15 17h6v-6"/>',
  phone: '<rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 18h2"/>',
  value: '<path d="M12 3 3 8l9 5 9-5z"/><path d="m3 13 9 5 9-5"/>',
};
const icon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] || ''}</svg>`;
const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((p) => p[0]).join('').toUpperCase();

function renderShell() {
  const name = state.me?.display_name || '';
  $('#app').innerHTML = `
    <svg width="0" height="0" style="position:absolute" aria-hidden="true">
      <defs><linearGradient id="rk-ring-grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" style="stop-color:var(--ring-a)"/><stop offset="100%" style="stop-color:var(--ring-b)"/></linearGradient></defs>
    </svg>
    <div class="layout">
      <nav class="side">
        <div class="brand"><img class="brand-logo" src="logo.png" alt="RK Imports"><div class="brand-text"><div class="brand-name">CRM RK Imports</div><div class="brand-sub">Gestão</div></div></div>
        <div class="nav-label">Menu</div>
        ${Object.entries(ROUTES).map(([k, [label]]) => `<a href="#/${k}" data-route="${k}" title="${label}">${icon(k)}<span>${label}</span></a>`).join('')}
        <div class="who">
          <span class="avatar">${esc(initials(name))}</span>
          <div class="who-text"><div class="who-name">${esc(name)}</div><div class="who-mail">${esc(state.session.user.email)}</div></div>
          <button class="logout" id="logout" title="Sair" aria-label="Sair">${icon('logout')}</button>
        </div>
      </nav>
      <div class="content">
        <header class="topbar"><span class="crumb" id="crumb"></span>${themeButtonHtml()}</header>
        <main id="view"></main>
      </div>
    </div>`;
  $('#logout').addEventListener('click', () => sb.auth.signOut());
  bindThemeButtons($('#app'));
}

// ---------------------------------------------------------------------
// Tema claro / escuro (salvo no navegador; vale para todo o CRM)
// ---------------------------------------------------------------------
const THEME_KEY = 'rk_theme';
const getTheme = () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem(THEME_KEY, theme); } catch { /* sem storage */ }
  const meta = document.querySelector('meta[name=theme-color]');
  if (meta) meta.content = theme === 'light' ? '#f3f4f6' : '#060708';
}
function themeButtonHtml() {
  return `<button type="button" class="theme-toggle" data-theme-toggle title="Alternar tema claro/escuro" aria-label="Alternar tema claro/escuro">
    <svg class="sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>
    <svg class="moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>
  </button>`;
}
function bindThemeButtons(root) {
  $$('[data-theme-toggle]', root).forEach((b) => b.addEventListener('click', () => {
    applyTheme(getTheme() === 'light' ? 'dark' : 'light');
    // Gráficos usam cores do tema: redesenha a tela atual se ela tiver gráficos.
    if (state.me) { setupChartDefaults(); if (state.view?.retheme) state.view.retheme(); }
  }));
}

let routeSeq = 0;
async function route() {
  const key = (location.hash.match(/^#\/([\w-]+)/) || [])[1] || 'dashboard';
  const [, fn] = ROUTES[key] || ROUTES.dashboard;
  $$('nav.side a').forEach((a) => a.classList.toggle('active', a.dataset.route === key));
  const crumb = $('#crumb');
  if (crumb) crumb.textContent = `CRM RK Imports / ${(ROUTES[key] || ROUTES.dashboard)[0]}`;
  const main = $('#view');
  if (!main) return;
  const seq = ++routeSeq;
  try { state.view?.destroy?.(); } catch { /* ignora */ } // libera gráficos da tela anterior
  const fresh = main.cloneNode(false); // remove listeners da tela anterior
  main.replaceWith(fresh);
  fresh.innerHTML = '<p class="loading">Carregando…</p>';
  state.view = null;
  try {
    const v = await fn(fresh);
    if (seq === routeSeq) state.view = v || null;
  } catch (e) {
    fail(e);
  }
}

// Realtime: qualquer alteração feita por um sócio atualiza a tela do outro.
let refreshTimer;
function subscribeRealtime() {
  const ch = sb.channel('rk-db-changes');
  for (const table of ['sales', 'sale_items', 'products', 'product_units', 'stock_movements', 'expenses', 'monthly_goals']) {
    ch.on('postgres_changes', { event: '*', schema: 'public', table }, () => {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => state.view?.refresh?.().catch(fail), 700);
    });
  }
  ch.subscribe();
}

// ---------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------
// Paleta dos gráficos (preto/branco/cinza da RK Imports)
// As cores mudam conforme o tema (preenchidas por setupChartDefaults).
const CHART_THEMES = {
  dark: {
    white: '#f4f5f7', gray: '#8b9099', grid: 'rgba(255,255,255,.06)', rgb: '255,255,255', tick: '#8b9099', tickStrong: '#c9ccd2',
    owners: ['#f4f5f7', '#7b808a', '#4a4f57'], empty: 'rgba(255,255,255,.06)', donutBorder: '#0d0e11', hoverBar: '#ffffff', pointRing: '#000',
    tipBg: 'rgba(14,15,18,.96)', tipBorder: 'rgba(255,255,255,.14)', tipTitle: '#ffffff', tipBody: '#d4d6db',
  },
  light: {
    white: '#0b0c0f', gray: '#8b9099', grid: 'rgba(0,0,0,.06)', rgb: '11,12,15', tick: '#6b7079', tickStrong: '#2b2f36',
    owners: ['#0b0c0f', '#8b9099', '#c4c8ce'], empty: 'rgba(0,0,0,.06)', donutBorder: '#ffffff', hoverBar: '#000000', pointRing: '#fff',
    tipBg: 'rgba(255,255,255,.98)', tipBorder: 'rgba(0,0,0,.12)', tipTitle: '#0b0c0f', tipBody: '#3a3f47',
  },
};
const CH = { ...CHART_THEMES.dark };
function setupChartDefaults() {
  Object.assign(CH, CHART_THEMES[getTheme()]);
  Chart.defaults.color = CH.tick;
  Chart.defaults.font.family = "'Inter', system-ui, sans-serif";
  Chart.defaults.font.size = 12;
  Chart.defaults.borderColor = CH.grid;
  Object.assign(Chart.defaults.plugins.tooltip, {
    backgroundColor: CH.tipBg, borderColor: CH.tipBorder, borderWidth: 1,
    titleColor: CH.tipTitle, bodyColor: CH.tipBody, padding: 12, cornerRadius: 10, boxPadding: 5,
    titleFont: { weight: '600' }, usePointStyle: true,
  });
  Chart.defaults.plugins.legend.labels.usePointStyle = true;
  Chart.defaults.plugins.legend.labels.boxWidth = 7;
  Chart.defaults.plugins.legend.labels.boxHeight = 7;
  Chart.defaults.plugins.legend.labels.pointStyleWidth = 9;
  Chart.defaults.animation.duration = 900;
  Chart.defaults.animation.easing = 'easeOutQuart';
}
const fillGradient = (alphaTop) => (ctx) => {
  const { chart } = ctx;
  const { ctx: c, chartArea } = chart;
  if (!chartArea) return 'transparent';
  const g = c.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
  g.addColorStop(0, `rgba(${CH.rgb},${alphaTop})`);
  g.addColorStop(1, `rgba(${CH.rgb},0)`);
  return g;
};
const brlShort = (v) => {
  const n = Number(v) || 0;
  if (Math.abs(n) >= 1e6) return `R$ ${(n / 1e6).toFixed(1).replace('.', ',')} mi`;
  if (Math.abs(n) >= 1e3) return `R$ ${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace('.', ',')} mil`;
  return `R$ ${n.toFixed(0)}`;
};

async function viewDashboard(el) {
  const showWelcome = !storageGet(WELCOME_KEY);
  const firstName = state.me?.display_name || '';
  const today = new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
  el.innerHTML = `
    ${showWelcome ? `<div class="welcome" id="welcome" role="status">
      <div class="w-body">
        <p class="w-date">${esc(today)}</p>
        <p class="w-text">${welcomeHtml(firstName)}</p>
      </div>
      <button class="close" id="welcome-close" aria-label="Fechar mensagem" title="Fechar">×</button>
    </div>` : ''}
    <header class="page-head">
      <div><p class="eyebrow">Visão geral</p><h1>Dashboard</h1></div>
      <span class="spacer"></span>
      <span class="live" title="Atualiza sozinho quando qualquer sócio registra algo"><i></i>ao vivo</span>
    </header>
    <section class="goals reveal" id="goals"></section>
    <div class="toolbar glass" id="dash-filters">${filtersHtml()}</div>
    <div class="grid kpis" id="kpis"></div>
    <div class="grid charts-main">
      <div class="card reveal">
        <div class="card-head"><h2>Faturamento × lucro</h2><span class="muted" id="range-label"></span><span class="spacer"></span>
          <div class="segmented" id="day-metric"><button data-m="money" class="active">Valores</button><button data-m="count">Nº de vendas</button></div></div>
        <div class="chart-box tall"><canvas id="ch-days" aria-label="Gráfico de faturamento e lucro por dia"></canvas><div class="chart-empty" id="days-empty" hidden>Sem vendas no período</div></div>
      </div>
      <div class="card reveal">
        <div class="card-head"><h2>Participação por sócio</h2></div>
        <div class="chart-box short"><canvas id="ch-owners" aria-label="Gráfico de participação de cada sócio"></canvas><div class="donut-center" id="donut-center"></div></div>
        <div class="legend" id="owners-legend"></div>
      </div>
    </div>
    <div class="grid two">
      <div class="card reveal">
        <div class="card-head"><h2>Produtos mais vendidos</h2><span class="muted">por unidades</span></div>
        <div class="chart-box"><canvas id="ch-top" aria-label="Gráfico de produtos mais vendidos"></canvas><div class="chart-empty" id="top-empty" hidden>Nenhuma venda no período</div></div>
      </div>
      <div class="card reveal">
        <div class="card-head"><h2>Estoque baixo</h2><span class="muted">abaixo do mínimo</span></div>
        <div id="low"></div>
      </div>
    </div>
    <div class="card reveal">
      <div class="card-head"><h2>Desempenho por proprietário</h2></div>
      <div class="table-wrap" id="owners-table"></div>
    </div>`;
  $('#welcome-close', el)?.addEventListener('click', () => {
    storageSet(WELCOME_KEY, '1');
    $('#welcome', el).remove();
  });
  bindFilters($('#dash-filters', el), () => load().catch(fail));
  const goals = mountGoals($('#goals', el));

  // KPIs: estrutura fixa; só os números animam a cada atualização.
  const KPI_DEFS = [
    ['revenue', 'Faturamento', 'revenue', brl, true],
    ['gross_profit', 'Lucro bruto', 'profit', brl],
    ['net_profit', 'Lucro líquido estimado', 'net', brl],
    ['sales_count', 'Quantidade de vendas', 'count', (v) => num(Math.round(v))],
    ['avg_ticket', 'Ticket médio', 'ticket', brl],
    ['expenses', 'Despesas', 'expense', brl],
    ['stock_units', 'Estoque (unidades)', 'phone', (v) => num(Math.round(v))],
    ['stock_value', 'Estoque (valor de custo)', 'value', brl],
  ];
  $('#kpis', el).innerHTML = KPI_DEFS.map(([k, label, ic, , feature], i) => `
    <div class="kpi reveal ${feature ? 'feature' : ''}" style="animation-delay:${i * 40}ms" data-kpi="${k}">
      <div class="kpi-top"><span class="label">${esc(label)}</span><span class="ico">${icon(ic)}</span></div>
      <div class="value" data-v="0">—</div><div class="sub" data-sub>&nbsp;</div>
    </div>`).join('');

  const charts = {};
  let dayMetric = 'money';
  let last = null;
  $('#day-metric', el).addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-m]');
    if (!b) return;
    dayMetric = b.dataset.m;
    $$('#day-metric button', el).forEach((x) => x.classList.toggle('active', x === b));
    if (last) drawDays(last);
  });

  function upsertChart(id, config) {
    const existing = charts[id];
    if (existing && existing.config.type === config.type) {
      existing.data.labels = config.data.labels;
      config.data.datasets.forEach((ds, i) => {
        if (existing.data.datasets[i]) Object.assign(existing.data.datasets[i], ds);
        else existing.data.datasets.push(ds);
      });
      existing.data.datasets.length = config.data.datasets.length;
      existing.options = config.options;
      existing.update();
      return existing;
    }
    existing?.destroy();
    charts[id] = new Chart($(`#${id}`, el), config);
    return charts[id];
  }

  // Série diária contínua (inclui dias sem venda) no período selecionado.
  function dailySeries(d, from, to) {
    const map = new Map(d.by_day.map((x) => [String(x.day).slice(0, 10), x]));
    const out = [];
    for (let cur = new Date(from); cur < to && out.length < 400; cur.setDate(cur.getDate() + 1)) {
      const key = isoDate(cur);
      const x = map.get(key);
      out.push({ key, label: cur.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' }).replace('.', ''),
        revenue: Number(x?.revenue || 0), profit: Number(x?.gross_profit || 0), count: Number(x?.sales_count || 0) });
    }
    return out;
  }

  function drawDays({ d, from, to }) {
    const s = dailySeries(d, from, to);
    $('#days-empty', el).hidden = d.by_day.length > 0;
    const money = dayMetric === 'money';
    upsertChart('ch-days', {
      type: 'line',
      data: {
        labels: s.map((x) => x.label),
        datasets: money ? [
          { label: 'Faturamento', data: s.map((x) => x.revenue), borderColor: CH.white, backgroundColor: fillGradient(0.22), fill: true,
            tension: 0.35, cubicInterpolationMode: 'monotone', borderWidth: 2, pointRadius: 0, pointHoverRadius: 5, pointBackgroundColor: CH.white, pointHoverBorderColor: CH.pointRing, pointHoverBorderWidth: 2 },
          { label: 'Lucro bruto', data: s.map((x) => x.profit), borderColor: CH.gray, backgroundColor: 'transparent', fill: false,
            tension: 0.35, cubicInterpolationMode: 'monotone', borderWidth: 1.6, borderDash: [5, 4], pointRadius: 0, pointHoverRadius: 4, pointBackgroundColor: CH.gray },
        ] : [
          { label: 'Vendas', data: s.map((x) => x.count), borderColor: CH.white, backgroundColor: fillGradient(0.22), fill: true,
            tension: 0.35, cubicInterpolationMode: 'monotone', borderWidth: 2, pointRadius: 0, pointHoverRadius: 5, pointBackgroundColor: CH.white, stepped: false },
        ],
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { position: 'top', align: 'end' },
          tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${money ? brl(c.parsed.y) : `${c.parsed.y} venda(s)`}` } },
        },
        scales: {
          x: { grid: { display: false }, ticks: { maxTicksLimit: innerWidth < 600 ? 4 : 8, maxRotation: 0, autoSkipPadding: 16 } },
          y: { beginAtZero: true, border: { display: false }, ticks: { maxTicksLimit: 5, precision: 0, callback: (v) => (money ? brlShort(v) : v) } },
        },
      },
    });
  }

  function drawOwners(d) {
    const owners = d.by_owner;
    const total = owners.reduce((a, o) => a + Number(o.revenue), 0);
    const hasData = total > 0;
    upsertChart('ch-owners', {
      type: 'doughnut',
      data: {
        labels: hasData ? owners.map((o) => o.display_name) : ['Sem vendas'],
        datasets: [{
          data: hasData ? owners.map((o) => Number(o.revenue)) : [1],
          backgroundColor: hasData ? owners.map((_, i) => CH.owners[i % CH.owners.length]) : [CH.empty],
          borderColor: CH.donutBorder, borderWidth: 3, hoverOffset: 8, spacing: hasData ? 2 : 0,
        }],
      },
      options: {
        responsive: true, maintainAspectRatio: false, cutout: '74%',
        plugins: {
          legend: { display: false },
          tooltip: { enabled: hasData, callbacks: { label: (c) => ` ${brl(c.parsed)} · ${pct(c.parsed, total)}` } },
        },
      },
    });
    $('#donut-center', el).innerHTML = `<div class="v">${esc(brlShort(total))}</div><div class="l">faturamento</div>`;
    $('#owners-legend', el).innerHTML = owners.map((o, i) => `
      <div class="legend-row"><i style="background:${CH.owners[i % CH.owners.length]}"></i>
        <span>${esc(o.display_name)} <span class="muted">· ${num(o.sales_count)} venda(s)</span></span>
        <b>${brl(o.revenue)}</b><span class="pct">${hasData ? pct(o.revenue, total) : '—'}</span></div>`).join('');
  }

  function drawTop(d) {
    const top = d.top_products.slice(0, 8);
    $('#top-empty', el).hidden = top.length > 0;
    upsertChart('ch-top', {
      type: 'bar',
      data: {
        labels: top.map((p) => (p.name.length > 26 ? p.name.slice(0, 25) + '…' : p.name)),
        datasets: [{
          label: 'Unidades', data: top.map((p) => Number(p.qty)),
          backgroundColor: top.map((_, i) => `rgba(${CH.rgb},${Math.max(0.25, 0.95 - i * 0.1)})`),
          hoverBackgroundColor: CH.hoverBar, borderRadius: 6, borderSkipped: false, barThickness: 16,
        }],
      },
      options: {
        indexAxis: 'y', responsive: true, maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: {
            title: (c) => top[c[0].dataIndex]?.name,
            label: (c) => { const p = top[c.dataIndex]; return [` ${num(p.qty)} unidade(s)`, ` Faturamento: ${brl(p.revenue)}`, ` Lucro: ${brl(p.profit)}`]; },
          } },
        },
        scales: {
          x: { beginAtZero: true, border: { display: false }, ticks: { precision: 0, maxTicksLimit: 5 } },
          y: { grid: { display: false }, border: { display: false }, ticks: { color: CH.tickStrong } },
        },
      },
    });
  }

  async function load() {
    const [from, to] = periodRange();
    const d = await q(sb.rpc('dashboard_summary', { p_from: from.toISOString(), p_to: to.toISOString(), p_seller: filters.seller || null }));
    const st = d.stock || {};
    last = { d, from, to };

    const values = {
      revenue: d.revenue, gross_profit: d.gross_profit, net_profit: d.net_profit, sales_count: d.sales_count,
      avg_ticket: d.avg_ticket, expenses: d.expenses, stock_units: st.units, stock_value: st.cost_value,
    };
    const subs = {
      revenue: `${num(d.sales_count)} venda(s) no período`,
      gross_profit: `margem ${pct(d.gross_profit, d.revenue)}`,
      net_profit: 'bruto − taxas − despesas',
      sales_count: filters.seller ? ownerName(filters.seller) : 'todos os proprietários',
      avg_ticket: 'por venda',
      expenses: `taxas de cartão: ${brl(d.fees)}`,
      stock_units: `${num(st.smartphones)} smartphones · ${num(st.accessories)} acessórios`,
      stock_value: `venda estimada: ${brl(st.price_value)}`,
    };
    for (const [k, , , fmt] of KPI_DEFS) {
      const card = $(`[data-kpi="${k}"]`, el);
      const v = $('.value', card);
      animateNumber(v, Number(values[k] || 0), fmt);
      v.className = 'value ' + (k === 'gross_profit' || k === 'net_profit' ? signClass(values[k]) : '');
      $('[data-sub]', card).textContent = subs[k];
    }
    const lastDay = new Date(to); lastDay.setDate(lastDay.getDate() - 1);
    $('#range-label', el).textContent = `${from.toLocaleDateString('pt-BR')} – ${lastDay.toLocaleDateString('pt-BR')}`;

    drawDays(last);
    drawOwners(d);
    drawTop(d);

    $('#low', el).innerHTML = st.low?.length ? `<table><thead><tr><th>Produto</th><th class="num">Disponível</th><th class="num">Mínimo</th></tr></thead><tbody>
      ${st.low.map((l) => `<tr><td>${esc(l.name)}</td><td class="num neg">${num(l.available)}</td><td class="num">${num(l.min_stock)}</td></tr>`).join('')}
      </tbody></table>` : '<p class="muted" style="margin:0">Nenhum produto abaixo do mínimo.</p>';

    const maxOwner = Math.max(1, ...d.by_owner.map((o) => Number(o.revenue)));
    $('#owners-table', el).innerHTML = `<table>
      <thead><tr><th>Proprietário</th><th class="num">Vendas</th><th class="num">Faturamento</th><th class="num">Ticket médio</th>
        <th class="num">Lucro bruto</th><th class="num">Taxas</th><th class="num">Despesas</th><th class="num">Lucro líquido</th><th style="width:20%"></th></tr></thead>
      <tbody>${d.by_owner.map((o) => {
        const net = Number(o.gross_profit) - Number(o.fees) - Number(o.expenses);
        return `<tr>
          <td><div class="row" style="flex-wrap:nowrap"><span class="avatar" style="width:28px;height:28px;font-size:11px">${esc(initials(o.display_name))}</span><b>${esc(o.display_name)}</b></div></td>
          <td class="num">${num(o.sales_count)}</td>
          <td class="num">${brl(o.revenue)}</td>
          <td class="num">${o.sales_count ? brl(o.revenue / o.sales_count) : '—'}</td>
          <td class="num">${brl(o.gross_profit)}</td>
          <td class="num">${brl(o.fees)}</td>
          <td class="num">${brl(o.expenses)}</td>
          <td class="num ${signClass(net)}">${brl(net)}</td>
          <td><div class="bars"><div class="track"><div class="fill" style="width:${(Number(o.revenue) / maxOwner) * 100}%"></div></div></div></td>
        </tr>`;
      }).join('')}</tbody></table>`;
  }

  await Promise.all([load(), goals.load()]);
  return {
    refresh: () => Promise.all([load(), goals.load()]),
    destroy: () => Object.values(charts).forEach((c) => c.destroy()),
    // Troca de tema: recria os gráficos com a paleta nova (sem recarregar dados).
    retheme: () => {
      for (const k of Object.keys(charts)) { charts[k].destroy(); delete charts[k]; }
      if (last) { drawDays(last); drawOwners(last.d); drawTop(last.d); }
    },
  };
}

// ---------------------------------------------------------------------
// Boas-vindas
// ---------------------------------------------------------------------
// Saudação personalizada com o nome do proprietário logado.
const welcomeHtml = (name) =>
  `Olá, <b>${esc(name || 'bem-vindo')}</b>! Seja bem-vindo para mais um dia de trabalho. Que seja um dia de muitas vendas!`;
const WELCOME_KEY = 'rk_welcome_dismissed';
// sessionStorage: some ao fechar, volta no próximo login.
function storageGet(k) { try { return sessionStorage.getItem(k); } catch { return null; } }
function storageSet(k, v) { try { sessionStorage.setItem(k, v); } catch { /* sem storage */ } }
function storageDel(k) { try { sessionStorage.removeItem(k); } catch { /* sem storage */ } }

// ---------------------------------------------------------------------
// Metas do Mês
// ---------------------------------------------------------------------
const monthKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;   // 'YYYY-MM'
const monthDate = (key) => `${key}-01`;                                                  // 'YYYY-MM-01'
const monthLabel = (key) => {
  const [y, m] = key.split('-').map(Number);
  const s = new Date(y, m - 1, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1); // "Novembro de 2026"
};
let goalMonth = monthKey();
const RING_R = 38;
const RING_C = +(2 * Math.PI * RING_R).toFixed(2); // circunferência do anel de progresso

// Anima um número do valor anterior até o novo (contagem suave).
function animateNumber(node, to, format) {
  if (!node) return;
  const from = Number(node.dataset.v ?? 0);
  node.dataset.v = to;
  if (from === to || matchMedia('(prefers-reduced-motion: reduce)').matches) { node.textContent = format(to); return; }
  const start = performance.now();
  const dur = 700;
  const step = (now) => {
    const t = Math.min(1, (now - start) / dur);
    const e = 1 - Math.pow(1 - t, 3);
    node.textContent = format(from + (to - from) * e);
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function mountGoals(box) {
  box.innerHTML = `
    <div class="goals-head">
      <div><p class="eyebrow" style="margin-bottom:4px">Objetivos</p><h2>Metas do Mês <span class="month-label" id="g-label"></span></h2></div>
      <span class="spacer"></span>
      <input type="month" id="g-month" value="${goalMonth}" aria-label="Mês e ano das metas">
      <button id="g-history" type="button">Histórico</button>
      <button class="primary" id="g-edit" type="button">Adicionar metas</button>
    </div>
    <div class="goals-grid">
      <div class="goal-card" id="g-sales"></div>
      <div class="goal-card" id="g-revenue"></div>
    </div>`;

  // Estrutura fixa dos cards (os números animam sem recriar o HTML).
  for (const [id, label] of [['g-sales', 'Meta de vendas'], ['g-revenue', 'Meta de faturamento']]) {
    $(`#${id}`, box).innerHTML = `
      <div class="goal-top"><span class="goal-label">${label}</span><span class="goal-status" data-status>—</span></div>
      <div class="goal-body">
        <div class="ring">
          <svg viewBox="0 0 88 88"><circle class="ring-bg" cx="44" cy="44" r="${RING_R}"/>
            <circle class="ring-fg" data-ring cx="44" cy="44" r="${RING_R}" stroke-dasharray="${RING_C}" stroke-dashoffset="${RING_C}"/></svg>
          <span class="ring-pct" data-pct>—</span>
        </div>
        <div class="goal-figures">
          <span class="goal-value" data-value>0</span><span class="goal-of" data-of></span>
          <div class="goal-bar" data-bar><div class="goal-seg"></div><div class="goal-seg"></div></div>
        </div>
      </div>
      <div class="goal-foot"><span data-rest></span><span class="goal-legend" data-legend></span></div>`;
  }

  let current = null;

  $('#g-month', box).addEventListener('change', (ev) => {
    if (!ev.target.value) return;
    goalMonth = ev.target.value;
    load().catch(fail);
  });
  $('#g-edit', box).addEventListener('click', () => goalDialog(goalMonth, current?.goal, load));
  $('#g-history', box).addEventListener('click', () => goalHistoryDialog((key) => {
    goalMonth = key;
    $('#g-month', box).value = key;
    load().catch(fail);
  }));

  function renderCard(card, { achieved, target, owners, fmt, bigFmt = fmt, unit }) {
    const has = Number(target) > 0;
    const pct = has ? (achieved / target) * 100 : 0;
    const done = has && achieved >= target;
    const prevDone = card.classList.contains('done');
    card.classList.toggle('done', done);

    animateNumber($('[data-value]', card), Number(achieved), (v) => bigFmt(v));
    const pctEl = $('[data-pct]', card);
    if (has) animateNumber(pctEl, pct, (v) => `${v.toFixed(v > 0 && v < 10 ? 1 : 0).replace('.', ',')}%`);
    else { pctEl.textContent = '—'; pctEl.dataset.v = 0; }
    $('[data-ring]', card).style.strokeDashoffset = String(RING_C * (1 - Math.min(100, pct) / 100));
    $('[data-status]', card).textContent = !has ? 'sem meta' : done ? 'meta batida' : 'em andamento';
    $('[data-of]', card).textContent = has ? `de ${fmt(target)}` : unit.noGoal;

    // Barra segmentada por proprietário (cada sócio contribui com sua parte).
    const bar = $('[data-bar]', card);
    bar.classList.toggle('empty', !has);
    const segs = $$('.goal-seg', bar);
    const total = Math.max(Number(target) || 0, Number(achieved) || 0);
    owners.forEach((o, i) => {
      if (!segs[i]) return;
      const w = has && total ? (o.value / total) * 100 : 0;
      segs[i].style.width = `${Math.min(100, w)}%`;
      segs[i].title = `${o.name}: ${fmt(o.value)}`;
    });

    // Quanto falta (+ ritmo diário no mês corrente)
    const rest = $('[data-rest]', card);
    const now = new Date();
    const isCurrent = goalMonth === monthKey(now);
    const isFuture = goalMonth > monthKey(now);
    if (!has) {
      rest.innerHTML = `Realizado no mês. <b>Defina uma meta</b> para acompanhar.`;
    } else if (done) {
      const over = achieved - target;
      rest.innerHTML = over > 0 ? `<b>+${esc(fmt(over))}</b> acima da meta` : 'Meta atingida exatamente';
    } else {
      const left = target - achieved;
      let extra = '';
      if (isCurrent) {
        const [y, m] = goalMonth.split('-').map(Number);
        const daysLeft = new Date(y, m, 0).getDate() - now.getDate() + 1;
        extra = daysLeft <= 1
          ? ' · último dia do mês'
          : ` · <b>${esc(fmt(left / daysLeft, true))}</b>/dia nos ${daysLeft} dias restantes`;
      } else if (!isFuture) {
        extra = ' · mês encerrado';
      }
      rest.innerHTML = `Faltam <b>${esc(fmt(left))}</b>${extra}`;
    }
    $('[data-legend]', card).innerHTML = owners
      .map((o) => `<span title="${esc(fmt(o.value))}"><i></i>${esc(o.name)} ${esc(fmt(o.value))}</span>`).join('');

    if (done && !prevDone) { card.classList.remove('goal-flash'); void card.offsetWidth; card.classList.add('goal-flash'); }
  }

  async function load() {
    const data = await q(sb.rpc('goals_progress', { p_month: monthDate(goalMonth) }));
    current = data;
    const g = data.goal || {};
    $('#g-label', box).textContent = monthLabel(goalMonth);
    $('#g-edit', box).textContent = data.goal ? 'Editar metas' : 'Adicionar metas';
    const owners = data.by_owner || [];
    const salesFmt = (v, perDay) => {
      if (perDay) { const n = Math.ceil(v); return `${n} venda${n === 1 ? '' : 's'}`; }
      const n = Math.round(v);
      return `${num(n)} venda${n === 1 ? '' : 's'}`;
    };
    const valueFmt = (v) => num(Math.round(v));
    renderCard($('#g-sales', box), {
      achieved: Number(data.sales_count), target: Number(g.sales_target) || 0,
      owners: owners.map((o) => ({ name: o.display_name, value: Number(o.sales_count) })),
      fmt: (v, perDay) => salesFmt(v, perDay === true),
      bigFmt: valueFmt, // o número grande mostra só a contagem
      unit: { noGoal: 'vendas no mês' },
    });
    renderCard($('#g-revenue', box), {
      achieved: Number(data.revenue), target: Number(g.revenue_target) || 0,
      owners: owners.map((o) => ({ name: o.display_name, value: Number(o.revenue) })),
      fmt: (v) => brl(v),
      unit: { noGoal: 'faturados no mês' },
    });
  }

  return { load };
}

function goalDialog(key, existing, onSaved) {
  const d = dialog(`
    <div class="row"><h2 style="margin:0">${existing ? 'Editar metas' : 'Adicionar metas'}</h2><span class="spacer"></span><button data-close>Fechar</button></div>
    <p class="muted" id="gd-meta"></p>
    <form class="form" id="gd">
      <label>Mês e ano<input type="month" name="month" value="${key}" required></label>
      <label>Meta de vendas (quantidade)<input type="number" name="sales_target" min="1" step="1" placeholder="Ex.: 30"></label>
      <label>Meta de faturamento (R$)<input name="revenue_target" inputmode="decimal" placeholder="Ex.: 150000"></label>
      <p class="wide muted" style="margin:0">As duas metas são independentes: preencha uma ou as duas. Deixe em branco para remover uma meta.</p>
      <div class="wide row"><button class="primary" type="submit">Salvar metas</button></div>
    </form>`);
  const form = $('#gd', d);

  function fill(goal) {
    form.sales_target.value = goal?.sales_target ?? '';
    form.revenue_target.value = goal?.revenue_target != null ? String(goal.revenue_target).replace('.', ',') : '';
    $('#gd-meta', d).innerHTML = goal
      ? `Cadastrada por <b>${esc(ownerName(goal.created_by))}</b> em ${fmtDateTime(goal.created_at)} · última edição por <b>${esc(ownerName(goal.updated_by))}</b> em ${fmtDateTime(goal.updated_at)}`
      : `Nenhuma meta cadastrada para ${esc(monthLabel(form.month.value))}.`;
  }
  fill(existing);

  // Ao trocar o mês no formulário, carrega a meta daquele mês (se existir).
  form.month.addEventListener('change', async () => {
    if (!form.month.value) return;
    try {
      const rows = await q(sb.from('monthly_goals').select('*').eq('month', monthDate(form.month.value)).limit(1));
      fill(rows[0]);
    } catch (e) { fail(e); }
  });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const sales = form.sales_target.value.trim() ? Math.trunc(Number(form.sales_target.value)) : null;
    const revenue = form.revenue_target.value.trim() ? toNum(form.revenue_target.value.replace(/\./g, '').replace(',', '.')) : null;
    if (sales !== null && !(sales > 0)) return toast('A meta de vendas precisa ser maior que zero.', true);
    if (revenue !== null && !(revenue > 0)) return toast('A meta de faturamento precisa ser maior que zero.', true);
    try {
      const rows = await q(sb.from('monthly_goals').select('id').eq('month', monthDate(form.month.value)).limit(1));
      if (!rows.length && sales === null && revenue === null) return toast('Informe pelo menos uma meta.', true);
      await q(sb.from('monthly_goals').upsert(
        { month: monthDate(form.month.value), sales_target: sales, revenue_target: revenue },
        { onConflict: 'month' },
      ));
      toast('Metas salvas.');
      goalMonth = form.month.value;
      const picker = $('#g-month');
      if (picker) picker.value = goalMonth;
      d.close();
      await onSaved();
    } catch (e) { fail(e); }
  });
}

async function goalHistoryDialog(onPick) {
  const rows = await q(sb.rpc('goals_history')).catch((e) => { fail(e); return null; });
  if (!rows) return;
  const pctCell = (a, t, fmt) => {
    if (!(Number(t) > 0)) return '<span class="muted">—</span>';
    const p = (Number(a) / Number(t)) * 100;
    return `${esc(fmt(a))} <span class="muted">/ ${esc(fmt(t))}</span>
      <div class="hist-bar"><div style="width:${Math.min(100, p)}%"></div></div>
      <span class="muted" style="font-size:12px">${p.toFixed(0)}%${p >= 100 ? ' · batida' : ''}</span>`;
  };
  const d = dialog(`
    <div class="row"><h2 style="margin:0">Histórico de metas</h2><span class="spacer"></span><button data-close>Fechar</button></div>
    ${rows.length ? `<div class="table-wrap"><table>
      <thead><tr><th>Mês</th><th>Vendas</th><th>Faturamento</th><th>Última edição</th></tr></thead>
      <tbody>${rows.map((r) => {
        const key = r.month.slice(0, 7);
        return `<tr class="clickable" data-key="${key}">
          <td><b>${esc(monthLabel(key))}</b></td>
          <td>${pctCell(r.sales_count, r.sales_target, (v) => num(v))}</td>
          <td>${pctCell(r.revenue, r.revenue_target, brl)}</td>
          <td class="muted">${esc(ownerName(r.updated_by))}<br>${fmtDateTime(r.updated_at)}</td>
        </tr>`;
      }).join('')}</tbody></table></div>
      <p class="muted">Clique em um mês para abri-lo no Dashboard.</p>` : '<p class="muted">Nenhuma meta cadastrada ainda.</p>'}`);
  d.addEventListener('click', (ev) => {
    const tr = ev.target.closest('tr[data-key]');
    if (!tr) return;
    d.close();
    onPick(tr.dataset.key);
  });
}

// ---------------------------------------------------------------------
// Nova venda (vários itens)
// ---------------------------------------------------------------------
async function viewNewSale(el) {
  let products = [];
  let units = [];
  let items = [];

  async function loadCatalog() {
    [products, units] = await Promise.all([
      q(sb.from('v_stock').select('id, name, control, default_cost, default_price, available').eq('active', true).order('name')),
      q(sb.from('product_units').select('id, product_id, imei, cost').eq('status', 'em_estoque').order('imei')),
    ]);
  }
  await loadCatalog();

  const product = (id) => products.find((p) => p.id === id);
  const unit = (id) => units.find((u) => u.id === id);
  const newItem = () => ({ product_id: '', unit_id: '', quantity: 1, unit_price: 0, unit_cost: 0, discount: 0 });
  items = [newItem()];

  el.innerHTML = `
    <header class="page-head"><div><p class="eyebrow">Vendas</p><h1>Nova venda</h1></div></header>
    <form id="sale-form" class="sale-layout">
      <div>
        <div class="card">
          <p class="section-title">1 · Cliente e pagamento</p>
          <div class="form">
            <label>Cliente<input name="customer_name" placeholder="Nome do cliente"></label>
            <label>Telefone<input name="customer_phone" placeholder="(85) 9…" inputmode="tel"></label>
            <label>Data e hora<input type="datetime-local" name="sold_at" value="${localDateTimeInput(new Date())}" required></label>
            <label>Forma de pagamento<select name="payment_method">${options(PAYMENT, 'pix')}</select></label>
            <label>Parcelas<input type="number" name="installments" min="1" max="24" value="1"></label>
            <label>Responsável<input value="${esc(state.me?.display_name)}" disabled title="Preenchido automaticamente com o usuário logado"></label>
          </div>
        </div>

        <div class="card">
          <div class="row" style="margin-bottom:12px">
            <p class="section-title" style="margin:0">2 · Itens da venda</p><span class="spacer"></span>
            <input id="imei-quick" placeholder="Bipar/digitar IMEI para adicionar" inputmode="numeric" style="min-width:240px">
            <button type="button" id="add-item">+ Item</button>
          </div>
          <div class="table-wrap"><table class="items-table">
            <thead><tr><th style="min-width:200px">Produto</th><th style="min-width:170px">IMEI</th><th>Qtd</th><th>Preço un.</th><th>Custo un.</th><th>Desconto</th>
              <th class="num">Total</th><th class="num">Lucro</th><th></th></tr></thead>
            <tbody id="items"></tbody>
          </table></div>
        </div>

        <div class="card">
          <p class="section-title">3 · Ajustes e observações</p>
          <div class="form">
            <label>Desconto geral (R$)<input name="discount" inputmode="decimal" value="0"></label>
            <label>Taxa da maquininha (R$)<input name="fee" inputmode="decimal" value="0"></label>
            <label class="wide">Observações<input name="notes" placeholder="Ex.: garantia, brinde, condição combinada…"></label>
          </div>
        </div>
      </div>

      <aside class="card sale-summary">
        <p class="section-title">Resumo da venda</p>
        <div class="totals" id="totals"></div>
        <button class="primary" type="submit" id="save-sale">Registrar venda</button>
        <p class="muted" style="font-size:12px;margin:10px 0 0;text-align:center">O estoque é atualizado automaticamente ao registrar.</p>
      </aside>
    </form>`;

  const form = $('#sale-form', el);

  function itemCalc(it) {
    const gross = toNum(it.quantity) * toNum(it.unit_price);
    const total = gross - toNum(it.discount);
    const profit = total - toNum(it.quantity) * toNum(it.unit_cost);
    return { gross, total, profit, cost: toNum(it.quantity) * toNum(it.unit_cost) };
  }

  function renderItems() {
    const chosen = new Set(items.map((i) => i.unit_id).filter(Boolean));
    $('#items', el).innerHTML = items.map((it, i) => {
      const p = product(it.product_id);
      const isImei = p?.control === 'imei';
      const unitOpts = isImei ? units.filter((u) => u.product_id === p.id && (!chosen.has(u.id) || u.id === it.unit_id)) : [];
      const c = itemCalc(it);
      return `<tr data-i="${i}">
        <td><select data-k="product_id"><option value="">Selecione…</option>${products.map((pp) =>
          `<option value="${pp.id}" ${pp.id === it.product_id ? 'selected' : ''} ${pp.available <= 0 ? 'disabled' : ''}>${esc(pp.name)} (${pp.available})</option>`).join('')}</select></td>
        <td>${isImei ? `<select data-k="unit_id"><option value="">IMEI…</option>${unitOpts.map((u) => `<option value="${u.id}" ${u.id === it.unit_id ? 'selected' : ''}>${u.imei}</option>`).join('')}</select>` : '<span class="muted">—</span>'}</td>
        <td><input data-k="quantity" type="number" min="1" value="${it.quantity}" ${isImei ? 'disabled' : ''} style="width:70px"></td>
        <td><input data-k="unit_price" inputmode="decimal" value="${it.unit_price}" style="width:100px"></td>
        <td><input data-k="unit_cost" inputmode="decimal" value="${it.unit_cost}" style="width:100px"></td>
        <td><input data-k="discount" inputmode="decimal" value="${it.discount}" style="width:90px"></td>
        <td class="num" data-c="total">${brl(c.total)}</td>
        <td class="num ${signClass(c.profit)}" data-c="profit">${brl(c.profit)}</td>
        <td><button type="button" class="small danger" data-remove="${i}" title="Remover">✕</button></td>
      </tr>`;
    }).join('');
    renderTotals();
  }

  function renderTotals() {
    const sums = items.reduce((a, it) => { const c = itemCalc(it); a.gross += c.gross; a.itemsDisc += toNum(it.discount); a.cost += c.cost; return a; }, { gross: 0, itemsDisc: 0, cost: 0 });
    const disc = toNum(form.discount.value);
    const fee = toNum(form.fee.value);
    const total = sums.gross - sums.itemsDisc - disc;
    const gp = total - sums.cost;
    const count = items.filter((i) => i.product_id).length;
    $('#totals', el).innerHTML = `
      <span class="muted">Itens</span><span class="right">${count}</span>
      <span class="muted">Subtotal</span><span class="right">${brl(sums.gross)}</span>
      <span class="muted">Descontos nos itens</span><span class="right">− ${brl(sums.itemsDisc)}</span>
      <span class="muted">Desconto geral</span><span class="right">− ${brl(disc)}</span>
      <span class="sep"></span>
      <span class="big">Total</span><span class="right big">${brl(total)}</span>
      <span class="sep"></span>
      <span class="muted">Custo dos produtos</span><span class="right">${brl(sums.cost)}</span>
      <span class="muted">Lucro bruto</span><span class="right ${signClass(gp)}">${brl(gp)}</span>
      <span class="muted">Taxa da maquininha</span><span class="right">− ${brl(fee)}</span>
      <span class="sep"></span>
      <span><b>Lucro da venda</b><br><span class="muted" style="font-size:12px">${total > 0 ? `margem ${pct(gp - fee, total)}` : ''}</span></span>
      <span class="right profit-big ${signClass(gp - fee)}">${brl(gp - fee)}</span>`;
  }

  el.addEventListener('change', (ev) => {
    const tr = ev.target.closest('tr[data-i]');
    const k = ev.target.dataset.k;
    if (!tr || !k) return;
    const it = items[Number(tr.dataset.i)];
    if (k === 'product_id') {
      const p = product(ev.target.value);
      Object.assign(it, newItem(), { product_id: ev.target.value, unit_price: p?.default_price ?? 0, unit_cost: p?.default_cost ?? 0 });
      renderItems();
    } else if (k === 'unit_id') {
      it.unit_id = ev.target.value;
      const u = unit(it.unit_id);
      if (u) it.unit_cost = u.cost;
      renderItems();
    }
  });

  el.addEventListener('input', (ev) => {
    if (ev.target.name === 'discount' || ev.target.name === 'fee') return renderTotals();
    const tr = ev.target.closest('tr[data-i]');
    const k = ev.target.dataset.k;
    if (!tr || !k || k === 'product_id' || k === 'unit_id') return;
    const it = items[Number(tr.dataset.i)];
    it[k] = ev.target.value;
    const c = itemCalc(it);
    $('[data-c=total]', tr).textContent = brl(c.total);
    const pc = $('[data-c=profit]', tr);
    pc.textContent = brl(c.profit);
    pc.className = 'num ' + signClass(c.profit);
    renderTotals();
  });

  el.addEventListener('click', (ev) => {
    const rm = ev.target.dataset?.remove;
    if (rm !== undefined) {
      items.splice(Number(rm), 1);
      if (!items.length) items.push(newItem());
      renderItems();
    }
  });
  $('#add-item', el).addEventListener('click', () => { items.push(newItem()); renderItems(); });

  $('#imei-quick', el).addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter') return;
    ev.preventDefault();
    const imei = ev.target.value.replace(/\D/g, '');
    const u = units.find((x) => x.imei === imei);
    if (!u) return toast('IMEI não encontrado no estoque disponível.', true);
    if (items.some((i) => i.unit_id === u.id)) return toast('Este IMEI já está na venda.', true);
    const p = product(u.product_id);
    const blank = items.findIndex((i) => !i.product_id);
    const it = { ...newItem(), product_id: p.id, unit_id: u.id, unit_price: p.default_price, unit_cost: u.cost };
    if (blank >= 0) items[blank] = it; else items.push(it);
    ev.target.value = '';
    renderItems();
  });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const valid = items.filter((i) => i.product_id);
    if (!valid.length) return toast('Adicione pelo menos um item.', true);
    for (const it of valid) {
      if (product(it.product_id)?.control === 'imei' && !it.unit_id) return toast(`Selecione o IMEI de "${product(it.product_id).name}".`, true);
    }
    const f = formData(form);
    const btn = $('#save-sale', el);
    btn.disabled = true;
    try {
      const saleId = await q(sb.rpc('create_sale', {
        p_sale: { ...f, sold_at: new Date(f.sold_at).toISOString() },
        p_items: valid.map((it) => ({
          product_id: it.product_id, unit_id: it.unit_id || null, quantity: toNum(it.quantity) || 1,
          unit_price: toNum(it.unit_price), unit_cost: toNum(it.unit_cost), discount: toNum(it.discount),
        })),
      }));
      const sale = await q(sb.from('sales').select('number').eq('id', saleId).single());
      toast(`Venda #${sale.number} registrada.`);
      location.hash = '#/vendas';
    } catch (e) {
      fail(e);
    } finally {
      btn.disabled = false;
    }
  });

  renderItems();
  // Sem refresh automático aqui para não apagar a venda em digitação.
  return null;
}

// ---------------------------------------------------------------------
// Vendas
// ---------------------------------------------------------------------
async function viewSales(el) {
  let status = 'concluida';
  el.innerHTML = `
    <div class="row"><h1>Vendas</h1><span class="spacer"></span><a href="#/nova-venda"><button class="primary">+ Nova venda</button></a></div>
    <div class="toolbar">${filtersHtml()}
      <label>Status<select id="st"><option value="concluida">Concluídas</option><option value="cancelada">Canceladas</option><option value="">Todas</option></select></label>
    </div>
    <div class="card table-wrap" id="list"><p class="loading">Carregando…</p></div>`;
  bindFilters(el, () => load().catch(fail));
  $('#st', el).addEventListener('change', (ev) => { status = ev.target.value; load().catch(fail); });

  async function load() {
    const [from, to] = periodRange();
    let query = sb.from('v_sales').select('*').gte('sold_at', from.toISOString()).lt('sold_at', to.toISOString()).order('sold_at', { ascending: false }).limit(1000);
    if (filters.seller) query = query.eq('seller_id', filters.seller);
    if (status) query = query.eq('status', status);
    const rows = await q(query);
    const sum = rows.filter((r) => r.status === 'concluida').reduce((a, r) => { a.t += Number(r.total); a.p += Number(r.net_profit); return a; }, { t: 0, p: 0 });
    $('#list', el).innerHTML = rows.length ? `
      <table>
        <thead><tr><th>#</th><th>Data</th><th>Cliente</th><th>Responsável</th><th>Pagamento</th><th class="num">Itens</th><th class="num">Total</th><th class="num">Lucro</th><th>Status</th></tr></thead>
        <tbody>${rows.map((r) => `
          <tr class="clickable ${r.status === 'cancelada' ? 'muted' : ''}" data-id="${r.id}">
            <td>${r.number}</td><td>${fmtDateTime(r.sold_at)}</td><td>${esc(r.customer_display || '—')}</td>
            <td>${esc(r.seller_name)}</td><td>${esc(PAYMENT[r.payment_method] || r.payment_method)}${r.installments > 1 ? ` ${r.installments}x` : ''}</td>
            <td class="num">${r.items_count}</td><td class="num">${brl(r.total)}</td><td class="num ${signClass(r.net_profit)}">${brl(r.net_profit)}</td>
            <td>${r.status === 'cancelada' ? '<span class="chip bad">Cancelada</span>' : '<span class="chip ok">Concluída</span>'}</td>
          </tr>`).join('')}</tbody>
        <tfoot><tr><th colspan="6">${rows.length} venda(s)</th><th class="num">${brl(sum.t)}</th><th class="num">${brl(sum.p)}</th><th></th></tr></tfoot>
      </table>` : '<p class="muted">Nenhuma venda encontrada.</p>';
  }

  el.addEventListener('click', (ev) => {
    const tr = ev.target.closest('tr[data-id]');
    if (tr) openSale(tr.dataset.id, () => load().catch(fail));
  });

  await load();
  return { refresh: load };
}

async function openSale(id, onChange) {
  const [sale, items, history] = await Promise.all([
    q(sb.from('v_sales').select('*').eq('id', id).single()),
    q(sb.from('sale_items').select('*, products(name, control), product_units!sale_items_unit_id_fkey(imei)').eq('sale_id', id).order('created_at')),
    q(sb.from('v_audit_log').select('happened_at, actor_name, operation, changed_fields, record_id').eq('table_name', 'sales').eq('record_id', id).order('happened_at')),
  ]);
  const locked = sale.status === 'cancelada';
  const d = dialog(`
    <div class="row"><h2 style="margin:0">Venda #${sale.number}</h2>
      ${locked ? `<span class="chip bad">Cancelada em ${fmtDateTime(sale.canceled_at)} por ${esc(ownerName(sale.canceled_by))}</span>` : ''}
      <span class="spacer"></span><button data-close>Fechar</button></div>
    ${locked && sale.cancel_reason ? `<p>Motivo: ${esc(sale.cancel_reason)}</p>` : ''}
    <p class="muted">Registrada por <b>${esc(ownerName(sale.created_by))}</b> em ${fmtDateTime(sale.created_at)}
      · última alteração por <b>${esc(ownerName(sale.updated_by))}</b> em ${fmtDateTime(sale.updated_at)}</p>
    <form id="sale-edit" class="form">
      <label>Data e hora<input type="datetime-local" name="sold_at" value="${localDateTimeInput(new Date(sale.sold_at))}" ${locked ? 'disabled' : ''}></label>
      <label>Responsável<select name="seller_id" ${locked ? 'disabled' : ''}>${ownerOptions(sale.seller_id)}</select></label>
      <label>Cliente<input name="customer_name" value="${esc(sale.customer_name || sale.customer_display || '')}" ${locked ? 'disabled' : ''}></label>
      <label>Pagamento<select name="payment_method" ${locked ? 'disabled' : ''}>${options(PAYMENT, sale.payment_method)}</select></label>
      <label>Parcelas<input type="number" name="installments" min="1" max="24" value="${sale.installments}" ${locked ? 'disabled' : ''}></label>
      <label>Taxa<input name="fee" inputmode="decimal" value="${sale.fee}" ${locked ? 'disabled' : ''}></label>
      <label>Desconto geral<input name="discount" inputmode="decimal" value="${sale.discount}" ${locked ? 'disabled' : ''}></label>
      <label class="wide">Observações<input name="notes" value="${esc(sale.notes || '')}" ${locked ? 'disabled' : ''}></label>
      ${locked ? '' : '<div class="wide row"><button class="primary" type="submit">Salvar alterações</button></div>'}
    </form>
    <h2 style="margin-top:16px">Itens</h2>
    <div class="table-wrap"><table class="items-table">
      <thead><tr><th>Produto</th><th>IMEI</th><th>Qtd</th><th>Preço un.</th><th>Custo un.</th><th>Desconto</th><th class="num">Total</th><th class="num">Lucro</th><th></th></tr></thead>
      <tbody>${items.map((it) => {
        const ro = locked || it.canceled;
        return `<tr data-item="${it.id}" class="${it.canceled ? 'muted' : ''}">
          <td>${esc(it.products?.name)}</td><td>${esc(it.product_units?.imei || '—')}</td>
          <td><input data-k="quantity" type="number" min="1" value="${it.quantity}" ${ro || it.products?.control === 'imei' ? 'disabled' : ''} style="width:64px"></td>
          <td><input data-k="unit_price" inputmode="decimal" value="${it.unit_price}" ${ro ? 'disabled' : ''} style="width:90px"></td>
          <td><input data-k="unit_cost" inputmode="decimal" value="${it.unit_cost}" ${ro ? 'disabled' : ''} style="width:90px"></td>
          <td><input data-k="discount" inputmode="decimal" value="${it.discount}" ${ro ? 'disabled' : ''} style="width:80px"></td>
          <td class="num">${brl(it.total)}</td><td class="num ${signClass(it.profit)}">${brl(it.profit)}</td>
          <td class="row">${ro ? (it.canceled ? '<span class="chip bad">cancelado</span>' : '') :
            `<button class="small" data-save-item>Salvar</button><button class="small danger" data-cancel-item>Cancelar item</button>`}</td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>
    <div class="totals" style="margin-top:12px">
      <span>Total</span><span class="right"><b>${brl(sale.total)}</b></span>
      <span>Custo</span><span class="right">${brl(sale.cost_total)}</span>
      <span>Lucro bruto</span><span class="right">${brl(sale.gross_profit)}</span>
      <span>Lucro (após taxa)</span><span class="right ${signClass(sale.net_profit)}">${brl(sale.net_profit)}</span>
    </div>
    <h2 style="margin-top:16px">Histórico</h2>
    <ul>${history.map((h) => `<li>${fmtDateTime(h.happened_at)} — <b>${esc(h.actor_name || '—')}</b>: ${esc(opLabel(h.operation))}${h.changed_fields?.length ? ` <span class="muted">(${esc(h.changed_fields.join(', '))})</span>` : ''}</li>`).join('')}</ul>
    ${locked ? '' : '<div class="row" style="margin-top:16px"><span class="spacer"></span><button class="danger" id="cancel-sale">Cancelar venda (devolve ao estoque)</button></div>'}
  `);

  const reopen = async () => { d.close(); onChange?.(); await openSale(id, onChange).catch(fail); };

  $('#sale-edit', d)?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = formData(ev.target);
    try {
      await q(sb.from('sales').update({
        sold_at: new Date(f.sold_at).toISOString(), seller_id: f.seller_id, customer_name: f.customer_name || null,
        payment_method: f.payment_method, installments: Number(f.installments) || 1,
        fee: toNum(f.fee), discount: toNum(f.discount), notes: f.notes || null,
      }).eq('id', id));
      toast('Venda atualizada.');
      await reopen();
    } catch (e) { fail(e); }
  });

  d.addEventListener('click', async (ev) => {
    const tr = ev.target.closest('tr[data-item]');
    try {
      if (ev.target.matches('[data-save-item]')) {
        const val = (k) => $(`[data-k=${k}]`, tr).value;
        await q(sb.from('sale_items').update({
          quantity: Number(val('quantity')) || 1, unit_price: toNum(val('unit_price')),
          unit_cost: toNum(val('unit_cost')), discount: toNum(val('discount')),
        }).eq('id', tr.dataset.item));
        toast('Item atualizado.');
        await reopen();
      } else if (ev.target.matches('[data-cancel-item]')) {
        if (!confirm('Cancelar este item? O produto volta para o estoque.')) return;
        await q(sb.from('sale_items').update({ canceled: true }).eq('id', tr.dataset.item));
        toast('Item cancelado.');
        await reopen();
      } else if (ev.target.id === 'cancel-sale') {
        const reason = prompt('Motivo do cancelamento:');
        if (reason === null) return;
        await q(sb.from('sales').update({ status: 'cancelada', cancel_reason: reason || null }).eq('id', id));
        toast('Venda cancelada e estoque devolvido.');
        await reopen();
      }
    } catch (e) { fail(e); }
  });
}

// ---------------------------------------------------------------------
// Estoque
// ---------------------------------------------------------------------
async function viewStock(el) {
  let tab = 'produtos';
  el.innerHTML = `
    <h1>Estoque</h1>
    <div class="tabs">
      <button data-tab="produtos" class="active">Produtos</button>
      <button data-tab="entrada">Entrada / ajuste</button>
      <button data-tab="imeis">IMEIs</button>
      <button data-tab="movs">Movimentações</button>
    </div>
    <div id="tab"></div>`;

  $$('.tabs button', el).forEach((b) => b.addEventListener('click', () => {
    tab = b.dataset.tab;
    $$('.tabs button', el).forEach((x) => x.classList.toggle('active', x === b));
    load().catch(fail);
  }));

  async function load() {
    const fn = { produtos: tabProducts, entrada: tabEntry, imeis: tabUnits, movs: tabMovements }[tab];
    // Troca o contêiner da aba para descartar os listeners da aba anterior.
    const old = $('#tab', el);
    const fresh = old.cloneNode(false);
    old.replaceWith(fresh);
    await fn(fresh);
  }

  await load();
  // Na aba de entrada não recarrega sozinho (formulário em edição).
  return { refresh: () => (tab === 'entrada' ? Promise.resolve() : load()) };
}

async function tabProducts(box) {
  const rows = await q(sb.from('v_stock').select('*').order('active', { ascending: false }).order('name'));
  const act = rows.filter((p) => p.active);
  const sum = (arr, k) => arr.reduce((a, p) => a + Number(p[k] || 0), 0);
  const phones = act.filter((p) => p.control === 'imei');
  const acc = act.filter((p) => p.control === 'quantidade');
  const low = act.filter((p) => p.min_stock > 0 && p.available <= p.min_stock);
  const marginOf = (p) => (Number(p.default_price) > 0 ? pct(Number(p.default_price) - Number(p.default_cost), p.default_price) : '—');
  box.innerHTML = `
    <div class="grid kpis stock-kpis">
      <div class="kpi reveal feature"><div class="kpi-top"><span class="label">Unidades em estoque</span><span class="ico">${icon('value')}</span></div>
        <div class="value">${num(sum(act, 'available'))}</div><div class="sub">${num(sum(phones, 'available'))} smartphones · ${num(sum(acc, 'available'))} acessórios</div></div>
      <div class="kpi reveal"><div class="kpi-top"><span class="label">Valor em estoque (custo)</span><span class="ico">${icon('profit')}</span></div>
        <div class="value">${brl(sum(act, 'stock_cost_value'))}</div><div class="sub">quanto foi investido</div></div>
      <div class="kpi reveal"><div class="kpi-top"><span class="label">Valor de venda estimado</span><span class="ico">${icon('revenue')}</span></div>
        <div class="value">${brl(sum(act, 'stock_price_value'))}</div><div class="sub">pelo preço padrão</div></div>
      <div class="kpi reveal"><div class="kpi-top"><span class="label">Produtos ativos</span><span class="ico">${icon('phone')}</span></div>
        <div class="value">${num(act.length)}</div><div class="sub ${low.length ? 'neg' : ''}">${low.length ? `${low.length} abaixo do mínimo` : 'nenhum abaixo do mínimo'}</div></div>
    </div>
    <div class="toolbar glass"><label style="flex:1;min-width:200px">Buscar produto<input id="search" placeholder="Nome, marca, modelo, SKU…"></label>
      <label>Tipo<select id="ptype"><option value="">Todos</option><option value="imei">Smartphones (IMEI)</option><option value="quantidade">Acessórios</option></select></label>
      <button class="primary" id="new-product">+ Novo produto</button></div>
    <div class="card"><div class="table-wrap"><table>
      <thead><tr><th>Produto</th><th>Tipo</th><th class="num">Em estoque</th><th class="num">Custo</th><th class="num">Preço</th><th class="num">Margem</th><th class="num">Valor (custo)</th><th>Status</th></tr></thead>
      <tbody>${rows.map((p) => {
        const isLow = p.min_stock > 0 && p.available <= p.min_stock;
        const details = [p.brand, p.storage, p.color, p.condition !== 'novo' ? p.condition : '', p.sku ? `SKU ${p.sku}` : ''].filter(Boolean).join(' · ');
        return `
        <tr class="clickable ${p.active ? '' : 'muted'}" data-id="${p.id}" data-type="${p.control}" data-search="${esc([p.name, p.brand, p.model, p.category, p.sku, p.color, p.storage].join(' ').toLowerCase())}">
          <td class="prod-name"><b>${esc(p.name)}</b><small>${esc(details || p.category)}</small></td>
          <td>${p.control === 'imei' ? '<span class="chip">IMEI</span>' : '<span class="chip">Quantidade</span>'}</td>
          <td class="num"><span class="qty-pill ${isLow ? 'low' : ''} ${Number(p.available) === 0 ? 'zero' : ''}" title="${isLow ? `Abaixo do mínimo (${p.min_stock})` : ''}">${num(p.available)}</span></td>
          <td class="num">${brl(p.default_cost)}</td><td class="num">${brl(p.default_price)}</td>
          <td class="num muted">${marginOf(p)}</td>
          <td class="num">${brl(p.stock_cost_value)}</td>
          <td>${p.active ? '<span class="chip ok">Ativo</span>' : '<span class="chip">Inativo</span>'}</td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>
    ${rows.length ? '<p class="muted" style="margin:12px 0 0;font-size:12.5px">Clique em um produto para editar os dados e o estoque.</p>' : '<p class="muted">Nenhum produto cadastrado ainda.</p>'}</div>`;
  const applyFilter = () => {
    const s = $('#search', box).value.toLowerCase();
    const t = $('#ptype', box).value;
    $$('tr[data-search]', box).forEach((tr) => (tr.hidden = !tr.dataset.search.includes(s) || (t && tr.dataset.type !== t)));
  };
  $('#search', box).addEventListener('input', applyFilter);
  $('#ptype', box).addEventListener('change', applyFilter);
  $('#new-product', box).addEventListener('click', () => productDialog(null));
  box.addEventListener('click', (ev) => {
    const tr = ev.target.closest('tr[data-id]');
    if (tr) productDialog(rows.find((r) => r.id === tr.dataset.id));
  });
}

// Grava a quantidade FINAL de um acessório. O banco calcula a diferença
// sobre o saldo atual e registra a movimentação (set_product_stock).
// Se a função ainda não existir no banco, usa a movimentação direta.
async function setProductStock(productId, quantity) {
  const { error } = await sb.rpc('set_product_stock', { p_product_id: productId, p_quantity: quantity });
  if (!error) return;
  if (error.code !== 'PGRST202') throw error;
  const cur = await q(sb.from('products').select('stock_qty').eq('id', productId).single());
  const delta = quantity - Number(cur.stock_qty);
  if (delta !== 0) {
    await q(sb.from('stock_movements').insert({ product_id: productId, type: delta > 0 && cur.stock_qty === 0 ? 'entrada' : 'ajuste', quantity: delta, notes: 'Ajuste pelo cadastro do produto' }));
  }
}

function productDialog(p) {
  const isNew = !p;
  p = p || { control: 'imei', category: 'smartphone', condition: 'novo', default_cost: 0, default_price: 0, min_stock: 0, active: true };
  const d = dialog(`
    <div class="row"><h2 style="margin:0">${isNew ? 'Novo produto' : esc(p.name)}</h2><span class="spacer"></span><button data-close>Fechar</button></div>
    ${isNew ? '' : `<p class="muted">Cadastrado por <b>${esc(ownerName(p.created_by))}</b> em ${fmtDateTime(p.created_at)} · última edição por <b>${esc(ownerName(p.updated_by))}</b> em ${fmtDateTime(p.updated_at)}</p>`}
    <form class="form" id="pf">
      <label class="wide">Nome<input name="name" required value="${esc(p.name || '')}" placeholder="iPhone 15 Pro 256GB Titânio"></label>
      <label>Categoria<select name="category">${CATEGORIES.map((c) => `<option ${c === p.category ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
      <label>Controle de estoque<select name="control" ${isNew ? '' : 'disabled'}>
        <option value="imei" ${p.control === 'imei' ? 'selected' : ''}>Por IMEI (smartphone)</option>
        <option value="quantidade" ${p.control === 'quantidade' ? 'selected' : ''}>Por quantidade (acessório)</option></select></label>
      <label>Marca<input name="brand" value="${esc(p.brand || '')}"></label>
      <label>Modelo<input name="model" value="${esc(p.model || '')}"></label>
      <label>Armazenamento<input name="storage" value="${esc(p.storage || '')}"></label>
      <label>Cor<input name="color" value="${esc(p.color || '')}"></label>
      <label>Condição<select name="condition">${options({ novo: 'Novo', seminovo: 'Seminovo', usado: 'Usado' }, p.condition)}</select></label>
      <label>SKU / código<input name="sku" value="${esc(p.sku || '')}"></label>
      <label>Custo padrão<input name="default_cost" inputmode="decimal" value="${p.default_cost}"></label>
      <label>Preço de venda padrão<input name="default_price" inputmode="decimal" value="${p.default_price}"></label>
      <label>Estoque mínimo<input type="number" min="0" name="min_stock" value="${p.min_stock}"></label>
      <label>Status<select name="active"><option value="true" ${p.active ? 'selected' : ''}>Ativo</option><option value="false" ${p.active ? '' : 'selected'}>Inativo</option></select></label>
      <label class="wide">Observações<input name="notes" value="${esc(p.notes || '')}"></label>

      <fieldset class="wide stock-box">
        <legend>Estoque</legend>
        <div data-only="quantidade">
          <div class="form">
            <label>Quantidade em estoque<input type="number" min="0" step="1" name="stock_qty" value="${Number(p.available || 0)}"></label>
            <p class="muted hint">Informe a quantidade <b>real</b> em estoque. A diferença é gravada no banco como movimentação de ajuste, com o seu nome, e aparece na hora em todas as telas.</p>
          </div>
        </div>
        <div data-only="imei">
          <div class="stock-imei-head">
            <div><span class="stock-big" id="imei-count">${Number(p.available || 0)}</span> <span class="muted">unidade(s) em estoque</span></div>
            <span class="muted hint">Cada smartphone entra no estoque pelo seu IMEI (15 dígitos). A venda dá baixa automática.</span>
          </div>
          <div class="imei-list" id="imei-list"></div>
          <div class="form">
            <label class="wide">Adicionar IMEIs (um por linha)<textarea name="new_imeis" placeholder="356789012345678&#10;356789012345679"></textarea></label>
            <label>Custo de cada unidade<input name="unit_cost" inputmode="decimal" placeholder="usa o custo padrão"></label>
            <p class="muted hint" id="imei-preview" style="align-self:end;margin:0"></p>
          </div>
        </div>
      </fieldset>

      <div class="wide row"><button class="primary" type="submit">${isNew ? 'Cadastrar produto' : 'Salvar alterações'}</button>
        <span class="spacer"></span>${isNew ? '' : '<button type="button" class="danger" id="del">Excluir</button>'}</div>
    </form>`);
  const form = $('#pf', d);
  const originalQty = Number(p.available || 0);
  const toggleControl = () => $$('[data-only]', d).forEach((x) => (x.hidden = x.dataset.only !== form.control.value));
  form.control.addEventListener('change', toggleControl);
  toggleControl();

  const parseImeis = () => [...new Set(form.new_imeis.value.split(/\s+/).map((s) => s.replace(/\D/g, '')).filter(Boolean))];
  form.new_imeis.addEventListener('input', () => {
    const list = parseImeis();
    const bad = list.filter((i) => i.length !== 15).length;
    $('#imei-preview', d).innerHTML = list.length
      ? `${list.length} IMEI(s) para adicionar${bad ? ` · <span class="neg">${bad} inválido(s)</span>` : ''}` : '';
  });

  // IMEIs atualmente em estoque deste produto
  if (!isNew && p.control === 'imei') {
    q(sb.from('product_units').select('imei').eq('product_id', p.id).eq('status', 'em_estoque').order('imei'))
      .then((units) => {
        $('#imei-count', d).textContent = units.length;
        $('#imei-list', d).innerHTML = units.map((u) => `<code class="chip">${esc(u.imei)}</code>`).join('');
      })
      .catch(fail);
  }

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = formData(form);
    const control = isNew ? f.control : p.control;
    const row = {
      name: f.name.trim(), category: f.category, brand: f.brand || null, model: f.model || null, storage: f.storage || null,
      color: f.color || null, condition: f.condition, sku: f.sku || null, default_cost: toNum(f.default_cost),
      default_price: toNum(f.default_price), min_stock: Number(f.min_stock) || 0, active: f.active === 'true', notes: f.notes || null,
    };

    // Validações de estoque antes de gravar qualquer coisa
    const qty = Math.trunc(Number(f.stock_qty));
    const imeis = control === 'imei' ? parseImeis() : [];
    if (control === 'quantidade' && (!Number.isFinite(qty) || qty < 0)) return toast('Informe uma quantidade válida (0 ou mais).', true);
    const bad = imeis.filter((i) => i.length !== 15);
    if (bad.length) return toast(`IMEI(s) inválido(s): ${bad.join(', ')}`, true);

    const btn = $('button[type=submit]', form);
    btn.disabled = true;
    try {
      let id = p.id;
      if (isNew) {
        row.control = control;
        id = (await q(sb.from('products').insert(row).select('id').single())).id;
      } else {
        await q(sb.from('products').update(row).eq('id', id));
      }

      if (control === 'quantidade' && (isNew ? qty > 0 : qty !== originalQty)) {
        await setProductStock(id, qty);
      }
      if (control === 'imei' && imeis.length) {
        const cost = f.unit_cost.trim() ? toNum(f.unit_cost) : row.default_cost;
        try {
          await q(sb.from('product_units').insert(imeis.map((imei) => ({ product_id: id, imei, cost }))));
        } catch (e) {
          throw e.code === '23505' ? new Error('Algum desses IMEIs já está cadastrado. Nenhum IMEI foi adicionado.') : e;
        }
      }
      toast(isNew ? 'Produto cadastrado.' : 'Produto atualizado.');
      d.close();
      route();
    } catch (e) {
      fail(e);
    } finally {
      btn.disabled = false;
    }
  });

  $('#del', d)?.addEventListener('click', async () => {
    if (!confirm('Excluir este produto? Só é possível se ele nunca teve estoque ou vendas. Caso contrário, marque como Inativo.')) return;
    try {
      await q(sb.from('products').delete().eq('id', p.id));
      toast('Produto excluído.');
      d.close();
      route();
    } catch (e) { fail(new Error('Não foi possível excluir (o produto já tem movimentações). Marque como Inativo.')); }
  });
}

async function tabEntry(box) {
  const products = await q(sb.from('products').select('id, name, control, default_cost').eq('active', true).order('name'));
  box.innerHTML = `
    <div class="card">
      <form class="form" id="ef">
        <label class="wide">Produto<select name="product_id" required><option value="">Selecione…</option>
          ${products.map((p) => `<option value="${p.id}">${esc(p.name)} — ${p.control === 'imei' ? 'IMEI' : 'quantidade'}</option>`).join('')}</select></label>
        <div class="wide" id="ef-fields"><p class="muted">Escolha um produto.</p></div>
      </form>
    </div>`;
  const form = $('#ef', box);
  const fields = $('#ef-fields', box);

  form.product_id.addEventListener('change', () => {
    const p = products.find((x) => x.id === form.product_id.value);
    if (!p) { fields.innerHTML = '<p class="muted">Escolha um produto.</p>'; return; }
    fields.innerHTML = p.control === 'imei' ? `
      <div class="form">
        <label class="wide">IMEIs (um por linha, 15 dígitos)<textarea name="imeis" required placeholder="356789012345678&#10;356789012345679"></textarea></label>
        <label>Custo por unidade<input name="cost" inputmode="decimal" value="${p.default_cost}"></label>
        <label>Saúde da bateria (%)<input type="number" name="battery_health" min="0" max="100"></label>
        <label class="wide">Observações<input name="notes"></label>
        <div class="wide"><button class="primary" type="submit">Dar entrada nos IMEIs</button></div>
      </div>` : `
      <div class="form">
        <label>Tipo<select name="type"><option value="entrada">Entrada</option><option value="ajuste">Ajuste (+/−)</option><option value="perda">Perda</option></select></label>
        <label>Quantidade<input type="number" name="quantity" required value="1"></label>
        <label>Custo unitário<input name="unit_cost" inputmode="decimal" value="${p.default_cost}"></label>
        <label class="wide">Observações<input name="notes"></label>
        <div class="wide"><button class="primary" type="submit">Registrar movimentação</button></div>
      </div>`;
  });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = formData(form);
    const p = products.find((x) => x.id === f.product_id);
    try {
      if (p.control === 'imei') {
        const imeis = [...new Set(f.imeis.split(/\s+/).map((s) => s.replace(/\D/g, '')).filter(Boolean))];
        const bad = imeis.filter((i) => i.length !== 15);
        if (bad.length) return toast(`IMEI(s) inválido(s): ${bad.join(', ')}`, true);
        await q(sb.from('product_units').insert(imeis.map((imei) => ({
          product_id: p.id, imei, cost: toNum(f.cost), battery_health: f.battery_health ? Number(f.battery_health) : null, notes: f.notes || null,
        }))));
        toast(`${imeis.length} unidade(s) adicionada(s) ao estoque.`);
      } else {
        let qty = Math.trunc(Number(f.quantity));
        if (!qty) return toast('Informe a quantidade.', true);
        if (f.type === 'entrada') qty = Math.abs(qty);
        if (f.type === 'perda') qty = -Math.abs(qty);
        await q(sb.from('stock_movements').insert({ product_id: p.id, type: f.type, quantity: qty, unit_cost: toNum(f.unit_cost), notes: f.notes || null }));
        toast('Movimentação registrada.');
      }
      form.reset();
      fields.innerHTML = '<p class="muted">Escolha um produto.</p>';
    } catch (e) {
      if (e.code === '23505') fail(new Error('Algum desses IMEIs já está cadastrado.'));
      else fail(e);
    }
  });
}

async function tabUnits(box) {
  box.innerHTML = `
    <div class="toolbar">
      <label>IMEI / produto<input id="us" placeholder="Buscar…"></label>
      <label>Status<select id="ust"><option value="em_estoque">Em estoque</option><option value="">Todos</option>${options(UNIT_STATUS, '')}</select></label>
    </div>
    <div class="card table-wrap" id="ul"><p class="loading">Carregando…</p></div>`;
  $('#ust', box).value = 'em_estoque';

  async function load() {
    let query = sb.from('product_units').select('*, products(name), sale_items!product_units_sale_item_fk(sale_id, sales(number))').order('created_at', { ascending: false }).limit(1000);
    const st = $('#ust', box).value;
    if (st) query = query.eq('status', st);
    const rows = await q(query);
    $('#ul', box).innerHTML = rows.length ? `<table>
      <thead><tr><th>IMEI</th><th>Produto</th><th class="num">Custo</th><th>Bateria</th><th>Status</th><th>Venda</th><th>Entrada</th><th></th></tr></thead>
      <tbody>${rows.map((u) => `
        <tr data-id="${u.id}" data-search="${esc((u.imei + ' ' + (u.imei2 || '') + ' ' + (u.products?.name || '')).toLowerCase())}">
          <td><code>${u.imei}</code></td><td>${esc(u.products?.name)}</td><td class="num">${brl(u.cost)}</td>
          <td>${u.battery_health != null ? u.battery_health + '%' : '—'}</td>
          <td>${u.status === 'vendido' ? '<span class="chip">Vendido</span>' : `<select data-status>${options(Object.fromEntries(Object.entries(UNIT_STATUS).filter(([k]) => k !== 'vendido')), u.status)}</select>`}</td>
          <td>${u.sale_items?.sales?.number ? '#' + u.sale_items.sales.number : '—'}</td>
          <td class="muted">${fmtDate(u.created_at)} · ${esc(ownerName(u.created_by))}</td>
          <td></td>
        </tr>`).join('')}</tbody></table>` : '<p class="muted">Nenhuma unidade.</p>';
    filter();
  }
  function filter() {
    const s = $('#us', box).value.toLowerCase().replace(/\s/g, '');
    $$('tr[data-search]', box).forEach((tr) => (tr.hidden = s && !tr.dataset.search.replace(/\s/g, '').includes(s)));
  }
  $('#us', box).addEventListener('input', filter);
  $('#ust', box).addEventListener('change', () => load().catch(fail));
  box.addEventListener('change', async (ev) => {
    if (!ev.target.matches('[data-status]')) return;
    const id = ev.target.closest('tr').dataset.id;
    try {
      await q(sb.from('product_units').update({ status: ev.target.value }).eq('id', id));
      toast('Status atualizado.');
    } catch (e) { fail(e); load().catch(fail); }
  });
  await load();
}

async function tabMovements(box) {
  const rows = await q(sb.from('v_stock_movements').select('*').order('created_at', { ascending: false }).limit(500));
  box.innerHTML = `<div class="card table-wrap">${rows.length ? `<table>
    <thead><tr><th>Data</th><th>Produto</th><th>IMEI</th><th>Tipo</th><th class="num">Qtd</th><th class="num">Custo un.</th><th>Venda</th><th>Por</th><th>Obs.</th></tr></thead>
    <tbody>${rows.map((m) => `<tr>
      <td>${fmtDateTime(m.created_at)}</td><td>${esc(m.product_name)}</td><td>${esc(m.imei || '—')}</td><td>${esc(MOV_TYPE[m.type] || m.type)}</td>
      <td class="num ${signClass(m.quantity)}">${m.quantity > 0 ? '+' : ''}${m.quantity}</td><td class="num">${m.unit_cost != null ? brl(m.unit_cost) : '—'}</td>
      <td>${m.sale_number ? '#' + m.sale_number : '—'}</td><td>${esc(m.actor_name || '—')}</td><td class="muted">${esc(m.notes || '')}</td>
    </tr>`).join('')}</tbody></table>` : '<p class="muted">Nenhuma movimentação.</p>'}</div>`;
}

// ---------------------------------------------------------------------
// Despesas
// ---------------------------------------------------------------------
async function viewExpenses(el) {
  let editing = null;
  el.innerHTML = `
    <h1>Despesas</h1>
    <div class="card">
      <form class="form" id="xf">
        <label class="wide">Descrição<input name="description" required></label>
        <label>Categoria<input name="category" value="geral" list="xcats"></label>
        <datalist id="xcats"><option>aluguel</option><option>frete</option><option>marketing</option><option>impostos</option><option>salários</option><option>embalagem</option><option>geral</option></datalist>
        <label>Valor<input name="amount" inputmode="decimal" required></label>
        <label>Data<input type="date" name="spent_at" value="${isoDate(new Date())}" required></label>
        <label>Forma de pagamento<select name="payment_method"><option value="">—</option>${options(PAYMENT, '')}</select></label>
        <label>Responsável<select name="responsible_id">${ownerOptions(state.me?.user_id)}</select></label>
        <label class="wide">Observações<input name="notes"></label>
        <div class="wide row"><button class="primary" type="submit" id="xsave">Registrar despesa</button><button type="button" id="xcancel" hidden>Cancelar edição</button></div>
      </form>
    </div>
    <div class="toolbar">${filtersHtml()}</div>
    <div class="card table-wrap" id="xl"></div>`;
  const form = $('#xf', el);
  bindFilters(el, () => load().catch(fail));

  function resetForm() {
    editing = null;
    form.reset();
    form.spent_at.value = isoDate(new Date());
    form.responsible_id.value = state.me?.user_id || '';
    $('#xsave', el).textContent = 'Registrar despesa';
    $('#xcancel', el).hidden = true;
  }

  async function load() {
    const [from, to] = periodRange();
    let query = sb.from('expenses').select('*').gte('spent_at', isoDate(from)).lt('spent_at', isoDate(to)).order('spent_at', { ascending: false }).order('created_at', { ascending: false });
    if (filters.seller) query = query.eq('responsible_id', filters.seller);
    const rows = await q(query);
    const total = rows.filter((r) => !r.canceled).reduce((a, r) => a + Number(r.amount), 0);
    $('#xl', el).innerHTML = rows.length ? `<table>
      <thead><tr><th>Data</th><th>Descrição</th><th>Categoria</th><th>Responsável</th><th class="num">Valor</th><th>Registro</th><th></th></tr></thead>
      <tbody>${rows.map((x) => `<tr data-id="${x.id}" class="${x.canceled ? 'muted' : ''}">
        <td>${fmtDate(x.spent_at)}</td><td>${esc(x.description)}${x.notes ? `<br><span class="muted">${esc(x.notes)}</span>` : ''}</td><td>${esc(x.category)}</td>
        <td>${esc(ownerName(x.responsible_id))}</td><td class="num">${brl(x.amount)}</td>
        <td class="muted" style="font-size:12px">por ${esc(ownerName(x.created_by))}${x.updated_at !== x.created_at ? `<br>editado por ${esc(ownerName(x.updated_by))}` : ''}</td>
        <td class="row">${x.canceled ? '<span class="chip bad">cancelada</span>' : '<button class="small" data-edit>Editar</button><button class="small danger" data-cancel>Cancelar</button>'}</td>
      </tr>`).join('')}</tbody>
      <tfoot><tr><th colspan="4">Total</th><th class="num">${brl(total)}</th><th colspan="2"></th></tr></tfoot></table>` : '<p class="muted">Nenhuma despesa no período.</p>';
    el._rows = rows;
  }

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = formData(form);
    const row = { description: f.description.trim(), category: f.category || 'geral', amount: toNum(f.amount), spent_at: f.spent_at,
      payment_method: f.payment_method || null, responsible_id: f.responsible_id, notes: f.notes || null };
    try {
      if (editing) await q(sb.from('expenses').update(row).eq('id', editing));
      else await q(sb.from('expenses').insert(row));
      toast(editing ? 'Despesa atualizada.' : 'Despesa registrada.');
      resetForm();
      await load();
    } catch (e) { fail(e); }
  });
  $('#xcancel', el).addEventListener('click', resetForm);

  el.addEventListener('click', async (ev) => {
    const tr = ev.target.closest('tr[data-id]');
    if (!tr) return;
    const x = el._rows.find((r) => r.id === tr.dataset.id);
    if (ev.target.matches('[data-edit]')) {
      editing = x.id;
      for (const k of ['description', 'category', 'amount', 'spent_at', 'payment_method', 'responsible_id', 'notes']) form[k].value = x[k] ?? '';
      $('#xsave', el).textContent = 'Salvar alterações';
      $('#xcancel', el).hidden = false;
      form.scrollIntoView({ behavior: 'smooth' });
    } else if (ev.target.matches('[data-cancel]')) {
      if (!confirm('Cancelar esta despesa? Ela deixa de contar no lucro, mas continua no histórico.')) return;
      try { await q(sb.from('expenses').update({ canceled: true }).eq('id', x.id)); toast('Despesa cancelada.'); await load(); } catch (e) { fail(e); }
    }
  });

  await load();
  return { refresh: load };
}

// ---------------------------------------------------------------------
// Clientes
// ---------------------------------------------------------------------
async function viewCustomers(el) {
  const rows = await q(sb.from('customers').select('*').order('name').limit(2000));
  el.innerHTML = `
    <div class="row"><h1>Clientes</h1><span class="spacer"></span><button class="primary" id="nc">+ Novo cliente</button></div>
    <div class="toolbar"><label>Buscar<input id="cs" placeholder="Nome, telefone, CPF…"></label></div>
    <div class="card table-wrap">${rows.length ? `<table>
      <thead><tr><th>Nome</th><th>Telefone</th><th>CPF</th><th>E-mail</th><th>Cadastro</th></tr></thead>
      <tbody>${rows.map((c) => `<tr class="clickable" data-id="${c.id}" data-search="${esc([c.name, c.phone, c.cpf, c.email].join(' ').toLowerCase())}">
        <td>${esc(c.name)}</td><td>${esc(c.phone || '—')}</td><td>${esc(c.cpf || '—')}</td><td>${esc(c.email || '—')}</td>
        <td class="muted">${fmtDate(c.created_at)} · ${esc(ownerName(c.created_by))}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Os clientes são criados automaticamente nas vendas com telefone.</p>'}</div>`;
  $('#cs', el).addEventListener('input', (ev) => {
    const s = ev.target.value.toLowerCase();
    $$('tr[data-search]', el).forEach((tr) => (tr.hidden = !tr.dataset.search.includes(s)));
  });
  const open = (c) => {
    const isNew = !c;
    c = c || {};
    const d = dialog(`
      <div class="row"><h2 style="margin:0">${isNew ? 'Novo cliente' : esc(c.name)}</h2><span class="spacer"></span><button data-close>Fechar</button></div>
      <form class="form" id="cf">
        <label class="wide">Nome<input name="name" required value="${esc(c.name || '')}"></label>
        <label>Telefone (só números)<input name="phone" value="${esc(c.phone || '')}"></label>
        <label>CPF<input name="cpf" value="${esc(c.cpf || '')}"></label>
        <label>E-mail<input name="email" type="email" value="${esc(c.email || '')}"></label>
        <label class="wide">Observações<input name="notes" value="${esc(c.notes || '')}"></label>
        <div class="wide"><button class="primary" type="submit">Salvar</button></div>
      </form>`);
    $('#cf', d).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const f = formData(ev.target);
      const row = { name: f.name.trim(), phone: f.phone.replace(/\D/g, '') || null, cpf: f.cpf || null, email: f.email || null, notes: f.notes || null };
      try {
        if (isNew) await q(sb.from('customers').insert(row));
        else await q(sb.from('customers').update(row).eq('id', c.id));
        toast('Cliente salvo.');
        d.close();
        route();
      } catch (e) { fail(e.code === '23505' ? new Error('Já existe um cliente com esse telefone.') : e); }
    });
  };
  $('#nc', el).addEventListener('click', () => open(null));
  el.addEventListener('click', (ev) => {
    const tr = ev.target.closest('tr[data-id]');
    if (tr) open(rows.find((r) => r.id === tr.dataset.id));
  });
  return null;
}

// ---------------------------------------------------------------------
// Auditoria
// ---------------------------------------------------------------------
async function viewAudit(el) {
  const TABLES = { '': 'Tudo', sales: 'Vendas', sale_items: 'Itens de venda', products: 'Produtos', product_units: 'IMEIs', stock_movements: 'Movimentações', expenses: 'Despesas', customers: 'Clientes', monthly_goals: 'Metas' };
  let table = '';
  el.innerHTML = `
    <h1>Auditoria</h1>
    <p class="muted">Registro automático de quem fez cada operação. Não pode ser editado nem apagado.</p>
    <div class="toolbar">${filtersHtml()}<label>Área<select id="at">${options(TABLES, '')}</select></label></div>
    <div class="card table-wrap" id="al"></div>`;
  bindFilters(el, () => load().catch(fail));
  $('#at', el).addEventListener('change', (ev) => { table = ev.target.value; load().catch(fail); });

  let rows = [];
  async function load() {
    const [from, to] = periodRange();
    let query = sb.from('v_audit_log').select('*').gte('happened_at', from.toISOString()).lt('happened_at', to.toISOString()).order('happened_at', { ascending: false }).limit(1000);
    if (filters.seller) query = query.eq('actor_id', filters.seller);
    if (table) query = query.eq('table_name', table);
    rows = await q(query);
    $('#al', el).innerHTML = rows.length ? `<table>
      <thead><tr><th>Quando</th><th>Quem</th><th>Operação</th><th>Detalhe</th><th>Campos alterados</th></tr></thead>
      <tbody>${rows.map((a) => `<tr class="clickable" data-id="${a.id}">
        <td>${fmtDateTime(a.happened_at)}</td><td><b>${esc(a.actor_name || 'Sistema')}</b></td><td>${esc(opLabel(a.operation))}</td>
        <td class="muted">${esc(auditDetail(a))}</td><td class="muted">${esc((a.changed_fields || []).join(', '))}</td></tr>`).join('')}</tbody></table>`
      : '<p class="muted">Nenhum registro no período.</p>';
  }
  el.addEventListener('click', (ev) => {
    const tr = ev.target.closest('tr[data-id]');
    if (!tr) return;
    const a = rows.find((r) => String(r.id) === tr.dataset.id);
    dialog(`<div class="row"><h2 style="margin:0">${esc(opLabel(a.operation))}</h2><span class="spacer"></span><button data-close>Fechar</button></div>
      <p>${fmtDateTime(a.happened_at)} — <b>${esc(a.actor_name || 'Sistema')}</b></p>
      <div class="grid two"><div><h2>Antes</h2><pre style="white-space:pre-wrap;font-size:12px">${esc(JSON.stringify(a.old_data, null, 2) || '—')}</pre></div>
      <div><h2>Depois</h2><pre style="white-space:pre-wrap;font-size:12px">${esc(JSON.stringify(a.new_data, null, 2) || '—')}</pre></div></div>`);
  });
  await load();
  return { refresh: load };
}

function auditDetail(a) {
  const r = a.new_data || a.old_data || {};
  switch (a.table_name) {
    case 'sales': return `Venda #${r.number}`;
    case 'sale_items': return `Item: ${r.quantity}× ${brl(r.unit_price)}`;
    case 'products': return r.name;
    case 'product_units': return `IMEI ${r.imei}`;
    case 'stock_movements': return `${r.quantity > 0 ? '+' : ''}${r.quantity} ${r.notes ? '· ' + r.notes : ''}`;
    case 'expenses': return `${r.description} · ${brl(r.amount)}`;
    case 'customers': return r.name;
    case 'monthly_goals': return `${monthLabel(String(r.month).slice(0, 7))} · ${r.sales_target ?? '—'} vendas · ${r.revenue_target != null ? brl(r.revenue_target) : '—'}`;
    default: return '';
  }
}

// ---------------------------------------------------------------------
// Início
// ---------------------------------------------------------------------
window.addEventListener('hashchange', () => { if (state.me) route(); });

sb.auth.onAuthStateChange((event, session) => {
  state.session = session;
  if (event === 'SIGNED_OUT') location.replace(location.pathname);
  if (event === 'PASSWORD_RECOVERY') { state.needPassword = true; setTimeout(renderSetPassword, 0); }
});

(async () => {
  if (SUPABASE_URL.includes('SEU-PROJETO') || SUPABASE_ANON_KEY.startsWith('COLE-AQUI')) {
    $('#app').innerHTML = '<div class="login"><div class="card"><h1>Configuração pendente</h1><p>Preencha <code>config.js</code> com a URL e a chave do seu projeto Supabase.</p></div></div>';
    return;
  }
  const { data } = await sb.auth.getSession();
  state.session = data.session;
  afterAuth();
})();
