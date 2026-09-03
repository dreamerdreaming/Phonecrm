/* app.js — Phone CRM
   All state lives in memory + IndexedDB (db.js) + localStorage (prefs only).
   No network calls are made by this file. */

(function () {
  'use strict';

  /* ============================= Constants ============================= */

  const LEAD_STAGES = [
    { key: 'cold', label: 'Cold Lead', color: '#4d6da3' },
    { key: 'warm', label: 'Warm Lead', color: '#c9932b' },
    { key: 'hot', label: 'Hot Lead', color: '#c2483a' },
  ];

  const ORDER_STAGES = [
    { key: 'new', label: 'New Order', color: '#6d6de0' },
    { key: 'payment_pending', label: 'Payment Pending', color: '#c9932b' },
    { key: 'in_production', label: 'In Production', color: '#3d7fd9' },
    { key: 'production_complete', label: 'Production Complete', color: '#2e8b57' },
    { key: 'shipped', label: 'Shipped', color: '#8a5cd9' },
    { key: 'complete', label: 'Order Complete', color: '#1f9d55' },
  ];

  const CALL_OUTCOMES = [
    { key: 'answered', label: 'Answered' },
    { key: 'missed', label: 'Missed' },
    { key: 'voicemail', label: 'Left voicemail' },
    { key: 'follow_up', label: 'Needs follow-up' },
  ];

  const PROFILE_COLORS = ['#c96f1f', '#4d6da3', '#2e8b57', '#8a5cd9', '#c2483a', '#c9932b', '#3d7fd9', '#1c2430'];

  const CURRENCY = 'INR';
  const LOCALE = 'en-IN';

  const LS_THEME = 'phonecrm_theme';
  const LS_ACTIVE_PROFILE = 'phonecrm_active_profile';

  const REMINDER_CHECK_INTERVAL_MS = 60 * 1000; // check every minute while app is open

  /* ============================== State ================================ */

  const state = {
    profiles: [],
    currentProfileId: null,
    customers: [],
    view: 'dashboard',
    filterTab: 'all',
    search: '',
    kanbanBoard: 'leads',
    charts: {},
    notifiedReminderIds: new Set(),
  };

  /* ============================== Utils ================================= */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.from((root || document).querySelectorAll(sel)); }

  function escapeHtml(str) {
    return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function formatMoney(n) {
    const v = Number(n) || 0;
    try {
      return new Intl.NumberFormat(LOCALE, { style: 'currency', currency: CURRENCY, maximumFractionDigits: 0 }).format(v);
    } catch (e) {
      return '₹' + v.toFixed(0);
    }
  }

  function formatDate(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString(LOCALE, { day: '2-digit', month: 'short', year: 'numeric' });
  }

  function formatDateTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleString(LOCALE, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  function toInputDate(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function toInputDateTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function leadStage(key) { return LEAD_STAGES.find((s) => s.key === key) || LEAD_STAGES[0]; }
  function orderStage(key) { return ORDER_STAGES.find((s) => s.key === key) || ORDER_STAGES[0]; }

  function digitsOnly(phone) { return String(phone || '').replace(/[^\d]/g, ''); }

  function debounce(fn, ms) {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  }

  function toast(msg, type) {
    const stack = $('#toastStack');
    if (!stack) return;
    const el = document.createElement('div');
    el.className = 'toast' + (type ? ' ' + type : '');
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; }, 2200);
    setTimeout(() => el.remove(), 2600);
  }

  /* ============================ Init flow =============================== */

  document.addEventListener('DOMContentLoaded', init);

  async function init() {
    applyStoredTheme();
    bindStaticEvents();
    registerServiceWorker();

    await ensureAtLeastOneProfile();
    restoreActiveProfile();
    await loadCustomersForActiveProfile();

    renderProfileChip();
    setView('dashboard');
    renderAll();

    checkReminders();
    setInterval(checkReminders, REMINDER_CHECK_INTERVAL_MS);

    handleIncomingShare();
  }

  /* ===================== Share-to-CRM (Android share sheet) ===================== */
  /* When someone shares a WhatsApp contact/message to Phone CRM (installed as a PWA
     on Android), the service worker stashes the raw shared data and redirects here
     with ?shared=1. We read it, parse out a name/phone, and open a pre-filled
     Add Customer form so the person can review before saving — nothing is ever
     auto-saved without a look first. */

  async function handleIncomingShare() {
    if (!location.search.includes('shared=1')) return;
    history.replaceState(null, '', location.pathname);

    if (!('caches' in window)) return;
    try {
      const cache = await caches.open('phonecrm-share-inbox');
      const res = await cache.match('/__shared-payload');
      if (!res) return;
      const payload = await res.json();
      await cache.delete('/__shared-payload');

      const parsed = parseSharedPayload(payload);
      if (!parsed.name && !parsed.phone) {
        toast("Shared, but couldn't find a name or number in it — fill it in manually", 'error');
        openCustomerModal(null);
        return;
      }
      toast('Contact captured from share — check the details and save', 'success');
      openCustomerModal(null, parsed);
    } catch (err) {
      /* nothing shared, or the cache entry expired — silently ignore */
    }
  }

  /** Best-effort extraction of a name + phone number from whatever got shared:
   *  a vCard file (from "Share Contact"), plain shared text, or a wa.me URL. */
  function parseSharedPayload(payload) {
    let name = '';
    let phone = '';

    if (payload.fileText && /BEGIN:VCARD/i.test(payload.fileText)) {
      const fn = payload.fileText.match(/^FN:(.+)$/mi);
      if (fn) name = fn[1].trim();
      if (!name) {
        const n = payload.fileText.match(/^N:([^;\r\n]*);([^;\r\n]*)/mi);
        if (n) name = [n[2], n[1]].filter(Boolean).join(' ').trim();
      }
      const tel = payload.fileText.match(/^TEL[^:]*:([+\d][\d\s\-().]*\d)/mi);
      if (tel) phone = tel[1].trim();
    }

    const looseSource = [payload.text, payload.url, payload.title].filter(Boolean).join('\n');

    if (!phone) {
      const wa = looseSource.match(/wa\.me\/(\d{6,15})/i);
      if (wa) phone = '+' + wa[1];
    }
    if (!phone) {
      const num = looseSource.match(/(\+?\d[\d\s\-().]{6,}\d)/);
      if (num) phone = num[1].trim();
    }

    if (!name) {
      name = (payload.title || '').trim();
    }
    if (!name && payload.text) {
      const withoutPhone = phone ? payload.text.split(phone).join(' ') : payload.text;
      const firstLine = withoutPhone.split(/\r?\n/).map((l) => l.trim()).find((l) => l && /[a-zA-Z]/.test(l));
      if (firstLine) name = firstLine.replace(/[:\-–,]+$/, '').trim().slice(0, 60);
    }

    return { name, phone };
  }

  /** Reads the clipboard (user-gesture triggered) and runs it through the same
   *  parser — the cross-platform equivalent of the Android share sheet, since
   *  iOS Safari has no Web Share Target support for home-screen apps. */
  async function pasteFromClipboard() {
    if (!navigator.clipboard || !navigator.clipboard.readText) {
      toast('Clipboard access is not supported in this browser', 'error');
      return;
    }
    try {
      const text = await navigator.clipboard.readText();
      if (!text || !text.trim()) { toast('Clipboard is empty'); return; }
      const parsed = parseSharedPayload({ text });
      if (!parsed.name && !parsed.phone) {
        toast("Couldn't find a name or number in the clipboard text", 'error');
        return;
      }
      const nameField = $('#f_name');
      const phoneField = $('#f_phone');
      if (nameField && parsed.name && !nameField.value.trim()) nameField.value = parsed.name;
      if (phoneField && parsed.phone && !phoneField.value.trim()) phoneField.value = parsed.phone;
      toast('Pasted from clipboard', 'success');
    } catch (err) {
      toast('Clipboard permission was blocked', 'error');
    }
  }

  async function ensureAtLeastOneProfile() {
    state.profiles = await DB.getProfiles();
    if (state.profiles.length === 0) {
      const p = await DB.addProfile({ name: 'My Business', color: PROFILE_COLORS[0] });
      state.profiles.push(p);
    }
  }

  function restoreActiveProfile() {
    const stored = localStorage.getItem(LS_ACTIVE_PROFILE);
    const found = state.profiles.find((p) => p.id === stored);
    state.currentProfileId = found ? found.id : state.profiles[0].id;
  }

  async function loadCustomersForActiveProfile() {
    state.customers = await DB.getCustomersByProfile(state.currentProfileId);
  }

  /* ========================== Theme handling ============================ */

  function applyStoredTheme() {
    const stored = localStorage.getItem(LS_THEME);
    const theme = stored || (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    document.documentElement.setAttribute('data-theme', theme);
    updateThemeIcon(theme);
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem(LS_THEME, next);
    updateThemeIcon(next);
    refreshCharts();
  }

  function updateThemeIcon(theme) {
    const btn = $('#btnTheme');
    if (!btn) return;
    btn.innerHTML = theme === 'dark' ? ICONS.sun : ICONS.moon;
  }

  /* ============================== Icons ================================= */

  const ICONS = {
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M12 5v14M5 12h14"/></svg>',
    phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3 19.5 19.5 0 0 1-6-6 19.8 19.8 0 0 1-3-8.7A2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 2 .7 3a2 2 0 0 1-.4 2.1L8.1 10a16 16 0 0 0 6 6l1.2-1.2a2 2 0 0 1 2-.4c1 .3 2 .5 3 .7a2 2 0 0 1 1.7 2Z"/></svg>',
    whatsapp: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 0 0-8.6 15L2 22l5.2-1.4A10 10 0 1 0 12 2Zm0 18a8 8 0 0 1-4.1-1.1l-.3-.2-3 .8.8-2.9-.2-.3A8 8 0 1 1 12 20Zm4.4-5.9c-.2-.1-1.4-.7-1.6-.8-.2-.1-.4-.1-.5.1l-.7.9c-.1.2-.3.2-.5.1-.7-.3-1.5-.8-2.1-1.5-.6-.6-.9-1.2-1-1.4-.1-.2 0-.4.1-.5l.4-.4c.1-.1.2-.3.2-.4.1-.1 0-.3 0-.4l-.7-1.7c-.2-.4-.4-.4-.5-.4h-.4c-.2 0-.4.1-.6.3-.6.7-.9 1.5-.8 2.4.2 1.6 1.3 3.1 1.8 3.6.5.5 1.9 1.9 3.5 2.5.9.4 1.5.4 2 .3.6-.1 1.4-.6 1.6-1.1.2-.5.2-.9.1-1z"/></svg>',
    history: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 3v5h5"/><path d="M3.05 13A9 9 0 1 0 6 5.3L3 8"/><path d="M12 7v5l4 2"/></svg>',
    invoice: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M9 13h6M9 17h6M9 9h1"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0-1 14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2L4 6"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a2 2 0 0 0 3.4 0"/></svg>',
    dashboard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/></svg>',
    users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/></svg>',
    board: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18M15 3v18"/></svg>',
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v12m0 0 4-4m-4 4-4-4M4 21h16"/></svg>',
    upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 21V9m0 0 4 4m-4-4-4 4M4 3h16"/></svg>',
  };

  /* =========================== Data helpers ============================== */

  function activeProfile() { return state.profiles.find((p) => p.id === state.currentProfileId); }

  function computeCounts(list) {
    const totalRevenue = list.reduce((sum, c) => sum + (c.orderStatus === 'complete' ? Number(c.amount) || 0 : 0), 0);
    const pipelineRevenue = list.reduce((sum, c) => sum + (Number(c.amount) || 0), 0);
    return {
      total: list.length,
      hot: list.filter((c) => c.leadStatus === 'hot').length,
      activeOrders: list.filter((c) => c.orderStatus !== 'new' && c.orderStatus !== 'complete').length,
      completed: list.filter((c) => c.orderStatus === 'complete').length,
      remindersDue: list.filter((c) => c.reminderDate && !c.reminderDone && c.reminderDate <= Date.now()).length,
      totalRevenue,
      pipelineRevenue,
    };
  }

  function isLeadOnly(c) { return c.orderStatus === 'new'; }
  function isActiveOrder(c) { return c.orderStatus !== 'new' && c.orderStatus !== 'complete'; }
  function isCompleted(c) { return c.orderStatus === 'complete'; }
  function hasOpenReminder(c) { return !!(c.reminderDate && !c.reminderDone); }

  function matchesSearch(c, q) {
    if (!q) return true;
    const hay = [c.name, c.phone, c.email, c.company, ...(c.tags || [])].join(' ').toLowerCase();
    return hay.includes(q.toLowerCase());
  }

  function getFilteredCustomers() {
    let list = state.customers.slice();
    switch (state.filterTab) {
      case 'leads': list = list.filter(isLeadOnly); break;
      case 'orders': list = list.filter(isActiveOrder); break;
      case 'completed': list = list.filter(isCompleted); break;
      case 'reminders': list = list.filter(hasOpenReminder); break;
      default: break;
    }
    if (state.search) list = list.filter((c) => matchesSearch(c, state.search));
    return list;
  }

  /* =============================== Views ================================= */

  function setView(view) {
    state.view = view;
    $all('.view').forEach((el) => el.classList.add('hidden'));
    const el = $('#view-' + view);
    if (el) el.classList.remove('hidden');
    $all('.bottom-nav button').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    $('#fabAdd').classList.toggle('hidden', view === 'dashboard' || view === 'settings');
    $('#pageTitle').textContent = {
      dashboard: 'Phone CRM',
      customers: 'Customers',
      board: 'Pipeline Board',
      settings: 'Settings',
    }[view] || 'Phone CRM';

    if (view === 'dashboard') renderDashboard();
    if (view === 'customers') renderCustomersView();
    if (view === 'board') renderKanban();
    if (view === 'settings') renderSettingsView();
  }

  function renderAll() {
    renderDashboard();
    renderCustomersView();
    renderKanban();
    renderSettingsView();
  }

  function renderProfileChip() {
    const p = activeProfile();
    if (!p) return;
    const avatar = $('#profileAvatar');
    avatar.textContent = p.avatar || p.name.charAt(0).toUpperCase();
    avatar.style.background = p.color || PROFILE_COLORS[0];
    $('#profileNameLabel').textContent = p.name;
  }

  /* --------------------------- Dashboard view ---------------------------- */

  function renderDashboard() {
    const counts = computeCounts(state.customers);
    const wrap = $('#dashCards');
    wrap.innerHTML = `
      <div class="dash-card"><div class="label">Total customers</div><div class="value mono">${counts.total}</div></div>
      <div class="dash-card"><div class="label">Hot leads</div><div class="value mono hot">${counts.hot}</div></div>
      <div class="dash-card"><div class="label">Active orders</div><div class="value mono accent">${counts.activeOrders}</div></div>
      <div class="dash-card"><div class="label">Completed orders</div><div class="value mono good">${counts.completed}</div></div>
      <div class="dash-card"><div class="label">Revenue (completed)</div><div class="value mono good">${formatMoney(counts.totalRevenue)}</div></div>
      <div class="dash-card"><div class="label">Pipeline value</div><div class="value mono accent">${formatMoney(counts.pipelineRevenue)}</div></div>
      <div class="dash-card"><div class="label">Reminders due</div><div class="value mono ${counts.remindersDue ? 'hot' : ''}">${counts.remindersDue}</div></div>
      <div class="dash-card"><div class="label">Profile</div><div class="value" style="font-size:15px;">${escapeHtml(activeProfile() ? activeProfile().name : '')}</div></div>
    `;
    renderCharts();
    renderReminderBanner('#dashReminderBanner');
  }

  function renderCharts() {
    if (typeof Chart === 'undefined') return;
    const list = state.customers;
    const styles = getComputedStyle(document.documentElement);
    const inkSoft = styles.getPropertyValue('--ink-soft').trim() || '#666';
    const gridColor = document.documentElement.getAttribute('data-theme') === 'dark' ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.06)';

    Chart.defaults.font.family = "'Inter', sans-serif";
    Chart.defaults.color = inkSoft;

    // Lead funnel
    const leadCounts = LEAD_STAGES.map((s) => list.filter((c) => c.leadStatus === s.key).length);
    buildChart('leadChart', 'bar', {
      labels: LEAD_STAGES.map((s) => s.label),
      datasets: [{ data: leadCounts, backgroundColor: LEAD_STAGES.map((s) => s.color), borderRadius: 6, maxBarThickness: 46 }],
    }, { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: gridColor } }, x: { grid: { display: false } } } });

    // Order pipeline
    const orderCounts = ORDER_STAGES.map((s) => list.filter((c) => c.orderStatus === s.key).length);
    buildChart('orderChart', 'bar', {
      labels: ORDER_STAGES.map((s) => s.label),
      datasets: [{ data: orderCounts, backgroundColor: ORDER_STAGES.map((s) => s.color), borderRadius: 6, maxBarThickness: 34 }],
    }, {
      indexAxis: 'y',
      plugins: { legend: { display: false } },
      scales: { x: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: gridColor } }, y: { grid: { display: false } } },
    });

    // Revenue by order status (only counts amount where status set)
    const revenueByStage = ORDER_STAGES.map((s) => list.filter((c) => c.orderStatus === s.key).reduce((sum, c) => sum + (Number(c.amount) || 0), 0));
    buildChart('revenueChart', 'doughnut', {
      labels: ORDER_STAGES.map((s) => s.label),
      datasets: [{ data: revenueByStage, backgroundColor: ORDER_STAGES.map((s) => s.color) }],
    }, { plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10.5 } } } } });
  }

  function buildChart(canvasId, type, data, options) {
    const canvas = $('#' + canvasId);
    if (!canvas) return;
    if (state.charts[canvasId]) state.charts[canvasId].destroy();
    state.charts[canvasId] = new Chart(canvas.getContext('2d'), { type, data, options: Object.assign({ responsive: true, maintainAspectRatio: false }, options) });
  }

  function refreshCharts() { if (state.view === 'dashboard') renderCharts(); }

  /* --------------------------- Reminders banner --------------------------- */

  function renderReminderBanner(targetSelector) {
    const target = $(targetSelector);
    if (!target) return;
    const due = state.customers.filter((c) => c.reminderDate && !c.reminderDone && c.reminderDate <= Date.now());
    if (due.length === 0) { target.innerHTML = ''; return; }
    const permBtn = (window.Notification && Notification.permission === 'default')
      ? `<button class="btn btn-ghost btn-sm" id="btnEnableNotif">Enable alerts</button>` : '';
    target.innerHTML = `
      <div class="reminder-banner">
        <span style="font-size:20px;">⏰</span>
        <div>
          <strong>${due.length} reminder${due.length > 1 ? 's' : ''} due</strong>
          <p>${escapeHtml(due.slice(0, 3).map((c) => c.name).join(', '))}${due.length > 3 ? ' and more' : ''} — open Customers → Reminders to review.</p>
        </div>
        ${permBtn}
      </div>`;
    const btn = $('#btnEnableNotif', target);
    if (btn) btn.addEventListener('click', requestNotificationPermission);
  }

  /* --------------------------- Customers view ----------------------------- */

  function renderCustomersView() {
    renderReminderBanner('#listReminderBanner');
    renderFilterTabs();
    const list = getFilteredCustomers();
    const el = $('#customerList');
    if (list.length === 0) {
      el.innerHTML = `
        <div class="empty-state">
          <div class="glyph">🗂️</div>
          <h3>No customers here yet</h3>
          <p>Tap the + button to add your first contact.</p>
        </div>`;
      return;
    }
    el.innerHTML = list.map(customerCardHtml).join('');
  }

  function renderFilterTabs() {
    const tabs = [
      { key: 'all', label: 'All', count: state.customers.length },
      { key: 'leads', label: 'Leads', count: state.customers.filter(isLeadOnly).length },
      { key: 'orders', label: 'Orders', count: state.customers.filter(isActiveOrder).length },
      { key: 'completed', label: 'Completed', count: state.customers.filter(isCompleted).length },
      { key: 'reminders', label: 'Reminders', count: state.customers.filter(hasOpenReminder).length },
    ];
    $('#filterTabs').innerHTML = tabs.map((t) => `
      <button class="filter-tab ${state.filterTab === t.key ? 'active' : ''}" data-filter="${t.key}">
        ${t.label}<span class="count">${t.count}</span>
      </button>`).join('');
  }

  function customerCardHtml(c) {
    const ls = leadStage(c.leadStatus);
    const os = orderStage(c.orderStatus);
    const tags = (c.tags || []).slice(0, 4).map((t) => `<span class="badge tag">#${escapeHtml(t)}</span>`).join('');
    const reminderNote = c.reminderDate ? `<span class="card-row">${ICONS.bell.replace('viewBox', 'width="12" height="12" viewBox')} ${c.reminderDone ? 'Reminder done' : 'Reminder ' + formatDateTime(c.reminderDate)}</span>` : '';
    return `
    <div class="customer-card" data-id="${c.id}">
      <span class="stamp" style="background:${ls.color}">${ls.label.replace(' Lead', '')}</span>
      <div class="card-top" data-action="edit">
        <div>
          <h4>${escapeHtml(c.name || 'Unnamed')}</h4>
          <div class="company">${escapeHtml(c.company || '')}</div>
        </div>
      </div>
      <div class="card-meta">
        <span class="badge dot lead-${c.leadStatus}">${ls.label}</span>
        <span class="badge" style="color:${os.color}">${os.label}</span>
        ${Number(c.amount) ? `<span class="badge amount">${formatMoney(c.amount)}</span>` : ''}
        ${tags}
      </div>
      <div class="card-row"><span class="phone mono">${escapeHtml(c.phone || 'No phone')}</span></div>
      ${reminderNote}
      <div class="card-actions">
        <a class="chip-btn" href="tel:${digitsOnly(c.phone)}">${ICONS.phone} Call</a>
        <button class="chip-btn whatsapp" data-action="whatsapp">${ICONS.whatsapp} WhatsApp</button>
        <button class="chip-btn" data-action="history">${ICONS.history} Calls</button>
        <button class="chip-btn" data-action="invoice">${ICONS.invoice} Invoice</button>
        <button class="chip-btn" data-action="edit">${ICONS.edit} Edit</button>
        <button class="chip-btn danger" data-action="delete">${ICONS.trash} Delete</button>
      </div>
    </div>`;
  }

  /* ------------------------------ Kanban ---------------------------------- */

  function renderKanban() {
    const stages = state.kanbanBoard === 'leads' ? LEAD_STAGES : ORDER_STAGES;
    const field = state.kanbanBoard === 'leads' ? 'leadStatus' : 'orderStatus';
    const list = state.search ? state.customers.filter((c) => matchesSearch(c, state.search)) : state.customers;

    $('#kanbanBoard').innerHTML = stages.map((stage) => {
      const cards = list.filter((c) => c[field] === stage.key);
      return `
        <div class="kanban-col" data-stage="${stage.key}">
          <div class="kanban-col-head">
            <span class="dot" style="background:${stage.color}"></span>
            <h4>${stage.label}</h4>
            <span class="count">${cards.length}</span>
          </div>
          <div class="kanban-cards" data-stage="${stage.key}">
            ${cards.map(kanbanCardHtml).join('')}
          </div>
        </div>`;
    }).join('');

    initKanbanDrag();
  }

  function kanbanCardHtml(c) {
    return `
      <div class="kanban-card" data-id="${c.id}">
        <h5>${escapeHtml(c.name || 'Unnamed')}</h5>
        <div class="sub">${escapeHtml(c.company || c.phone || '')}</div>
        ${Number(c.amount) ? `<div class="amt">${formatMoney(c.amount)}</div>` : ''}
      </div>`;
  }

  /* ------------------------- Pointer-based drag/drop ----------------------- */
  /* HTML5 dragover/drop doesn't work reliably on touch devices, so kanban
     drag is implemented with pointer events, which work for mouse, touch and pen. */

  function initKanbanDrag() {
    $all('.kanban-card').forEach((cardEl) => {
      cardEl.addEventListener('pointerdown', onCardPointerDown);
    });
  }

  let dragCtx = null;

  function onCardPointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    const cardEl = e.currentTarget;
    const id = cardEl.dataset.id;
    const rect = cardEl.getBoundingClientRect();

    dragCtx = {
      id,
      cardEl,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      ghost: null,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
      width: rect.width,
      lastCol: null,
    };

    window.addEventListener('pointermove', onCardPointerMove);
    window.addEventListener('pointerup', onCardPointerUp, { once: true });
  }

  function onCardPointerMove(e) {
    if (!dragCtx) return;
    const dx = e.clientX - dragCtx.startX;
    const dy = e.clientY - dragCtx.startY;

    if (!dragCtx.moved && Math.hypot(dx, dy) > 8) {
      dragCtx.moved = true;
      dragCtx.cardEl.classList.add('dragging');
      const ghost = dragCtx.cardEl.cloneNode(true);
      ghost.classList.remove('dragging');
      ghost.classList.add('drag-ghost');
      ghost.style.width = dragCtx.width + 'px';
      document.body.appendChild(ghost);
      dragCtx.ghost = ghost;
    }

    if (dragCtx.moved && dragCtx.ghost) {
      dragCtx.ghost.style.left = (e.clientX - dragCtx.offsetX) + 'px';
      dragCtx.ghost.style.top = (e.clientY - dragCtx.offsetY) + 'px';

      $all('.kanban-col').forEach((col) => col.classList.remove('drop-hover'));
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const col = el && el.closest ? el.closest('.kanban-col') : null;
      dragCtx.lastCol = col;
      if (col) col.classList.add('drop-hover');
    }
  }

  async function onCardPointerUp() {
    window.removeEventListener('pointermove', onCardPointerMove);
    if (!dragCtx) return;
    const ctx = dragCtx;
    dragCtx = null;

    $all('.kanban-col').forEach((col) => col.classList.remove('drop-hover'));
    if (ctx.ghost) ctx.ghost.remove();
    ctx.cardEl.classList.remove('dragging');

    if (ctx.moved && ctx.lastCol) {
      const newStage = ctx.lastCol.dataset.stage;
      await moveCardToStage(ctx.id, newStage);
    } else if (!ctx.moved) {
      openCustomerModal(ctx.id);
    }
  }

  async function moveCardToStage(customerId, newStage) {
    const c = state.customers.find((x) => x.id === customerId);
    if (!c) return;
    const field = state.kanbanBoard === 'leads' ? 'leadStatus' : 'orderStatus';
    if (c[field] === newStage) return;
    c[field] = newStage;
    await DB.updateCustomer(c);
    toast(`${c.name} moved to ${state.kanbanBoard === 'leads' ? leadStage(newStage).label : orderStage(newStage).label}`, 'success');
    renderKanban();
    renderDashboard();
    renderCustomersView();
  }

  /* ============================== Modals ================================= */

  function openModal(html) {
    const root = $('#modalRoot');
    root.innerHTML = `<div class="modal-backdrop" id="activeBackdrop"><div class="modal">${html}</div></div>`;
    root.querySelector('#activeBackdrop').addEventListener('click', (e) => {
      if (e.target.id === 'activeBackdrop') closeModal();
    });
    $all('[data-close-modal]', root).forEach((b) => b.addEventListener('click', closeModal));
  }

  function closeModal() { $('#modalRoot').innerHTML = ''; }

  /* --------------------------- Customer form modal ------------------------ */

  function openCustomerModal(customerId, prefill) {
    const editing = customerId ? state.customers.find((c) => c.id === customerId) : null;
    const c = editing || Object.assign({
      name: '', phone: '', email: '', company: '', leadStatus: 'cold', orderStatus: 'new',
      amount: '', notes: '', followUpDate: null, tags: [], reminderDate: null,
    }, prefill || {});

    openModal(`
      <div class="modal-head">
        <h3>${editing ? 'Edit customer' : 'Add customer'}</h3>
        ${!editing ? `<button type="button" class="btn btn-ghost btn-sm" id="btnPasteContact" title="Paste name/number copied from WhatsApp">${ICONS.upload} Paste</button>` : ''}
        <button class="icon-btn" data-close-modal>${ICONS.close}</button>
      </div>
      <form id="customerForm">
        <div class="modal-body">
          <div class="field">
            <label for="f_name">Name *</label>
            <input id="f_name" name="name" required value="${escapeHtml(c.name)}" placeholder="Customer name">
          </div>
          <div class="field-row">
            <div class="field">
              <label for="f_phone">Phone *</label>
              <input id="f_phone" name="phone" required class="mono-input" value="${escapeHtml(c.phone)}" placeholder="+91 98765 43210">
            </div>
            <div class="field">
              <label for="f_email">Email</label>
              <input id="f_email" type="email" name="email" value="${escapeHtml(c.email)}" placeholder="name@example.com">
            </div>
          </div>
          <div class="field">
            <label for="f_company">Company</label>
            <input id="f_company" name="company" value="${escapeHtml(c.company)}" placeholder="Business name">
          </div>
          <div class="field-row">
            <div class="field">
              <label for="f_lead">Lead status</label>
              <select id="f_lead" name="leadStatus">
                ${LEAD_STAGES.map((s) => `<option value="${s.key}" ${c.leadStatus === s.key ? 'selected' : ''}>${s.label}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label for="f_order">Order status</label>
              <select id="f_order" name="orderStatus">
                ${ORDER_STAGES.map((s) => `<option value="${s.key}" ${c.orderStatus === s.key ? 'selected' : ''}>${s.label}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="field-row">
            <div class="field">
              <label for="f_amount">Order amount (₹)</label>
              <input id="f_amount" type="number" min="0" step="1" name="amount" class="mono-input" value="${c.amount || ''}" placeholder="0">
            </div>
            <div class="field">
              <label for="f_followup">Follow-up date</label>
              <input id="f_followup" type="date" name="followUpDate" value="${toInputDate(c.followUpDate)}">
            </div>
          </div>
          <div class="field">
            <label for="f_reminder">Reminder (date &amp; time)</label>
            <input id="f_reminder" type="datetime-local" name="reminderDate" value="${toInputDateTime(c.reminderDate)}">
            <div class="field-hint">You'll get a browser notification when this reminder is due, while the app is open.</div>
          </div>
          <div class="field">
            <label for="f_tags">Tags (comma separated)</label>
            <input id="f_tags" name="tags" value="${escapeHtml((c.tags || []).join(', '))}" placeholder="wholesale, urgent, repeat">
          </div>
          <div class="field">
            <label for="f_notes">Notes</label>
            <textarea id="f_notes" name="notes" placeholder="Anything worth remembering...">${escapeHtml(c.notes)}</textarea>
          </div>
        </div>
        <div class="modal-foot">
          ${editing ? '<button type="button" class="btn btn-danger" id="btnDeleteFromModal">Delete</button>' : ''}
          <button type="submit" class="btn btn-accent btn-block">${editing ? 'Save changes' : 'Add customer'}</button>
        </div>
      </form>
    `);

    $('#customerForm').addEventListener('submit', (e) => submitCustomerForm(e, editing ? editing.id : null));
    if (editing) {
      $('#btnDeleteFromModal').addEventListener('click', () => confirmDeleteCustomer(editing.id));
    }
    const pasteBtn = $('#btnPasteContact');
    if (pasteBtn) pasteBtn.addEventListener('click', pasteFromClipboard);
  }

  async function submitCustomerForm(e, existingId) {
    e.preventDefault();
    const fd = new FormData(e.target);
    const tags = String(fd.get('tags') || '').split(',').map((t) => t.trim()).filter(Boolean);
    const followUpDate = fd.get('followUpDate') ? new Date(fd.get('followUpDate')).getTime() : null;
    const reminderDate = fd.get('reminderDate') ? new Date(fd.get('reminderDate')).getTime() : null;

    const payload = {
      profileId: state.currentProfileId,
      name: String(fd.get('name') || '').trim(),
      phone: String(fd.get('phone') || '').trim(),
      email: String(fd.get('email') || '').trim(),
      company: String(fd.get('company') || '').trim(),
      leadStatus: fd.get('leadStatus'),
      orderStatus: fd.get('orderStatus'),
      amount: Number(fd.get('amount')) || 0,
      notes: String(fd.get('notes') || ''),
      followUpDate,
      tags,
      reminderDate,
    };

    if (existingId) {
      const existing = state.customers.find((c) => c.id === existingId);
      // reset the "already notified" flag if the reminder time changed
      if (existing.reminderDate !== reminderDate) payload.reminderDone = false;
      Object.assign(existing, payload);
      await DB.updateCustomer(existing);
      toast('Customer updated', 'success');
    } else {
      const record = await DB.addCustomer(Object.assign({ callHistory: [], reminderDone: false }, payload));
      state.customers.unshift(record);
      toast('Customer added', 'success');
    }

    closeModal();
    renderDashboard();
    renderCustomersView();
    renderKanban();
  }

  function confirmDeleteCustomer(id) {
    const c = state.customers.find((x) => x.id === id);
    if (!c) return;
    openModal(`
      <div class="modal-head"><h3>Delete ${escapeHtml(c.name)}?</h3><button class="icon-btn" data-close-modal>${ICONS.close}</button></div>
      <div class="modal-body"><p>This removes the customer and their call history for good. This can't be undone.</p></div>
      <div class="modal-foot">
        <button class="btn btn-ghost" data-close-modal>Cancel</button>
        <button class="btn btn-danger btn-block" id="btnConfirmDelete">Delete customer</button>
      </div>
    `);
    $('#btnConfirmDelete').addEventListener('click', async () => {
      await DB.deleteCustomer(id);
      state.customers = state.customers.filter((x) => x.id !== id);
      closeModal();
      toast('Customer deleted');
      renderDashboard();
      renderCustomersView();
      renderKanban();
    });
  }

  /* ---------------------------- Call history modal ------------------------- */

  function openCallHistoryModal(customerId) {
    const c = state.customers.find((x) => x.id === customerId);
    if (!c) return;
    const calls = (c.callHistory || []).slice().sort((a, b) => b.date - a.date);

    openModal(`
      <div class="modal-head">
        <h3>Calls with ${escapeHtml(c.name)}</h3>
        <button class="icon-btn" data-close-modal>${ICONS.close}</button>
      </div>
      <div class="modal-body">
        <div class="call-log" id="callLog">
          ${calls.length ? calls.map(callEntryHtml).join('') : '<p style="color:var(--ink-soft);font-size:13px;">No calls logged yet.</p>'}
        </div>
        <div class="section-title">Log a new call</div>
        <form id="callForm">
          <div class="field-row">
            <div class="field">
              <label for="cf_date">Date &amp; time</label>
              <input id="cf_date" type="datetime-local" name="date" value="${toInputDateTime(Date.now())}" required>
            </div>
            <div class="field">
              <label for="cf_outcome">Outcome</label>
              <select id="cf_outcome" name="outcome">
                ${CALL_OUTCOMES.map((o) => `<option value="${o.key}">${o.label}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="field">
            <label for="cf_note">Note</label>
            <textarea id="cf_note" name="note" placeholder="What was discussed?"></textarea>
          </div>
          <button type="submit" class="btn btn-accent btn-block">Save call</button>
        </form>
      </div>
    `);

    $('#callForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const entry = {
        id: DB.uid('call'),
        date: new Date(fd.get('date')).getTime(),
        outcome: fd.get('outcome'),
        note: String(fd.get('note') || ''),
      };
      c.callHistory = c.callHistory || [];
      c.callHistory.push(entry);
      await DB.updateCustomer(c);
      toast('Call logged', 'success');
      openCallHistoryModal(customerId); // re-render with new entry
      renderCustomersView();
    });
  }

  function callEntryHtml(call) {
    const o = CALL_OUTCOMES.find((x) => x.key === call.outcome) || CALL_OUTCOMES[0];
    return `
      <div class="call-entry">
        <div class="top"><span class="outcome ${o.key}">${o.label}</span><span class="date mono">${formatDateTime(call.date)}</span></div>
        ${call.note ? `<div class="note">${escapeHtml(call.note)}</div>` : ''}
      </div>`;
  }

  /* ------------------------------ Profile modal ---------------------------- */

  function openProfileModal() {
    openModal(`
      <div class="modal-head"><h3>Profiles</h3><button class="icon-btn" data-close-modal>${ICONS.close}</button></div>
      <div class="modal-body">
        <p style="font-size:12.5px;color:var(--ink-soft);margin-bottom:10px;">Each profile keeps its own separate set of customers, all stored on this device.</p>
        <div class="profile-list" id="profileListWrap"></div>
        <div class="section-title">Add a new profile</div>
        <form id="newProfileForm">
          <div class="field">
            <label for="np_name">Profile name</label>
            <input id="np_name" name="name" required placeholder="e.g. Retail Shop, Freelance">
          </div>
          <div class="field">
            <label>Color</label>
            <div class="swatches" id="npSwatches">
              ${PROFILE_COLORS.map((col, i) => `<span class="swatch ${i === 0 ? 'selected' : ''}" style="background:${col}" data-color="${col}"></span>`).join('')}
            </div>
          </div>
          <button type="submit" class="btn btn-accent btn-block">Add profile</button>
        </form>
      </div>
    `);
    renderProfileListInModal();

    let chosenColor = PROFILE_COLORS[0];
    $all('#npSwatches .swatch').forEach((sw) => sw.addEventListener('click', () => {
      $all('#npSwatches .swatch').forEach((s) => s.classList.remove('selected'));
      sw.classList.add('selected');
      chosenColor = sw.dataset.color;
    }));

    $('#newProfileForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('#np_name').value.trim();
      if (!name) return;
      const p = await DB.addProfile({ name, color: chosenColor });
      state.profiles.push(p);
      $('#np_name').value = '';
      renderProfileListInModal();
      toast('Profile added', 'success');
    });
  }

  function renderProfileListInModal() {
    const wrap = $('#profileListWrap');
    if (!wrap) return;
    wrap.innerHTML = state.profiles.map((p) => `
      <div class="profile-row ${p.id === state.currentProfileId ? 'active' : ''}" data-id="${p.id}">
        <span class="avatar" style="background:${p.color}">${p.avatar || p.name.charAt(0).toUpperCase()}</span>
        <div class="info">
          <div class="name">${escapeHtml(p.name)}</div>
          <div class="sub">${p.id === state.currentProfileId ? 'Active' : 'Tap to switch'}</div>
        </div>
        <div class="row-actions">
          <button class="icon-btn" data-action="rename" title="Rename">${ICONS.edit}</button>
          ${state.profiles.length > 1 ? `<button class="icon-btn" data-action="delete" title="Delete">${ICONS.trash}</button>` : ''}
        </div>
      </div>
    `).join('');

    $all('.profile-row', wrap).forEach((row) => {
      const id = row.dataset.id;
      row.addEventListener('click', (e) => {
        if (e.target.closest('[data-action]')) return;
        switchProfile(id);
        closeModal();
      });
      row.querySelector('[data-action="rename"]').addEventListener('click', (e) => {
        e.stopPropagation();
        renameProfilePrompt(id);
      });
      const delBtn = row.querySelector('[data-action="delete"]');
      if (delBtn) delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteProfileConfirm(id);
      });
    });
  }

  async function switchProfile(id) {
    if (id === state.currentProfileId) return;
    state.currentProfileId = id;
    localStorage.setItem(LS_ACTIVE_PROFILE, id);
    await loadCustomersForActiveProfile();
    renderProfileChip();
    renderAll();
    toast(`Switched to ${activeProfile().name}`);
  }

  function renameProfilePrompt(id) {
    const p = state.profiles.find((x) => x.id === id);
    const name = window.prompt('Rename profile', p.name);
    if (!name || !name.trim()) return;
    p.name = name.trim();
    p.avatar = p.name.charAt(0).toUpperCase();
    DB.updateProfile(p).then(() => {
      renderProfileListInModal();
      renderProfileChip();
      toast('Profile renamed');
    });
  }

  function deleteProfileConfirm(id) {
    const p = state.profiles.find((x) => x.id === id);
    if (!window.confirm(`Delete profile "${p.name}" and all of its customers? This can't be undone.`)) return;
    DB.deleteProfile(id).then(async () => {
      state.profiles = state.profiles.filter((x) => x.id !== id);
      if (state.currentProfileId === id) {
        state.currentProfileId = state.profiles[0].id;
        localStorage.setItem(LS_ACTIVE_PROFILE, state.currentProfileId);
        await loadCustomersForActiveProfile();
        renderProfileChip();
        renderAll();
      }
      renderProfileListInModal();
      toast('Profile deleted');
    });
  }

  /* ============================ Settings view ============================= */

  function renderSettingsView() {
    const p = activeProfile();
    const notifPerm = window.Notification ? Notification.permission : 'unsupported';
    $('#view-settings').innerHTML = `
      <div class="section-title">Profile</div>
      <div class="dash-card" style="margin-bottom:16px;display:flex;align-items:center;gap:12px;">
        <span class="avatar" style="width:44px;height:44px;border-radius:50%;display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;font-family:var(--font-display);background:${p.color}">${p.avatar || p.name.charAt(0).toUpperCase()}</span>
        <div style="flex:1;">
          <div style="font-weight:700;">${escapeHtml(p.name)}</div>
          <div style="font-size:12px;color:var(--ink-soft);">${state.customers.length} customers on this device</div>
        </div>
        <button class="btn btn-ghost btn-sm" id="btnManageProfiles">Manage</button>
      </div>

      <div class="section-title">Appearance</div>
      <div class="dash-card" style="margin-bottom:16px;display:flex;align-items:center;justify-content:space-between;">
        <div>
          <div style="font-weight:700;font-size:14px;">Dark mode</div>
          <div style="font-size:12px;color:var(--ink-soft);">Saved to this device</div>
        </div>
        <button class="icon-btn" style="background:var(--brand-tint);color:var(--brand);" id="btnThemeSettings">${document.documentElement.getAttribute('data-theme') === 'dark' ? ICONS.sun : ICONS.moon}</button>
      </div>

      <div class="section-title">Notifications</div>
      <div class="dash-card" style="margin-bottom:16px;">
        <div style="font-size:12.5px;color:var(--ink-soft);margin-bottom:8px;">
          Status: <strong style="color:var(--ink);">${notifPerm}</strong>. Phone CRM checks reminders every minute while the app is open and can show a browser notification when one is due.
        </div>
        ${notifPerm !== 'granted' && notifPerm !== 'unsupported' ? '<button class="btn btn-accent btn-sm" id="btnEnableNotifSettings">Enable browser notifications</button>' : ''}
      </div>

      <div class="section-title">Backup</div>
      <div class="dash-card" style="margin-bottom:16px;">
        <p style="font-size:12.5px;color:var(--ink-soft);margin-bottom:10px;">Export everything to a JSON file you control, or restore from a previous export. Nothing ever leaves your device automatically.</p>
        <div class="two-col">
          <button class="btn btn-primary btn-sm" id="btnExportSettings">${ICONS.download} Export backup</button>
          <button class="btn btn-ghost btn-sm" id="btnImportSettings">${ICONS.upload} Import backup</button>
        </div>
      </div>

      <div class="section-title">Danger zone</div>
      <div class="dash-card" style="margin-bottom:16px;">
        <button class="btn btn-danger btn-block btn-sm" id="btnWipeAll">Erase all local data</button>
      </div>

      <div class="section-title">About</div>
      <div class="dash-card" style="font-size:12.5px;color:var(--ink-soft);line-height:1.6;">
        Phone CRM v1.0 — a fully offline customer &amp; order tracker. All records are stored only in this browser's IndexedDB on this device. There is no server and nothing is ever uploaded.
      </div>
    `;

    $('#btnManageProfiles').addEventListener('click', openProfileModal);
    $('#btnThemeSettings').addEventListener('click', toggleTheme);
    $('#btnExportSettings').addEventListener('click', exportBackup);
    $('#btnImportSettings').addEventListener('click', () => $('#importFileInput').click());
    $('#btnWipeAll').addEventListener('click', wipeAllConfirm);
    const notifBtn = $('#btnEnableNotifSettings');
    if (notifBtn) notifBtn.addEventListener('click', requestNotificationPermission);
  }

  function wipeAllConfirm() {
    if (!window.confirm('This deletes every profile and customer stored on this device. This cannot be undone. Continue?')) return;
    DB.wipeEverything().then(async () => {
      await ensureAtLeastOneProfile();
      state.currentProfileId = state.profiles[0].id;
      localStorage.setItem(LS_ACTIVE_PROFILE, state.currentProfileId);
      await loadCustomersForActiveProfile();
      renderProfileChip();
      renderAll();
      toast('All local data erased');
    });
  }

  /* ========================= Export / Import backup ======================== */

  async function exportBackup() {
    const data = await DB.exportAll();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `phone-crm-backup-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast('Backup downloaded', 'success');
  }

  function handleImportFile(file) {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const data = JSON.parse(reader.result);
        const mode = window.confirm('Click OK to MERGE this backup with your existing data, or Cancel to REPLACE everything with the backup.') ? 'merge' : 'replace';
        await DB.importAll(data, mode);
        state.profiles = await DB.getProfiles();
        if (!state.profiles.find((p) => p.id === state.currentProfileId)) {
          state.currentProfileId = state.profiles[0].id;
        }
        await loadCustomersForActiveProfile();
        renderProfileChip();
        renderAll();
        toast('Backup imported', 'success');
      } catch (err) {
        toast(err.message || 'Could not read that file', 'error');
      }
    };
    reader.readAsText(file);
  }

  /* ============================= WhatsApp / calls =========================== */

  function openWhatsApp(customer) {
    const digits = digitsOnly(customer.phone);
    if (!digits) { toast('No phone number on file', 'error'); return; }
    const text = encodeURIComponent(`Hi ${customer.name || ''}, `.trim());
    window.open(`https://wa.me/${digits}?text=${text}`, '_blank', 'noopener');
  }

  /* ================================ Invoices ================================ */

  function generateInvoice(customer) {
    if (typeof window.jspdf === 'undefined') { toast('PDF library not loaded — connect once to cache it', 'error'); return; }
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'pt', format: 'a4' });
    const profile = activeProfile();
    const marginX = 48;
    let y = 64;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(20);
    doc.text('INVOICE', marginX, y);
    doc.setFontSize(10);
    doc.setFont('helvetica', 'normal');
    doc.text(`Invoice date: ${formatDate(Date.now())}`, 400, y - 14, { align: 'left' });
    doc.text(`Reference: ${customer.id.slice(-8).toUpperCase()}`, 400, y, { align: 'left' });

    y += 20;
    doc.setDrawColor(200);
    doc.line(marginX, y, 548, y);
    y += 28;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text('From', marginX, y);
    doc.text('Bill to', 300, y);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10.5);
    y += 16;
    doc.text(profile ? profile.name : 'My Business', marginX, y);
    doc.text(customer.name || '', 300, y);
    y += 14;
    if (customer.company) { doc.text(customer.company, 300, y); y += 14; }
    doc.text(customer.phone || '', 300, y);
    y += 14;
    if (customer.email) doc.text(customer.email, 300, y);

    y += 36;
    doc.setDrawColor(230);
    doc.setFillColor(245, 245, 245);
    doc.rect(marginX, y, 500, 24, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text('Description', marginX + 10, y + 16);
    doc.text('Status', 340, y + 16);
    doc.text('Amount', 480, y + 16);
    y += 24;

    doc.setFont('helvetica', 'normal');
    const rowH = 26;
    doc.rect(marginX, y, 500, rowH);
    doc.text((customer.company ? customer.company + ' — ' : '') + 'Order', marginX + 10, y + 17);
    doc.text(orderStage(customer.orderStatus).label, 340, y + 17);
    doc.text(formatMoney(customer.amount), 480, y + 17);
    y += rowH + 20;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.text('Total', 400, y);
    doc.text(formatMoney(customer.amount), 480, y);

    if (customer.notes) {
      y += 40;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.text('Notes', marginX, y);
      y += 14;
      doc.setFont('helvetica', 'normal');
      const split = doc.splitTextToSize(customer.notes, 500);
      doc.text(split, marginX, y);
    }

    doc.setFontSize(8.5);
    doc.setTextColor(150);
    doc.text('Generated by Phone CRM — offline, on-device invoicing.', marginX, 800);

    const safeName = (customer.name || 'customer').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    doc.save(`invoice-${safeName}-${new Date().toISOString().slice(0, 10)}.pdf`);
    toast('Invoice downloaded', 'success');
  }

  /* =============================== Reminders ================================ */

  function requestNotificationPermission() {
    if (!window.Notification) { toast('Notifications are not supported in this browser', 'error'); return; }
    Notification.requestPermission().then((perm) => {
      toast(perm === 'granted' ? 'Notifications enabled' : 'Notifications blocked');
      if (state.view === 'settings') renderSettingsView();
      if (state.view === 'dashboard') renderReminderBanner('#dashReminderBanner');
    });
  }

  function checkReminders() {
    const now = Date.now();
    const due = state.customers.filter((c) => c.reminderDate && !c.reminderDone && c.reminderDate <= now);
    due.forEach((c) => {
      if (state.notifiedReminderIds.has(c.id)) return;
      state.notifiedReminderIds.add(c.id);
      if (window.Notification && Notification.permission === 'granted') {
        try {
          const n = new Notification(`Reminder: ${c.name}`, {
            body: c.notes ? c.notes.slice(0, 120) : `Follow up with ${c.name} (${c.phone})`,
            tag: c.id,
          });
          n.onclick = () => { window.focus(); openCustomerModal(c.id); };
        } catch (e) { /* notifications may be blocked at the OS level */ }
      }
    });
    if (state.view === 'dashboard') renderReminderBanner('#dashReminderBanner');
    if (state.view === 'customers') renderReminderBanner('#listReminderBanner');
  }

  /* ============================ Event delegation ============================ */

  function bindStaticEvents() {
    $('#btnTheme').addEventListener('click', toggleTheme);
    $('#profileChip').addEventListener('click', openProfileModal);
    $('#fabAdd').addEventListener('click', () => openCustomerModal(null));

    $all('.bottom-nav button').forEach((btn) => btn.addEventListener('click', () => setView(btn.dataset.view)));

    const searchHandler = debounce((val) => {
      state.search = val.trim();
      if (state.view === 'customers') renderCustomersView();
      if (state.view === 'board') renderKanban();
    }, 180);
    $('#searchInput').addEventListener('input', (e) => searchHandler(e.target.value));

    $('#filterTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.filter-tab');
      if (!btn) return;
      state.filterTab = btn.dataset.filter;
      renderCustomersView();
    });

    $('#kanbanSwitch').addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      state.kanbanBoard = btn.dataset.board;
      $all('#kanbanSwitch button').forEach((b) => b.classList.toggle('active', b === btn));
      renderKanban();
    });

    $('#customerList').addEventListener('click', (e) => {
      const actionEl = e.target.closest('[data-action]');
      const cardEl = e.target.closest('.customer-card');
      if (!cardEl) return;
      const id = cardEl.dataset.id;
      const customer = state.customers.find((c) => c.id === id);
      if (!actionEl || !customer) return;
      const action = actionEl.dataset.action;
      if (action === 'edit') openCustomerModal(id);
      else if (action === 'whatsapp') openWhatsApp(customer);
      else if (action === 'history') openCallHistoryModal(id);
      else if (action === 'invoice') generateInvoice(customer);
      else if (action === 'delete') confirmDeleteCustomer(id);
    });

    $('#importFileInput').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) handleImportFile(file);
      e.target.value = '';
    });
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => {
          /* offline-first apps still work without SW; just skip silently */
        });
      });
    }
  }
})();
