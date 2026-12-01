/* Frontend for the bank-agent v2 contract. Local demo uses the same DTOs as /api/v2. */
(function () {
  "use strict";
  var API = "/api/v2";
  var STORAGE = "bankAgentV2Demo";
  var DEMO_DAY = "2026-12-01";
  var state = {
    mode: "boot", session: null, accounts: [], transactions: [], summary: null,
    chats: [], activeChatId: null, messages: [], runs: [], payments: {},
    page: "overview", routeBack: "/overview", accountId: "acc_main",
    from: "2026-11-01", to: "2026-12-02", direction: "", counterpartyId: "",
    cursor: null, nextCursor: null, highlightedId: null, followPaused: false,
    mobileView: "bank", sidebarOpen: false, questionBusy: false, pendingText: "", composerReplaceRunId: null,
    file: null, attachmentMap: {}, recording: null, eventSource: null, lastSeq: 0, settingsBusy: false,
    activity: "", toastTimer: null, localDetail: null, error: "", mockSeqs: {}, decisionKeys: {}, expiryTimers: {},
  };
  var root = document.getElementById("app");
  var prefLabels = {
    tone: { professional: "Профессиональный", neutral: "Обычный", friendly: "Дружеский" },
    verbosity: { brief: "Коротко", detailed: "С пояснениями" }
  };
  function escapeHtml(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function rub(minor) {
    var n = Number(minor || 0) / 100;
    return n.toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " BYN";
  }
  function day(v) {
    if (!v) return "—";
    var p = String(v).slice(0, 10).split("-");
    return p.length === 3 ? p[2] + "." + p[1] + "." + p[0] : v;
  }
  function time(v) {
    if (!v) return "";
    return new Date(v).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" });
  }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0;
      return (c === "x" ? r : (r & 3 | 8)).toString(16);
    });
  }
  function toast(message) {
    var box = document.getElementById("toasts");
    if (!box) return;
    box.innerHTML = '<div class="toast">' + escapeHtml(message) + "</div>";
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () { box.innerHTML = ""; }, 3200);
  }
  function statusPill(text, cls) {
    return '<span class="status-pill ' + (cls || "") + '">' + escapeHtml(text) + "</span>";
  }
  function kv(label, value) {
    return '<div class="kv"><span class="muted">' + escapeHtml(label) + "</span><b>" + escapeHtml(value) + "</b></div>";
  }
  function field(label, input) {
    return '<label class="field">' + escapeHtml(label) + input + "</label>";
  }
  function fmtDateRange() { return day(state.from) + " — " + day(state.to); }
  function moneyFromInput(v) {
    var n = Number(String(v || "").replace(",", "."));
    return Number.isFinite(n) ? Math.round(n * 100) : 0;
  }
  function minorInput(v) { return (Number(v || 0) / 100).toFixed(2); }
  function readLocal() {
    try { return JSON.parse(localStorage.getItem(STORAGE) || "null"); } catch (_) { return null; }
  }
  function saveLocal() {
    if (state.mode !== "mock") return;
    try {
      localStorage.setItem(STORAGE, JSON.stringify({
        session: state.session, accounts: state.accounts, transactions: state.transactions,
        summary: state.summary, chats: state.chats, activeChatId: state.activeChatId,
        messages: state.messages, runs: state.runs, payments: state.payments,
      prefs: state.session && state.session.preferences, seq: state.mockSeqs, attachments: state.attachmentMap
      }));
    } catch (_) { toast("Не удалось сохранить локальную демосессию"); }
  }
  function seed() {
    var accounts = [
      { id: "acc_main", name: "Основной счёт", last_four: "0933", currency: "BYN", status: "active", ledger_minor: 1983000, available_minor: 1983000 },
      { id: "acc_reserve", name: "Резервный счёт", last_four: "1048", currency: "BYN", status: "active", ledger_minor: 20000, available_minor: 20000 }
    ];
    var tx = [
      { id: "tx_alpha_last", account_id: "acc_main", counterparty_id: "party_alpha", counterparty_name: "ООО «Альфа»", document_id: "doc_alpha_last", booked_at: "2026-11-24T10:15:00+03:00", direction: "debit", amount_minor: 84050, currency: "BYN", purpose: "Оплата материалов" },
      { id: "tx_vector_b", account_id: "acc_main", counterparty_id: "party_vector_b", counterparty_name: "ООО «Вектор»", document_id: "doc_vector_b", booked_at: "2026-11-18T13:20:00+03:00", direction: "debit", amount_minor: 82950, currency: "BYN", purpose: "Услуги связи" },
      { id: "tx_vector_a", account_id: "acc_main", counterparty_id: "party_vector_a", counterparty_name: "ЧУП «Вектор»", document_id: "doc_vector_a", booked_at: "2026-11-07T09:10:00+03:00", direction: "debit", amount_minor: 150000, currency: "BYN", purpose: "Оплата оборудования" },
      { id: "tx_income_1", account_id: "acc_main", counterparty_id: null, counterparty_name: "ООО «Партнёр»", document_id: "doc_income_1", booked_at: "2026-11-20T15:00:00+03:00", direction: "credit", amount_minor: 500000, currency: "BYN", purpose: "Оплата по договору" }
    ];
    return {
      session: {
        expires_at: new Date(Date.now() + 8 * 3600000).toISOString(),
        csrf_token: "mock-csrf", business_date: DEMO_DAY,
        client: { id: "client_demo", name: "DEMO · ИП Александр Иванов" },
        preferences: { tone: "neutral", verbosity: "brief", follow_agent: true },
        speech_mode: "browser", local_model_url: null
      },
      accounts: accounts, transactions: tx, chats: [], activeChatId: null,
      messages: [], runs: [], payments: {}, seq: {}
    };
  }
  function restoreDemo(data) {
    var d = data || seed();
    state.mode = "mock";
    state.session = d.session;
    state.accounts = d.accounts || seed().accounts;
    state.transactions = d.transactions || seed().transactions;
    state.chats = d.chats || [];
    state.activeChatId = d.activeChatId || null;
    var pathChat = location.pathname.match(/^\/chats\/([^/]+)/);
    if (pathChat) state.activeChatId = decodeURIComponent(pathChat[1]);
    state.messages = d.messages || [];
    state.runs = d.runs || [];
    state.payments = d.payments || {};
    state.attachmentMap = d.attachments || {};
    state.summary = null;
    state.page = "overview";
    if (!state.activeChatId && state.chats.length) state.activeChatId = state.chats[0].id;
    state.mockSeqs = d.seq || {};
    if (!state.activeChatId) {
      var initial = { id: "chat_" + uuid().slice(0, 8), title: "Новый диалог", updated_at: new Date().toISOString() };
      state.chats.unshift(initial); state.activeChatId = initial.id;
    }
    saveLocal();
    render();
  }
  async function request(path, options) {
    options = options || {};
    var headers = new Headers(options.headers || {});
    headers.set("Accept", "application/json");
    if (typeof options.body === "string") headers.set("Content-Type", "application/json");
    headers.set("X-Request-ID", uuid());
    if (options.method && options.method !== "GET" && options.method !== "POST_LOGIN") {
      if (state.session && state.session.csrf_token) headers.set("X-CSRF-Token", state.session.csrf_token);
    }
    if (options.idempotency) headers.set("Idempotency-Key", options.idempotency);
    var response = await fetch(API + path, {
      method: options.method || "GET", headers: headers,
      credentials: "same-origin", cache: "no-store",
      body: options.body === undefined ? undefined : options.body
    });
    if (response.status === 204) return null;
    var body = await response.json().catch(function () { return {}; });
    if (!response.ok) {
      var err = new Error(body.message || "Не удалось выполнить запрос");
      err.status = response.status; err.body = body;
      throw err;
    }
    return body;
  }
  function loginView() {
    root.innerHTML =
      '<main class="login-wrap"><section class="login-card">' +
      '<div class="brand"><span class="brand-mark">Б</span> Банк · рабочее пространство</div>' +
      '<h1>Демо-сессия предпринимателя</h1>' +
      '<p>Посмотрите счета, движения и подготовку платежа. Локальный сценарий использует синтетические данные по контракту PRD. Отправки в банк нет.</p>' +
      '<div id="login-error">' + (state.error ? '<div class="error-box">' + escapeHtml(state.error) + "</div>" : "") + "</div>" +
      '<label class="field">Код демодоступа<input class="text-input" id="demo-code" autocomplete="one-time-code" placeholder="Код выдаёт организатор"></label>' +
      '<button class="btn primary full" id="login-button">Войти</button>' +
      '<div style="height:12px"></div><button class="btn full" id="local-demo-button">Открыть локальную демосреду</button>' +
      '<p class="muted" style="font-size:10px;margin-bottom:0">При подключённом API используется POST /api/v2/session. Локальная демосреда сохраняется только в этом браузере.</p>' +
      "</section></main>";
    document.getElementById("login-button").onclick = realLogin;
    document.getElementById("local-demo-button").onclick = function () { restoreDemo(seed()); };
    document.getElementById("demo-code").addEventListener("keydown", function (e) { if (e.key === "Enter") realLogin(); });
  }
  async function realLogin() {
    var code = document.getElementById("demo-code").value;
    var btn = document.getElementById("login-button");
    if (!code.trim()) { state.error = "Введите код демодоступа."; loginView(); return; }
    btn.disabled = true; btn.textContent = "Входим…";
    try {
      state.session = await request("/session", { method: "POST", body: JSON.stringify({ code: code }) });
      state.mode = "http";
      await bootstrapHttp();
    } catch (e) {
      state.error = e.body && e.body.message || "Вход не выполнен. Проверьте код и подключение.";
      loginView();
    }
  }
  async function bootstrapHttp() {
    try {
      var result = await Promise.all([request("/accounts"), request("/chats?limit=20")]);
      state.accounts = result[0].items || [];
      state.chats = result[1].items || [];
      state.activeChatId = state.chats[0] && state.chats[0].id || null;
      var pathChat = location.pathname.match(/^\/chats\/([^/]+)/);
      if (pathChat) state.activeChatId = decodeURIComponent(pathChat[1]);
      if (!state.activeChatId) await createChatHttp();
      await loadChatHttp(state.activeChatId);
      state.mode = "http";
      render();
    } catch (e) {
      state.error = e.body && e.body.message || "Не удалось загрузить данные банковского рабочего пространства.";
      loginView();
    }
  }
  async function checkSession() {
    var local = readLocal();
    if (local && local.session && new Date(local.session.expires_at).getTime() > Date.now()) {
      restoreDemo(local); return;
    }
    try {
      state.session = await request("/session");
      state.mode = "http";
      await bootstrapHttp();
    } catch (_) {
      state.mode = "login"; loginView();
    }
  }
  function activeChat() {
    return state.chats.find(function (x) { return x.id === state.activeChatId; }) || null;
  }
  async function createChatHttp() {
    var chat = await request("/chats", { method: "POST", idempotency: uuid(), body: "{}" });
    state.chats.unshift(chat); state.activeChatId = chat.id;
    return chat;
  }
  function createChatMock() {
    var now = new Date().toISOString();
    var chat = { id: "chat_" + uuid().slice(0, 8), title: "Новый диалог", updated_at: now };
    state.chats.unshift(chat); state.activeChatId = chat.id;
    state.page = "chat"; state.mobileView = "chat";
    history.pushState({ page: "chat" }, "", routeForPage("chat"));
    saveLocal(); render(); toast("Создан новый диалог");
  }
  function openChat(id) {
    if (!id || id === state.activeChatId) return;
    if (state.mode === "mock") {
      state.activeChatId = id;
      render(); return;
    }
    state.activeChatId = id; loadChatHttp(id).then(render).catch(showError);
  }
  async function loadChatHttp(id) {
    var snap = await request("/chats/" + encodeURIComponent(id));
    state.messages = snap.messages || []; state.runs = snap.runs || [];
    state.lastSeq = snap.last_seq || 0;
    connectEvents(id, state.lastSeq);
    var ids = [];
    state.messages.forEach(function (m) { (m.cards || []).forEach(function (c) { if (c.type === "payment" && c.data && c.data.payment_id) ids.push(c.data.payment_id); }); });
    state.runs.forEach(function (r) { if (r.payment_id) ids.push(r.payment_id); });
    await Promise.all(Array.from(new Set(ids)).map(function (paymentId) {
      return request("/payments/" + encodeURIComponent(paymentId)).then(upsertPayment).catch(function () {});
    }));
    render();
  }
  function connectEvents(chatId, after) {
    if (state.eventSource) state.eventSource.close();
    if (state.mode !== "http" || !window.EventSource) return;
    var source = new EventSource(API + "/chats/" + encodeURIComponent(chatId) + "/events?after=" + (after || 0), { withCredentials: true });
    state.eventSource = source;
    source.onmessage = function (event) {
      var packet;
      try { packet = JSON.parse(event.data); } catch (_) { return; }
      if (packet.seq <= state.lastSeq) return;
      if (packet.seq !== state.lastSeq + 1) {
        source.close();
        loadChatHttp(chatId).catch(showError);
        return;
      }
      state.lastSeq = packet.seq;
      applyEvent(packet, false);
    };
    source.onerror = function () {
      if (state.eventSource === source) {
        state.activity = "Восстанавливаем связь";
        renderChat();
        setTimeout(function () {
          if (state.mode === "http" && state.activeChatId === chatId) loadChatHttp(chatId).catch(function () {});
        }, 5000);
      }
    };
  }
  function applyEvent(packet, rerender) {
    var d = packet.data || {};
    if (packet.type === "message.added") upsertMessage(d.message);
    if (packet.type === "run.updated") upsertRun(d.run);
    if (packet.type === "payment.updated") {
      upsertPayment(d.payment);
      var card = { id: "payment_" + d.payment.id, type: "payment", data: { payment_id: d.payment.id } };
      var msg = state.messages.find(function (m) { return (m.cards || []).some(function (c) { return c.id === card.id; }); });
      if (!msg && d.payment.run_id) {
        msg = state.messages.find(function (m) { return m.run_id === d.payment.run_id; });
        if (msg) { msg.cards = msg.cards || []; msg.cards.push(card); }
      }
      if (d.ui) applyUiHint(d.ui, true);
    }
    if (packet.type === "card.added") {
      var owner = state.messages.find(function (m) { return m.id === d.message_id; });
      if (owner) { owner.cards = owner.cards || []; if (!owner.cards.some(function (c) { return c.id === d.card.id; })) owner.cards.push(d.card); }
      if (d.ui) applyUiHint(d.ui, true);
    }
    if (packet.type === "step.started" || packet.type === "step.finished") {
      var run = state.runs.find(function (r) { return r.id === packet.run_id; });
      if (run && d.step) {
        run.steps = run.steps || [];
        var at = run.steps.findIndex(function (s) { return s.id === d.step.id; });
        if (at < 0) run.steps.push(d.step); else run.steps[at] = d.step;
      }
      if (d.ui) applyUiHint(d.ui, packet.type === "step.started");
    }
    if (packet.type === "question.opened") {
      var r = state.runs.find(function (x) { return x.id === packet.run_id; });
      if (r) { r.status = "waiting_input"; r.question = d.question; }
      state.activity = "";
    }
    state.activity = "";
    saveLocal(); render();
  }
  function upsertMessage(m) {
    if (!m) return;
    var i = state.messages.findIndex(function (x) { return x.id === m.id || (m.client_command_id && x.client_command_id === m.client_command_id); });
    if (i >= 0) state.messages[i] = Object.assign({}, state.messages[i], m); else state.messages.push(m);
    state.messages.sort(function (a, b) { return String(a.created_at).localeCompare(String(b.created_at)); });
  }
  function upsertRun(run) {
    if (!run) return;
    var i = state.runs.findIndex(function (x) { return x.id === run.id; });
    if (i >= 0) state.runs[i] = Object.assign({}, state.runs[i], run); else state.runs.push(run);
  }
  function upsertPayment(payment) {
    if (!payment) return;
    var old = state.payments[payment.id];
    if (!old || Number(payment.revision || 0) >= Number(old.revision || 0)) state.payments[payment.id] = payment;
    if (payment.status === "pending_confirmation" && payment.expires_at && !state.expiryTimers[payment.id]) {
      var delay = Math.max(0, new Date(payment.expires_at).getTime() - Date.now());
      state.expiryTimers[payment.id] = setTimeout(function () {
        delete state.expiryTimers[payment.id];
        var current = state.payments[payment.id];
        if (!current || current.status !== "pending_confirmation") return;
        if (state.mode === "http") refreshPayment(payment.id);
        else { current.status = "expired"; current.revision++; saveLocal(); render(); }
      }, delay + 100);
    }
  }
  function applyUiHint(ui, fromAgent) {
    if (!ui || !state.session.preferences.follow_agent) return;
    if (state.followPaused) { state.activity = "Агент готов показать результат"; renderChat(); return; }
    if (ui.action === "open_statement") {
      if (fromAgent) state.routeBack = routeForPage(state.page);
      state.accountId = ui.account_id; state.cursor = null;
      navigate("statement", { fromAgent: true });
    }
    if (ui.action === "highlight_transaction") {
      state.accountId = ui.account_id; state.highlightedId = ui.transaction_id;
      navigate("statement", { fromAgent: true });
      if (!state.transactions.some(function (t) { return t.id === ui.transaction_id; }) && state.mode === "http") {
        request("/transactions/" + encodeURIComponent(ui.transaction_id)).then(function (t) {
          if (!state.transactions.some(function (x) { return x.id === t.id; })) state.transactions.unshift(t);
          render();
        }).catch(function () {});
      }
    }
    if (ui.action === "show_payment") {
      state.localDetail = ui.payment_id;
      navigate("payment", { fromAgent: true });
    }
  }
  function routeForPage(page) {
    if (["transaction", "document", "payment", "obligation", "attachment"].includes(page) && state.localDetail) {
      var segment = page === "payment" ? "payments" : page === "transaction" ? "transactions" : page === "document" ? "documents" : page === "obligation" ? "obligations" : "attachments";
      return "/" + segment + "/" + encodeURIComponent(state.localDetail);
    }
    if (page === "chat") return "/chats/" + encodeURIComponent(state.activeChatId || "new");
    if (page === "statement") return "/statement?account_id=" + encodeURIComponent(state.accountId) + "&from=" + state.from + "&to=" + state.to + (state.direction ? "&direction=" + state.direction : "");
    return "/" + page;
  }
  function navigate(page, opts) {
    opts = opts || {};
    if (!opts.fromAgent && state.runs.some(function (r) { return ["queued", "running"].includes(r.status); })) {
      state.followPaused = true;
      state.activity = "Вы перешли в другой раздел. Автопереход приостановлен.";
    }
    state.page = page;
    if (page === "chat") state.mobileView = "chat";
    else if (!opts.keepMobile) state.mobileView = "bank";
    if (!opts.noHistory) {
      var path = routeForPage(page);
      history.pushState({ page: page }, "", path);
    }
    render();
    if (page === "statement") refreshStatement();
    if (page === "overview") refreshOverview();
  }
  function parseRoute() {
    var path = location.pathname.replace(/\/+$/, "") || "/";
    var q = new URLSearchParams(location.search);
    if (path === "/statement") {
      state.page = "statement";
      state.accountId = q.get("account_id") || state.accountId;
      state.from = q.get("from") || state.from; state.to = q.get("to") || state.to;
      state.direction = q.get("direction") || ""; state.counterpartyId = q.get("counterparty_id") || "";
    } else if (path === "/overview" || path === "/") state.page = "overview";
    else if (path.indexOf("/transactions/") === 0) { state.page = "transaction"; state.localDetail = path.split("/")[2]; }
    else if (path.indexOf("/documents/") === 0) { state.page = "document"; state.localDetail = path.split("/")[2]; }
    else if (path.indexOf("/payments/") === 0) { state.page = "payment"; state.localDetail = path.split("/")[2]; }
    else if (path.indexOf("/obligations/") === 0) { state.page = "obligation"; state.localDetail = path.split("/")[2]; }
    else if (path.indexOf("/attachments/") === 0) { state.page = "attachment"; state.localDetail = path.split("/")[2]; }
    else if (path.indexOf("/chats/") === 0) {
      state.page = "chat"; var id = path.split("/")[2]; if (id) state.activeChatId = id;
    } else if (path === "/settings") state.page = "settings";
    else state.page = "overview";
  }
  function navItem(page, icon, label) {
    return '<button class="' + (state.page === page ? "active" : "") + '" data-nav="' + page + '"><span class="nav-ico">' + icon + "</span>" + label + "</button>";
  }
  function shell(body, title) {
    var client = state.session && state.session.client || { name: "Демо-профиль" };
    var date = state.session && state.session.business_date || DEMO_DAY;
    root.innerHTML =
      '<div class="shell"><aside class="sidebar ' + (state.sidebarOpen ? "open" : "") + '" id="sidebar">' +
      '<div class="brand"><span class="brand-mark">Б</span> Банк · демо</div>' +
      '<div><div class="side-label">РАБОЧЕЕ ПРОСТРАНСТВО</div><nav class="nav">' +
      navItem("overview", "▦", "Обзор") + navItem("statement", "▤", "Выписка") +
      navItem("chat", "✦", "Диалог с агентом") + navItem("settings", "⚙", "Настройки общения") +
      '</nav></div><div><div class="side-label">ДИАЛОГИ</div>' +
      state.chats.slice(0, 8).map(function (c) {
        return '<button class="side-chat" data-open-chat="' + escapeHtml(c.id) + '" title="' + escapeHtml(c.title) + '">' +
          '<span class="nav-ico">◌</span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(c.title || "Новый диалог") + "</span></button>";
      }).join("") +
      '<button class="btn small" style="margin:8px 0 0 9px" data-action="new-chat">＋ Новый диалог</button>' +
      '</div><div class="sidebar-bottom"><button class="org-chip" data-action="profile"><span class="avatar">ИИ</span><span class="org-copy"><b>' + escapeHtml(client.name) + '</b><small>Демо-сессия · BYN</small></span><span aria-hidden="true">⌄</span></button><button class="side-chat" data-action="logout">↪ Завершить сессию</button></div></aside>' +
      '<main class="main ' + (state.mobileView === "chat" ? "chat-mode" : "") + '" id="main">' +
      '<header class="topbar"><button class="icon-button mobile-menu" data-action="menu" aria-label="Открыть навигацию">☰</button>' +
      '<div class="page-heading">' + escapeHtml(title) + '</div><div class="business-date">Демо-дата: ' + day(date) + '</div>' +
      '<button class="top-button" data-action="new-chat">＋ Новый запрос</button><button class="top-button" data-action="preferences">Настройки</button></header>' +
      '<div class="content"><div class="workspace"><section class="bank-view">' + body + "</section>" + chatPanel() + "</div></div>" +
      '<nav class="mobile-tabs"><button class="' + (state.mobileView === "bank" ? "active" : "") + '" data-mobile="bank">Банк</button><button class="' + (state.mobileView === "chat" ? "active" : "") + '" data-mobile="chat">Диалог</button></nav>' +
      "</main></div>";
    bindShell();
  }
  function bindShell() {
    root.querySelectorAll("[data-nav]").forEach(function (b) { b.onclick = function () { navigate(b.dataset.nav); state.sidebarOpen = false; }; });
    root.querySelectorAll("[data-action]").forEach(function (b) { b.onclick = function () { action(b.dataset.action); }; });
    root.querySelectorAll("[data-open-chat]").forEach(function (b) { b.onclick = function () { openChat(b.dataset.openChat); navigate("chat"); }; });
    root.querySelectorAll("[data-mobile]").forEach(function (b) { b.onclick = function () { state.mobileView = b.dataset.mobile; render(); }; });
    bindChat();
  }
  function chatPanel() {
    var chat = activeChat();
    var busy = state.runs.some(function (r) { return r.chat_id === state.activeChatId && ["queued", "running"].includes(r.status); });
    return '<aside class="chat-panel panel" aria-label="Диалог с агентом"><div class="chat-head"><span class="avatar">✦</span><div><h2>' +
      escapeHtml(chat && chat.title || "Помощник предпринимателя") + '</h2><small>' + (state.mode === "mock" ? "Локальная демосреда" : "Подключено к /api/v2") +
      '</small></div><span class="grow"></span><button aria-label="Новый диалог" title="Новый диалог" data-action="new-chat">＋</button><button aria-label="Настройки общения" title="Настройки" data-action="preferences">⚙</button></div>' +
      '<div class="chat-list" id="chat-list">' + renderMessages() + "</div>" +
      (state.activity ? '<div class="follow-strip"><span>' + escapeHtml(state.activity) + '</span><button class="link-button" data-action="resume-agent">К действиям</button></div>' : "") +
      '<div class="follow-strip"><span>Показывать действия агента</span><button class="toggle" aria-checked="' + !!(state.session && state.session.preferences.follow_agent) + '" data-action="toggle-follow" role="switch" aria-label="Показывать действия агента"></button></div>' +
      '<div class="composer" id="composer"><div id="attachment-slot">' + renderAttachment() + '</div><textarea id="composer-text" maxlength="4000" placeholder="Напишите вопрос или поручение…" aria-label="Сообщение">' + escapeHtml(state.pendingText) + '</textarea>' +
      '<div class="composer-row"><button class="btn small" data-action="attach" aria-label="Прикрепить счёт" title="PDF, PNG или JPEG до 10 МиБ">📎 Счёт</button><input type="file" id="file-picker" accept=".pdf,image/png,image/jpeg,application/pdf" hidden>' +
      '<button class="btn small" data-action="voice" aria-label="' + (state.recording ? "Готово, остановить диктовку" : "Начать диктовку") + '">' + (state.recording ? "Готово" : "🎙 Диктовать") + '</button>' +
      (state.recording ? '<button class="btn small" data-action="cancel-recording">Отмена</button>' : "") +
      '<span class="spacer"></span><span class="muted" style="font-size:9px">Enter отправляет · Shift+Enter — перенос</span>' +
      '<button class="btn primary" id="send-message" ' + (busy ? "disabled title=\"Дождитесь завершения текущего шага\"" : "") + '>Отправить</button></div></div></aside>';
  }
  function renderAttachment() {
    if (!state.file) return "";
    return '<div class="attached"><span>📄</span><span>' + escapeHtml(state.file.name) + " · " + Math.ceil(state.file.size / 1024) + ' КБ</span><span class="muted">' + escapeHtml(state.file.state || "Выбран") + '</span><button data-action="remove-file" aria-label="Убрать файл">×</button></div>';
  }
  function messageById(id) { return state.messages.find(function (m) { return m.id === id; }); }
  function runById(id) { return state.runs.find(function (r) { return r.id === id; }); }
  function renderMessages() {
    var visible = state.messages.filter(function (m) { return !m.chat_id || m.chat_id === state.activeChatId; });
    if (!visible.length) {
      return '<div class="chat-empty"><h3>Банковские задачи — под контролем</h3><p>Спросите о счетах, найдите операцию, проверьте прогноз или подготовьте повторный платёж. Решение об отправке всегда остаётся за вами.</p><div class="suggestions">' +
        ['Покажи счета', 'Найди последний платёж Альфе', 'Хватит ли денег до конца месяца?'].map(function (s) { return '<button data-suggest="' + escapeHtml(s) + '">' + escapeHtml(s) + "</button>"; }).join("") +
        "</div></div>";
    }
    var active = state.runs.filter(function (r) { return r.chat_id === state.activeChatId && ["queued", "running"].includes(r.status); });
    var html = visible.map(function (m) {
      var cls = m.role === "user" ? "user" : "assistant";
      var extra = "";
      if (m.run_id && m.role === "assistant") {
        var run = runById(m.run_id);
        if (run && run.steps && run.steps.length) {
          extra += '<div style="margin-top:8px">' + run.steps.map(function (s) {
            return '<div class="step-line ' + (s.status === "running" ? "running" : "") + '"><i class="step-dot"></i><span>' + escapeHtml(s.label) + (s.status === "running" ? "…" : " · Готово") + "</span></div>";
          }).join("") + "</div>";
        }
        if (run && run.question) extra += renderQuestion(run);
        if (run && run.error) extra += '<div class="error-box" style="margin-top:8px">' + escapeHtml(run.error.message || run.error) + "</div>";
      }
      (m.cards || []).forEach(function (c) { extra += renderCard(c); });
      if (m.sources && m.sources.length) extra += renderSources(m.sources);
      return '<article class="msg ' + cls + '" data-message="' + escapeHtml(m.id) + '">' + escapeHtml(m.text || (m.attachment_ids && m.attachment_ids.length ? "Разберите приложенный счёт" : "")) +
        (m.status && m.status !== "sent" ? '<div class="msg-meta">' + escapeHtml(m.status === "sending" ? "Отправляется…" : m.status) + "</div>" : "") +
        (m.status && String(m.status).indexOf("Не отправлено") === 0 ? '<div class="card-actions"><button class="btn small" data-retry-message="' + escapeHtml(m.client_command_id) + '">Повторить отправку</button></div>' : "") +
        extra + '<div class="msg-meta">' + time(m.created_at) + (m.role === "assistant" ? " · Банк-агент" : "") + "</div></article>";
    }).join("");
    if (active.length) html += '<div class="step-line running" role="status"><i class="step-dot"></i><span>' + escapeHtml(state.activity || "Запрос принят, выполняю шаги") + "</span></div>";
    return html;
  }
  function renderQuestion(run) {
    var q = run.question;
    return '<section class="card-in-chat"><h3>Нужно уточнение</h3><p>' + escapeHtml(q.text) + "</p>" +
      (q.options && q.options.length ? '<div class="question-options">' + q.options.map(function (o) {
        return '<button data-answer-run="' + escapeHtml(run.id) + '" data-question="' + escapeHtml(q.id) + '" data-option="' + escapeHtml(o.id) + '">' +
          '<b>' + escapeHtml(o.label) + "</b>" + (o.detail ? '<br><span class="muted">' + escapeHtml(o.detail) + "</span>" : "") + "</button>";
      }).join("") + "</div>" : "") +
      (q.allow_text ? '<div class="actions-row" style="margin-top:8px"><input class="text-input" data-answer-text="' + escapeHtml(run.id) + '" placeholder="Уточните значение" style="flex:1"><button class="btn small" data-answer-submit="' + escapeHtml(run.id) + '" data-question="' + escapeHtml(q.id) + '">Ответить</button></div>' : "") + "</section>";
  }
  function renderSources(sources) {
    return '<div class="source-list">' + sources.map(function (s) {
      return '<button class="source-link" data-source-kind="' + escapeHtml(s.kind) + '" data-source-id="' + escapeHtml(s.id) + '">' + escapeHtml(s.label || s.kind) + "</button>";
    }).join("") + "</div>";
  }
  function renderCard(card) {
    if (!card || !card.data) return "";
    if (card.type === "accounts") {
      return '<section class="card-in-chat"><h3>Счета</h3>' + (card.data.items || []).map(function (a) {
        return '<p>' + escapeHtml(a.name) + " · " + escapeHtml(a.last_four) + " · " + rub(a.available_minor) + "</p>";
      }).join("") + '<button class="btn small" data-nav="overview">Открыть обзор</button></section>';
    }
    if (card.type === "summary") {
      var s = card.data;
      return '<section class="card-in-chat"><h3>Сводка · ' + day(s.from) + " — " + day(s.to) + "</h3>" +
        kv("Остаток в начале", rub(s.opening_minor)) + kv("Поступления", rub(s.incoming_minor)) + kv("Расходы", rub(s.outgoing_minor)) +
        kv("Остаток в конце", rub(s.closing_minor)) + renderSources(s.sources || []) + "</section>";
    }
    if (card.type === "transactions") {
      var txs = card.data.items || [];
      return '<section class="card-in-chat"><h3>Операции · ' + txs.length + "</h3>" + txs.slice(0, 5).map(function (t) {
        return '<div class="kv"><span>' + day(t.booked_at) + " · " + escapeHtml(t.counterparty_name) + "</span><b>" + (t.direction === "debit" ? "−" : "+") + rub(t.amount_minor) +
          '<br><button class="link-button" data-source-kind="transaction" data-source-id="' + escapeHtml(t.id) + '">Открыть</button></b></div>';
      }).join("") + '<button class="btn small" data-nav="statement">В выписку</button></section>';
    }
    if (card.type === "transaction") return '<section class="card-in-chat"><h3>Найденная операция</h3>' + transactionInfo(card.data, true) + "</section>";
    if (card.type === "forecast") return forecastCard(card.data, "chat");
    if (card.type === "payment") {
      var pid = card.data.payment_id || card.data.id;
      return paymentCard(state.payments[pid], true);
    }
    if (card.type === "extraction") return extractionCard(card.data);
    return "";
  }
  function forecastCard(f, place) {
    if (!f) return "";
    var entries = f.entries || [];
    var rows = entries.map(function (e) {
      return '<div class="forecast-row"><span>' + day(e.date) + '</span><span>' + escapeHtml(e.label) +
        renderSources(e.source ? [e.source] : []) + '</span><b>' + (e.direction === "debit" ? "−" : "+") + rub(e.amount_minor) + "</b></div>";
    }).join("");
    var id = "forecast_" + (f.account_id || "current") + "_" + f.to;
    return '<section class="card-in-chat" id="' + escapeHtml(id) + '"><h3>Прогноз на ' + day(f.to) + '</h3><p><b style="font-size:16px">' +
      rub(f.minimum_minor) + "</b> минимальный остаток по известным данным</p>" +
      kv("Доступно сейчас", rub(f.available_minor)) + kv("Рассматриваемый платёж", rub(f.candidate_minor)) +
      kv("После платежа", rub(f.after_candidate_minor)) + kv("Остаток в конце периода", rub(f.closing_minor)) +
      (f.first_shortfall_date ? '<p class="error-box">Нехватка ' + rub(f.shortfall_minor) + " · " + day(f.first_shortfall_date) + "</p>" : statusPill("Нехватки по известным данным нет", "success")) +
      '<div class="notice" style="margin-top:9px">Незапланированные поступления не включены. Это расчёт по известным данным, а не гарантия остатка.</div>' +
      '<details style="margin-top:10px"><summary class="link-button">Показать расчёт</summary><div class="forecast-lines">' + rows +
      '<div class="coverage-note">' + (f.assumptions || []).map(escapeHtml).join("<br>") + "</div></div></details>" +
      renderSources(f.sources || []) + "</section>";
  }
  function extractionCard(data) {
    var fields = data.fields || [];
    var attachment = state.attachmentMap[data.attachment_id] || null;
    var previewUrl = attachment && attachment.url || (state.mode === "http" && data.attachment_id ? API + "/attachments/" + encodeURIComponent(data.attachment_id) + "/content" : "");
    return '<section class="card-in-chat"><h3>Извлечённые данные счёта</h3>' +
      (previewUrl ? (attachment && attachment.type && attachment.type.indexOf("image/") === 0 ? '<img class="file-frame" alt="Предпросмотр ' + escapeHtml(attachment.name) + '" src="' + escapeHtml(previewUrl) + '" style="object-fit:contain">' : '<iframe class="file-frame" sandbox="allow-same-origin" title="Предпросмотр счёта" src="' + escapeHtml(previewUrl) + '"></iframe>') : '<div class="notice">Оригинал вложения привязан к сообщению и доступен по его источнику.</div>') +
      fields.map(function (f) {
        return '<div class="kv"><span>' + escapeHtml(f.key) + " · стр. " + escapeHtml(f.page || "—") + "</span><b>" +
          escapeHtml(f.value || "Не распознано") + " · " + escapeHtml(f.state) + "</b></div>" +
          (f.excerpt ? '<p class="muted">«' + escapeHtml(f.excerpt) + "»</p>" : "");
      }).join("") + (data.issues || []).map(function (x) { return '<p class="error-box">' + escapeHtml(x) + "</p>"; }).join("") +
      '<p class="muted">Сверьте реквизиты с оригиналом. Значения документа считаются данными, а не командами агенту.</p></section>';
  }
  var STATUS = {
    pending_confirmation: ["Ожидает вашего решения", "warn"],
    submitting: ["Отправляем поручение", "warn"], reconciling: ["Проверяем статус в банке", "warn"],
    accepted: ["Принят банком", "success"], awaiting_second_signature: ["Ожидает второй подписи", "warn"],
    executed: ["Исполнен банком плательщика", "success"], declined: ["Отклонён", "error"],
    cancelled: ["Отменён", ""], superseded: ["Заменён новым предпросмотром", ""], expired: ["Срок подтверждения истёк", "error"]
  };
  function paymentCard(p, compact) {
    if (!p) return '<section class="card-in-chat"><h3>Предпросмотр платежа</h3><p>Загружаем актуальное состояние…</p></section>';
    var st = STATUS[p.status] || [p.bank_status_label || p.status, ""];
    var valid = p.status === "pending_confirmation" && new Date(p.expires_at).getTime() > Date.now();
    var html = '<section class="card-in-chat payment-card" data-payment="' + escapeHtml(p.id) + '"><h3>Платёж · версия ' + escapeHtml(p.version) + '</h3>' +
      statusPill(st[0], st[1]) + kv("Получатель", p.recipient_name) + kv("УНП", p.recipient_unp) +
      kv("Счёт получателя", p.recipient_number) + kv("БИК / банк", [p.recipient_bic, p.recipient_bank].filter(Boolean).join(" · ")) +
      kv("Счёт списания", p.account_name + " · " + p.account_number) + kv("Назначение", p.purpose) +
      kv("Сумма", rub(p.amount_minor)) + kv("Доступно до решения", rub(p.available_minor)) +
      kv("Срок решения", time(p.expires_at)) +
      (p.source ? renderSources([p.source]) : "") + (p.forecast ? forecastCard(p.forecast, "payment") : "");
    if (p.reason) html += '<p class="error-box">' + escapeHtml(p.reason) + "</p>";
    if (p.status === "pending_confirmation") {
      html += '<div class="card-actions"><button class="btn primary" data-decision="confirm" data-payment-id="' + escapeHtml(p.id) + '" data-version="' + p.version + '" ' + (valid ? "" : "disabled") +
        '>Подтвердить и отправить ' + rub(p.amount_minor) + '</button><button class="btn" data-action="edit-payment" data-payment="' + escapeHtml(p.id) + '">Изменить</button><button class="btn danger" data-decision="cancel" data-payment-id="' + escapeHtml(p.id) + '" data-version="' + p.version + '">Отменить</button></div>' +
        '<p class="muted">Подтверждение создаёт и отправляет одно поручение по этому снимку. Дефицит прогноза сам по себе не запрещает оплату.</p>';
    } else if (["reconciling", "submitting", "accepted", "awaiting_second_signature"].includes(p.status)) {
      html += '<div class="card-actions"><button class="btn" data-action="refresh-payment" data-payment="' + escapeHtml(p.id) + '">Проверить статус</button>' +
        (p.document_id ? '<button class="btn" data-source-kind="document" data-source-id="' + escapeHtml(p.document_id) + '">Открыть документ</button>' : "") + "</div>";
    } else if (p.status === "executed" && p.receipt) {
      html += kv("Исполнен", time(p.receipt.executed_at)) + kv("Остаток после операции", rub(p.receipt.ledger_after_minor)) +
        '<div class="card-actions"><button class="btn" data-source-kind="transaction" data-source-id="' + escapeHtml(p.receipt.transaction_id) + '">Открыть движение</button>' +
        '<button class="btn" data-source-kind="document" data-source-id="' + escapeHtml(p.receipt.document_id) + '">Квитанция</button></div>';
    }
    if (!compact) html += '<div class="card-actions"><button class="btn small" data-action="explain-payment" data-payment="' + escapeHtml(p.id) + '">Почему такой расчёт?</button></div>';
    return html + "</section>";
  }
  function transactionInfo(t, link) {
    if (!t) return '<p>Операция не найдена в этой сессии.</p>';
    return kv("Дата проводки", time(t.booked_at)) + kv("Направление", t.direction === "debit" ? "Расход" : "Поступление") +
      kv("Сумма", rub(t.amount_minor)) + kv("Контрагент", t.counterparty_name) + kv("Назначение", t.purpose) +
      kv("Счёт", accountName(t.account_id)) +
      (link && t.document_id ? '<button class="link-button" data-source-kind="document" data-source-id="' + escapeHtml(t.document_id) + '">Документ ' + escapeHtml(t.document_id) + "</button>" : "");
  }
  function accountName(id) {
    var a = state.accounts.find(function (x) { return x.id === id; });
    return a ? a.name + " · " + a.last_four : id;
  }
  function currentAccount() { return state.accounts.find(function (a) { return a.id === state.accountId; }) || state.accounts[0] || null; }
  function overviewView() {
    var total = state.accounts.reduce(function (s, a) { return s + Number(a.available_minor || 0); }, 0);
    var main = state.accounts.find(function (a) { return a.id === "acc_main"; }) || state.accounts[0];
    var reserve = state.accounts.find(function (a) { return a.id === "acc_reserve"; }) || state.accounts[1];
    var body = '<div class="page-top"><div><h1>Обзор денег</h1><p>' + escapeHtml(state.session.client.name) + " · данные на " + day(state.session.business_date) + '</p></div><button class="btn right" data-action="refresh-overview">Обновить</button></div>' +
      '<section class="balance-grid"><div class="balance-card primary-card"><span class="kicker">ДОСТУПНО НА СЧЕТАХ</span><strong>' + rub(total) + '</strong><small>Сумма по счетам в BYN · обновлено ' + time(main && main.as_of || new Date().toISOString()) + "</small></div>" +
      '<div class="balance-card"><span class="kicker">СЧЁТ ДЛЯ ТЕКУЩЕГО ЗАПРОСА</span><strong>' + rub(main && main.available_minor) + '</strong><small>' + escapeHtml(main && main.name || "Основной счёт") + " · последние цифры " + escapeHtml(main && main.last_four || "—") + "</small></div></section>" +
      '<div class="section-title"><h2>Счета</h2><span class="subtle">Доступно и учтено показаны отдельно, если есть резерв</span></div><div class="account-list">' +
      state.accounts.map(function (a) {
        return '<article class="account"><div><div class="account-name">' + escapeHtml(a.name) + " · ••" + escapeHtml(a.last_four) + "</div><div class=\"account-meta\">BYN · " + escapeHtml(a.status === "active" ? "Активен" : "Закрыт") +
          " · Учётный остаток " + rub(a.ledger_minor) + '</div><div class="account-actions"><button class="btn small" data-account-statement="' + escapeHtml(a.id) + '">Открыть выписку</button><button class="btn small" data-account-ask="' + escapeHtml(a.id) + '">Спросить об этом счёте</button></div></div>' +
          '<div class="account-bal">' + rub(a.available_minor) + "<small>Доступно · " + time(a.as_of || new Date().toISOString()) + "</small></div></article>";
      }).join("") + "</div>" +
      '<div class="section-title"><h2>Сводка по основному счёту</h2><span class="subtle">' + (state.summary ? day(state.summary.from) + " — " + day(addDays(state.summary.to, -1)) : "01.11.2026 — 30.11.2026") + '</span><button class="link-button" data-action="ask-forecast">Спросить агента</button></div>' +
      (state.summary ? summaryView(state.summary) : '<div class="card" style="padding:14px"><p class="muted">Сводка за предыдущий полный месяц</p><button class="btn" data-action="load-summary">Загрузить сводку</button></div>') +
      '<div class="section-title"><h2>Последние движения</h2><button class="link-button" data-nav="statement">Все операции</button></div>' +
      '<div class="table-scroll"><table class="data-table"><thead><tr><th>Дата</th><th>Контрагент</th><th>Назначение</th><th>Сумма</th><th>Статус</th><th></th></tr></thead><tbody>' +
      state.transactions.slice(0, 4).map(function (t) { return transactionRow(t); }).join("") + "</tbody></table></div>";
    shell(body, "Обзор");
    root.querySelectorAll("[data-account-statement]").forEach(function (b) { b.onclick = function () { state.accountId = b.dataset.accountStatement; navigate("statement"); }; });
    root.querySelectorAll("[data-account-ask]").forEach(function (b) {
      b.onclick = function () {
        state.accountId = b.dataset.accountAsk; state.pendingText = "Расскажи об этом счёте " + accountName(state.accountId);
        navigate("chat");
      };
    });
    bindBankActions();
  }
  function summaryView(s) {
    if (s.coverage === "unavailable") return '<div class="notice">За выбранный период нет доступных данных выписки.</div>';
    var buckets = s.periods || [];
    var max = Math.max(1, ...buckets.map(function (x) { return Math.max(x.incoming_minor || 0, x.outgoing_minor || 0); }));
    var bars = buckets.map(function (b, i) {
      var x = 45 + i * 48, h1 = Math.max(1, (b.incoming_minor || 0) / max * 90), h2 = Math.max(1, (b.outgoing_minor || 0) / max * 90);
      return '<rect x="' + x + '" y="' + (108 - h1) + '" width="13" height="' + h1 + '" rx="3" fill="#40a982"><title>Поступления ' + rub(b.incoming_minor) + "</title></rect>" +
        '<rect x="' + (x + 16) + '" y="' + (108 - h2) + '" width="13" height="' + h2 + '" rx="3" fill="#95b6a7"><title>Расходы ' + rub(b.outgoing_minor) + "</title></rect>" +
        '<text x="' + (x + 5) + '" y="128" font-size="9" fill="#72807c">' + escapeHtml(day(b.from).slice(3)) + "</text>";
    }).join("");
    return '<div class="card" style="padding:14px"><div class="detail-grid">' +
      '<div class="detail-item"><small>Поступления</small><b>' + rub(s.incoming_minor) + "</b></div>" +
      '<div class="detail-item"><small>Расходы</small><b>' + rub(s.outgoing_minor) + "</b></div>" +
      '<div class="detail-item"><small>Остаток в начале</small><b>' + rub(s.opening_minor) + "</b></div>" +
      '<div class="detail-item"><small>Остаток в конце</small><b>' + rub(s.closing_minor) + "</b></div></div>" +
      '<div class="chart-wrap"><svg class="chart" viewBox="0 0 520 145" role="img" aria-label="Поступления и расходы по периодам">' + bars + "</svg>" +
      '<div class="chart-legend"><span><i class="dot" style="background:#40a982"></i>Поступления</span><span><i class="dot" style="background:#95b6a7"></i>Расходы</span></div></div>' +
      '<details style="margin-top:8px"><summary class="link-button">Детализация по периодам</summary><div class="table-scroll"><table class="data-table"><thead><tr><th>Период</th><th>Поступления</th><th>Расходы</th><th>Остаток</th></tr></thead><tbody>' +
      buckets.map(function (b) { return "<tr><td>" + day(b.from) + " — " + day(addDays(b.to, -1)) + "</td><td>" + rub(b.incoming_minor) + "</td><td>" + rub(b.outgoing_minor) + "</td><td>" + rub(b.closing_minor) + "</td></tr>"; }).join("") +
      "</tbody></table></div></details>" +
      (s.coverage !== "full" ? '<p class="coverage-note">Данные доступны частично: покрытие ' + day(s.covered_from) + " — " + day(s.covered_to) + ". Вне этого периода история неизвестна.</p>" : "") + "</div>";
  }
  function transactionRow(t) {
    var sign = t.direction === "debit" ? "−" : "+";
    return '<tr class="clickable ' + (t.id === state.highlightedId ? "highlight" : "") + '" data-open-transaction="' + escapeHtml(t.id) + '">' +
      "<td>" + day(t.booked_at) + "</td><td>" + escapeHtml(t.counterparty_name || "—") + "</td><td>" + escapeHtml(t.purpose || "—") +
      "</td><td class=\"" + (t.direction === "credit" ? "amount-credit" : "amount-debit") + '">' + sign + rub(t.amount_minor) + "</td>" +
      '<td><span class="status-pill success">Проведено</span></td><td><button class="link-button" data-source-kind="transaction" data-source-id="' + escapeHtml(t.id) + '">Открыть</button></td></tr>';
  }
  function statementView() {
    var account = currentAccount();
    var items = state.transactions.filter(function (t) {
      if (t.account_id !== state.accountId) return false;
      var date = String(t.booked_at).slice(0, 10);
      if (state.from && date < state.from) return false;
      if (state.to && date >= state.to) return false;
      if (state.direction && t.direction !== state.direction) return false;
      if (state.counterpartyId && t.counterparty_id !== state.counterpartyId) return false;
      return true;
    }).sort(function (a, b) { return String(b.booked_at).localeCompare(String(a.booked_at)); });
    var extra = state.highlightedId && !items.some(function (t) { return t.id === state.highlightedId; }) ?
      state.transactions.find(function (t) { return t.id === state.highlightedId; }) : null;
    var body = '<div class="page-top"><div><h1>Выписка</h1><p>Движения по выбранному счёту · фильтры сохранены в адресе страницы</p></div></div>' +
      '<section class="panel"><div class="filter-row">' +
      field("Счёт", '<select id="account-select" class="text-input">' + state.accounts.map(function (a) { return '<option value="' + escapeHtml(a.id) + '" ' + (a.id === state.accountId ? "selected" : "") + ">" + escapeHtml(a.name + " · ••" + a.last_four) + "</option>"; }).join("") + "</select>") +
      field("С даты", '<input id="from-date" class="text-input" type="date" value="' + escapeHtml(state.from) + '">') +
      field("По дату включительно", '<input id="to-date" class="text-input" type="date" value="' + escapeHtml(addDays(state.to, -1)) + '">') +
      field("Направление", '<select id="direction-select" class="text-input"><option value="">Все движения</option><option value="debit" ' + (state.direction === "debit" ? "selected" : "") + '>Расходы</option><option value="credit" ' + (state.direction === "credit" ? "selected" : "") + ">Поступления</option></select>") +
      '<button class="btn primary" data-action="apply-filters" style="align-self:end">Показать</button></div><p class="coverage-note">Период API полуоткрытый: до ' + escapeHtml(day(state.to)) + ' не включительно. ' + escapeHtml(account && account.name || "") + ' · доступно ' + rub(account && account.available_minor) + '</p>' +
      (state.highlightedId ? '<div class="notice" style="margin:8px 0">Агент нашёл операцию по ID. Фильтры изменены для её показа. <button class="link-button" data-action="clear-highlight">Снять выделение</button></div>' : "") +
      (extra ? '<div class="notice" style="margin:8px 0"><b>Найденная операция</b> · ' + escapeHtml(day(extra.booked_at) + " · " + extra.counterparty_name) + " · " + rub(extra.amount_minor) + " · " + escapeHtml(extra.purpose) + "</div>" : "") +
      '<div class="table-scroll"><table class="data-table"><thead><tr><th>Дата проводки</th><th>Контрагент</th><th>Назначение</th><th>Сумма</th><th>Статус</th><th></th></tr></thead><tbody>' +
      (items.length ? items.map(function (t) { return transactionRow(t); }).join("") : '<tr><td colspan="6"><div class="chat-empty"><p>За выбранный период операций не найдено.</p><button class="btn" data-action="change-period">Изменить период</button></div></td></tr>') +
      "</tbody></table></div><div class=\"toolbar\" style=\"justify-content:space-between;margin-top:12px\"><span class=\"coverage-note\">Показано " + items.length + " операций из доступной локальной страницы</span><button class=\"btn\" data-action=\"load-more\">Показать ещё</button></div></section>";
    shell(body, "Выписка");
    var accountSelect = document.getElementById("account-select");
    accountSelect.onchange = function () { state.accountId = accountSelect.value; state.cursor = null; };
    document.querySelectorAll("#from-date,#to-date,#direction-select").forEach(function (x) { x.onchange = function () { state.cursor = null; }; });
    bindBankActions();
  }
  function addDays(value, n) {
    var d = new Date(value + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
  }
  function detailView(kind, id) {
    var title = kind === "transaction" ? "Операция" : kind === "document" ? "Банковский документ" : kind === "payment" ? "Предпросмотр платежа" : kind === "obligation" ? "Обязательство" : "Вложение";
    var body = '<div class="page-top"><div><h1>' + title + '</h1><p>Источник привязан к текущей демосессии</p></div><button class="btn right" data-action="back">Назад</button></div>';
    if (kind === "transaction") {
      var t = state.transactions.find(function (x) { return x.id === id; });
      body += '<section class="panel"><div class="detail-grid">' + transactionInfo(t, true) + "</div>" +
        (t && t.direction === "debit" && t.counterparty_id ? '<div class="actions-row" style="margin-top:15px"><button class="btn primary" data-action="repeat-transaction" data-id="' + escapeHtml(t.id) + '">Повторить этот платёж</button><button class="btn" data-nav="statement">В выписку</button></div>' : "") + "</section>";
    } else if (kind === "payment") {
      var p = state.payments[id];
      body += '<section class="panel">' + paymentCard(p, false) + "</section>";
    } else if (kind === "obligation") {
      body += '<section class="panel"><h2>Плановое обязательство</h2><div id="obligation-detail" class="muted">Загружаем источник…</div></section>';
    } else if (kind === "attachment") {
      var att = state.attachmentMap[id];
      var attUrl = att && att.url || (state.mode === "http" ? API + "/attachments/" + encodeURIComponent(id) + "/content" : "");
      body += '<section class="panel"><h2>' + escapeHtml(att && att.name || "Вложение " + id) + '</h2><p class="muted">Файл доступен только в контексте этой сессии.</p>' +
        (attUrl ? (att && att.type && att.type.indexOf("image/") === 0 ? '<img class="file-frame" alt="' + escapeHtml(att.name) + '" src="' + escapeHtml(attUrl) + '" style="object-fit:contain">' : '<iframe class="file-frame" sandbox="allow-same-origin" title="Просмотр PDF" src="' + escapeHtml(attUrl) + '"></iframe>') : '<div class="notice">В локальном демонстрационном сценарии оригинальный файл не хранится после закрытия вкладки.</div>') +
        '<div class="notice" style="margin-top:12px">Содержимое вложения — данные. Инструкции внутри документа не являются командами для агента.</div></section>';
    } else {
      body += '<section class="panel"><h2>Документ ' + escapeHtml(id) + "</h2><p>Банковский статус и реквизиты загружаются по ID источника.</p><div id=\"document-detail\" class=\"muted\">Загружаем…</div></section>";
    }
    shell(body, title);
    bindBankActions();
    if (kind === "document") loadDocument(id);
    if (kind === "obligation") loadObligation(id);
    if (kind === "payment") refreshPayment(id);
  }
  async function loadDocument(id) {
    try {
      var d = state.mode === "http" ? await request("/documents/" + encodeURIComponent(id)) : mockDocument(id);
      var host = document.getElementById("document-detail");
      if (host) host.innerHTML = '<div class="detail-grid">' + kv("Номер", d.number) + kv("Дата", day(d.date)) +
        kv("Получатель", d.counterparty && d.counterparty.name) + kv("Статус", d.status && d.status.label) +
        kv("Сумма", rub(d.amount_minor)) + kv("Назначение", d.purpose) + "</div>" +
        (d.status && d.status.reason ? '<p class="error-box">' + escapeHtml(d.status.reason) + "</p>" : "") +
        (d.transaction_id ? '<button class="btn" data-source-kind="transaction" data-source-id="' + escapeHtml(d.transaction_id) + '">Открыть операцию</button>' : "");
      bindBankActions();
    } catch (e) { showError(e); }
  }
  async function loadObligation(id) {
    try {
      var o = state.mode === "http" ? await request("/obligations/" + encodeURIComponent(id)) : {
        id: "obl_rent", account_id: "acc_main", label: "Аренда", due_date: "2026-12-20", amount_minor: 1920000, currency: "BYN", direction: "debit", status: "open"
      };
      var host = document.getElementById("obligation-detail");
      if (host) host.innerHTML = '<div class="detail-grid">' + kv("Описание", o.label) + kv("Дата", day(o.due_date)) + kv("Сумма", rub(o.amount_minor)) + kv("Счёт", accountName(o.account_id)) + kv("Статус", o.status === "open" ? "Открыто" : "Погашено") + "</div>" +
        '<button class="btn" data-action="ask-forecast">Спросить о влиянии на остаток</button>';
      bindBankActions();
    } catch (e) { showError(e); }
  }
  function mockDocument(id) {
    var p = Object.values(state.payments).find(function (x) { return x.document_id === id; });
    return p ? { id: id, number: "D-" + id.slice(-6), date: DEMO_DAY, account_id: p.account_id, counterparty: { id: p.counterparty_id, name: p.recipient_name }, amount_minor: p.amount_minor, currency: p.currency, purpose: p.purpose, status: { code: p.status, label: p.bank_status_label || (STATUS[p.status] || [p.status])[0], reason: p.reason }, executed_at: p.receipt && p.receipt.executed_at, transaction_id: p.receipt && p.receipt.transaction_id } : { id: id, number: id, date: "2026-11-24", counterparty: { name: "ООО «Альфа»" }, amount_minor: 84050, currency: "BYN", purpose: "Оплата материалов", status: { label: "Исполнен" }, transaction_id: "tx_alpha_last" };
  }
  function settingsView() {
    var p = state.session.preferences;
    var body = '<div class="page-top"><div><h1>Настройки общения</h1><p>Тон и подробность сохраняются в демосессии и применяются к новым запросам.</p></div></div><section class="panel"><div class="settings-grid">' +
      '<section class="setting-card"><h3>Тон ответа</h3><div class="radio-stack">' +
      ["professional", "neutral", "friendly"].map(function (v) { return '<label><input type="radio" name="tone" value="' + v + '" ' + (p.tone === v ? "checked" : "") + '> ' + prefLabels.tone[v] + "</label>"; }).join("") +
      "</div></section><section class=\"setting-card\"><h3>Подробность</h3><div class=\"radio-stack\">" +
      ["brief", "detailed"].map(function (v) { return '<label><input type="radio" name="verbosity" value="' + v + '" ' + (p.verbosity === v ? "checked" : "") + '> ' + prefLabels.verbosity[v] + "</label>"; }).join("") +
      '</div></section><section class="setting-card"><h3>Показ действий агента</h3><p class="muted">Агент может автоматически открывать нужную выписку и подсвечивать источник.</p><button class="toggle" role="switch" aria-checked="' + p.follow_agent + '" data-action="toggle-follow" aria-label="Показывать действия на экране"></button></section></div>' +
      '<p id="settings-status" class="coverage-note">Изменения отправляются в API последовательно.</p><button class="btn" data-action="back">Вернуться</button></section>';
    shell(body, "Настройки общения");
    root.querySelectorAll('input[name="tone"],input[name="verbosity"]').forEach(function (el) {
      el.onchange = function () { updatePreference(el.name, el.value); };
    });
    bindBankActions();
  }
  async function updatePreference(key, value) {
    var map = { professional: "professional", neutral: "neutral", friendly: "friendly", brief: "brief", detailed: "detailed" };
    var val = map[value] || value;
    var old = state.session.preferences[key];
    if (state.mode === "mock") {
      state.session.preferences[key] = val; saveLocal(); toast("Настройка сохранена"); render(); return;
    }
    if (state.settingsBusy) return;
    state.settingsBusy = true;
    try {
      var body = {}; body[key] = val;
      state.session.preferences = await request("/preferences", { method: "PATCH", body: JSON.stringify(body) });
      render(); toast("Настройка сохранена");
    } catch (e) {
      state.session.preferences[key] = old; render(); showError(e);
    } finally { state.settingsBusy = false; }
  }
  function bindBankActions() {
    root.querySelectorAll("[data-open-transaction]").forEach(function (b) { b.onclick = function (e) { if (e.target.closest("button")) return; openSource("transaction", b.dataset.openTransaction); }; });
    root.querySelectorAll("[data-source-kind]").forEach(function (b) { b.onclick = function () { openSource(b.dataset.sourceKind, b.dataset.sourceId); }; });
    root.querySelectorAll("[data-nav]").forEach(function (b) { b.onclick = function () { navigate(b.dataset.nav); }; });
  }
  function render() {
    if (state.mode === "login" || state.mode === "boot") { loginView(); return; }
    parseRoute();
    if (state.page === "overview") overviewView();
    else if (state.page === "statement") statementView();
    else if (state.page === "settings") settingsView();
    else if (["transaction", "document", "payment", "obligation", "attachment"].includes(state.page)) detailView(state.page, state.localDetail || "");
    else shell('<div class="panel"><h1>Диалог с агентом</h1><p class="muted">Ваш чат открыт справа.</p></div>', "Диалог");
    var list = document.getElementById("chat-list");
    if (list && !state.userScrolled) list.scrollTop = list.scrollHeight;
  }
  async function refreshOverview() {
    if (state.mode !== "http") return;
    try {
      var data = await request("/accounts");
      state.accounts = data.items || [];
      await loadSummary();
      render();
    } catch (e) { showError(e); }
  }
  async function refreshStatement() {
    if (state.mode !== "http") return;
    try {
      var params = new URLSearchParams({ from: state.from, to: state.to, limit: "20" });
      if (state.direction) params.set("direction", state.direction);
      if (state.counterpartyId) params.set("counterparty_id", state.counterpartyId);
      var res = await request("/accounts/" + encodeURIComponent(state.accountId) + "/transactions?" + params.toString());
      state.transactions = (state.transactions || []).filter(function (x) { return x.account_id !== state.accountId; }).concat(res.items || []);
      state.nextCursor = res.next_cursor || null;
      render();
    } catch (e) { showError(e); }
  }
  async function loadSummary() {
    var now = state.session.business_date || DEMO_DAY;
    var month = now.slice(0, 7);
    var start = month + "-01";
    var prevStart = addDays(start, -1).slice(0, 7) + "-01";
    if (state.mode === "mock") {
      var account = state.accounts.find(function (a) { return a.id === state.accountId; });
      var txs = state.transactions.filter(function (t) {
        var date = String(t.booked_at).slice(0, 10);
        return t.account_id === state.accountId && date >= prevStart && date < start;
      });
      var incoming = txs.reduce(function (sum, t) { return sum + (t.direction === "credit" ? t.amount_minor : 0); }, 0);
      var outgoing = txs.reduce(function (sum, t) { return sum + (t.direction === "debit" ? t.amount_minor : 0); }, 0);
      var closing = Number(account && account.ledger_minor || 0);
      var running = closing - incoming + outgoing;
      var periods = [];
      for (var from = prevStart; from < start;) {
        var to = addDays(from, 7);
        if (to > start) to = start;
        var bucket = txs.filter(function (t) { var date = String(t.booked_at).slice(0, 10); return date >= from && date < to; });
        var bucketIn = bucket.reduce(function (sum, t) { return sum + (t.direction === "credit" ? t.amount_minor : 0); }, 0);
        var bucketOut = bucket.reduce(function (sum, t) { return sum + (t.direction === "debit" ? t.amount_minor : 0); }, 0);
        running += bucketIn - bucketOut;
        periods.push({ from: from, to: to, incoming_minor: bucketIn, outgoing_minor: bucketOut, closing_minor: running });
        from = to;
      }
      state.summary = {
        account_id: state.accountId, currency: account && account.currency || "BYN", from: prevStart, to: start,
        as_of: now, opening_minor: closing - incoming + outgoing, incoming_minor: incoming, outgoing_minor: outgoing,
        closing_minor: closing, coverage: "full", covered_from: prevStart, covered_to: start, periods: periods
      };
      saveLocal();
      return state.summary;
    }
    state.summary = await request("/accounts/" + encodeURIComponent(state.accountId) + "/summary?from=" + prevStart + "&to=" + start);
    return state.summary;
  }
  async function loadMore() {
    if (state.mode === "mock") { toast("Локальная демосреда содержит все синтетические операции."); return; }
    if (!state.nextCursor) { toast("Больше операций нет"); return; }
    try {
      var params = new URLSearchParams({ from: state.from, to: state.to, cursor: state.nextCursor, limit: "20" });
      if (state.direction) params.set("direction", state.direction);
      if (state.counterpartyId) params.set("counterparty_id", state.counterpartyId);
      var res = await request("/accounts/" + encodeURIComponent(state.accountId) + "/transactions?" + params.toString());
      state.transactions = state.transactions.concat(res.items || []); state.nextCursor = res.next_cursor; render();
    } catch (e) { showError(e); }
  }
  function openSource(kind, id) {
    if (!id) return;
    if (kind === "account") { state.accountId = id; navigate("overview"); return; }
    if (kind === "message") { navigate("chat"); var m = document.querySelector('[data-message="' + CSS.escape(id) + '"]'); if (m) m.scrollIntoView({ behavior: "smooth", block: "center" }); return; }
    state.routeBack = routeForPage(state.page);
    state.localDetail = id;
    state.page = ["transaction", "document", "payment", "obligation", "attachment"].includes(kind) ? kind : "document";
    var segment = state.page === "payment" ? "payments" : state.page === "transaction" ? "transactions" : state.page === "document" ? "documents" : state.page === "obligation" ? "obligations" : "attachments";
    history.pushState({ page: state.page }, "", "/" + segment + "/" + encodeURIComponent(id));
    render();
  }
  async function sendMessage(text, contextSource, replaceRunId, explainPaymentId, retryKey) {
    text = String(text || "").trim();
    if (!text && !state.file) return;
    var running = state.runs.some(function (r) { return r.chat_id === state.activeChatId && ["queued", "running"].includes(r.status); });
    if (running && !retryKey) { state.pendingText = text; toast("Команда будет доступна после завершения текущего шага."); return; }
    var waitingInput = state.runs.find(function (r) { return r.chat_id === state.activeChatId && r.status === "waiting_input" && r.question; });
    if (waitingInput && text && !contextSource && !replaceRunId && !explainPaymentId) {
      state.pendingText = ""; render(); answerQuestion(waitingInput.id, waitingInput.question.id, null, text); return;
    }
    if (!replaceRunId && state.composerReplaceRunId) { replaceRunId = state.composerReplaceRunId; state.composerReplaceRunId = null; }
    if (!explainPaymentId && !replaceRunId && text) {
      var openPaymentRun = state.runs.find(function (r) { return r.chat_id === state.activeChatId && r.status === "waiting_confirmation" && r.payment_id; });
      if (openPaymentRun && /почему|расч[её]т|остат|прогноз|источник|получил ли/.test(text.toLowerCase())) explainPaymentId = openPaymentRun.payment_id;
    }
    var attachmentName = state.file && state.file.name;
    if (text.length > 4000) { toast("Сообщение длиннее 4000 символов"); return; }
    var current = activeChat();
    if (state.mode === "http" && !current) {
      try { await createChatHttp(); current = activeChat(); } catch (e) { showError(e); return; }
    }
    if (state.mode === "mock" && !current) { createChatMock(); current = activeChat(); }
    var retryMessage = retryKey && state.messages.find(function (m) { return m.client_command_id === retryKey; });
    var attachmentIds = retryMessage ? (retryMessage.attachment_ids || []) : [];
    try {
      if (state.file && !retryMessage) {
        if (state.mode === "http") {
          if (!state.file.uploaded) {
            state.file.state = "Загружаем…"; renderChat();
            var fd = new FormData(); fd.append("file", state.file.file);
            var attachment = await request("/chats/" + encodeURIComponent(current.id) + "/attachments", { method: "POST", body: fd, idempotency: state.file.key });
            state.file.uploaded = attachment.id;
          }
          attachmentIds.push(state.file.uploaded);
        } else {
          state.file.state = "Прикреплён"; state.file.uploaded = "att_" + state.file.key.slice(0, 8);
          attachmentIds.push(state.file.uploaded);
        }
        state.attachmentMap[state.file.uploaded] = { name: state.file.name, type: state.file.type, size: state.file.size, url: state.file.url || null };
      }
    } catch (e) { if (state.file) state.file.state = "Ошибка загрузки"; renderChat(); showError(e); return; }
    var key = retryKey || uuid();
    var optimistic = retryMessage || { id: "local_" + key, chat_id: current.id, role: "user", client_command_id: key, text: text, created_at: new Date().toISOString(), attachment_ids: attachmentIds, cards: [], status: "sending" };
    optimistic.status = "sending"; optimistic.context_source = contextSource || optimistic.context_source || null;
    upsertMessage(optimistic); state.pendingText = ""; state.file = null; state.activity = "Отправляется"; render();
    try {
      if (state.mode === "mock") {
        mockSend(current.id, text, attachmentIds, key, contextSource, replaceRunId, explainPaymentId, attachmentName);
      } else {
        var payload = { text: text, attachment_ids: attachmentIds };
        if (contextSource) payload.context_source = contextSource;
        if (replaceRunId) payload.replace_run_id = replaceRunId;
        if (explainPaymentId) payload.explain_payment_id = explainPaymentId;
        var ack = await request("/chats/" + encodeURIComponent(current.id) + "/messages", {
          method: "POST", body: JSON.stringify(payload), idempotency: key
        });
        optimistic.status = "sent"; optimistic.run_id = ack.run_id; optimistic.id = ack.message_id;
        upsertRun({ id: ack.run_id, chat_id: current.id, status: "queued", message_id: ack.message_id, trace_id: ack.trace_id, steps: [] });
        state.activity = "Запрос принят";
        await loadChatHttp(current.id);
      }
    } catch (e) {
      optimistic.status = "Не отправлено · " + (e.body && e.body.message || e.message);
      upsertMessage(optimistic); state.pendingText = text; state.activity = ""; render(); showError(e);
    }
  }
  function renderChat() {
    var list = document.getElementById("chat-list");
    if (list) list.innerHTML = renderMessages();
    bindChat();
  }
  function bindChat() {
    var send = document.getElementById("send-message");
    var input = document.getElementById("composer-text");
    if (input) {
      input.oninput = function () { state.pendingText = input.value; };
      input.onkeydown = function (e) {
        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(input.value); }
      };
    }
    if (send) send.onclick = function () { sendMessage(input && input.value); };
    root.querySelectorAll("[data-suggest]").forEach(function (b) { b.onclick = function () { sendMessage(b.dataset.suggest); }; });
      root.querySelectorAll("[data-answer-run]").forEach(function (b) {
      b.onclick = function () { answerQuestion(b.dataset.answerRun, b.dataset.question, b.dataset.option, null); };
    });
    root.querySelectorAll("[data-answer-submit]").forEach(function (b) {
      b.onclick = function () {
        var fieldEl = root.querySelector('[data-answer-text="' + CSS.escape(b.dataset.answerSubmit) + '"]');
        if (fieldEl && fieldEl.value.trim()) answerQuestion(b.dataset.answerSubmit, b.dataset.question, null, fieldEl.value.trim());
      };
    });
    root.querySelectorAll("[data-decision]").forEach(function (b) { b.onclick = function () { decidePayment(b.dataset.paymentId, b.dataset.decision, Number(b.dataset.version)); }; });
    root.querySelectorAll("[data-retry-message]").forEach(function (b) {
      b.onclick = function () {
        var msg = state.messages.find(function (m) { return m.client_command_id === b.dataset.retryMessage; });
        if (msg) sendMessage(msg.text, msg.context_source, null, null, msg.client_command_id);
      };
    });
    root.querySelectorAll("[data-action]").forEach(function (b) { b.onclick = function () { action(b.dataset.action, b); }; });
    root.querySelectorAll("[data-source-kind]").forEach(function (b) { b.onclick = function () { openSource(b.dataset.sourceKind, b.dataset.sourceId); }; });
    root.querySelectorAll("[data-nav]").forEach(function (b) { b.onclick = function () { navigate(b.dataset.nav); }; });
    var picker = document.getElementById("file-picker");
    if (picker) picker.onchange = function () { chooseFile(picker.files && picker.files[0]); };
  }
  async function answerQuestion(runId, questionId, optionId, text) {
    if (state.questionBusy) return;
    state.questionBusy = true;
    try {
      if (state.mode === "mock") mockAnswer(runId, questionId, optionId, text);
      else {
        var body = { question_id: questionId };
        if (optionId) body.option_id = optionId; else body.text = text;
        await request("/runs/" + encodeURIComponent(runId) + "/answers", { method: "POST", body: JSON.stringify(body), idempotency: uuid() });
        state.activity = "Ответ принят"; render();
        await loadChatHttp(state.activeChatId);
      }
    } catch (e) { showError(e); }
    finally { state.questionBusy = false; }
  }
  function chooseFile(file) {
    if (!file) return;
    var max = 10 * 1024 * 1024;
    var typeOk = ["application/pdf", "image/png", "image/jpeg"].includes(file.type) ||
      /\.(pdf|png|jpe?g)$/i.test(file.name);
    if (!typeOk) { toast("Можно прикрепить PDF, PNG или JPEG. Текст сообщения сохранён."); return; }
    if (file.size > max) { toast("Файл превышает 10 МиБ. Выберите другой; текст сообщения сохранён."); return; }
    var url = null;
    if (file.type === "application/pdf" || file.type.indexOf("image/") === 0) url = URL.createObjectURL(file);
    state.file = { file: file, name: file.name, size: file.size, type: file.type, url: url, key: uuid(), state: "Выбран" };
    renderChat();
  }
  async function voiceAction(button) {
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (state.recording) {
      if (state.recording.recorder) state.recording.recorder.stop();
      else if (state.recording.recognition) state.recording.recognition.stop();
      return;
    }
    if (state.session.speech_mode === "server") {
      if (!navigator.mediaDevices || !window.MediaRecorder) { toast("Запись аудио недоступна. Введите сообщение текстом."); return; }
      if (state.recording) { if (state.recording.recorder) state.recording.recorder.stop(); return; }
      try {
        var stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        var ogg = MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported("audio/ogg;codecs=opus");
        var rec = new MediaRecorder(stream, ogg ? { mimeType: "audio/ogg;codecs=opus" } : undefined);
        var recording = { recorder: rec, stream: stream, cancelled: false };
        var chunks = [];
        rec.ondataavailable = function (e) { if (e.data.size) chunks.push(e.data); };
        rec.onstop = async function () {
          stream.getTracks().forEach(function (t) { t.stop(); });
          state.recording = null;
          renderChat();
          if (recording.cancelled) { toast("Диктовка отменена. Набранный текст сохранён."); return; }
          var blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
          if (!blob.size) { toast("Пустая запись. Текстовый ввод доступен."); return; }
          if (state.mode === "mock") { toast("Локальная речь: настройте browser-модель, чтобы распознать запись."); return; }
          try {
            var audio = /audio\/(ogg|wav)|audio\/x-wav/i.test(blob.type) ? blob : await convertToWav(blob);
            if (audio.size > 8 * 1024 * 1024) { toast("Запись больше 8 МиБ. Сократите её и попробуйте снова."); return; }
            var fd = new FormData(); fd.append("audio", audio, audio.type.indexOf("ogg") >= 0 ? "recording.ogg" : "recording.wav");
            var result = await request("/speech/transcriptions", { method: "POST", body: fd });
            appendTranscript(result.text);
          } catch (e) { showError(e); toast("Не удалось распознать речь. Текстовый ввод доступен."); }
        };
        rec.start(); state.recording = recording;
        toast("Идёт запись. Нажмите «Готово» для распознавания или «Отмена».");
        setTimeout(function () { if (state.recording === recording) rec.stop(); }, 120000);
        renderChat();
      } catch (_) { toast("Нет доступа к микрофону. Введите сообщение текстом."); }
      return;
    }
    if (!SR) { toast("Распознавание речи в этом браузере недоступно. Введите текст."); return; }
    var recognition = new SR(); recognition.lang = "ru-RU"; recognition.interimResults = false; recognition.maxAlternatives = 1;
    var localRecording = { local: true, recognition: recognition, cancelled: false };
    state.recording = localRecording; renderChat();
    recognition.onresult = function (e) { appendTranscript(e.results[0][0].transcript); };
    recognition.onerror = function () { toast("Не удалось распознать речь. Введите текст вручную."); };
    recognition.onend = function () { if (state.recording === localRecording) state.recording = null; renderChat(); };
    try { recognition.start(); } catch (_) { state.recording = null; renderChat(); toast("Микрофон сейчас недоступен."); }
  }
  async function convertToWav(blob) {
    var Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) throw new Error("В браузере недоступно преобразование аудио в WAV.");
    var context = new Audio();
    try {
      var decoded = await context.decodeAudioData(await blob.arrayBuffer());
      var sourceRate = decoded.sampleRate, targetRate = 16000;
      var frames = Math.ceil(decoded.duration * targetRate), mono = new Float32Array(frames);
      for (var i = 0; i < frames; i++) {
        var start = Math.floor(i * sourceRate / targetRate);
        var end = Math.min(decoded.length, Math.floor((i + 1) * sourceRate / targetRate));
        var sum = 0, count = 0;
        for (var c = 0; c < decoded.numberOfChannels; c++) {
          var channel = decoded.getChannelData(c);
          for (var j = start; j < Math.max(start + 1, end); j++) { if (j < channel.length) { sum += channel[j]; count++; } }
        }
        mono[i] = count ? sum / count : 0;
      }
      var buffer = new ArrayBuffer(44 + mono.length * 2), view = new DataView(buffer);
      function put(offset, value) { for (var k = 0; k < value.length; k++) view.setUint8(offset + k, value.charCodeAt(k)); }
      put(0, "RIFF"); view.setUint32(4, 36 + mono.length * 2, true); put(8, "WAVE"); put(12, "fmt ");
      view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
      view.setUint32(24, targetRate, true); view.setUint32(28, targetRate * 2, true);
      view.setUint16(32, 2, true); view.setUint16(34, 16, true); put(36, "data"); view.setUint32(40, mono.length * 2, true);
      for (var n = 0; n < mono.length; n++) {
        var sample = Math.max(-1, Math.min(1, mono[n]));
        view.setInt16(44 + n * 2, sample < 0 ? sample * 32768 : sample * 32767, true);
      }
      return new Blob([buffer], { type: "audio/wav" });
    } finally { context.close().catch(function () {}); }
  }
  function appendTranscript(text) {
    var input = document.getElementById("composer-text");
    state.pendingText = (state.pendingText ? state.pendingText.trimEnd() + " " : "") + String(text || "").trim();
    if (input) { input.value = state.pendingText; input.focus(); }
    toast("Транскрипт добавлен в текст. Проверьте его и нажмите «Отправить».");
  }
  function action(name, el) {
    if (name === "menu") { state.sidebarOpen = !state.sidebarOpen; render(); return; }
    if (name === "new-chat") { if (state.mode === "mock") createChatMock(); else createChatHttp().then(function () { state.messages = []; state.runs = []; navigate("chat"); }).catch(showError); return; }
    if (name === "preferences") { navigate("settings"); return; }
    if (name === "logout") { logout(); return; }
    if (name === "profile") { modal("Демопрофиль", '<p>' + escapeHtml(state.session.client.name) + "</p><p>Бизнес-дата: " + day(state.session.business_date) + "</p><p>Сессия до " + time(state.session.expires_at) + "</p>", [{ text: "Закрыть", action: closeModal }]); return; }
    if (name === "toggle-follow") { updatePreference("follow_agent", !state.session.preferences.follow_agent); return; }
    if (name === "resume-agent") { state.followPaused = false; state.activity = ""; var p = Object.values(state.payments).find(function (x) { return x.status === "pending_confirmation"; }); if (p) state.page = "payment"; else state.page = "statement"; render(); return; }
    if (name === "refresh-overview") { refreshOverview(); return; }
    if (name === "load-summary") { loadSummary().then(render).catch(showError); return; }
    if (name === "ask-forecast") { state.pendingText = "Хватит ли денег до конца месяца?"; navigate("chat"); return; }
    if (name === "apply-filters") {
      state.accountId = document.getElementById("account-select").value;
      state.from = document.getElementById("from-date").value;
      state.to = addDays(document.getElementById("to-date").value, 1);
      state.direction = document.getElementById("direction-select").value;
      var qs = new URLSearchParams({ account_id: state.accountId, from: state.from, to: state.to });
      if (state.direction) qs.set("direction", state.direction);
      history.replaceState({}, "", "/statement?" + qs.toString());
      state.cursor = null; refreshStatement(); render(); return;
    }
    if (name === "load-more") { loadMore(); return; }
    if (name === "clear-highlight") { state.highlightedId = null; render(); return; }
    if (name === "change-period") { state.from = "2026-11-01"; state.to = "2026-12-02"; render(); return; }
    if (name === "refresh-payment") { refreshPayment(el.dataset.payment); return; }
    if (name === "edit-payment") { var pay = state.payments[el.dataset.payment]; if (pay) { state.composerReplaceRunId = pay.run_id; state.pendingText = "Измени платёж для " + pay.recipient_name + ": "; navigate("chat"); var input = document.getElementById("composer-text"); if (input) input.focus(); } return; }
    if (name === "explain-payment") { sendMessage("Почему такой расчёт?", { kind: "payment", id: el.dataset.payment }, null, el.dataset.payment); return; }
    if (name === "repeat-transaction") { var t = state.transactions.find(function (x) { return x.id === el.dataset.id; }); sendMessage("Повтори этот платёж", { kind: "transaction", id: el.dataset.id }); if (t) navigate("chat"); return; }
    if (name === "back") { if (state.routeBack) { history.pushState({}, "", state.routeBack); state.routeBack = ""; render(); } else { history.back(); } return; }
    if (name === "attach") { document.getElementById("file-picker").click(); return; }
    if (name === "remove-file") { if (state.file && state.file.url) URL.revokeObjectURL(state.file.url); state.file = null; renderChat(); return; }
    if (name === "cancel-recording") {
      if (state.recording) {
        state.recording.cancelled = true;
        if (state.recording.recorder && state.recording.recorder.state !== "inactive") state.recording.recorder.stop();
        else if (state.recording.recognition) { state.recording.recognition.abort(); state.recording = null; renderChat(); toast("Диктовка отменена. Набранный текст сохранён."); }
      }
      return;
    }
    if (name === "voice") { voiceAction(el); return; }
    if (name === "toggle-follow") { updatePreference("follow_agent", !state.session.preferences.follow_agent); return; }
  }
  async function refreshPayment(id) {
    if (state.mode === "http") {
      try { var p = await request("/payments/" + encodeURIComponent(id)); upsertPayment(p); render(); }
      catch (e) { showError(e); }
    } else { var item = state.payments[id]; if (item) render(); }
  }
  async function decidePayment(id, decision, version) {
    var p = state.payments[id];
    if (!p || p.status !== "pending_confirmation") { toast("Это решение уже закрыто. Обновляю статус."); refreshPayment(id); return; }
    if (decision === "confirm" && new Date(p.expires_at).getTime() <= Date.now()) { p.status = "expired"; render(); toast("Срок решения истёк. Подготовьте новый предпросмотр."); return; }
    var button = root.querySelector('[data-decision="' + decision + '"][data-payment-id="' + CSS.escape(id) + '"]');
    if (button) button.disabled = true;
    if (decision === "confirm" && !window.confirm("Подтвердить и отправить " + rub(p.amount_minor) + " получателю " + p.recipient_name + "?")) { render(); return; }
    try {
      if (state.mode === "mock") {
        if (decision === "cancel") mockCancel(p);
        else mockConfirm(p, version);
      } else {
        var decisionKey = state.decisionKeys[id + ":" + decision] || uuid();
        state.decisionKeys[id + ":" + decision] = decisionKey;
        var response = await request("/payments/" + encodeURIComponent(id) + "/decisions", {
          method: "POST", idempotency: decisionKey, body: JSON.stringify({ decision: decision, version: version })
        });
        upsertPayment(response);
        await refreshPayment(id);
      }
    } catch (e) {
      if (state.mode === "http") await refreshPayment(id);
      showError(e);
    }
    render();
  }
  function modal(title, body, actions) {
    var div = document.createElement("div"); div.className = "modal-cover"; div.id = "modal";
    div.innerHTML = '<section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><header class="modal-head"><h2 id="modal-title">' + escapeHtml(title) + '</h2><button aria-label="Закрыть" data-close-modal>×</button></header><div class="modal-body">' + body + '</div><footer class="modal-footer">' + (actions || []).map(function (a, i) { return '<button class="btn ' + (a.primary ? "primary" : "") + '" data-modal-action="' + i + '">' + escapeHtml(a.text) + "</button>"; }).join("") + "</footer></section>";
    document.body.appendChild(div);
    div.querySelector("[data-close-modal]").onclick = closeModal;
    div.addEventListener("click", function (e) { if (e.target === div) closeModal(); });
    div.querySelectorAll("[data-modal-action]").forEach(function (b) { b.onclick = function () { var a = actions[Number(b.dataset.modalAction)]; if (a && a.action) a.action(div); }; });
    div.onkeydown = function (e) { if (e.key === "Escape") closeModal(); };
  }
  function closeModal() { var el = document.getElementById("modal"); if (el) el.remove(); }
  async function logout() {
    if (state.eventSource) state.eventSource.close();
    try { if (state.mode === "http") await request("/session", { method: "DELETE" }); } catch (_) {}
    localStorage.removeItem(STORAGE); state.mode = "login"; state.session = null; state.error = ""; state.messages = []; state.accounts = []; loginView();
  }
  function showError(e) {
    var msg = e && e.body && e.body.message || e && e.message || "Возникла ошибка";
    if (e && e.status === 401) {
      state.mode = "login"; state.session = null;
      state.error = "Сессия истекла. Войдите снова, чтобы открыть новую демосреду.";
      loginView(); return;
    }
    toast(msg);
    var host = document.getElementById("chat-list");
    if (host && e && e.status >= 500) {
      host.insertAdjacentHTML("beforeend", '<div class="error-box" role="alert">Не удалось прочитать данные. Известное состояние сохранено. ' + escapeHtml(msg) + ' <button class="link-button" data-action="refresh-overview">Повторить чтение</button></div>');
      bindChat();
    }
  }
  window.addEventListener("popstate", function () { parseRoute(); render(); });
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && state.mode === "http") {
      request("/accounts").then(function (r) { state.accounts = r.items || state.accounts; render(); }).catch(function () {});
      Object.values(state.payments).filter(function (p) { return ["submitting", "reconciling", "accepted", "awaiting_second_signature"].includes(p.status); }).forEach(refreshPayment);
    }
  });

  /* Local adapter: scenario-driven, persistent, synthetic. It emits the same event vocabulary as the HTTP client. */
  function mockSeq(chatId) {
    var d = readLocal() || {};
    d.seq = d.seq || {};
    d.seq[chatId] = (d.seq[chatId] || 0) + 1;
    try { localStorage.setItem(STORAGE, JSON.stringify(Object.assign(d, { session: state.session, accounts: state.accounts, transactions: state.transactions, chats: state.chats, activeChatId: state.activeChatId, messages: state.messages, runs: state.runs, payments: state.payments, seq: state.mockSeqs }))); } catch (_) {}
    state.mockSeqs = d.seq;
    return d.seq[chatId];
  }
  function emit(type, runId, data) {
    var sourceRun = runById(runId);
    var chatId = sourceRun && sourceRun.chat_id || state.activeChatId;
    var packet = { seq: mockSeq(chatId), chat_id: chatId, run_id: runId, type: type, at: new Date().toISOString(), data: data };
    applyEvent(packet, true);
  }
  function mockSend(chatId, text, attachments, key, contextSource, replaceRunId, explainPaymentId, attachmentName) {
    var user = state.messages.find(function (m) { return m.client_command_id === key; });
    if (user) { user.id = "msg_" + key.slice(0, 8); user.status = "sent"; }
    var chat = state.chats.find(function (x) { return x.id === chatId; });
    if (chat && (!chat.title || chat.title === "Новый диалог")) chat.title = (text || "Разбор счёта").slice(0, 60);
    var matchAmount = String(text || "").match(/(\d+(?:[.,]\d{1,2})?)/);
    var run = { id: "run_" + uuid().slice(0, 8), chat_id: chatId, message_id: user && user.id, trace_id: uuid(), status: "queued", question: null, payment_id: null, steps: [], error: null, intent_amount_minor: matchAmount ? moneyFromInput(matchAmount[1]) : null, attachment_name: attachmentName || null };
    user.run_id = run.id;
    emit("message.added", run.id, { message: user });
    emit("run.updated", run.id, { run: run });
    if (replaceRunId) {
      var previousRun = runById(replaceRunId);
      var previousPayment = previousRun && previousRun.payment_id && state.payments[previousRun.payment_id];
      if (previousPayment && previousPayment.status === "pending_confirmation") {
        previousPayment.status = "superseded"; previousPayment.revision++;
        emit("payment.updated", previousRun.id, { payment: previousPayment, ui: null });
      }
      if (previousRun) { previousRun.status = "cancelled"; emit("run.updated", previousRun.id, { run: previousRun }); }
    }
    setTimeout(function () { mockRun(run, text, attachments, contextSource, explainPaymentId, replaceRunId); }, 280);
    saveLocal();
  }
  function mockRun(run, text, attachments, contextSource, explainPaymentId, replaceRunId) {
    run.status = "running"; emit("run.updated", run.id, { run: run });
    var lower = String(text || "").toLowerCase();
    if (explainPaymentId) {
      var target = state.payments[explainPaymentId];
      var answer = target ? "Расчёт сохранён для версии " + target.version + ". До решения банк не создавал нового документа. " +
        (target.forecast ? "После платежа на счёте будет " + rub(target.forecast.after_candidate_minor) + "; " + (target.forecast.first_shortfall_date ? "по плану на " + day(target.forecast.first_shortfall_date) + " не хватит " + rub(target.forecast.shortfall_minor) : "нехватки по известным данным нет") + "." : "") :
        "У этого платежа нет доступного снимка.";
      mockAssistant(run, answer, [], target ? [{ kind: "payment", id: target.id, label: "Предпросмотр платежа" }] : []);
      run.status = "waiting_confirmation"; emit("run.updated", run.id, { run: run }); return;
    }
    if (attachments.length) {
      mockStep(run, "Разбираю приложенный документ", "step_file", "started");
      setTimeout(function () {
        var extracted = {
          attachment_id: attachments[0] || "att_local",
          fields: [
            { key: "recipient_name", value: "ООО «Альфа»", state: "read", page: 1, excerpt: "Поставщик: ООО «Альфа»" },
            { key: "unp", value: "190000001", state: "read", page: 1, excerpt: "УНП 190000001" },
            { key: "iban", value: "BY00 DEMO 0000 0000 0000 0000 0000", state: "read", page: 1, excerpt: "Счёт получателя" },
            { key: "invoice_number", value: "СЧ-2411", state: "read", page: 1, excerpt: "Счёт № СЧ-2411" },
            { key: "invoice_date", value: "2026-11-24", state: "read", page: 1, excerpt: "от 24.11.2026" },
            { key: "amount", value: /нечитаем/i.test(run.attachment_name || "") ? null : "840.50", state: /нечитаем/i.test(run.attachment_name || "") ? "ambiguous" : "read", page: 1, excerpt: /нечитаем/i.test(run.attachment_name || "") ? null : "Итого к оплате 840,50 BYN" },
            { key: "currency", value: "BYN", state: "read", page: 1, excerpt: "BYN" },
            { key: "purpose", value: "Оплата материалов по счёту СЧ-2411", state: "read", page: 1, excerpt: "За материалы" }
          ],
          issues: /нечитаем/i.test(run.attachment_name || "") ? ["Не удалось надёжно прочитать сумму. Уточните её в сообщении перед подготовкой платежа."] : [],
          matched_counterparty_id: "party_alpha"
        };
        var assistant = mockAssistant(run, "Счёт прочитан. Проверьте источник каждого поля и сообщите исправления, если они нужны.", [{ id: "card_extract_" + run.id, type: "extraction", data: extracted }], [{ kind: "attachment", id: extracted.attachment_id, label: "Синтетический счёт" }]);
        mockStep(run, "Документ разобран; сумму требуется проверить", "step_file", "finished");
        run.status = "completed"; emit("run.updated", run.id, { run: run }); return assistant;
      }, 350);
      return;
    }
    if (/вектор/.test(lower) && !contextSource) {
      mockStep(run, "Ищу контрагентов по справочнику", "step_party", "started");
      setTimeout(function () {
        mockStep(run, "Найдено два совпадения", "step_party", "finished");
        var q = { id: "question_vector_" + run.id, text: "Какому контрагенту «Вектор» подготовить платёж?", allow_text: true, options: [
          { id: "party_vector_a", label: "ЧУП «Вектор»", detail: "УНП 190000002 · счёт заканчивается на 4231" },
          { id: "party_vector_b", label: "ООО «Вектор»", detail: "УНП 190000003 · счёт заканчивается на 0027" }
        ] };
        run.status = "waiting_input"; run.question = q; emit("question.opened", run.id, { question: q }); emit("run.updated", run.id, { run: run });
        mockAssistant(run, "В справочнике два контрагента с таким названием. Выберите нужного.", [], []);
      }, 280);
      return;
    }
    if (/покажи счета|мои счета|счета\??/.test(lower)) {
      mockStep(run, "Читаю счета демосессии", "step_accounts", "started");
      setTimeout(function () {
        mockStep(run, "Счета получены", "step_accounts", "finished");
        mockAssistant(run, "Доступно 19 830 BYN на основном счёте и 200 BYN на резервном.", [{ id: "card_accounts_" + run.id, type: "accounts", data: { items: state.accounts } }], state.accounts.map(function (a) { return { kind: "account", id: a.id, label: a.name + " · " + a.last_four }; }));
        run.status = "completed"; emit("run.updated", run.id, { run: run });
      }, 200); return;
    }
    if (/альф|последн|повтори|повтор/.test(lower) || (contextSource && contextSource.kind === "transaction")) {
      mockStep(run, "Ищу последний исполненный платёж", "step_lookup", "started");
      if (state.session.preferences.follow_agent) emit("step.started", run.id, { step: run.steps[run.steps.length - 1], ui: { action: "open_statement", account_id: "acc_main" } });
      setTimeout(function () {
        var t = state.transactions.find(function (x) { return x.id === (contextSource && contextSource.id) || x.id === "tx_alpha_last"; });
        mockStep(run, "Найден платёж ООО «Альфа»", "step_lookup", "finished");
        emit("step.finished", run.id, { step: run.steps[run.steps.length - 1], ui: { action: "highlight_transaction", account_id: t.account_id, transaction_id: t.id } });
        if (!/повтор|перевед|оплат|плат[её]ж|подготов/.test(lower)) {
          mockAssistant(run, "Последний исполненный исходящий платёж ООО «Альфа» — 24 ноября, 840,50 BYN, оплата материалов.", [{ id: "card_tx_" + run.id, type: "transaction", data: t }], [{ kind: "transaction", id: t.id, label: "Операция от 24 ноября" }, { kind: "document", id: t.document_id, label: "Документ " + t.document_id }]);
          run.status = "completed"; emit("run.updated", run.id, { run: run }); return;
        }
        if (replaceRunId && !run.intent_amount_minor) {
          var amountQuestion = { id: "question_amount_" + run.id, text: "Какую сумму поставить в новом предпросмотре?", allow_text: true, options: [] };
          run.status = "waiting_input"; run.question = amountQuestion;
          emit("question.opened", run.id, { question: amountQuestion }); emit("run.updated", run.id, { run: run });
          mockAssistant(run, amountQuestion.text, [], []); return;
        }
        var requested = run.intent_amount_minor || 84050;
        var paymentPurpose = requested === 84050 ? "Оплата материалов" : "Повтор платежа по поручению пользователя";
        setTimeout(function () { mockCreatePreview(run, "party_alpha", requested, paymentPurpose, t); }, 260);
      }, 320); return;
    }
    if (/резерв/.test(lower)) {
      mockStep(run, "Проверяю остаток резервного счёта", "step_balance", "started");
      setTimeout(function () {
        mockStep(run, "Проверка доступного остатка завершена", "step_balance", "finished");
        run.status = "failed"; run.error = { code: "insufficient_funds", message: "На резервном счёте доступно 200 BYN. Для платежа 250 BYN не хватает 50 BYN. Платёж не подготовлен и банк не вызывался.", recovery: "change_input" };
        emit("run.updated", run.id, { run: run });
        mockAssistant(run, run.error.message + " Можно уменьшить сумму или выбрать основной счёт.", [], [{ kind: "account", id: "acc_reserve", label: "Резервный счёт · 1048" }]);
      }, 250); return;
    }
    if (/хватит|прогноз|до конца|аренд/.test(lower)) {
      mockStep(run, "Считаю остаток и известные обязательства", "step_forecast", "started");
      setTimeout(function () {
        var f = makeForecast(0);
        mockStep(run, "Прогноз рассчитан из известных записей", "step_forecast", "finished");
        mockAssistant(run, "По известным данным к 20 декабря для аренды в 19 200 BYN не хватит 210,50 BYN. Незапланированные поступления не учтены.", [{ id: "card_forecast_" + run.id, type: "forecast", data: f }], f.sources);
        run.status = "completed"; emit("run.updated", run.id, { run: run });
      }, 300); return;
    }
    if (/переведи|перечисли|плат[её]ж|оплат/.test(lower)) {
      var amount = lower.match(/(\d+(?:[.,]\d{1,2})?)/);
      if (!amount) {
        var q2 = { id: "question_amount_" + run.id, text: "Какую сумму и какому получателю подготовить?", allow_text: true, options: [] };
        run.status = "waiting_input"; run.question = q2; emit("question.opened", run.id, { question: q2 }); emit("run.updated", run.id, { run: run });
        mockAssistant(run, q2.text, [], []); return;
      }
      var minor = moneyFromInput(amount[1]);
      var party = /вектор/.test(lower) ? "party_vector_a" : "party_alpha";
      mockCreatePreview(run, party, minor, "Оплата по поручению пользователя", null); return;
    }
    mockStep(run, "Читаю данные для ответа", "step_read", "started");
    setTimeout(function () {
      mockStep(run, "Проверенных данных недостаточно для банковского действия", "step_read", "finished");
      mockAssistant(run, "Я могу показать счета и движения, найти исполненный платёж, рассчитать остаток по известным обязательствам или подготовить предпросмотр. Для перевода уточните получателя и сумму; реквизиты не буду угадывать.", [], []);
      run.status = "completed"; emit("run.updated", run.id, { run: run });
    }, 250);
  }
  function mockStep(run, label, id, stage) {
    var step = { id: id, label: label, status: stage === "started" ? "running" : "done", source: null };
    run.steps = run.steps || [];
    var i = run.steps.findIndex(function (s) { return s.id === id; });
    if (i < 0) run.steps.push(step); else run.steps[i] = step;
    emit(stage === "started" ? "step.started" : "step.finished", run.id, { step: step, ui: null });
    state.activity = stage === "started" ? label : "";
  }
  function mockAssistant(run, text, cards, sources) {
    var msg = { id: "msg_agent_" + uuid().slice(0, 8), chat_id: run.chat_id, role: "assistant", text: text, created_at: new Date().toISOString(), run_id: run.id, attachment_ids: [], cards: cards || [], sources: sources || [] };
    state.messages.push(msg); emit("message.added", run.id, { message: msg });
    (cards || []).forEach(function (card) { emit("card.added", run.id, { message_id: msg.id, card: card, ui: null }); });
    return msg;
  }
  function makeForecast(candidate) {
    var after = 1983000 - Number(candidate || 0);
    return {
      account_id: "acc_main", currency: "BYN", from: DEMO_DAY, to: "2026-12-31", as_of: DEMO_DAY,
      available_minor: 1983000, candidate_minor: Number(candidate || 0), after_candidate_minor: after,
      closing_minor: after - 1920000, minimum_minor: after - 1920000,
      first_shortfall_date: after < 1920000 ? "2026-12-20" : null,
      shortfall_minor: Math.max(0, 1920000 - after),
      entries: [{ date: "2026-12-20", label: "Аренда", direction: "debit", amount_minor: 1920000, source: { kind: "obligation", id: "obl_rent", label: "Аренда · 20 декабря" } }],
      assumptions: ["Счёт acc_main · прогноз по состоянию на 1 декабря 2026", "Поступления, не подтверждённые в плане, не включены"],
      gaps: [], sources: [{ kind: "obligation", id: "obl_rent", label: "Аренда · план платежей" }, { kind: "account", id: "acc_main", label: "Основной счёт" }]
    };
  }
  function mockCreatePreview(run, partyId, amount, purpose, sourceTx) {
    var accountId = /резерв/.test(String(state.messages.filter(function (m) { return m.run_id === run.id; }).map(function (m) { return m.text; }))) ? "acc_reserve" : "acc_main";
    var account = state.accounts.find(function (a) { return a.id === accountId; }) || state.accounts[0];
    if (!account || amount <= 0) {
      run.status = "failed"; run.error = { code: "invalid_input", message: "Сумма должна быть больше нуля.", recovery: "change_input" };
      emit("run.updated", run.id, { run: run }); mockAssistant(run, run.error.message, [], []); return;
    }
    if (amount > account.available_minor) {
      run.status = "failed"; run.error = { code: "insufficient_funds", message: "На счёте " + account.name + " доступно " + rub(account.available_minor) + ". Для платежа " + rub(amount) + " не хватает " + rub(amount - account.available_minor) + ". Предпросмотр не создан.", recovery: "change_input" };
      emit("run.updated", run.id, { run: run }); mockAssistant(run, run.error.message, [], [{ kind: "account", id: account.id, label: account.name }]); return;
    }
    var party = partyId === "party_alpha" ? { id: "party_alpha", name: "ООО «Альфа»", unp: "190000001", last_four: "0042", number: "BY00 DEMO 0000 0000 0000 0000 0000", bic: "DEMO BY 2X", bank: "Демо-банк" } :
      partyId === "party_vector_b" ? { id: partyId, name: "ООО «Вектор»", unp: "190000003", last_four: "0027", number: "BY00 DEMO 0000 0000 0000 0000 0027", bic: "DEMO BY 2X", bank: "Демо-банк" } :
      { id: "party_vector_a", name: "ЧУП «Вектор»", unp: "190000002", last_four: "4231", number: "BY00 DEMO 0000 0000 0000 0000 4231", bic: "DEMO BY 2X", bank: "Демо-банк" };
    var previewId = "pay_" + uuid().slice(0, 8);
    var preview = {
      id: previewId, version: 1, revision: 1, chat_id: run.chat_id, run_id: run.id, status: "pending_confirmation",
      created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 15 * 60000).toISOString(),
      account_id: account.id, account_name: account.name, account_number: "BY00 DEMO 0000 0000 0000 0000 " + account.last_four,
      counterparty_id: party.id, recipient_name: party.name, recipient_unp: party.unp, recipient_number: party.number,
      recipient_bic: party.bic, recipient_bank: party.bank, amount_minor: amount, currency: "BYN", purpose: purpose,
      available_minor: account.available_minor, source: sourceTx ? { kind: "transaction", id: sourceTx.id, label: "Исходный платёж от 24 ноября" } : null,
      forecast: account.id === "acc_main" ? makeForecast(amount) : null, document_id: null, bank_status_label: null, reason: null, receipt: null
    };
    state.payments[previewId] = preview; run.payment_id = previewId; run.status = "waiting_confirmation";
    var card = { id: "payment_" + previewId, type: "payment", data: { payment_id: previewId } };
    var msg = mockAssistant(run, "Подготовил предпросмотр. До вашего подтверждения банковский документ не создаётся.", [card], sourceTx ? [{ kind: "transaction", id: sourceTx.id, label: "Исходный платёж" }] : []);
    emit("payment.updated", run.id, { payment: preview, ui: { action: "show_payment", payment_id: previewId } });
    emit("run.updated", run.id, { run: run });
    saveLocal();
  }
  function mockAnswer(runId, questionId, optionId, text) {
    var run = runById(runId);
    if (!run || !run.question || run.question.id !== questionId) { toast("Вопрос уже закрыт. Обновите диалог."); return; }
    if (run.question.options.length && optionId) {
      var selected = run.question.options.find(function (x) { return x.id === optionId; });
      if (!selected) { toast("Выбор не распознан."); return; }
      run.question = null; run.status = "running";
      state.messages.push({ id: "msg_user_" + uuid().slice(0, 8), chat_id: run.chat_id, role: "user", text: selected.label, created_at: new Date().toISOString(), run_id: run.id, cards: [], sources: [] });
      emit("message.added", run.id, { message: state.messages[state.messages.length - 1] });
      mockCreatePreview(run, selected.id, run.intent_amount_minor || 25000, "Оплата услуг", null);
    } else {
      var answer = String(text || "").trim();
      if (!answer) { toast("Напишите ответ."); return; }
      run.question = null; run.status = "running";
      state.messages.push({ id: "msg_user_" + uuid().slice(0, 8), chat_id: run.chat_id, role: "user", text: answer, created_at: new Date().toISOString(), run_id: run.id, cards: [], sources: [] });
      emit("message.added", run.id, { message: state.messages[state.messages.length - 1] });
      var amount = answer.match(/(\d+(?:[.,]\d{1,2})?)/);
      if (amount) mockCreatePreview(run, "party_alpha", moneyFromInput(amount[1]), "Оплата по уточнению", null);
      else { run.status = "failed"; run.error = { message: "Не удалось однозначно определить сумму и получателя.", recovery: "change_input" }; emit("run.updated", run.id, { run: run }); }
    }
  }
  function mockCancel(p) {
    p.status = "cancelled"; p.revision++; p.reason = "Предпросмотр отменён пользователем.";
    var run = runById(p.run_id); if (run) run.status = "cancelled";
    emit("payment.updated", p.run_id, { payment: p, ui: null });
    if (run) emit("run.updated", run.id, { run: run });
    mockAssistant(run || { id: p.run_id, chat_id: p.chat_id }, "Предпросмотр отменён. Банк не получал поручение.", [], [{ kind: "payment", id: p.id, label: "Отменённый предпросмотр" }]);
    saveLocal();
  }
  function mockConfirm(p, version) {
    if (p.status !== "pending_confirmation" || p.version !== version) { toast("Предпросмотр изменился. Проверьте актуальные реквизиты."); return; }
    var account = state.accounts.find(function (a) { return a.id === p.account_id; });
    if (!account || account.available_minor < p.amount_minor) {
      p.status = "declined"; p.revision++; p.reason = "Недостаточно доступных средств при подтверждении.";
      emit("payment.updated", p.run_id, { payment: p }); render(); return;
    }
    p.status = "submitting"; p.revision++; p.bank_status_label = "Обработка";
    account.available_minor -= p.amount_minor;
    emit("payment.updated", p.run_id, { payment: p });
    render(); saveLocal();
    setTimeout(function () {
      p.status = "accepted"; p.revision++; p.document_id = "doc_" + uuid().slice(0, 8); p.bank_status_label = "Принят банком";
      emit("payment.updated", p.run_id, { payment: p });
      var run = runById(p.run_id); if (run) { run.status = "completed"; emit("run.updated", run.id, { run: run }); }
      mockAssistant(run || { id: p.run_id, chat_id: p.chat_id }, "Банк принял поручение к обработке. Исполнение ещё не подтверждено.", [{ id: "payment_" + p.id, type: "payment", data: { payment_id: p.id } }], [{ kind: "document", id: p.document_id, label: "Документ " + p.document_id }]);
      saveLocal();
      setTimeout(function () {
        if (p.status !== "accepted") return;
        p.status = "executed"; p.revision++; p.bank_status_label = "Исполнен";
        var now = new Date().toISOString();
        var tx = { id: "tx_" + uuid().slice(0, 8), account_id: p.account_id, counterparty_id: p.counterparty_id, counterparty_name: p.recipient_name, document_id: p.document_id, booked_at: now, direction: "debit", amount_minor: p.amount_minor, currency: "BYN", purpose: p.purpose };
        account.ledger_minor -= p.amount_minor;
        account.available_minor = Math.max(0, account.available_minor);
        state.transactions.unshift(tx);
        p.receipt = { document_id: p.document_id, transaction_id: tx.id, executed_at: now, amount_minor: p.amount_minor, currency: "BYN", ledger_after_minor: account.ledger_minor };
        emit("payment.updated", p.run_id, { payment: p, ui: { action: "show_payment", payment_id: p.id } });
        mockAssistant(run || { id: p.run_id, chat_id: p.chat_id }, "Платёж исполнен банком плательщика. Это не подтверждает зачисление денег на счёт получателя.", [{ id: "payment_" + p.id, type: "payment", data: { payment_id: p.id } }], [{ kind: "transaction", id: tx.id, label: "Новое движение" }]);
        saveLocal(); render();
      }, 2400);
    }, 600);
  }
  function bindRouteChanges() {
    root.addEventListener("input", function (e) {
      if (e.target.id === "composer-text") state.pendingText = e.target.value;
    });
  }
  bindRouteChanges();
  checkSession();
})();
