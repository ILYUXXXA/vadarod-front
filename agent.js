/* Frontend for the bank-agent v2 contract. Local demo uses the same DTOs as /api/v2. */
(function () {
  "use strict";
  var API = "/api/v2";
  var STORAGE = "bankAgentV2Demo";
  var DEMO_DAY = "2026-12-01";
  var markdown = window.marked && new window.marked.Marked({
    gfm: true,
    breaks: true,
    renderer: {
      html: function (token) { return escapeHtml(token.text); },
      image: function (token) { return escapeHtml(token.text); },
      link: function (token) {
        var title = this.parser.parseInline(token.tokens);
        try {
          var url = new URL(token.href);
          if (url.protocol === "https:" || url.protocol === "http:") {
            return '<a href="' + escapeHtml(url.href) + '" target="_blank" rel="noopener noreferrer">' + title + '</a>';
          }
        } catch (_) { /* A missing or malformed URL remains plain text. */ }
        return title;
      },
      table: function (token) {
        return '<div class="agent-markdown-table" tabindex="0" role="region" aria-label="Таблица из ответа">' +
          window.marked.Renderer.prototype.table.call(this, token) + '</div>';
      }
    }
  });
  var state = {
    mode: "boot", session: null, accounts: [], transactions: [],
    chats: [], activeChatId: null, messages: [], runs: [], payments: {}, stepActions: new Map(),
    view: null, accountId: "acc_main",
    from: "2026-11-01", to: "2026-12-02", direction: "",
    reconnectTimer: null, chatLoad: 0, pendingMessages: {}, decisions: {},
    questionBusy: false, sending: false, pendingText: "", composerReplaceRunId: null,
    file: null, attachmentMap: {}, recording: null, eventSource: null, lastSeq: 0, settingsBusy: false,
    activity: "", toastTimer: null, error: "", mockSeqs: {}, decisionKeys: {}, expiryTimers: {},
    historyOpen: false, chatCursor: null, deletingChat: false, expandedRuns: new Map(),
    drafts: {}, voiceError: "", paymentErrors: {}, unknownDecisions: {},
    stoppingRuns: {}, stopKeys: {}, screenUi: new Map(), refreshingPayments: new Map(),
  };
  var root = null;
  var chatContent = null;
  var initialized = false;
  var spinner = '<span class="agent-spinner" aria-hidden="true"></span>';
  function initialize() {
    if (initialized) return;
    initialized = true;
    root = document.createElement("div");
    root.id = "agent-root";
    root.innerHTML = '<div class="agent-resize-handle" role="separator" tabindex="0" aria-orientation="vertical"' +
      ' aria-label="Ширина чата" aria-controls="agent-chat-content" title="Потяните, чтобы изменить ширину чата"></div>' +
      '<div class="agent-chat-content" id="agent-chat-content"></div>';
    chatContent = root.querySelector("#agent-chat-content");
    document.body.appendChild(root);
    bindChatWidth(root.querySelector(".agent-resize-handle"));
    checkSession();
  }
  function bindChatWidth(handle) {
    var storageKey = "vadarod-chat-width";
    var styles = getComputedStyle(document.body);
    var min = parseInt(styles.getPropertyValue("--copilot-min-width"), 10);
    var max = parseInt(styles.getPropertyValue("--copilot-max-width"), 10);
    var bank = parseInt(styles.getPropertyValue("--copilot-bank-width"), 10);
    var width = 0;
    var drag = null;
    try { width = Number(localStorage.getItem(storageKey)); } catch (_) {}
    if (!Number.isFinite(width) || width < min) width = 0;
    if (width) document.body.style.setProperty("--copilot-preferred-width", width + "px");

    function limit() {
      return Math.max(min, Math.min(max, window.innerWidth - bank));
    }
    function visibleWidth() {
      var preferred = width || parseInt(styles.getPropertyValue("--copilot-default-width"), 10);
      return Math.max(min, Math.min(limit(), Math.round(preferred)));
    }
    function updateHandle() {
      var current = visibleWidth();
      handle.setAttribute("aria-valuemin", min);
      handle.setAttribute("aria-valuemax", limit());
      handle.setAttribute("aria-valuenow", current);
      handle.setAttribute("aria-valuetext", current + " пикселей");
    }
    function setWidth(value) {
      width = Math.max(min, Math.min(limit(), Math.round(value)));
      document.body.style.setProperty("--copilot-preferred-width", width + "px");
      updateHandle();
    }
    function saveWidth() {
      try { localStorage.setItem(storageKey, String(width)); } catch (_) {}
    }

    handle.addEventListener("pointerdown", function (event) {
      if (!event.isPrimary || event.button !== 0) return;
      drag = { id: event.pointerId, x: event.clientX, width: visibleWidth(), moved: false };
      handle.setPointerCapture(event.pointerId);
      root.classList.add("is-resizing");
      handle.focus({ preventScroll: true });
    });
    handle.addEventListener("pointermove", function (event) {
      if (drag?.id !== event.pointerId || (!drag.moved && event.clientX === drag.x)) return;
      drag.moved = true;
      setWidth(drag.width + drag.x - event.clientX);
    });
    handle.addEventListener("lostpointercapture", function (event) {
      if (drag?.id !== event.pointerId) return;
      if (drag.moved) saveWidth();
      drag = null;
      root.classList.remove("is-resizing");
    });
    handle.addEventListener("keydown", function (event) {
      var current = visibleWidth();
      var widths = { ArrowLeft: current + 32, ArrowRight: current - 32, Home: min, End: limit() };
      if (!Object.hasOwn(widths, event.key)) return;
      event.preventDefault();
      setWidth(widths[event.key]);
      saveWidth();
    });
    window.addEventListener("resize", updateHandle);
    updateHandle();
  }
  window.openAgentChat = function () {
    initialize();
    state.openTrigger = document.activeElement;
    document.body.classList.add("agent-open");
    root.classList.add("open");
    render();
    (root.querySelector("#composer-text") || root.querySelector("input"))?.focus();
  };
  var prefLabels = {
    tone: { professional: "Профессиональный", neutral: "Обычный", friendly: "Дружеский" },
    verbosity: { brief: "Коротко", detailed: "С пояснениями" }
  };
  function escapeHtml(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function normalizeMarkdownTables(text) {
    var lines = text.split(/\r?\n/);
    var fence = null;
    var row = /^[ \t]{0,3}\|.*\|[ \t]*$/;
    function cells(line) {
      return line.trim().slice(1, -1).split(/(?<!\\)\|/);
    }
    for (var index = 0; index < lines.length - 2; index++) {
      var marker = lines[index].match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
      if (marker) {
        if (!fence) fence = marker[1];
        else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
        continue;
      }
      if (fence || !row.test(lines[index]) || !row.test(lines[index + 1]) || !row.test(lines[index + 2])) continue;
      var width = cells(lines[index]).length;
      var separators = cells(lines[index + 1]);
      if (width < 2 || width !== cells(lines[index + 2]).length || separators.length >= width ||
          !separators.every(function (cell) { return /^\s*:?-{2,}:?\s*$/.test(cell); })) continue;
      lines[index + 1] = '|' + separators.concat(Array(width - separators.length).fill('---')).join('|') + '|';
    }
    return lines.join("\n");
  }
  function renderMarkdown(text) {
    if (!markdown) return escapeHtml(text);
    try { return markdown.parse(normalizeMarkdownTables(text)); }
    catch (_) { return escapeHtml(text); }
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
    var box = document.getElementById("agent-status");
    if (!box) return;
    state.notice = message;
    box.textContent = message;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () { state.notice = ""; updateComposer(); }, 3200);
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
  function moneyFromInput(v) {
    var n = Number(String(v || "").replace(",", "."));
    return Number.isFinite(n) ? Math.round(n * 100) : 0;
  }
  function readLocal() {
    try { return JSON.parse(localStorage.getItem(STORAGE) || "null"); } catch (_) { return null; }
  }
  function saveLocal() {
    if (state.mode !== "mock") return;
    try {
      localStorage.setItem(STORAGE, JSON.stringify({
        session: state.session, accounts: state.accounts, transactions: state.transactions,
        chats: state.chats, activeChatId: state.activeChatId,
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
    state.messages = d.messages || [];
    state.runs = d.runs || [];
    state.payments = d.payments || {};
    state.attachmentMap = d.attachments || {};
    state.view = null;
    if (!state.activeChatId && state.chats.length) state.activeChatId = state.chats[0].id;
    state.mockSeqs = d.seq || {};
    restoreDraft(state.activeChatId);
    saveLocal();
    window.vadarodBank?.refresh();
    render();
  }
  async function request(path, options) {
    options = options || {};
    var headers = new Headers(options.headers || {});
    headers.set("Accept", "application/json");
    if (typeof options.body === "string") headers.set("Content-Type", "application/json");
    headers.set("X-Request-ID", uuid());
    if (options.method && options.method !== "GET") {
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
      var err = new Error(body.message || (response.status === 502 ? "Бэкенд недоступен. Проверьте подключение и повторите." : "Не удалось выполнить запрос"));
      err.status = response.status; err.body = body;
      throw err;
    }
    return body;
  }
  function loginView() {
    chatContent.innerHTML =
      '<main class="login-wrap"><section class="login-card">' +
      '<button class="agent-close login-close" id="close-agent-login" aria-label="Закрыть чат">×</button><div class="brand"><span class="brand-mark">Б</span> Банк · рабочее пространство</div>' +
      '<h1>Демо-сессия предпринимателя</h1>' +
      '<p>Войдите, чтобы работать с агентом и синтетическими банковскими данными.</p>' +
      '<div id="login-error">' + (state.error ? '<div class="error-box">' + escapeHtml(state.error) + "</div>" : "") + "</div>" +
      '<label class="field">Код демодоступа<input class="text-input" id="demo-code" autocomplete="one-time-code" placeholder="Код выдаёт организатор"' +
      (state.signingIn ? ' disabled' : '') + '></label>' +
      '<button class="btn primary full" id="login-button"' +
      (state.signingIn ? ' disabled aria-busy="true">' + spinner + ' Входим…' : '>Войти') + '</button>' +
      "</section></main>";
    document.getElementById("close-agent-login").onclick = closeChat;
    document.getElementById("login-button").onclick = realLogin;
    document.getElementById("demo-code").addEventListener("keydown", function (e) { if (e.key === "Enter") realLogin(); });
    if (root.classList.contains("open")) document.getElementById("demo-code").focus();
  }
  async function realLogin() {
    if (state.signingIn) return;
    var input = document.getElementById("demo-code");
    var code = input.value.trim();
    var btn = document.getElementById("login-button");
    if (!code) { state.error = "Введите код демодоступа."; loginView(); return; }
    state.signingIn = true;
    input.disabled = true;
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");
    btn.innerHTML = spinner + " Входим…";
    window.vadarodBank?.refresh();
    try {
      state.session = await request("/session", { method: "POST", body: JSON.stringify({ code: code }) });
      state.mode = "http";
      await bootstrapHttp();
    } catch (e) {
      state.error = e.body && e.body.message || "Вход не выполнен. Проверьте код и подключение.";
    } finally {
      state.signingIn = false;
      if (state.mode === "login") {
        loginView();
        window.vadarodBank?.refresh();
      }
    }
  }
  async function bootstrapHttp() {
    try {
      var result = await Promise.all([request("/accounts"), request("/chats?limit=20")]);
      state.accounts = result[0].items || [];
      state.chats = result[1].items || [];
      state.chatCursor = result[1].next_cursor;
      state.activeChatId = state.chats[0] && state.chats[0].id || null;
      restoreDraft(state.activeChatId);
      state.accountId = state.accounts[0] && state.accounts[0].id;
      state.mode = "http";
      if (window.vadarodScreen) await window.vadarodScreen.syncSession(state.session, state.accounts);
      if (state.activeChatId) await loadChatHttp(state.activeChatId);
      render();
    } catch (e) {
      state.mode = "login";
      state.error = e.message || "Не удалось загрузить данные банковского рабочего пространства.";
      loginView();
    }
  }
  async function checkSession() {
    state.loadingBankSession = true;
    try {
      state.session = await request("/session");
      state.mode = "http";
      await bootstrapHttp();
    } catch (_) {
      state.mode = "login"; loginView();
    } finally {
      state.loadingBankSession = false;
      if (state.mode === "login") window.vadarodBank?.refresh();
    }
  }
  function activeChat() {
    return state.chats.find(function (x) { return x.id === state.activeChatId; }) || null;
  }
  function draftKey(id) { return "vadarod-draft:" + state.mode + ":" + (id || "new"); }
  function saveDraft(text) {
    state.pendingText = text;
    var key = draftKey(state.activeChatId);
    state.drafts[key] = text;
    try { if (text) sessionStorage.setItem(key, text); else sessionStorage.removeItem(key); } catch (_) {}
  }
  function restoreDraft(id) {
    var key = draftKey(id);
    var text = state.drafts[key];
    try { if (text === undefined) text = sessionStorage.getItem(key); } catch (_) {}
    state.pendingText = text || "";
  }
  function refreshHistory() {
    var history = document.getElementById("agent-history");
    if (history) { history.innerHTML = renderHistory(); bindChat(); }
  }
  async function loadMoreChats() {
    if (!state.chatCursor || state.loadingMoreChats) return;
    state.loadingMoreChats = true;
    refreshHistory();
    try {
      var page = await request("/chats?limit=20&cursor=" + encodeURIComponent(state.chatCursor));
      page.items.forEach(function (item) {
        if (!state.chats.some(function (chat) { return chat.id === item.id; })) state.chats.push(item);
      });
      state.chatCursor = page.next_cursor;
    } catch (error) { showError(error); }
    finally { state.loadingMoreChats = false; refreshHistory(); }
  }
  async function switchChat(id) {
    if (id === state.activeChatId) {
      state.historyOpen = false;
      render(true);
      return;
    }
    cancelVoice();
    disconnectEvents();
    saveDraft(state.pendingText);
    state.activeChatId = id;
    restoreDraft(id);
    if (state.file && state.file.url) URL.revokeObjectURL(state.file.url);
    state.file = null;
    state.view = null;
    state.chatError = "";
    state.voiceError = "";
    state.composerReplaceRunId = null;
    state.activity = "";
    state.screenUi.clear();
    window.vadarodScreen?.switchChat();
    state.historyOpen = false;
    if (state.mode === "mock") {
      window.vadarodScreen?.notifyRun(currentActiveRun());
      saveLocal();
      render(true);
      return;
    }
    state.messages = [];
    state.runs = [];
    state.loadingChat = !!id;
    render(true);
    if (!id) return;
    try { await loadChatHttp(id); }
    catch (e) {
      if (state.activeChatId === id && e.status === 404) await forgetChat(id);
      else if (state.activeChatId === id) showError(e);
    } finally { if (state.activeChatId === id) { state.loadingChat = false; render(true); } }
  }
  async function createChat() {
    var chat = state.mode === "http"
      ? await request("/chats", { method: "POST", idempotency: uuid(), body: "{}" })
      : { id: "chat_" + uuid().slice(0, 8), title: "Новый диалог", updated_at: new Date().toISOString() };
    state.chats.unshift(chat);
    return chat;
  }
  async function newChat() {
    if (state.creatingChat || state.recording) return;
    state.creatingChat = true;
    refreshHistory();
    updateComposer();
    try {
      var chat = await createChat();
      await switchChat(chat.id);
      var input = document.getElementById("composer-text");
      if (input) input.focus();
    } catch (e) { showError(e); }
    finally { state.creatingChat = false; refreshHistory(); updateComposer(); }
  }
  async function forgetChat(id) {
    state.chats = state.chats.filter(function (chat) { return chat.id !== id; });
    state.messages = state.messages.filter(function (message) { return message.chat_id !== id; });
    state.runs = state.runs.filter(function (run) { return run.chat_id !== id; });
    Object.keys(state.pendingMessages).forEach(function (key) {
      if (state.pendingMessages[key].chat_id === id) delete state.pendingMessages[key];
    });
    try { delete state.drafts[draftKey(id)]; sessionStorage.removeItem(draftKey(id)); } catch (_) {}
    if (state.activeChatId === id) {
      state.pendingText = "";
      if (!state.chats.length && state.chatCursor) await loadMoreChats();
      await switchChat(state.chats[0] ? state.chats[0].id : null);
    } else refreshHistory();
    saveLocal();
  }
  async function deleteChat() {
    var chat = activeChat();
    if (!chat || state.deletingChat) return;
    var dialog = root.querySelector(".agent-delete-dialog");
    var confirm = dialog.querySelector('[data-action="confirm-delete"]');
    var error = dialog.querySelector("#agent-delete-error");
    if (state.mode === "mock" && (isRunning() || pendingPaymentRun())) {
      error.textContent = pendingPaymentRun() ? "Сначала подтвердите или отмените платёж." : "Дождитесь завершения запроса.";
      return;
    }
    state.deletingChat = true;
    confirm.disabled = true;
    confirm.setAttribute("aria-busy", "true");
    confirm.innerHTML = spinner + " Удаляем…";
    error.textContent = "";
    try {
      if (state.mode === "http") await request("/chats/" + encodeURIComponent(chat.id), { method: "DELETE" });
      dialog.close();
      await forgetChat(chat.id);
      try { localStorage.setItem("vadarod-chat-deleted", JSON.stringify({ id: chat.id, mode: state.mode, nonce: uuid() })); } catch (_) {}
      if (root.classList.contains("open")) document.getElementById("composer-text")?.focus();
    } catch (failure) {
      if (failure.status === 401) showError(failure);
      else error.textContent = failure.message || "Не удалось удалить чат.";
    } finally {
      state.deletingChat = false;
      confirm.disabled = false;
      confirm.removeAttribute("aria-busy");
      confirm.textContent = "Удалить чат";
    }
  }
  async function loadChatHttp(id) {
    var load = ++state.chatLoad;
    var snap = await request("/chats/" + encodeURIComponent(id));
    if (id !== state.activeChatId || load !== state.chatLoad || state.mode !== "http") return;
    var pending = Object.values(state.pendingMessages).filter(function (m) { return m.chat_id === id; });
    state.messages = (snap.messages || []).map(function (message) { return Object.assign({ chat_id: id }, message); });
    pending.forEach(function (m) {
      if (!state.messages.some(function (saved) { return saved.client_command_id === m.client_command_id; })) upsertMessage(m);
      else delete state.pendingMessages[m.client_command_id];
    });
    state.runs = snap.runs || [];
    window.vadarodScreen?.notifyRun(currentActiveRun());
    state.lastSeq = snap.last_seq || 0;
    var index = state.chats.findIndex(function (chat) { return chat.id === id; });
    if (index >= 0 && snap.chat) state.chats[index] = snap.chat;
    connectEvents(id);
    render();
    var ids = new Set(state.runs.map(function (run) { return run.payment_id; }).filter(Boolean));
    state.messages.forEach(function (message) {
      (message.cards || []).forEach(function (card) { if (card.type === "payment") ids.add(card.data.payment_id); });
    });
    await Promise.all(Array.from(ids).map(function (paymentId) {
      return request("/payments/" + encodeURIComponent(paymentId)).then(function (payment) {
        if (state.mode === "http" && id === state.activeChatId) upsertPayment(payment);
      }).catch(function (e) { if (id === state.activeChatId) showError(e); });
    }));
    if (id === state.activeChatId) renderChat();
  }
  function disconnectEvents() {
    if (state.eventSource) state.eventSource.close();
    state.eventSource = null;
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
  function recoverEvents(id, delay) {
    disconnectEvents();
    state.activity = "Восстанавливаем связь";
    renderChat();
    state.reconnectTimer = setTimeout(async function () {
      state.reconnectTimer = null;
      if (state.mode !== "http" || state.activeChatId !== id || document.hidden) return;
      try { await loadChatHttp(id); }
      catch (e) {
        if (state.activeChatId !== id) return;
        if (e.status === 401) showError(e);
        else if (e.status === 404) await forgetChat(id);
        else recoverEvents(id, 5000);
      }
    }, delay);
  }
  function connectEvents(chatId) {
    disconnectEvents();
    if (!window.EventSource) { recoverEvents(chatId, 5000); return; }
    var source = new EventSource(API + "/chats/" + encodeURIComponent(chatId) + "/events?after=" + state.lastSeq);
    state.eventSource = source;
    source.onopen = function () {
      if (state.eventSource !== source) return;
      state.activity = "";
      renderChat();
    };
    source.onmessage = function (event) {
      if (state.eventSource !== source) return;
      var packet;
      try { packet = JSON.parse(event.data); } catch (_) { recoverEvents(chatId, 0); return; }
      if (packet.seq <= state.lastSeq) return;
      if (packet.seq !== state.lastSeq + 1) { recoverEvents(chatId, 0); return; }
      state.lastSeq = packet.seq;
      applyEvent(packet);
    };
    source.onerror = function () {
      if (state.eventSource === source) recoverEvents(chatId, 5000);
    };
  }
  function applyEvent(packet) {
    var d = packet.data || {};
    if (packet.type === "message.added") {
      delete state.pendingMessages[d.message.client_command_id];
      upsertMessage(Object.assign({ chat_id: packet.chat_id, status: "sent" }, d.message));
      var chat = state.chats.find(function (item) { return item.id === packet.chat_id; });
      if (chat && chat.title === "Новый диалог" && d.message.role === "user" && d.message.text) {
        chat.title = d.message.text.slice(0, 60);
        var title = root.querySelector(".chat-head h2");
        if (title && chat.id === state.activeChatId) title.textContent = chat.title;
        refreshHistory();
      }
    }
    if (packet.type === "run.updated") upsertRun(d.run);
    if (packet.type === "payment.updated" && d.payment) {
      var previousPayment = state.payments[d.payment.id];
      upsertPayment(d.payment);
      if (!previousPayment || d.payment.revision > previousPayment.revision) {
        window.vadarodScreen?.paymentChanged(d.payment);
      }
    }
    if (packet.type === "card.added") {
      var owner = messageById(d.message_id);
      if (owner && !owner.cards.some(function (card) { return card.id === d.card.id; })) owner.cards.push(d.card);
    }
    var run = runById(packet.run_id);
    if (packet.type === "step.started" && d.step) state.stepActions.set(packet.run_id + ":" + d.step.id, d.step.label);
    if (run && (packet.type === "step.started" || packet.type === "step.finished") && d.step) {
      var index = run.steps.findIndex(function (step) { return step.id === d.step.id; });
      if (index < 0) run.steps.push(d.step);
      else run.steps[index] = d.step;
      if (currentActiveRun()?.id === run.id) window.vadarodScreen?.notifyRun(run);
    }
    if (run && packet.type === "question.opened") {
      run.status = "waiting_input";
      run.question = d.question;
    }
    if (d.ui && window.vadarodScreen && packet.chat_id === state.activeChatId && run?.status !== "cancelled") {
      var uiContext = {
        runId: packet.run_id,
        label: d.step && (d.step.action_label || d.step.label) || d.payment && "Проверяю платёж" || "Действие агента",
      };
      state.screenUi.set(packet.run_id, { ui: d.ui, meta: uiContext });
      window.vadarodScreen.applyUi(d.ui, uiContext);
    }
    saveLocal();
    if (packet.chat_id === state.activeChatId) renderChat();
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
    if (window.vadarodScreen && run.chat_id === state.activeChatId) window.vadarodScreen.notifyRun(run);
  }
  function upsertPayment(payment) {
    if (!payment) return;
    var old = state.payments[payment.id];
    if (old && payment.revision < old.revision) return;
    state.payments[payment.id] = payment;
    if (window.vadarodScreen) window.vadarodScreen.updatePayment(payment);
    if (payment.status !== "pending_confirmation") {
      clearUnknownPayment(payment.id);
      if (payment.status !== "reconciling") delete state.paymentErrors[payment.id];
    }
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
  function render(resetScroll) {
    if (!root || !root.classList.contains("open")) return;
    if (state.mode === "boot") {
      chatContent.innerHTML = '<div class="agent-chat-shell agent-boot"><span class="agent-loading" role="status">' + spinner + 'Открываем чат…</span></div>';
      return;
    }
    if (state.mode === "login") { loginView(); return; }
    var oldList = document.getElementById("chat-list");
    var scrollTop = oldList && oldList.scrollTop;
    var atEnd = !oldList || oldList.scrollHeight - oldList.clientHeight - scrollTop < 50;
    var active = document.activeElement;
    var inputFocused = active && active.id === "composer-text";
    var selection = inputFocused ? [active.selectionStart, active.selectionEnd] : null;
    var oldDialog = root.querySelector(".agent-delete-dialog[open]");
    if (oldDialog) { renderChat(); return; }
    chatContent.innerHTML = '<aside class="agent-chat-shell" aria-label="Банковский помощник">' + chatPanel() + '</aside>';
    bindChat();
    updateComposer();
    if (resetScroll || atEnd) scrollMessages();
    else document.getElementById("chat-list").scrollTop = scrollTop;
    if (selection) {
      var input = document.getElementById("composer-text");
      if (!input.parentElement.closest("[hidden]")) { input.focus(); input.setSelectionRange(selection[0], selection[1]); }
    }
  }
  function scrollMessages() {
    var list = document.getElementById("chat-list");
    if (list) list.scrollTop = list.scrollHeight;
  }
  var icons = {
    bank: '<path d="M3 9h18L12 3 3 9Zm2 11h14M7 10v7m5-7v7m5-7v7"/>',
    history: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="17" r="2"/>',
    chat: '<path d="M5 17 4 21l5-3h9a3 3 0 0 0 3-3V7a3 3 0 0 0-3-3H6a3 3 0 0 0-3 3v7a3 3 0 0 0 2 3Z"/>',
    file: '<path d="M7 12.5 13.5 6a3 3 0 0 1 4.2 4.2l-8 8a4.5 4.5 0 1 1-6.4-6.4l8-8"/><path d="m8 13 5-5"/>',
    mic: '<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M6 11v1a6 6 0 0 0 12 0v-1M12 18v3"/>',
    send: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
    dots: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    chevron: '<path d="m8 10 4 4 4-4"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    error: '<path d="M12 7v5m0 4h.01"/><circle cx="12" cy="12" r="9"/>',
    wait: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/>',
    stop: '<rect x="7" y="7" width="10" height="10" rx="2"/>',
    eye: '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6S2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.7"/>',
    eyeoff: '<path d="m3 3 18 18M9.8 6.2A9.7 9.7 0 0 1 12 6c6 0 9.5 6 9.5 6a15 15 0 0 1-2.2 2.7M6.4 7.9C3.9 9.7 2.5 12 2.5 12s3.5 6 9.5 6c1.1 0 2.1-.2 3-.5"/><path d="M10.4 10.4a2.3 2.3 0 0 0 3.2 3.2"/>'
  };
  function icon(name) {
    return '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[name] + '</svg>';
  }
  function iconButton(actionName, glyph, label, extra) {
    return '<button type="button" class="agent-icon-button" data-action="' + actionName + '" aria-label="' + label + '" title="' + label + '" ' + (extra || "") + '>' + icon(glyph) + '</button>';
  }
  function renderHistory() {
    return '<div class="agent-history-head"><span>Диалоги</span>' +
      (state.creatingChat
        ? '<button type="button" class="agent-icon-button" data-action="new-chat" disabled aria-busy="true" aria-label="Создаём диалог">' + spinner + '</button>'
        : iconButton("new-chat", "plus", "Новый диалог")) + '</div>' +
      (state.chats.length ? '<ul class="agent-chat-history">' + state.chats.map(function (chat) {
        return '<li><button class="agent-history-item" data-chat-id="' + escapeHtml(chat.id) + '"' +
          (chat.id === state.activeChatId ? ' aria-current="true"' : '') + ' title="' + escapeHtml(chat.title) + '">' +
          icon("chat") + '<span>' + escapeHtml(chat.title) + '</span></button></li>';
      }).join("") + '</ul>' : '<p class="agent-history-empty">Здесь будут ваши диалоги.</p>') +
      (state.chatCursor ? '<button class="link-button agent-more-chats" data-action="more-chats"' +
        (state.loadingMoreChats ? ' disabled aria-busy="true">' + spinner + ' Загружаем диалоги…' : '>Показать ещё') + '</button>' : '');
  }
  function currentActiveRun() {
    return state.runs.find(function (run) {
      return run.chat_id === state.activeChatId &&
        ["queued", "running", "waiting_input", "waiting_confirmation"].includes(run.status);
    }) || null;
  }
  function isStoppingCurrent() {
    var run = currentActiveRun();
    return !!(run && state.stoppingRuns[run.id]);
  }
  function agentFollowEnabled() {
    return !state.session || !state.session.preferences || state.session.preferences.follow_agent !== false;
  }
  function renderAgentControls() {
    var run = currentActiveRun();
    var stopping = run && state.stoppingRuns[run.id];
    var current = run && (run.steps || []).filter(function (step) { return step.status === "running"; }).slice(-1)[0];
    var label = current ? current.action_label || current.label :
      run && run.status === "waiting_confirmation" ? "Платёж ждёт вашего решения" :
      run && run.status === "waiting_input" ? "Нужен ваш ответ" :
      run ? "Агент выполняет запрос" : "Действия агента";
    return '<div class="agent-control-strip"><span class="agent-live-dot" aria-hidden="true"></span>' +
      '<div class="agent-control-copy"><b>' + escapeHtml(label) + '</b><small>' +
      (agentFollowEnabled() ? "Курсор следует за действиями" : "Автопереходы выключены") + '</small></div>' +
      (run && window.vadarodScreen ? '<button class="agent-control-button" data-action="show-screen" data-run="' + escapeHtml(run.id) + '">На экране</button>' : "") +
      '<button class="agent-follow-button" data-action="toggle-follow" ' + (state.settingsBusy || state.loggingOut ? 'disabled ' : '') +
      (state.settingsBusy === "follow_agent" ? 'aria-busy="true" aria-label="Сохраняем показ действий" ' : '') +
      'aria-pressed="' + agentFollowEnabled() + '" title="' +
      (agentFollowEnabled() ? "Скрыть автопереходы и курсор" : "Показывать действия агента на экране") + '">' +
      (state.settingsBusy === "follow_agent" ? spinner : icon(agentFollowEnabled() ? "eye" : "eyeoff")) + '</button>' +
      (run ? '<button class="agent-stop-button" data-action="stop-run" data-run="' + escapeHtml(run.id) + '" ' + (stopping ? 'disabled aria-busy="true"' : "") + '>' +
        (stopping ? spinner : icon("stop")) + '<span>' + (stopping ? "Останавливаю…" : "Остановить") + '</span></button>' : "") +
      '</div>';
  }
  function renderPreferences() {
    if (!state.preferencesOpen) return "";
    var disabled = state.settingsBusy || state.loggingOut ? " disabled" : "";
    var fields = [["tone", "Тон"], ["verbosity", "Подробность"]].map(function ([key, label]) {
      var options = Object.keys(prefLabels[key]).map(function (value) {
        return '<option value="' + value + '"' + (state.session.preferences[key] === value ? " selected" : "") + '>' +
          prefLabels[key][value] + '</option>';
      }).join("");
      return '<label class="field">' + label + '<select class="text-input" name="' + key + '"' + disabled + '>' + options + '</select></label>';
    }).join("");
    return '<section class="agent-preferences" aria-label="Настройки ответа"><div class="agent-preferences-head"><strong>Настройки ответа</strong>' +
      iconButton("close-preferences", "close", "Закрыть настройки") + '</div><div class="settings-grid">' + fields + '</div>' +
      (state.settingsBusy && state.settingsBusy !== "follow_agent" ? '<p class="agent-loading" role="status">' + spinner + 'Сохраняем настройку…</p>' : '') +
      '<button class="btn small" data-action="logout"' + disabled + (state.loggingOut ? ' aria-busy="true">' + spinner + ' Выходим…' : '>Выйти из демосессии') +
      '</button></section>';
  }
  function chatPanel() {
    var chat = activeChat();
    var busy = state.loadingChat || state.sending || isRunning();
    return '<section class="chat-panel panel" aria-label="Диалог с агентом">' +
      '<header class="chat-head">' + iconButton("toggle-history", "history", "История диалогов", 'aria-controls="agent-history" aria-expanded="' + state.historyOpen + '"') +
      '<span class="agent-emblem">' + icon("bank") + '</span><div class="agent-title"><h2>' + escapeHtml(chat && chat.title || "Банковский агент") +
      '</h2><small>' + (state.mode === "mock" ? "Сценарий без сервера" : "VADAROD · Демо") + '</small></div>' +
      '<div class="agent-header-actions">' + (chat ? '<details class="agent-chat-menu"><summary aria-label="Действия с диалогом" title="Действия с диалогом">' + icon("dots") + '</summary>' +
      '<button data-action="delete-chat">' + icon("trash") + 'Удалить чат</button></details>' : '') +
      iconButton("preferences", "settings", "Настройки общения", 'aria-expanded="' + !!state.preferencesOpen + '"') +
      iconButton("close-chat", "close", "Закрыть чат") + '</div></header>' + renderAgentControls() +
      '<div class="agent-workspace"><nav id="agent-history" class="agent-history' + (state.historyOpen ? ' visible' : '') + '" aria-label="История диалогов">' + renderHistory() + '</nav>' +
      '<div class="agent-conversation"><div class="chat-list" id="chat-list" aria-label="Переписка"' + (state.view ? ' hidden' : '') + '>' + renderMessages() + '</div>' +
      '<div class="agent-visually-hidden" id="agent-progress-announcement" role="status">' + escapeHtml(progressAnnouncement()) + '</div>' +
      '<div class="chat-list agent-source" id="agent-source"' + (state.view ? '' : ' hidden') + '>' + (state.view ? sourceView() : '') + '</div>' +
      renderPreferences() +
      '<div id="agent-status" class="agent-status" role="status">' + escapeHtml(state.activity || state.notice) + '</div>' +
      '<div id="agent-error" role="alert">' + (state.chatError ? '<p class="error-box">' + escapeHtml(state.chatError) + '</p>' : '') + '</div>' +
      '<div class="composer" id="composer"' + (state.view ? ' hidden' : '') + '><div class="agent-composer-inner">' +
      (state.composerReplaceRunId ? '<div class="attached">Изменение предпросмотра <button class="btn small" data-action="stop-edit">Отмена изменения</button></div>' : '') +
      '<div id="attachment-slot">' + renderAttachment() + '</div><textarea rows="2" id="composer-text" maxlength="4000" placeholder="Напишите вопрос или поручение…" aria-label="Сообщение" aria-describedby="agent-voice-error">' + escapeHtml(state.pendingText) + '</textarea>' +
      '<div id="agent-pending-payment">' + renderPendingPaymentNotice() + '</div><div id="agent-voice-panel">' + renderVoice() + '</div>' +
      '<div id="agent-voice-error" role="alert">' + escapeHtml(state.voiceError) + '</div>' +
      '<div class="composer-row">' + iconButton("attach", "file", "Прикрепить файл") +
      '<input type="file" id="file-picker" accept=".pdf,image/png,image/jpeg,application/pdf" hidden>' +
      iconButton("voice", "mic", "Начать диктовку", state.recording ? "hidden" : "") +
      '<span class="spacer"></span><span class="muted agent-composer-hint">Enter · отправить</span>' +
      '<button class="agent-send" aria-label="Отправить сообщение" title="Отправить сообщение" id="send-message"' + (busy ? " disabled" : "") + '>' + icon("send") + '</button></div></div></div></div></div>' +
      '<dialog class="agent-delete-dialog" aria-labelledby="agent-delete-title"><h2 id="agent-delete-title">Удалить чат?</h2>' +
      '<p>Диалог исчезнет из истории. Платёжные документы сохранятся.</p><div id="agent-delete-error" role="alert"></div>' +
      '<div class="card-actions"><button class="btn" data-action="cancel-delete" autofocus>Отмена</button><button class="btn danger" data-action="confirm-delete">Удалить чат</button></div></dialog></section>';
  }
  function renderAttachment() {
    if (!state.file) return "";
    var uploading = state.file.state === "Загружаем…";
    return '<div class="attached"><span>📄</span><span>' + escapeHtml(state.file.name) + " · " + Math.ceil(state.file.size / 1024) + ' КБ</span><span class="muted" role="status">' +
      (uploading ? spinner + " " : "") + escapeHtml(state.file.state || "Выбран") + '</span><button data-action="remove-file" aria-label="Убрать файл"' + (uploading ? " disabled" : "") + '>×</button></div>';
  }
  function messageById(id) { return state.messages.find(function (m) { return m.id === id; }); }
  function runById(id) { return state.runs.find(function (r) { return r.id === id; }); }
  function progressAnnouncement() {
    var active = state.runs.find(function (run) {
      return run.chat_id === state.activeChatId && ["queued", "running"].includes(run.status);
    });
    if (!active) return state.sending ? "Помощник готовится ответить" : "";
    var step = active.steps[active.steps.length - 1];
    if (!step) return "Помощник готовится ответить";
    return step.label;
  }
  function renderRunProgress(run, visible) {
    var running = ["queued", "running"].includes(run.status);
    var current = run.steps.filter(function (step) { return step.status === "running"; }).slice(-1)[0];
    var last = run.steps[run.steps.length - 1];
    var label = current ? current.action_label || current.label :
      running ? (last && last.status === "failed" ? "Повторяю запрос к банку" : "Готовлю следующий шаг") :
      run.status === "waiting_input" ? "Нужно уточнение" :
      run.status === "waiting_confirmation" ? "Платёж ждёт подтверждения" :
      run.status === "failed" ? "Запрос завершился с ошибкой" :
      run.status === "cancelled" ? "Остановлено пользователем" : "Шаги агента";
    var result = '<div class="agent-turn" id="turn-' + escapeHtml(run.id) + '">';
    if (run.steps.length || running) {
      result += '<details class="agent-run" data-run-details="' + escapeHtml(run.id) + '"' +
        (state.expandedRuns.get(run.id) ? ' open' : '') + '><summary>' +
        (running || current ? '<span class="agent-spinner" aria-hidden="true"></span>' :
          icon(run.status === "failed" ? "error" : run.status === "cancelled" ? "stop" : "wait")) +
        '<span class="agent-step-summary">' + escapeHtml(label) + '</span>' +
        (run.steps.length ? '<span class="agent-step-count">' + run.steps.length + '</span>' : '') + icon("chevron") + '</summary>' +
        '<ol class="run-steps">' + run.steps.map(function (step) {
          var action = step.action_label || state.stepActions.get(run.id + ":" + step.id) || step.label;
          var resultText = step.status !== "running" && step.label !== action ? step.label : "";
          var status = { running: "В работе", done: "Готово", failed: "Ошибка", cancelled: "Остановлено" }[step.status];
          return '<li class="agent-run-step">' + (step.status === "running" ? '<span class="agent-spinner"></span>' :
            icon(step.status === "failed" ? "error" : step.status === "cancelled" ? "stop" : "check")) +
            '<div class="agent-step-text"><b>' + escapeHtml(action) + '</b>' +
            (resultText ? '<p>' + escapeHtml(resultText) + '</p>' : '') + (step.source ? renderSources([step.source]) : '') +
            '</div><span class="agent-step-status">' + escapeHtml(status) + '</span></li>';
        }).join("") + "</ol></details>";
    }
    if (run.question && run.status === "waiting_input") result += '<div class="agent-run-result">' + renderQuestion(run) + '</div>';
    if (run.error) {
      result += '<div class="agent-run-result error-box"><p>' + escapeHtml(run.error.message) + '</p><div class="card-actions">';
      if (run.error.recovery === "retry_read") result += '<button class="btn small" data-action="retry-run" data-run="' + run.id + '">Повторить запрос</button>';
      if (run.error.recovery === "check_payment" && run.payment_id) result += '<button class="btn small" data-action="refresh-payment" data-payment="' + run.payment_id + '">Обновить статус</button>';
      result += '</div></div>';
    }
    if (run.status === "cancelled") {
      result += '<div class="agent-run-result agent-stopped-note"><b>Остановлено вами.</b> Подготовленный черновик, если он был, остаётся доступен для отдельного решения.</div>';
    }
    if (window.vadarodScreen && (run.payment_id || state.screenUi.has(run.id) || run.steps.some(function (step) { return step.source; }))) {
      result += '<button class="agent-explain" data-action="show-screen" data-run="' + escapeHtml(run.id) + '">Показать на экране</button>';
    }
    if (!running && (run.steps.length || run.question || run.error)) {
      result += '<button class="agent-explain" data-action="explain-run" data-run="' + escapeHtml(run.id) + '">Объяснить</button>';
    }
    if (run.payment_id && !visible.some(function (message) {
      return (message.cards || []).some(function (card) { return card.type === "payment" && card.data.payment_id === run.payment_id; });
    })) result += '<div class="agent-run-result">' + paymentCard(state.payments[run.payment_id]) + '</div>';
    return result + '</div>';
  }
  function renderTyping() {
    return '<div class="agent-typing" aria-hidden="true"><span class="avatar">✦</span>' +
      '<span>Помощник готовит ответ<span class="agent-typing-dots"><i></i><i></i><i></i></span></span></div>';
  }
  function renderMessages() {
    if (state.loadingChat) return '<div class="agent-skeleton" role="status"><span>Загружаем диалог…</span><i></i><i></i><i></i></div>';
    var visible = state.messages.filter(function (m) { return m.chat_id === state.activeChatId; });
    if (!visible.length) {
      return '<div class="chat-empty"><span class="agent-emblem">' + icon("bank") + '</span><h3>Чем помочь?</h3><p>Проверьте счета, найдите операцию или подготовьте платёж.</p><div class="suggestions">' +
        ['Переведи 300 рублей с основного на резервный', 'Повтори последний платёж Альфе', 'Подготовь зарплату всем за декабрь с основного счёта'].map(function (s) { return '<button data-suggest="' + escapeHtml(s) + '">' + escapeHtml(s) + "</button>"; }).join("") +
        "</div></div>";
    }
    var html = visible.map(function (m) {
      var cls = m.role === "user" ? "user" : "assistant";
      var extra = "";
      var run = m.role === "user" && state.runs.find(function (item) { return item.message_id === m.id; });
      (m.cards || []).forEach(function (card) {
        if (card.type !== "payment" || !visible.some(function (item) {
          return item !== m && visible.indexOf(item) > visible.indexOf(m) &&
            (item.cards || []).some(function (later) { return later.type === "payment" && later.data.payment_id === card.data.payment_id; });
        })) extra += renderCard(card);
      });
      if (m.sources && m.sources.length) extra += renderSources(m.sources);
      var text = m.text || (m.attachment_ids && m.attachment_ids.length ? "Разберите вложение" : "");
      var content = m.role === "assistant" ? '<div class="agent-markdown">' + renderMarkdown(text) + '</div>' : escapeHtml(text);
      return '<article class="msg ' + cls + '" data-message="' + escapeHtml(m.id) + '">' + content +
        (m.status && m.status !== "sent" ? '<div class="msg-meta">' + escapeHtml(m.status === "sending" ? "Отправляется…" : m.status) + "</div>" : "") +
        (m.status && String(m.status).startsWith("Не отправлено") ? '<div class="card-actions"><button class="btn small" data-retry-message="' + escapeHtml(m.client_command_id) + '">Повторить отправку</button></div>' : "") +
        extra + '<div class="msg-meta">' + time(m.created_at) + "</div></article>" +
        (run ? renderRunProgress(run, visible) : "");
    }).join("");
    var last = visible[visible.length - 1];
    var sendingLast = state.sending && last.status === "sending";
    return html + (last.role === "user" && sendingLast && !last.run_id ? renderTyping() : "");
  }
  function renderQuestion(run) {
    var q = run.question;
    var pending = state.questionBusy?.questionId === q.id ? state.questionBusy : null;
    var disabled = pending ? " disabled" : "";
    return '<section class="card-in-chat"><h3>Нужно уточнение</h3><p>' + escapeHtml(q.text) + "</p>" +
      (q.options && q.options.length ? '<div class="question-options">' + q.options.map(function (o) {
        var selected = pending?.optionId === o.id;
        return '<button data-answer-run="' + escapeHtml(run.id) + '" data-question="' + escapeHtml(q.id) + '" data-option="' + escapeHtml(o.id) + '"' +
          disabled + (selected ? ' aria-busy="true">' + spinner + ' ' : '>') + '<b>' + escapeHtml(o.label) + "</b>" +
          (o.detail ? '<br><span class="muted">' + escapeHtml(o.detail) + "</span>" : "") + "</button>";
      }).join("") + "</div>" : "") +
      (q.allow_text ? '<div class="actions-row" style="margin-top:8px"><input class="text-input" data-answer-text="' + escapeHtml(run.id) +
        '" aria-label="Ответ на уточнение" placeholder="Уточните значение" style="flex:1" value="' + escapeHtml(pending?.text || "") + '"' + disabled +
        '><button class="btn small" data-answer-submit="' + escapeHtml(run.id) + '" data-question="' + escapeHtml(q.id) + '"' + disabled +
        (pending && !pending.optionId ? ' aria-busy="true">' + spinner + ' Отправляем…' : '>Ответить') + '</button></div>' : "") + "</section>";
  }
  function renderSources(sources) {
    return '<div class="source-list">' + sources.map(function (s) {
      return '<button class="source-link" data-source-kind="' + escapeHtml(s.kind) + '" data-source-id="' + escapeHtml(s.id) + '">' + escapeHtml(s.label || s.kind) + "</button>";
    }).join("") + "</div>";
  }
  function renderCard(card, fullList) {
    if (!card || !card.data) return "";
    if (card.type === "accounts") {
      return '<section class="card-in-chat"><h3>Счета</h3>' + (card.data.items || []).map(function (a) {
        return '<p>' + escapeHtml(a.name) + " · " + escapeHtml(a.last_four) + " · " + rub(a.available_minor) + "</p>";
      }).join("") + '<button class="btn small" data-nav="overview">Открыть обзор</button></section>';
    }
    if (card.type === "summary") {
      var s = card.data;
      return '<section class="card-in-chat"><h3>Сводка · ' + day(s.from) + " — " + day(s.to) + "</h3>" +
        summaryView(s) + renderSources(s.sources || []) + "</section>";
    }
    if (card.type === "transactions") {
      var txs = card.data.items || [];
      var criteria = [card.data.account_name, card.data.counterparty_name];
      if (card.data.from && card.data.to) criteria.push(day(card.data.from) + " — " + day(addDays(card.data.to, -1)));
      var details = criteria.filter(Boolean).join(" · ");
      var open = !fullList && card.data.account_id && card.id
        ? '<button class="btn small" data-statement-card="' + escapeHtml(card.id) + '">В выписку</button>' : "";
      return '<section class="card-in-chat"><h3>Операции · ' + txs.length + "</h3>" +
        (details ? '<p class="muted">' + escapeHtml(details) + '</p>' : '') + (fullList ? txs : txs.slice(0, 5)).map(function (t) {
        return '<div class="kv"><span>' + day(t.booked_at) + " · " + escapeHtml(t.counterparty_name) + "</span><b>" + (t.direction === "debit" ? "−" : "+") + rub(t.amount_minor) +
          '<br><button class="link-button" data-source-kind="transaction" data-source-id="' + escapeHtml(t.id) + '">Открыть</button></b></div>';
      }).join("") + open + '</section>';
    }
    if (card.type === "transaction") return '<section class="card-in-chat"><h3>Найденная операция</h3>' + transactionInfo(card.data, true) + "</section>";
    if (card.type === "forecast") return forecastCard(card.data, "chat");
    if (card.type === "payment") {
      var pid = card.data.payment_id || card.data.id;
      return paymentCard(state.payments[pid]);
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
      '<div class="coverage-note">' + (f.assumptions || []).concat(f.gaps || []).map(escapeHtml).join("<br>") + "</div></div></details>" +
      renderSources(f.sources || []) + "</section>";
  }
  function extractionCard(data) {
    var fields = (data.fields || []).filter(function (field) { return field.state === "read" && field.value; });
    var attachment = state.attachmentMap[data.attachment_id] || null;
    var media = data.media_type || attachment?.type || "";
    var previewUrl = attachment?.url || (state.mode === "http" && data.attachment_id ? API + "/attachments/" + encodeURIComponent(data.attachment_id) + "/content" : "");
    var labels = {recipient_name:"Получатель", unp:"УНП", iban:"IBAN", invoice_number:"Номер счёта", invoice_date:"Дата", amount:"Сумма", currency:"Валюта", purpose:"Назначение"};
    var pages = (data.pages || []).map(function (text, index) {
      return text.trim() ? '<h4>Страница ' + (index + 1) + '</h4><pre class="attachment-transcript">' + escapeHtml(text) + '</pre>' : "";
    }).join("");
    return '<section class="card-in-chat"><h3>' + (data.kind === "invoice" ? "Реквизиты из документа" : "Разбор вложения") + '</h3>' +
      (data.description ? '<p>' + escapeHtml(data.description) + '</p>' : '') +
      fields.map(function (field) {
        return kv(labels[field.key] || field.key, field.value) +
          (field.excerpt ? '<p class="muted">Стр. ' + escapeHtml(field.page || "—") + ' · «' + escapeHtml(field.excerpt) + '»</p>' : "");
      }).join("") +
      (pages ? '<details><summary class="link-button">Распознанный текст</summary>' + pages + '</details>' : "") +
      (previewUrl ? '<details><summary class="link-button">Исходный файл</summary>' +
        (media.indexOf("image/") === 0 ? '<img loading="lazy" class="file-frame" alt="Исходное изображение" src="' + escapeHtml(previewUrl) + '" style="object-fit:contain">' :
          '<iframe loading="lazy" class="file-frame" sandbox="allow-same-origin" title="Исходный документ" src="' + escapeHtml(previewUrl) + '"></iframe>') + '</details>' : "") +
      (data.kind === "invoice" && fields.length ? '<p class="muted">Перед платежом сверьте реквизиты с оригиналом.</p>' : "") + '</section>';
  }
  var STATUS = {
    pending_confirmation: ["Ожидает вашего решения", "warn"],
    submitting: ["Отправляем поручение", "warn"], reconciling: ["Статус отправки уточняется", "warn"],
    accepted: ["Принят банком", "success"], awaiting_second_signature: ["Ожидает второй подписи", "warn"],
    executed: ["Исполнен банком плательщика", "success"], declined: ["Отклонён", "error"],
    cancelled: ["Отменён", ""], superseded: ["Заменён новым предпросмотром", ""], expired: ["Срок подтверждения истёк", "error"]
  };
  function paymentCard(p) {
    if (!p) return '<section class="card-in-chat"><h3>Предпросмотр платежа</h3><p class="agent-loading" role="status">' + spinner + 'Загружаем актуальное состояние…</p></section>';
    var st = STATUS[p.status] || [p.bank_status_label || p.status, ""];
    var valid = p.status === "pending_confirmation" && new Date(p.expires_at).getTime() > Date.now();
    var uncertain = isUnknownPayment(p.id);
    var immediateError = state.paymentErrors[p.id];
    var title = p.kind === "own_transfer" ? "Перевод между своими счетами" : p.kind === "payroll" ? "Зарплатная ведомость" : "Платёж";
    var recipient = p.kind === "payroll"
      ? kv("Месяц", p.payroll_period) + (p.payroll_items || []).map(function (item) { return kv(item.name, rub(item.amount_minor)); }).join("")
      : kv("Получатель", p.recipient_name) + kv("Счёт получателя", p.recipient_number) +
        (p.recipient_unp ? kv("УНП", p.recipient_unp) + kv("БИК / банк", [p.recipient_bic, p.recipient_bank].filter(Boolean).join(" · ")) : "");
    var html = '<section class="card-in-chat payment-card" data-payment="' + escapeHtml(p.id) + '"><h3>' + title + ' · версия ' + escapeHtml(p.version) + '</h3>' +
      statusPill(p.status === "executed" && p.kind && p.kind !== "supplier" ? "Исполнено" : st[0], st[1]) + recipient +
      kv("Счёт списания", p.account_name + " · " + p.account_number) + kv("Назначение", p.purpose) +
      kv("Сумма", rub(p.amount_minor)) + kv("Доступно до решения", rub(p.available_minor)) +
      kv("Срок решения", time(p.expires_at)) +
      (p.source ? renderSources([p.source]) : "") + (p.forecast ? forecastCard(p.forecast, "payment") : "");
    if (p.reason || immediateError) html += '<p class="error-box" role="status">' + escapeHtml(immediateError || p.reason) + "</p>";
    if (p.status === "pending_confirmation") {
      if (uncertain) html += '<p class="notice" role="status">' + (state.mode === "http" ? "Ответ на отправку потерян. Откройте предпросмотр на банковском экране и сначала обновите статус." : "Ответ на отправку потерян. Проверьте статус перед решением.") + '</p>';
      if (state.mode === "mock") {
        html += '<div class="card-actions"><button class="btn primary" data-decision="confirm" data-payment-id="' + escapeHtml(p.id) + '" data-version="' + p.version + '" ' + (valid ? "" : "disabled") + '>Подтвердить и отправить ' + rub(p.amount_minor) + '</button>' +
          '<button class="btn" data-action="edit-payment" data-payment="' + escapeHtml(p.id) + '">Изменить</button>' +
          '<button class="btn danger" data-decision="cancel" data-payment-id="' + escapeHtml(p.id) + '" data-version="' + p.version + '">Отменить</button></div>';
      } else {
        html += '<div class="card-actions"><button class="btn primary" data-action="open-payment-screen" data-payment="' + escapeHtml(p.id) + '">' +
          (valid ? "Проверить и подтвердить на экране" : "Открыть актуальный статус") + '</button>' +
          '<button class="btn" data-action="explain-payment" data-payment="' + escapeHtml(p.id) + '">Почему такой расчёт?</button></div>' +
          '<p class="muted">Реквизиты и решение находятся на банковском экране. Агент не может подтвердить платёж самостоятельно.</p>';
      }
    } else if (["reconciling", "submitting", "accepted", "awaiting_second_signature"].includes(p.status)) {
      var refreshing = state.refreshingPayments.has(p.id);
      html += '<div class="card-actions"><button class="btn" data-action="refresh-payment" data-payment="' + escapeHtml(p.id) + '"' +
        (refreshing ? ' disabled aria-busy="true">' + spinner + ' Обновляем статус…' : '>Обновить статус') + '</button>' +
        (p.document_id ? '<button class="btn" data-source-kind="document" data-source-id="' + escapeHtml(p.document_id) + '">Открыть документ</button>' : "") + "</div>";
    } else if (p.status === "executed" && p.receipt) {
      html += kv("Исполнен", time(p.receipt.executed_at)) + kv("Остаток после операции", rub(p.receipt.ledger_after_minor)) +
        (p.receipt.credit_transaction_id ? kv("Остаток на счёте зачисления", rub(p.receipt.credit_ledger_after_minor)) : "") +
        '<div class="card-actions"><button class="btn" data-source-kind="transaction" data-source-id="' + escapeHtml(p.receipt.transaction_id) + '">Открыть движение</button>' +
        (p.receipt.credit_transaction_id ? '<button class="btn" data-source-kind="transaction" data-source-id="' + escapeHtml(p.receipt.credit_transaction_id) + '">Открыть зачисление</button>' : "") +
        '<button class="btn" data-source-kind="document" data-source-id="' + escapeHtml(p.receipt.document_id) + '">Квитанция</button></div>';
    }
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
  function addDays(value, n) {
    var d = new Date(value + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
  }
  function mockDocument(id) {
    var p = Object.values(state.payments).find(function (x) { return x.document_id === id; });
    return p ? { id: id, number: "D-" + id.slice(-6), date: DEMO_DAY, account_id: p.account_id, counterparty: { id: p.counterparty_id, name: p.recipient_name }, amount_minor: p.amount_minor, currency: p.currency, purpose: p.purpose, status: { code: p.status, label: p.bank_status_label || (STATUS[p.status] || [p.status])[0], reason: p.reason }, executed_at: p.receipt && p.receipt.executed_at, transaction_id: p.receipt && p.receipt.transaction_id } : { id: id, number: id, date: "2026-11-24", counterparty: { name: "ООО «Альфа»" }, amount_minor: 84050, currency: "BYN", purpose: "Оплата материалов", status: { label: "Исполнен" }, transaction_id: "tx_alpha_last" };
  }
  async function updatePreference(key, value) {
    var map = { professional: "professional", neutral: "neutral", friendly: "friendly", brief: "brief", detailed: "detailed" };
    var val = map[value] || value;
    if (state.mode === "mock") {
      state.session.preferences[key] = val; saveLocal();
      if (key === "follow_agent" && window.vadarodScreen) window.vadarodScreen.followPreferenceChanged(val);
      toast("Настройка сохранена"); render(); return;
    }
    if (state.settingsBusy || state.loggingOut) return;
    var session = state.session;
    state.settingsBusy = key;
    render();
    try {
      var body = {}; body[key] = val;
      var preferences = await request("/preferences", { method: "PATCH", body: JSON.stringify(body) });
      if (state.session !== session) return;
      session.preferences = preferences;
      if (key === "follow_agent" && window.vadarodScreen) window.vadarodScreen.followPreferenceChanged(val);
      toast("Настройка сохранена");
    } catch (e) {
      if (state.session === session) showError(e);
    } finally { state.settingsBusy = false; render(); }
  }
  var sourceTitles = {
    overview: "Счета", account: "Счёт", statement: "Выписка", transaction: "Операция",
    document: "Банковский документ", payment: "Платёж", obligation: "Обязательство", attachment: "Вложение"
  };
  function sourceView() {
    var view = state.view;
    var heading = '<div class="agent-source-head"><button class="btn small" data-action="back">К диалогу</button><h2>' +
      sourceTitles[view.kind] + '</h2></div>';
    if (view.loading) return heading + '<p class="agent-loading" role="status">' + spinner + 'Загружаем данные…</p>';
    if (view.error) return heading + '<p class="error-box" role="alert">' + escapeHtml(view.error) + '</p><button class="btn" data-action="retry-source">Повторить чтение</button>';
    var item = view.item;
    if (view.kind === "overview" || view.kind === "account") {
      return heading + (item.length ? item.map(function (account) {
        return '<section class="card-in-chat"><h3>' + escapeHtml(account.name) + " · ••" + escapeHtml(account.last_four) + '</h3>' +
          kv("Доступно", rub(account.available_minor)) + kv("Учётный остаток", rub(account.ledger_minor)) +
          '<button class="btn small" data-source-kind="statement" data-source-id="' + escapeHtml(account.id) + '">Открыть выписку</button></section>';
      }).join("") : '<p>Счета не найдены.</p>');
    }
    if (view.kind === "statement") {
      return heading + (view.filters.counterpartyName ? '<p>' + escapeHtml(view.filters.counterpartyName) + '</p>' : '') +
        '<form id="agent-statement-filters">' +
        field("С даты", '<input class="text-input" name="from" type="date" required value="' + escapeHtml(state.from) + '">') +
        field("По дату включительно", '<input class="text-input" name="to" type="date" required value="' + escapeHtml(addDays(state.to, -1)) + '">') +
        field("Направление", '<select class="text-input" name="direction"><option value="">Все движения</option>' +
          '<option value="debit"' + (state.direction === "debit" ? ' selected' : '') + '>Расходы</option>' +
          '<option value="credit"' + (state.direction === "credit" ? ' selected' : '') + '>Поступления</option></select>') +
        '<button class="btn small">Показать</button></form>' +
        (item.length ? renderCard({ type: "transactions", data: { items: item } }, true) : '<p>За выбранный период операций нет.</p>') +
        (view.nextCursor ? '<button class="btn small" data-action="more-statement">Показать ещё</button>' : '');
    }
    if (view.kind === "transaction") {
      return heading + '<section class="card-in-chat">' + transactionInfo(item, true) +
        (item.direction === "debit" && item.counterparty_id ? '<button class="btn small" data-action="repeat-transaction">Повторить этот платёж</button>' : '') + '</section>';
    }
    if (view.kind === "payment") return heading + paymentCard(state.payments[view.id]);
    if (view.kind === "obligation") {
      return heading + '<section class="card-in-chat">' + kv("Описание", item.label) + kv("Дата", day(item.due_date)) +
        kv("Сумма", rub(item.amount_minor)) + kv("Счёт", accountName(item.account_id)) + '</section>';
    }
    if (view.kind === "attachment") {
      var url = state.mode === "http" ? API + "/attachments/" + encodeURIComponent(view.id) + "/content" : item && item.url;
      return heading + (url ? '<iframe class="file-frame" sandbox="allow-same-origin" title="Вложение" src="' + escapeHtml(url) + '"></iframe>' : '<p>Файл недоступен в этом сценарии.</p>');
    }
    return heading + '<section class="card-in-chat">' + kv("Номер", item.number) + kv("Дата", day(item.date)) +
      kv("Получатель", item.counterparty && item.counterparty.name) + kv("Статус", item.status && item.status.label) +
      kv("Сумма", rub(item.amount_minor)) + kv("Назначение", item.purpose) +
      (item.status && item.status.reason ? '<p class="error-box">' + escapeHtml(item.status.reason) + "</p>" : "") +
      (item.transaction_id ? '<button class="btn small" data-source-kind="transaction" data-source-id="' + escapeHtml(item.transaction_id) + '">Открыть операцию</button>' : "") + '</section>';
  }
  async function openSource(kind, id, append, statementFilters) {
    if (kind === "message") {
      state.view = null;
      render();
      var node = root.querySelector('[data-message="' + CSS.escape(id) + '"]');
      if (node) node.scrollIntoView({ block: "center" });
      else showError(new Error("Сообщение отсутствует в текущем диалоге."));
      return;
    }
    if (state.mode === "http" && window.vadarodScreen && ["overview", "account", "statement", "transaction", "payment"].includes(kind)) {
      if (window.innerWidth <= 900) closeChat();
      var filters = statementFilters && {
        from: state.from,
        to: state.to,
        direction: state.direction,
        counterparty_id: statementFilters.counterpartyId,
      };
      return window.vadarodScreen.openSource(kind, id, filters);
    }
    if (!Object.hasOwn(sourceTitles, kind)) return;
    var previous = state.view;
    var view = { kind: kind, id: id, loading: true };
    state.view = view;
    render();
    try {
      if (kind === "overview" || kind === "account") {
        var accounts = state.mode === "http" ? (await request("/accounts")).items : state.accounts;
        if (state.view !== view) return;
        state.accounts = accounts;
        view.item = kind === "account" ? accounts.filter(function (account) { return account.id === id; }) : accounts;
      } else if (kind === "statement") {
        view.id = id || state.accountId || (state.accounts[0] || {}).id;
        if (!view.id) throw new Error("Счёт для выписки отсутствует.");
        view.filters = statementFilters || (previous && previous.kind === "statement" && previous.id === view.id && previous.filters) || {};
        var params = new URLSearchParams({ from: state.from, to: state.to, limit: 20 });
        if (state.direction) params.set("direction", state.direction);
        if (view.filters.counterpartyId) params.set("counterparty_id", view.filters.counterpartyId);
        if (append) params.set("cursor", previous.nextCursor);
        var page = state.mode === "http"
          ? await request("/accounts/" + encodeURIComponent(view.id) + "/transactions?" + params)
          : { items: state.transactions.filter(function (tx) {
              var date = tx.booked_at.slice(0, 10);
              return tx.account_id === view.id && date >= state.from && date < state.to &&
                (!state.direction || tx.direction === state.direction) &&
                (!view.filters.counterpartyId || tx.counterparty_id === view.filters.counterpartyId);
            }) };
        view.item = append ? previous.item.concat(page.items) : page.items;
        view.nextCursor = page.next_cursor;
      } else if (kind === "attachment") {
        view.item = state.attachmentMap[id];
      } else if (state.mode === "http") {
        var paths = { transaction: "/transactions/", document: "/documents/", obligation: "/obligations/", payment: "/payments/" };
        view.item = await request(paths[kind] + encodeURIComponent(id));
        if (state.view === view && kind === "payment") upsertPayment(view.item);
      } else if (kind === "transaction") {
        view.item = state.transactions.find(function (item) { return item.id === id; });
      } else if (kind === "document") {
        view.item = mockDocument(id);
      } else if (kind === "obligation" && id === "obl_rent") {
        view.item = { label: "Аренда", account_id: "acc_main", due_date: "2026-12-20", amount_minor: 1920000 };
      } else if (kind === "payment") {
        view.item = state.payments[id];
      }
      if (!view.item && kind !== "attachment") throw new Error("Источник недоступен.");
    } catch (e) {
      if (state.view !== view) return;
      if (e.status === 401) { showError(e); return; }
      view.error = e.status === 404 ? "Источник недоступен в этой демосессии." : e.message;
    } finally {
      if (state.view === view) { view.loading = false; render(); }
    }
  }
  function isRunning() {
    return state.runs.some(function (run) { return run.chat_id === state.activeChatId && ["queued", "running"].includes(run.status); });
  }
  function pendingPaymentRun() {
    return state.runs.find(function (run) {
      return run.chat_id === state.activeChatId && run.status === "waiting_confirmation" && run.payment_id;
    });
  }
  function renderPendingPaymentNotice() {
    var pending = pendingPaymentRun();
    if (!pending || state.composerReplaceRunId) return "";
    var action = state.mode === "http"
      ? 'data-action="open-payment-screen" data-payment="' + escapeHtml(pending.payment_id) + '"'
      : 'data-source-kind="payment" data-source-id="' + escapeHtml(pending.payment_id) + '"';
    return '<div class="agent-pending-payment"><span>Черновик ждёт вашего решения. Другую задачу можно начать в новом диалоге.</span>' +
      '<button class="btn small" ' + action + '>' + (state.mode === "http" ? "Открыть на экране" : "К предпросмотру") + '</button></div>';
  }
  function paymentGuideTarget(text) {
    var command = text.toLowerCase().replace(/ё/g, "е").replace(/[«»"„“]/g, "").trim();
    var askingWhere = /^(?:а\s+)?(?:(?:покажи|подскажи)(?:те)?[,\s]+)?(?:где|куда)\s/.test(command);
    var pointing = /^(?:а\s+)?(?:наведи|поставь|подсвети|выдели)(?:те)?\s/.test(command);
    var showing = /^(?:а\s+)?покажи(?:те)?\s+(?:кнопк|зачислени)/.test(command) ||
      /^(?:а\s+)?покажи(?:те)?\s+.*\sна экране[?!.]*$/.test(command);
    if (!askingWhere && !pointing && !showing) return null;
    var confirm = /подтвердить|подтверждени/.test(command);
    var cancel = /отменить|отмен[ауы]/.test(command);
    if (confirm && cancel) return "decisions";
    if (confirm) return "confirm";
    if (cancel) return "cancel";
    if (/расчет|прогноз/.test(command)) return "forecast";
    if (/зачислен|деньги\s+пришли/.test(command)) return "credit";
    return null;
  }
  async function showPaymentGuide(target) {
    var screen = window.vadarodScreen;
    var chatId = state.activeChatId;
    var chatDraft = state.pendingText;
    var paymentId = screen.currentPaymentId() ||
      state.runs.findLast(function (run) { return run.chat_id === chatId && run.payment_id; })?.payment_id;
    var result = await screen.guidePayment(paymentId, target);
    if (state.activeChatId !== chatId || state.mode !== "http") return;
    if (state.pendingText === chatDraft) {
      saveDraft("");
      var input = document.getElementById("composer-text");
      if (input) input.value = "";
    }
    state.chatError = "";
    toast(result.message);
    updateComposer();
    if (result.shown && window.innerWidth <= 900) closeChat();
  }
  async function sendMessage(text, contextSource, replaceRunId, explainPaymentId, retryKey, replay, explainRunId) {
    if (state.sending || state.loadingChat || isStoppingCurrent() || (state.recording && !explainRunId)) return;
    var typedExplanation = false;
    var why = /^(?:почему(?: ты так решил| такой расч[её]т| ты задал этот вопрос| возникла ошибка)?|объясни)[?!.\s]*$/i.test(text);
    if (!explainRunId && why && !explainPaymentId && !state.file && !retryKey) {
      explainRunId = state.runs.filter(function (run) { return run.chat_id === state.activeChatId; })
        .sort(function (a, b) { return (messageById(a.message_id)?.created_at || "").localeCompare(messageById(b.message_id)?.created_at || ""); }).slice(-1)[0]?.id;
      typedExplanation = !!explainRunId;
    }
    text = String(text || "").trim();
    if (!text && !state.file && !retryKey) return;
    if (isRunning() && !retryKey) { if (!explainRunId && !replay) saveDraft(text); toast("Команда будет доступна после завершения текущего шага."); return; }
    if (state.mode === "http" && window.vadarodScreen && !state.file && !contextSource &&
        !replaceRunId && !explainPaymentId && !retryKey && !replay && !explainRunId && !state.composerReplaceRunId) {
      var guideTarget = paymentGuideTarget(text);
      if (guideTarget) return showPaymentGuide(guideTarget);
    }
    var waitingInput = state.runs.find(function (r) { return r.chat_id === state.activeChatId && r.status === "waiting_input" && r.question; });
    if (waitingInput && waitingInput.question.allow_text && text && !retryKey && !contextSource && !replaceRunId && !explainPaymentId && !explainRunId && !state.composerReplaceRunId) {
      if (await answerQuestion(waitingInput.id, waitingInput.question.id, null, text)) { saveDraft(""); render(); }
      return;
    }
    if (!retryKey && !replaceRunId) replaceRunId = state.composerReplaceRunId;
    var openPaymentRun = pendingPaymentRun();
    if (!retryKey && openPaymentRun && !explainPaymentId && !explainRunId && !replaceRunId) {
      var statusQuestion = state.mode === "http" && !contextSource && !state.file &&
        /^(?:получилось(?:\s+ли)?|удалось(?:\s+ли)?|(?:прош[её]л|уш[её]л)(?:\s+ли)?\s+плат[её]ж|плат[её]ж\s+(?:уже\s+)?(?:прош[её]л|уш[её]л|исполнен|отправлен)|(?:какой\s+(?:сейчас\s+)?)?статус\s+(?:у\s+)?платежа)[?! .]*$/i.test(text);
      if (!contextSource && !state.file && /почему|откуда|объясни|покажи (?:расч[её]т|прогноз|источник)|получил[аи]? ли|сколько останется/.test(text.toLowerCase())) {
        explainPaymentId = openPaymentRun.payment_id;
      } else if (!statusQuestion) {
        saveDraft(text);
        var input = document.getElementById("composer-text");
        if (input) input.value = text;
        showError(new Error("В этом диалоге есть черновик. Откройте предпросмотр, чтобы принять решение, или начните новый диалог."));
        return;
      }
    }
    var attachmentName = state.file && state.file.name;
    if (text.length > 4000) { toast("Сообщение длиннее 4000 символов"); return; }
    var current = activeChat();
    var createdChat = !current;
    if (!current) {
      if (state.creatingChat) return;
      state.creatingChat = true;
      refreshHistory();
      updateComposer();
      try {
        current = await createChat();
        saveDraft("");
        state.activeChatId = current.id;
        state.historyOpen = false;
        state.lastSeq = 0;
        if (state.mode === "http") connectEvents(current.id);
      } catch (error) {
        showError(error);
        return;
      } finally { state.creatingChat = false; refreshHistory(); updateComposer(); }
    }
    var retryMessage = retryKey && state.pendingMessages[retryKey];
    if (retryKey && (!retryMessage || retryMessage.chat_id !== current.id)) return;
    state.sending = true;
    state.chatError = "";
    var file = state.file;
    updateComposer();
    var attachmentIds = retryMessage ? (retryMessage.attachment_ids || []) : replay ? (replay.attachment_ids || []) : [];
    try {
      if (file && !retryMessage && !replay && !explainRunId && !explainPaymentId) {
        if (state.mode === "http") {
          if (!file.uploaded) {
            file.state = "Загружаем…"; updateComposer();
            var fd = new FormData();
            fd.append("file", file.file);
            var attachment = await request("/chats/" + encodeURIComponent(current.id) + "/attachments", { method: "POST", body: fd, idempotency: file.key });
            file.uploaded = attachment.id;
          }
        } else {
          file.uploaded = "att_" + file.key.slice(0, 8);
        }
        attachmentIds.push(file.uploaded);
        state.attachmentMap[file.uploaded] = { name: file.name, type: file.type, size: file.size, url: state.mode === "mock" ? file.url : null };
      }
      if (state.activeChatId !== current.id) return;
      var key = retryKey || uuid();
      var payload = retryMessage ? retryMessage.payload : { text: text, attachment_ids: attachmentIds };
      if (!retryMessage) {
        if (contextSource) payload.context_source = contextSource;
        if (replaceRunId) payload.replace_run_id = replaceRunId;
        if (explainPaymentId) payload.explain_payment_id = explainPaymentId;
        if (explainRunId) payload.explain_run_id = explainRunId;
      }
      var optimistic = retryMessage || {
        id: "local_" + key, chat_id: current.id, role: "user", client_command_id: key,
        text: text, created_at: new Date().toISOString(), attachment_ids: attachmentIds, cards: [], payload: payload
      };
      optimistic.status = "sending";
      upsertMessage(optimistic);
      var replacing = state.composerReplaceRunId;
      if (!retryMessage && (!explainRunId || typedExplanation) && !replay && !explainPaymentId) {
        saveDraft("");
        state.composerReplaceRunId = null;
        state.file = null;
        if (file && file.url && state.mode === "http") URL.revokeObjectURL(file.url);
      }
      if (createdChat || replacing !== state.composerReplaceRunId) render();
      else {
        var composer = document.getElementById("composer-text");
        if (composer && composer.value !== state.pendingText) composer.value = state.pendingText;
        renderChat();
      }
      if (state.mode === "mock") {
        if (explainRunId) {
          var target = runById(explainRunId);
          var explanation = target.steps.map(function (step) { return "- " + step.label; }).join("\n");
          var payment = state.payments[target.payment_id];
          if (payment?.forecast) explanation += "\n\nПосле платежа останется " + rub(payment.forecast.after_candidate_minor) + ".";
          optimistic.status = "sent";
          mockAssistant(target, explanation || target.question?.text || target.error?.message || "Банковских шагов пока нет.", [], target.steps.flatMap(function (step) { return step.source ? [step.source] : []; }));
        } else mockSend(current.id, text, attachmentIds, key, contextSource, replaceRunId, explainPaymentId, attachmentName);
        return;
      }
      state.pendingMessages[key] = optimistic;
      try {
        var ack = await request("/chats/" + encodeURIComponent(current.id) + "/messages", {
          method: "POST", body: JSON.stringify(payload), idempotency: key
        });
        if (state.activeChatId !== current.id || state.mode !== "http") return;
        if (retryMessage && state.pendingText === text) {
          saveDraft("");
          var input = document.getElementById("composer-text");
          if (input) input.value = "";
        }
        if (state.pendingMessages[key]) {
          optimistic.status = "sent";
          optimistic.id = ack.message_id;
          optimistic.run_id = ack.run_id;
          upsertMessage(optimistic);
        }
        if (!runById(ack.run_id)) upsertRun({
          id: ack.run_id, chat_id: current.id, message_id: ack.message_id, status: "queued", steps: [], trace_id: ack.trace_id
        });
        renderChat();
      } catch (e) {
        if (state.activeChatId === current.id && state.pendingMessages[key]) {
          optimistic.status = "Не отправлено · " + e.message;
          if (!state.pendingText && !retryMessage && (!explainRunId || typedExplanation) && !replay && !explainPaymentId) {
            saveDraft(text);
            var composer = document.getElementById("composer-text");
            if (composer) composer.value = text;
          }
          upsertMessage(optimistic);
          if (e.body && e.body.code === "run_busy") {
            try { await loadChatHttp(current.id); }
            catch (refreshError) { showError(refreshError); return; }
            if (state.activeChatId !== current.id) return;
            if (pendingPaymentRun()) {
              showError(new Error("Черновик ждёт вашего решения. Откройте предпросмотр или начните новый диалог."));
              return;
            }
          }
          showError(e);
        }
      }
    } catch (e) {
      if (file) file.state = "Ошибка загрузки";
      showError(e);
    } finally {
      state.sending = false;
      renderChat();
    }
  }
  function updateComposer() {
    var slot = document.getElementById("attachment-slot");
    var send = document.getElementById("send-message");
    var status = document.getElementById("agent-status");
    var error = document.getElementById("agent-error");
    var announcement = document.getElementById("agent-progress-announcement");
    var pendingPayment = document.getElementById("agent-pending-payment");
    if (slot) slot.innerHTML = renderAttachment();
    if (send) {
      var sending = state.sending || state.creatingChat;
      send.disabled = sending || state.loadingChat || isRunning() || isStoppingCurrent() || !!state.recording || !(state.pendingText.trim() || state.file);
      if (sending !== send.firstElementChild?.classList.contains("agent-spinner")) {
        send.innerHTML = sending ? spinner : icon("send");
      }
      send.setAttribute("aria-busy", String(sending));
      send.setAttribute("aria-label", state.creatingChat ? "Создаём диалог" : state.sending ? "Отправляем сообщение" : "Отправить сообщение");
    }
    var voicePanel = document.getElementById("agent-voice-panel");
    var voiceError = document.getElementById("agent-voice-error");
    var mic = root.querySelector('[data-action="voice"]');
    var voicePhase = state.recording?.phase || "";
    if (voicePanel && voicePanel.dataset.phase !== voicePhase) {
      voicePanel.dataset.phase = voicePhase;
      voicePanel.innerHTML = renderVoice();
      voicePanel.querySelectorAll("button").forEach(function (button) {
        button.onclick = function () { action(button.dataset.action, button); };
      });
    }
    if (voiceError && voiceError.textContent !== state.voiceError) voiceError.textContent = state.voiceError;
    if (mic) mic.hidden = !!state.recording;
    if (status) status.textContent = state.activity || state.notice || "";
    if (pendingPayment) {
      var notice = renderPendingPaymentNotice();
      if (pendingPayment.innerHTML !== notice) pendingPayment.innerHTML = notice;
    }
    if (announcement) {
      var progress = progressAnnouncement();
      if (announcement.textContent !== progress) announcement.textContent = progress;
    }
    if (error) error.innerHTML = state.chatError ? '<p class="error-box">' + escapeHtml(state.chatError) + '</p>' : "";
  }
  function updateChatNode(current, next) {
    if (current.isEqualNode(next)) return;
    if (current.nodeName !== next.nodeName) {
      current.replaceWith(next);
      return;
    }
    if (current.nodeType === Node.TEXT_NODE) {
      current.data = next.data;
      return;
    }
    if (current.nodeType !== Node.ELEMENT_NODE) return;
    Array.from(current.attributes).forEach(function (attr) {
      if (attr.name === "open" && current.localName === "details" && !current.hasAttribute("data-run-details")) return;
      if (!next.hasAttribute(attr.name)) current.removeAttribute(attr.name);
    });
    Array.from(next.attributes).forEach(function (attr) {
      if (current.getAttribute(attr.name) !== attr.value) current.setAttribute(attr.name, attr.value);
    });
    var children = Array.from(next.childNodes);
    children.forEach(function (child, index) {
      var existing = current.childNodes[index];
      if (existing) updateChatNode(existing, child);
      else current.appendChild(child);
    });
    while (current.childNodes.length > children.length) {
      current.lastChild.remove();
    }
  }
  function updateChatMessages(list) {
    var pending = document.createElement("template");
    pending.innerHTML = renderMessages();
    function key(node) {
      return node.id || node.dataset.message || node.classList[0];
    }
    var nodes = Array.from(pending.content.children);
    var desired = new Map(nodes.map(function (node) { return [key(node), node.nodeName]; }));
    var byKey = new Map();
    Array.from(list.children).forEach(function (node) {
      var id = key(node);
      if (desired.get(id) === node.nodeName) byKey.set(id, node);
      else node.remove();
    });
    var before = list.firstElementChild;
    nodes.forEach(function (next) {
      var current = byKey.get(key(next));
      if (current && current.nodeName === next.nodeName) {
        updateChatNode(current, next);
        if (current !== before) list.insertBefore(current, before);
        before = current.nextElementSibling;
      } else {
        list.insertBefore(next, before);
      }
    });
  }
  function renderChat() {
    if (!root || state.mode === "login") return;
    var controlStrip = root.querySelector(".agent-control-strip");
    if (controlStrip) controlStrip.outerHTML = renderAgentControls();
    var list = document.getElementById("chat-list");
    if (list) {
      var atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 12;
      var focused = list.contains(document.activeElement) ? document.activeElement : null;
      var turn = focused?.closest(".agent-turn, [data-message]");
      var controls = "button, summary, input, a";
      var focusIndex = turn && Array.from(turn.querySelectorAll(controls)).indexOf(focused);
      updateChatMessages(list);
      if (focusIndex >= 0 && !focused.isConnected) {
        var next = turn.id ? document.getElementById(turn.id) : list.querySelector('[data-message="' + CSS.escape(turn.dataset.message) + '"]');
        var replacement = next && next.querySelectorAll(controls)[focusIndex];
        if (replacement && replacement.outerHTML === focused.outerHTML) {
          if (focused.matches("input")) {
            replacement.value = focused.value;
            replacement.setSelectionRange(focused.selectionStart, focused.selectionEnd);
          }
          replacement.focus({ preventScroll: true });
        }
      }
      if (atBottom) list.scrollTop = list.scrollHeight;
    }
    if (state.view && state.view.kind === "payment") {
      document.getElementById("agent-source").innerHTML = sourceView();
    }
    updateComposer();
    bindChat();
  }
  function bindChat() {
    root.querySelectorAll("[data-chat-id]").forEach(function (button) {
      button.onclick = function () { switchChat(button.dataset.chatId); };
    });
    root.querySelectorAll("[data-run-details] > summary").forEach(function (summary) {
      summary.onclick = function () {
        state.expandedRuns.set(summary.parentElement.dataset.runDetails, !summary.parentElement.open);
      };
    });
    root.querySelectorAll("[data-statement-card]").forEach(function (button) {
      button.onclick = function () {
        var card = state.messages.flatMap(function (message) { return message.cards || []; })
          .find(function (item) { return item.id === button.dataset.statementCard; });
        if (!card || card.type !== "transactions") return;
        var data = card.data;
        state.from = data.from || state.from;
        state.to = data.to || state.to;
        state.direction = data.direction || "";
        openSource("statement", data.account_id, false, {
          counterpartyId: data.counterparty_id,
          counterpartyName: data.counterparty_name
        });
      };
    });
    root.querySelectorAll(".agent-preferences select").forEach(function (field) {
      field.onchange = function () { updatePreference(field.name, field.value); };
    });
    var filters = document.getElementById("agent-statement-filters");
    if (filters) filters.onsubmit = function (e) {
      e.preventDefault();
      if (filters.elements.from.value > filters.elements.to.value) {
        showError(new Error("Начало периода должно предшествовать концу.")); return;
      }
      state.from = filters.elements.from.value;
      state.to = addDays(filters.elements.to.value, 1);
      state.direction = filters.elements.direction.value;
      openSource("statement", state.view.id);
    };
    var send = document.getElementById("send-message");
    var input = document.getElementById("composer-text");
    if (input) {
      input.oninput = function () { saveDraft(input.value); updateComposer(); };
      input.onkeydown = function (e) {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendMessage(input.value); }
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
        if (msg) sendMessage(msg.text, null, null, null, msg.client_command_id);
      };
    });
    root.querySelectorAll("[data-action]").forEach(function (b) { b.onclick = function () { action(b.dataset.action, b); }; });
    root.querySelectorAll("[data-source-kind]").forEach(function (b) { b.onclick = function () { openSource(b.dataset.sourceKind, b.dataset.sourceId); }; });
    root.querySelectorAll("[data-nav]").forEach(function (b) { b.onclick = function () { openSource(b.dataset.nav); }; });
    var picker = document.getElementById("file-picker");
    if (picker) picker.onchange = function () { chooseFile(picker.files && picker.files[0]); };
  }
  async function answerQuestion(runId, questionId, optionId, text) {
    if (state.questionBusy) return false;
    state.questionBusy = { questionId: questionId, optionId: optionId, text: text };
    renderChat();
    var chatId = state.activeChatId;
    var body = { question_id: questionId };
    if (optionId) body.option_id = optionId;
    else body.text = text;
    var encoded = JSON.stringify(body);
    var attempt = state.answerAttempt;
    if (!attempt || attempt.runId !== runId || attempt.body !== encoded) {
      attempt = state.answerAttempt = { runId: runId, body: encoded, key: uuid() };
    }
    var accepted = false;
    try {
      if (state.mode === "mock") mockAnswer(runId, questionId, optionId, text);
      else await request("/runs/" + encodeURIComponent(runId) + "/answers", { method: "POST", body: encoded, idempotency: attempt.key });
      state.answerAttempt = null;
      accepted = true;
      return state.activeChatId === chatId;
    } catch (e) { showError(e); return false; }
    finally {
      state.questionBusy = false;
      if (state.activeChatId === chatId) {
        renderChat();
        if (!accepted && text) {
          var input = root.querySelector('[data-answer-text="' + CSS.escape(runId) + '"]');
          if (input) input.value = text;
        }
      }
    }
  }
  function chooseFile(file) {
    if (!file || state.sending) return;
    var max = 10 * 1024 * 1024;
    var typeOk = ["application/pdf", "image/png", "image/jpeg"].includes(file.type) ||
      /\.(pdf|png|jpe?g)$/i.test(file.name);
    if (!typeOk) { toast("Можно прикрепить PDF, PNG или JPEG. Текст сообщения сохранён."); return; }
    if (file.size > max) { toast("Файл превышает 10 МиБ. Выберите другой; текст сообщения сохранён."); return; }
    if (state.file && state.file.url) URL.revokeObjectURL(state.file.url);
    var url = null;
    if (file.type === "application/pdf" || file.type.indexOf("image/") === 0) url = URL.createObjectURL(file);
    state.file = { file: file, name: file.name, size: file.size, type: file.type, url: url, key: uuid(), state: "Выбран" };
    renderChat();
  }
  function renderVoice() {
    var voice = state.recording;
    if (!voice) return "";
    var live = voice.phase === "recording";
    var label = live ? "Идёт запись" : voice.phase === "processing" ? "Распознаём речь" : "Открываем микрофон";
    return '<div class="agent-voice-state">' +
      (live ? '<span class="agent-record-dot" aria-hidden="true"></span>' : '<span class="agent-spinner" aria-hidden="true"></span>') +
      '<span role="status">' + label + '</span>' +
      (live ? '<span class="agent-voice-time" id="agent-voice-time">00:00</span><meter id="agent-voice-level" min="0" max="1" value="0" aria-label="Уровень звука"></meter>' +
        '<button class="btn small" data-action="finish-recording">' + icon("stop") + 'Готово</button>' : '') +
      '<button class="btn small" data-action="cancel-recording">Отмена</button></div>';
  }
  function stopVoiceMedia(voice) {
    clearInterval(voice.ticker);
    clearTimeout(voice.limit);
    if (voice.stream) voice.stream.getTracks().forEach(function (track) { track.stop(); });
    if (voice.audio && voice.audio.state !== "closed") voice.audio.close().catch(function () {});
  }
  function finishVoice(voice, error) {
    stopVoiceMedia(voice);
    if (state.recording !== voice) return;
    state.recording = null;
    state.voiceError = error || "";
    updateComposer();
    if (root.classList.contains("open")) document.getElementById("composer-text")?.focus();
  }
  function cancelVoice() {
    var voice = state.recording;
    if (!voice) return;
    voice.cancelled = true;
    if (voice.recorder && voice.recorder.state !== "inactive") voice.recorder.stop();
    if (voice.recognition) voice.recognition.abort();
    finishVoice(voice);
  }
  function finishRecording(voice) {
    if (!voice || voice.phase !== "recording") return;
    voice.phase = "processing";
    stopVoiceMeter(voice);
    updateComposer();
    if (voice.recorder && voice.recorder.state !== "inactive") voice.recorder.stop();
    if (voice.recognition) voice.recognition.stop();
  }
  function stopVoiceMeter(voice) {
    clearInterval(voice.ticker);
    clearTimeout(voice.limit);
  }
  function startMeter(voice) {
    voice.phase = "recording";
    voice.startedAt = Date.now();
    var Audio = window.AudioContext || window.webkitAudioContext;
    var samples = new Uint8Array(256);
    if (voice.stream && Audio) {
      try {
        voice.audio = new Audio();
        voice.analyser = voice.audio.createAnalyser();
        voice.analyser.fftSize = samples.length;
        voice.audio.createMediaStreamSource(voice.stream).connect(voice.analyser);
      } catch (_) {}
    }
    voice.ticker = setInterval(function () {
      var seconds = Math.floor((Date.now() - voice.startedAt) / 1000);
      var timer = document.getElementById("agent-voice-time");
      if (timer) timer.textContent = String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0");
      var meter = document.getElementById("agent-voice-level");
      if (meter && voice.analyser) {
        voice.analyser.getByteTimeDomainData(samples);
        var rms = Math.sqrt(samples.reduce(function (sum, byte) { return sum + ((byte - 128) / 128) ** 2; }, 0) / samples.length);
        meter.value = Math.min(1, rms * 4);
      }
    }, 100);
    voice.limit = setTimeout(function () { if (state.recording === voice) finishRecording(voice); }, 120000);
    updateComposer();
  }
  async function voiceAction() {
    if (state.recording) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      state.voiceError = "Микрофон недоступен. Откройте приложение по HTTPS или введите текст.";
      updateComposer(); return;
    }
    var voice = { phase: "requesting", chatId: state.activeChatId, cancelled: false };
    state.recording = voice;
    state.voiceError = "";
    updateComposer();
    try {
      voice.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (voice.cancelled || state.recording !== voice) { stopVoiceMedia(voice); return; }
      if (state.session.speech_mode === "server" && state.mode === "http") {
        if (!window.MediaRecorder) throw new Error("Запись аудио недоступна в этом браузере.");
        var ogg = MediaRecorder.isTypeSupported?.("audio/ogg;codecs=opus");
        var recorder = new MediaRecorder(voice.stream, ogg ? { mimeType: "audio/ogg;codecs=opus" } : undefined);
        var chunks = [];
        voice.recorder = recorder;
        recorder.ondataavailable = function (event) { if (event.data.size) chunks.push(event.data); };
        recorder.onerror = function () { finishVoice(voice, "Запись прервалась. Попробуйте ещё раз."); };
        recorder.onstop = async function () {
          stopVoiceMedia(voice);
          if (voice.cancelled || state.recording !== voice) return;
          voice.phase = "processing";
          updateComposer();
          try {
            var blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
            if (!blob.size) throw new Error("Запись пустая. Попробуйте ещё раз.");
            var audio = /audio\/(ogg|wav)|audio\/x-wav/i.test(blob.type) ? blob : await convertToWav(blob);
            if (state.recording !== voice) return;
            if (audio.size > 8 * 1024 * 1024) throw new Error("Запись больше 8 МиБ. Попробуйте более короткую фразу.");
            var fd = new FormData();
            fd.append("audio", audio, audio.type.indexOf("ogg") >= 0 ? "recording.ogg" : "recording.wav");
            var result = await request("/speech/transcriptions", { method: "POST", body: fd });
            if (state.recording !== voice) return;
            if (!result.text?.trim()) throw new Error("Речь не распознана. Попробуйте ещё раз.");
            appendTranscript(result.text);
            finishVoice(voice);
          } catch (error) {
            if (state.recording !== voice) return;
            if (error.status === 401) showError(error);
            else finishVoice(voice, error.message || "Не удалось распознать речь. Попробуйте ещё раз.");
          }
        };
        recorder.start();
      } else {
        var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SR) throw new Error("Распознавание речи в этом браузере недоступно.");
        var recognition = new SR();
        voice.recognition = recognition;
        recognition.lang = "ru-RU";
        recognition.interimResults = false;
        recognition.onresult = function (event) {
          if (state.recording !== voice) return;
          appendTranscript(event.results[0][0].transcript);
          voice.received = true;
        };
        recognition.onerror = function () { finishVoice(voice, "Не удалось распознать речь. Попробуйте ещё раз."); };
        recognition.onend = function () { finishVoice(voice, voice.received ? "" : "Запись завершена без текста. Попробуйте ещё раз."); };
        recognition.start();
      }
      startMeter(voice);
    } catch (error) {
      if (state.recording === voice) {
        var hint = error.name === "NotAllowedError" ? "Разрешите доступ к микрофону в браузере или введите текст." :
          error.name === "NotFoundError" ? "Микрофон не найден. Подключите устройство или введите текст." :
          error.message || "Микрофон сейчас недоступен.";
        finishVoice(voice, hint);
      }
    }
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
    saveDraft(((state.pendingText ? state.pendingText.trimEnd() + " " : "") + String(text || "").trim()).slice(0, 4000));
    if (input) { input.value = state.pendingText; input.focus(); }
    toast("Транскрипт добавлен в текст. Проверьте его и нажмите «Отправить».");
  }
  function startPaymentEdit(paymentId) {
    var pay = state.payments[paymentId];
    if (!pay) return;
    state.view = null;
    state.composerReplaceRunId = pay.run_id;
    saveDraft("Измени платёж для " + pay.recipient_name + ": ");
    render();
    document.getElementById("composer-text")?.focus();
  }
  function explainPayment(paymentId) {
    state.view = null;
    render();
    sendMessage("Почему такой расчёт?", null, null, paymentId);
  }
  function showRunOnScreen(runId) {
    var run = runById(runId);
    var saved = state.screenUi.get(runId);
    if (saved && window.vadarodScreen) {
      window.vadarodScreen.applyUi(saved.ui, saved.meta, true);
    } else if (run && run.payment_id && window.vadarodScreen) {
      window.vadarodScreen.showPayment(run.payment_id, "Открываю платёж");
    } else if (run && window.vadarodScreen) {
      var source = run.steps.slice().reverse().map(function (step) { return step.source; }).find(Boolean);
      if (source) window.vadarodScreen.openSource(source.kind, source.id);
      else window.vadarodScreen.showOverview();
    } else {
      toast("Для этого запуска экран уже недоступен.");
      return;
    }
    if (window.innerWidth <= 900) closeChat();
  }
  async function stopRun(runId) {
    var run = runId ? runById(runId) : currentActiveRun();
    if (!run || state.stoppingRuns[run.id]) return false;
    if (!["queued", "running", "waiting_input", "waiting_confirmation"].includes(run.status)) return false;
    if (state.mode !== "http") {
      run.status = "cancelled";
      run.question = null;
      run.steps = (run.steps || []).map(function (step) {
        return step.status === "running" ? Object.assign({}, step, { status: "cancelled" }) : step;
      });
      if (window.vadarodScreen) window.vadarodScreen.stopFollowing(run.id);
      saveLocal();
      render();
      toast(run.payment_id ? "Агент остановлен. Черновик сохранён." : "Агент остановлен.");
      return true;
    }
    state.stoppingRuns[run.id] = true;
    state.chatError = "";
    renderChat();
    var key = state.stopKeys[run.id] || uuid();
    state.stopKeys[run.id] = key;
    try {
      var stopped = await request("/runs/" + encodeURIComponent(run.id) + "/cancel", {
        method: "POST",
        idempotency: key,
        body: "{}",
      });
      upsertRun(stopped);
      delete state.stopKeys[run.id];
      if (stopped.status !== "cancelled") {
        toast("Агент уже завершил действие.");
        return false;
      }
      var payment = state.payments[stopped.payment_id];
      var notice = !payment ? "Агент остановлен." :
        payment.status === "pending_confirmation" ? "Агент остановлен. Черновик сохранён для решения." :
        "Агент остановлен. Статус платежа доступен отдельно.";
      if (window.vadarodScreen) window.vadarodScreen.stopFollowing(run.id);
      toast(notice);
      return true;
    } catch (error) {
      showError(error);
      return false;
    } finally {
      delete state.stoppingRuns[run.id];
      renderChat();
    }
  }
  function action(name, el) {
    if (name === "new-chat") { newChat(); return; }
    if (name === "more-chats") { loadMoreChats(); return; }
    if (name === "toggle-history") {
      state.historyOpen = !state.historyOpen;
      render();
      if (state.historyOpen) root.querySelector(".agent-history button")?.focus();
      else root.querySelector('[data-action="toggle-history"]')?.focus();
      return;
    }
    if (name === "delete-chat") {
      if (state.recording) cancelVoice();
      var dialog = root.querySelector(".agent-delete-dialog");
      dialog.querySelector("#agent-delete-error").textContent = "";
      el.closest("details").open = false;
      dialog.showModal();
      dialog.onclose = function () { root.querySelector(".agent-chat-menu summary")?.focus(); };
      return;
    }
    if (name === "cancel-delete") { if (!state.deletingChat) el.closest("dialog").close(); return; }
    if (name === "confirm-delete") { deleteChat(); return; }
    if (name === "explain-run") { sendMessage("Почему ты так решил?", null, null, null, null, null, el.dataset.run); return; }
    if (name === "retry-run") {
      var original = messageById(runById(el.dataset.run)?.message_id);
      var source = original?.sources?.[0];
      if (original) sendMessage(original.text, source ? { kind: source.kind, id: source.id } : null, null, null, null, original);
      return;
    }
    if (name === "preferences") {
      state.preferencesOpen = !state.preferencesOpen; render();
      root.querySelector(state.preferencesOpen ? '[data-action="close-preferences"]' : '[data-action="preferences"]')?.focus(); return;
    }
    if (name === "close-preferences") { state.preferencesOpen = false; render(); root.querySelector('[data-action="preferences"]')?.focus(); return; }
    if (name === "toggle-follow") {
      updatePreference("follow_agent", !agentFollowEnabled());
      return;
    }
    if (name === "stop-run") { stopRun(el.dataset.run); return; }
    if (name === "show-screen") { showRunOnScreen(el.dataset.run); return; }
    if (name === "open-payment-screen") {
      if (window.vadarodScreen) {
        window.vadarodScreen.showPayment(el.dataset.payment, "Открываю предпросмотр платежа");
        if (window.innerWidth <= 900) closeChat();
      }
      return;
    }
    if (name === "close-chat") { closeChat(); return; }
    if (name === "logout") { logout(); return; }
    if (name === "stop-edit") { state.composerReplaceRunId = null; saveDraft(""); render(); return; }
    if (name === "refresh-payment") { refreshPayment(el.dataset.payment); return; }
    if (name === "edit-payment") { startPaymentEdit(el.dataset.payment); return; }
    if (name === "explain-payment") { explainPayment(el.dataset.payment); return; }
    if (name === "repeat-transaction") {
      var transactionId = state.view.id;
      state.view = null;
      render();
      sendMessage("Повтори этот платёж", { kind: "transaction", id: transactionId });
      return;
    }
    if (name === "retry-source") { openSource(state.view.kind, state.view.id); return; }
    if (name === "more-statement") { openSource("statement", state.view.id, true); return; }
    if (name === "back") {
      state.view = null;
      render();
      document.getElementById("composer-text").focus();
      return;
    }
    if (name === "attach") { document.getElementById("file-picker").click(); return; }
    if (name === "remove-file") { if (state.file && state.file.url) URL.revokeObjectURL(state.file.url); state.file = null; renderChat(); return; }
    if (name === "cancel-recording") { cancelVoice(); return; }
    if (name === "finish-recording") { finishRecording(state.recording); return; }
    if (name === "voice") { voiceAction(); return; }
  }
  function isUnknownPayment(id) {
    try { return !!state.unknownDecisions[id] || sessionStorage.getItem("vadarod-payment-unknown:" + id) === "1"; }
    catch (_) { return !!state.unknownDecisions[id]; }
  }
  function markUnknownPayment(id) {
    state.unknownDecisions[id] = true;
    try { sessionStorage.setItem("vadarod-payment-unknown:" + id, "1"); } catch (_) {}
  }
  function clearUnknownPayment(id) {
    delete state.unknownDecisions[id];
    try { sessionStorage.removeItem("vadarod-payment-unknown:" + id); } catch (_) {}
  }
  function refreshPayment(id) {
    if (state.mode !== "http") {
      if (state.payments[id]) renderChat();
      return Promise.resolve(state.payments[id]);
    }
    if (state.refreshingPayments.has(id)) return state.refreshingPayments.get(id);
    var session = state.session;
    var refresh = (async function () {
      try {
        var p = await request("/payments/" + encodeURIComponent(id));
        if (state.session !== session) return;
        upsertPayment(p);
        return state.payments[id];
      }
      catch (e) {
        if (state.session !== session) return;
        if (e.status === 401) showError(e);
        else state.paymentErrors[id] = "Статус не обновился. Проверьте подключение и попробуйте снова.";
      } finally {
        if (state.refreshingPayments.get(id) === refresh) state.refreshingPayments.delete(id);
        window.vadarodScreen?.updatePayment(state.payments[id]);
        renderChat();
      }
    }());
    state.refreshingPayments.set(id, refresh);
    window.vadarodScreen?.updatePayment(state.payments[id]);
    renderChat();
    return refresh;
  }
  async function decidePayment(id, decision, version) {
    var p = state.payments[id];
    if (state.decisions[id] || (decision === "confirm" && isUnknownPayment(id))) return;
    if (!p || p.version !== version || p.status !== "pending_confirmation") { toast("Это решение уже закрыто. Обновляю статус."); refreshPayment(id); return; }
    if (decision === "confirm" && new Date(p.expires_at).getTime() <= Date.now()) { refreshPayment(id); toast("Срок решения истёк. Подготовьте новый предпросмотр."); return; }
    if (state.notice?.startsWith("Агент остановлен.")) state.notice = "";
    delete state.paymentErrors[id];
    state.decisions[id] = decision;
    renderChat();
    try {
      if (state.mode === "mock") {
        if (decision === "cancel") mockCancel(p);
        else mockConfirm(p, version);
      } else {
        var attempt = [id, decision, version].join(":");
        var decisionKey = state.decisionKeys[attempt] || uuid();
        state.decisionKeys[attempt] = decisionKey;
        var response = await request("/payments/" + encodeURIComponent(id) + "/decisions", {
          method: "POST", idempotency: decisionKey, body: JSON.stringify({ decision: decision, version: version })
        });
        upsertPayment(response);
        await refreshPayment(id);
      }
    } catch (e) {
      if (e.status === 401) { showError(e); return; }
      if (decision === "confirm" && (!e.status || e.status >= 500)) markUnknownPayment(id);
      else state.paymentErrors[id] = e.message;
      if (state.mode === "http") await refreshPayment(id);
    } finally {
      delete state.decisions[id];
      renderChat();
    }
  }
  function resetSession() {
    cancelVoice();
    disconnectEvents();
    Object.values(state.expiryTimers).forEach(clearTimeout);
    state.expiryTimers = {};
    state.session = null;
    state.mode = "login";
    state.chats = [];
    state.activeChatId = null;
    state.messages = [];
    state.accounts = [];
    state.transactions = [];
    state.runs = [];
    state.payments = {};
    state.refreshingPayments.clear();
    state.stepActions.clear();
    state.pendingMessages = {};
    state.decisionKeys = {};
    state.stoppingRuns = {};
    state.stopKeys = {};
    state.screenUi.clear();
    state.answerAttempt = null;
    state.pendingText = "";
    state.voiceError = "";
    state.historyOpen = false;
    state.chatCursor = null;
    state.expandedRuns.clear();
    state.paymentErrors = {};
    state.unknownDecisions = {};
    if (state.file && state.file.url) URL.revokeObjectURL(state.file.url);
    Object.values(state.attachmentMap).forEach(function (file) { if (file.url) URL.revokeObjectURL(file.url); });
    state.file = null;
    state.attachmentMap = {};
    state.view = null;
    state.composerReplaceRunId = null;
    state.activity = "";
    state.chatError = "";
    state.preferencesOpen = false;
    if (window.vadarodScreen) window.vadarodScreen.reset();
  }
  async function logout() {
    if (state.loggingOut || state.settingsBusy) return;
    state.loggingOut = true;
    render();
    try { if (state.mode === "http") await request("/session", { method: "DELETE" }); }
    catch (e) { if (e.status !== 401) { showError(e); return; } }
    finally { state.loggingOut = false; render(); }
    resetSession();
    state.error = "";
    loginView();
  }
  function showError(e) {
    if (e && e.status === 401) {
      resetSession();
      state.error = "Сессия истекла. Войдите снова, чтобы открыть новую демосреду.";
      render();
      return;
    }
    state.chatError = e && e.message || "Возникла ошибка";
    renderChat();
  }
  function closeChat() {
    if (!root) return;
    cancelVoice();
    root.classList.remove("open");
    document.body.classList.remove("agent-open");
    if (state.openTrigger && state.openTrigger.isConnected) state.openTrigger.focus();
  }
  window.addEventListener("keydown", function (event) {
    if (!root || !root.classList.contains("open") || root.querySelector("dialog[open]")) return;
    if (event.key === "Escape") {
      if (window.innerWidth > 900 && !root.contains(document.activeElement)) return;
      var menu = root.querySelector(".agent-chat-menu[open]");
      if (menu) { menu.open = false; menu.querySelector("summary").focus(); }
      else if (state.preferencesOpen) action("close-preferences");
      else if (state.historyOpen) action("toggle-history");
      else closeChat();
    }
  });
  window.addEventListener("storage", function (event) {
    if (event.key !== "vadarod-chat-deleted" || !event.newValue) return;
    try {
      var deleted = JSON.parse(event.newValue);
      if (deleted.mode === state.mode && state.chats.some(function (chat) { return chat.id === deleted.id; })) forgetChat(deleted.id);
    } catch (_) {}
  });
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && state.mode === "http" && state.activeChatId && !state.eventSource) recoverEvents(state.activeChatId, 0);
  });

  /* Local adapter: scenario-driven, persistent, synthetic. It emits the same event vocabulary as the HTTP client. */
  function emit(type, runId, data) {
    var run = runById(runId);
    var chatId = (run && run.chat_id) || (data.run && data.run.chat_id) || (data.message && data.message.chat_id) || state.activeChatId;
    var seq = state.mockSeqs[chatId] = (state.mockSeqs[chatId] || 0) + 1;
    applyEvent({ seq: seq, chat_id: chatId, run_id: runId, type: type, data: data });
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
    if (run.status === "cancelled") return;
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
      mockAssistant(run, "В режиме без сервера файл можно открыть. Для распознавания войдите в демосессию.", [{
        id: "card_extract_" + run.id, type: "extraction", data: { attachment_id: attachments[0], kind: "document" }
      }], []);
      run.status = "completed";
      emit("run.updated", run.id, {run: run});
      return;
    }
    if (/вектор/.test(lower) && !contextSource) {
      mockStep(run, "Ищу контрагентов по справочнику", "step_party", "started");
      setTimeout(function () {
        if (run.status === "cancelled") return;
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
        if (run.status === "cancelled") return;
        mockStep(run, "Счета получены", "step_accounts", "finished");
        mockAssistant(run, "Доступно 19 830 BYN на основном счёте и 200 BYN на резервном.", [{ id: "card_accounts_" + run.id, type: "accounts", data: { items: state.accounts } }], state.accounts.map(function (a) { return { kind: "account", id: a.id, label: a.name + " · " + a.last_four }; }));
        run.status = "completed"; emit("run.updated", run.id, { run: run });
      }, 200); return;
    }
    if (/альф|последн|повтори|повтор/.test(lower) || (contextSource && contextSource.kind === "transaction")) {
      mockStep(run, "Ищу последний исполненный платёж", "step_lookup", "started");
      setTimeout(function () {
        if (run.status === "cancelled") return;
        var t = state.transactions.find(function (x) { return x.id === (contextSource && contextSource.id) || x.id === "tx_alpha_last"; });
        mockStep(run, "Найден платёж ООО «Альфа»", "step_lookup", "finished");
        if (!/повтор|перевед|оплати|подготов/.test(lower)) {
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
        setTimeout(function () {
          if (run.status !== "cancelled") mockCreatePreview(run, "party_alpha", requested, paymentPurpose, t);
        }, 260);
      }, 320); return;
    }
    if (/резерв/.test(lower)) {
      mockStep(run, "Проверяю остаток резервного счёта", "step_balance", "started");
      setTimeout(function () {
        if (run.status === "cancelled") return;
        mockStep(run, "Проверка доступного остатка завершена", "step_balance", "finished");
        run.status = "failed"; run.error = { code: "insufficient_funds", message: "На резервном счёте доступно 200 BYN. Для платежа 250 BYN не хватает 50 BYN. Платёж не подготовлен и банк не вызывался.", recovery: "change_input" };
        emit("run.updated", run.id, { run: run });
        mockAssistant(run, run.error.message + " Можно уменьшить сумму или выбрать основной счёт.", [], [{ kind: "account", id: "acc_reserve", label: "Резервный счёт · 1048" }]);
      }, 250); return;
    }
    if (/хватит|прогноз|до конца|аренд/.test(lower)) {
      mockStep(run, "Считаю остаток и известные обязательства", "step_forecast", "started");
      setTimeout(function () {
        if (run.status === "cancelled") return;
        var f = makeForecast(0);
        mockStep(run, "Прогноз рассчитан из известных записей", "step_forecast", "finished");
        mockAssistant(run, "Прогноз после аренды на 20 декабря: " + rub(f.closing_minor) + ". Незапланированные поступления не учтены.", [{ id: "card_forecast_" + run.id, type: "forecast", data: f }], f.sources);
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
      if (run.status === "cancelled") return;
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
  }
  function mockAssistant(run, text, cards, sources) {
    var msg = { id: "msg_agent_" + uuid().slice(0, 8), chat_id: run.chat_id, role: "assistant", text: text, created_at: new Date().toISOString(), run_id: run.id, attachment_ids: [], cards: cards || [], sources: sources || [] };
    emit("message.added", run.id, { message: msg });
    (cards || []).forEach(function (card) { emit("card.added", run.id, { message_id: msg.id, card: card, ui: null }); });
    return msg;
  }
  function makeForecast(candidate) {
    var available = state.accounts.find(function (account) { return account.id === "acc_main"; }).available_minor;
    var after = available - Number(candidate || 0);
    return {
      account_id: "acc_main", currency: "BYN", from: DEMO_DAY, to: "2026-12-31", as_of: DEMO_DAY,
      available_minor: available, candidate_minor: Number(candidate || 0), after_candidate_minor: after,
      closing_minor: after - 1920000, minimum_minor: after - 1920000,
      first_shortfall_date: after < 1920000 ? "2026-12-20" : null,
      shortfall_minor: Math.max(0, 1920000 - after),
      entries: [{ date: "2026-12-20", label: "Аренда", direction: "debit", amount_minor: 1920000, source: { kind: "obligation", id: "obl_rent", label: "Аренда · 20 декабря" } }],
      assumptions: ["Счёт acc_main · прогноз по состоянию на 1 декабря 2026", "Поступления, не подтверждённые в плане, не включены"],
      gaps: [], sources: [{ kind: "obligation", id: "obl_rent", label: "Аренда · план платежей" }, { kind: "account", id: "acc_main", label: "Основной счёт" }]
    };
  }
  function mockCreatePreview(run, partyId, amount, purpose, sourceTx) {
    if (run.status === "cancelled") return;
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
    emit("payment.updated", run.id, { payment: preview, ui: null });
    emit("run.updated", run.id, { run: run });
    saveLocal();
  }
  function mockAnswer(runId, questionId, optionId, text) {
    var run = runById(runId);
    if (!run || !run.question || run.question.id !== questionId) { toast("Вопрос уже закрыт. Обновите диалог."); return; }
    if (run.status === "cancelled") { toast("Запуск уже остановлен."); return; }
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
        emit("payment.updated", p.run_id, { payment: p, ui: null });
        mockAssistant(run || { id: p.run_id, chat_id: p.chat_id }, "Платёж исполнен банком плательщика. Это не подтверждает зачисление денег на счёт получателя.", [{ id: "payment_" + p.id, type: "payment", data: { payment_id: p.id } }], [{ kind: "transaction", id: tx.id, label: "Новое движение" }]);
        saveLocal(); render();
      }, 2400);
    }, 600);
  }
  window.vadarodAgent = {
    initialize: initialize,
    usesMockData: function () { return state.mode === "mock"; },
    loadingBankSession: function () { return state.mode === "boot" || state.loadingBankSession || state.signingIn; },
    decidePayment: decidePayment,
    createBankPayment: function (payload, key) {
      return request("/payments", { method: "POST", idempotency: key, body: JSON.stringify(payload) });
    },
    refreshPayment: refreshPayment,
    cachePayment: upsertPayment,
    getPayment: function (id) { return state.payments[id]; },
    paymentDecisionState: function (id) {
      return { uncertain: isUnknownPayment(id), error: state.paymentErrors[id], refreshing: state.refreshingPayments.has(id) };
    },
    stopRun: stopRun,
    followAgentEnabled: agentFollowEnabled,
    canStopRun: function (id) {
      var run = currentActiveRun();
      return !!run && run.id === id && !state.stoppingRuns[id];
    },
    getActiveRun: currentActiveRun,
    editPayment: function (paymentId) {
      window.openAgentChat();
      startPaymentEdit(paymentId);
    },
    explainPayment: function (paymentId) {
      window.openAgentChat();
      explainPayment(paymentId);
    },
    openChat: function () { window.openAgentChat(); },
  };
})();
