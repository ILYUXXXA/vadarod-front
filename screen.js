/* Live bank surface driven by the allowlisted UI hints from the agent run. */
(function () {
  "use strict";

  var API = "/api/v2";
  var state = {
    session: null,
    accounts: [],
    kind: "local",
    accountId: null,
    statement: null,
    payment: null,
    lastUi: null,
    lastRunId: null,
    lastSeq: -1,
    pending: null,
    processing: false,
    activeRunId: null,
    activeLabel: "",
    followPaused: false,
    stopped: false,
    applying: false,
    decisions: {},
    cursor: null,
    focusTarget: null,
    bar: null,
  };

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (char) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char];
    });
  }

  function minor(value) {
    return Number(value || 0) / 100;
  }

  function money(value) {
    return minor(value).toLocaleString("ru-RU", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }) + " BYN";
  }

  function day(value) {
    if (!value) return "—";
    var parts = String(value).slice(0, 10).split("-");
    return parts.length === 3 ? parts[2] + "." + parts[1] + "." + parts[0] : String(value);
  }

  function moment(value) {
    if (!value) return "—";
    return new Date(value).toLocaleString("ru-RU", {
      dateStyle: "short",
      timeStyle: "short",
    });
  }

  function shiftDay(value, offset) {
    var date = new Date(String(value || today()) + "T00:00:00Z");
    date.setUTCDate(date.getUTCDate() + offset);
    return date.toISOString().slice(0, 10);
  }

  function today() {
    return state.session && state.session.business_date || new Date().toISOString().slice(0, 10);
  }

  function delay(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function reducedMotion() {
    return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  async function request(path) {
    var response = await fetch(API + path, {
      method: "GET",
      headers: { Accept: "application/json", "X-Request-ID": uuid() },
      credentials: "same-origin",
      cache: "no-store",
    });
    var body = await response.json().catch(function () { return {}; });
    if (!response.ok) {
      var error = new Error(body.message || "Не удалось загрузить банковский экран.");
      error.status = response.status;
      error.body = body;
      throw error;
    }
    return body;
  }

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (char) {
      var value = Math.random() * 16 | 0;
      return (char === "x" ? value : value & 3 | 8).toString(16);
    });
  }

  function account(id) {
    return state.accounts.find(function (item) { return item.id === id; }) || null;
  }

  function accountLabel(item) {
    if (!item) return "Счёт";
    return item.name + " · ••" + item.last_four;
  }

  function pageShell(title, subtitle, body, activePage) {
    var app = document.getElementById("app");
    if (!app) return;
    state.applying = true;
    app.innerHTML =
      '<div class="page-title agent-bank-title"><button class="back-arrow" type="button" data-screen-action="overview" aria-label="К обзору">‹</button>' +
      '<span>' + escapeHtml(title) + '</span>' + (subtitle ? '<small>' + escapeHtml(subtitle) + '</small>' : '') +
      '</div><div class="wrap agent-live-wrap">' + body + '</div>';
    document.querySelectorAll("#navItems [data-page]").forEach(function (button) {
      button.classList.toggle("active", button.dataset.page === activePage);
    });
    bindScreenActions();
    state.applying = false;
    updateBar(state.activeLabel);
  }

  function loadingScreen(title, label) {
    pageShell(
      title,
      label,
      '<section class="card agent-live-loading" role="status"><span class="screen-loader" aria-hidden="true"></span>' +
      '<div><b>' + escapeHtml(label || "Загружаем данные") + '</b><p>Получаем актуальное состояние из банковского API.</p></div></section>',
      title === "Выписка" ? "statement" : "home"
    );
  }

  function errorScreen(title, message, retry) {
    pageShell(
      title,
      "Данные временно недоступны",
      '<section class="card agent-live-error" data-screen-target="error">' +
      '<span class="agent-live-error-icon">!</span><div><h2>Не удалось открыть экран</h2>' +
      '<p>' + escapeHtml(message) + '</p><div class="screen-actions">' +
      '<button class="primary" type="button" data-screen-action="retry">Повторить</button>' +
      '<button class="secondary" type="button" data-screen-action="chat">К чату</button></div></div></section>',
      "home"
    );
    state.retry = retry || null;
  }

  function showOverview(options) {
    options = options || {};
    if (!state.session) return false;
    state.kind = "overview";
    var total = state.accounts.reduce(function (sum, item) {
      return sum + Number(item.available_minor || 0);
    }, 0);
    var cards = state.accounts.map(function (item) {
      return '<article class="screen-account-row" data-screen-target="account:' + escapeHtml(item.id) + '">' +
        '<span class="screen-currency">' + escapeHtml(item.currency) + '</span><div>' +
        '<b>' + escapeHtml(accountLabel(item)) + '</b><small>Доступно сейчас</small></div>' +
        '<strong>' + money(item.available_minor) + '</strong>' +
        '<button class="secondary" type="button" data-screen-statement="' + escapeHtml(item.id) + '">Выписка</button></article>';
    }).join("");
    var body =
      '<div class="agent-live-heading"><div><span class="screen-kicker">Демосессия ИП</span>' +
      '<h1>' + escapeHtml(state.session.client && state.session.client.name || "Рабочее пространство") + '</h1>' +
      '<p>Бизнес-дата ' + day(state.session.business_date) + ' · данные загружены из банковского API</p></div>' +
      '<button class="primary" type="button" data-screen-action="chat">Спросить агента</button></div>' +
      '<section class="screen-balance-hero" data-screen-target="overview"><small>Всего доступно</small>' +
      '<strong>' + money(total) + '</strong><span>По ' + state.accounts.length + ' открытым счетам</span></section>' +
      '<section class="card screen-accounts"><div class="screen-section-head"><div><h2>Счета</h2>' +
      '<p>Остатки доступны для платежей прямо сейчас</p></div><span class="screen-data-time">Обновлено ' + moment(new Date().toISOString()) + '</span></div>' +
      (cards || '<div class="screen-empty">Счета не найдены.</div>') + '</section>' +
      '<section class="screen-agent-note"><b>Агент работает рядом</b><p>Спросите о платеже, операции или остатке. Перед изменениями он откроет нужный экран и остановится для подтверждения.</p></section>';
    pageShell("Деньги и события", "", body, "home");
    if (options.focus) {
      return focusTarget('[data-screen-target="overview"]', options.label || "Показываю счета");
    }
    return Promise.resolve();
  }

  function statementFilters(action) {
    return {
      from: action.from || shiftDay(today(), -90),
      to: action.to || shiftDay(today(), 1),
      direction: action.direction || "",
      counterpartyId: action.counterparty_id || null,
    };
  }

  async function showStatement(action, label, options) {
    options = options || {};
    if (!state.session) return false;
    var accountId = action.account_id || state.accountId || (state.accounts[0] && state.accounts[0].id);
    if (!accountId) {
      errorScreen("Выписка", "В демосессии нет доступного счёта.", function () { return syncSession(); });
      return false;
    }
    var filters = statementFilters(action);
    loadingScreen("Выписка", "Открываю операции по счёту");
    state.kind = "statement-loading";
    try {
      var params = new URLSearchParams({
        from: filters.from,
        to: filters.to,
        limit: "100",
      });
      if (filters.direction) params.set("direction", filters.direction);
      if (filters.counterpartyId) params.set("counterparty_id", filters.counterpartyId);
      var result = await request("/accounts/" + encodeURIComponent(accountId) + "/transactions?" + params);
      state.accountId = accountId;
      state.statement = {
        accountId: accountId,
        filters: filters,
        items: result.items || [],
        nextCursor: result.next_cursor || null,
        pinned: options.pinned || null,
      };
      state.kind = "statement";
      renderStatement();
      if (options.transactionId) {
        return focusTarget(
          '[data-screen-target="transaction:' + cssEscape(options.transactionId) + '"]',
          label || "Нашёл последний платёж"
        );
      }
      return focusTarget('[data-screen-target="statement-table"]', label || "Открываю выписку");
    } catch (error) {
      errorScreen("Выписка", readableError(error), function () {
        return showStatement(action, label, options);
      });
      return false;
    }
  }

  function renderStatement() {
    var data = state.statement;
    if (!data) return;
    var currentAccount = account(data.accountId);
    var filters = data.filters;
    var items = data.items.slice();
    if (data.pinned && !items.some(function (item) { return item.id === data.pinned.id; })) {
      items.unshift(data.pinned);
    }
    var range = day(filters.from) + " — " + day(shiftDay(filters.to, -1));
    var criteria = [
      accountLabel(currentAccount),
      range,
      filters.direction === "debit" ? "Расходы" :
        filters.direction === "credit" ? "Поступления" : "Все операции",
    ];
    var rows = items.length ? items.map(function (item) {
      var debit = item.direction === "debit";
      return '<tr class="screen-transaction-row" data-screen-target="transaction:' + escapeHtml(item.id) + '" data-screen-transaction="' + escapeHtml(item.id) + '">' +
        '<td><b>' + day(item.booked_at) + '</b><small>' + moment(item.booked_at) + '</small></td>' +
        '<td><b>' + escapeHtml(item.counterparty_name || "Операция") + '</b><small>' + escapeHtml(item.purpose || "") + '</small></td>' +
        '<td class="' + (debit ? "screen-debit" : "screen-credit") + '"><b>' + (debit ? "−" : "+") + money(item.amount_minor) + '</b>' +
        '<small>' + (debit ? "Списание" : "Поступление") + '</small></td>' +
        '<td><span class="screen-status success">Исполнено</span></td></tr>';
    }).join("") :
      '<tr><td colspan="4"><div class="screen-empty"><b>Операции не найдены</b><p>Для выбранных счёта, периода и получателя данных нет.</p>' +
      '<button class="secondary" type="button" data-screen-action="statement-reset">Изменить период</button></div></td></tr>';
    var body =
      '<div class="agent-live-heading"><div><span class="screen-kicker">Выписка</span><h1>' + escapeHtml(accountLabel(currentAccount)) + '</h1>' +
      '<p>' + escapeHtml(criteria.join(" · ")) + '</p></div><button class="secondary" type="button" data-screen-action="chat">Спросить агента</button></div>' +
      '<section class="card screen-filter-summary"><span>Период <b>' + escapeHtml(range) + '</b></span>' +
      '<span>Направление <b>' + escapeHtml(criteria[2]) + '</b></span>' +
      '<span>Найдено <b>' + items.length + '</b></span>' +
      '<button class="secondary" type="button" data-screen-action="statement-reset">Изменить</button></section>' +
      '<section class="card screen-statement-card" data-screen-target="statement-table">' +
      '<div class="screen-table-wrap"><table class="screen-statement-table"><thead><tr><th>Дата</th><th>Операция</th><th>Сумма</th><th>Статус</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div></section>';
    pageShell("Выписка", "", body, "statement");
  }

  async function showTransaction(action, label) {
    var transactionId = action.transaction_id || action.id;
    if (!transactionId) return false;
    loadingScreen("Операция", "Проверяю найденную операцию");
    try {
      var transaction = await request("/transactions/" + encodeURIComponent(transactionId));
      var booked = String(transaction.booked_at || today()).slice(0, 10);
      var statementAction = {
        account_id: action.account_id || transaction.account_id,
        from: action.from || shiftDay(booked, -1),
        to: action.to || shiftDay(booked, 2),
        direction: action.direction || "",
        counterparty_id: action.counterparty_id || transaction.counterparty_id,
      };
      return showStatement(statementAction, label || "Нашёл операцию", {
        transactionId: transaction.id,
        pinned: transaction,
      });
    } catch (error) {
      errorScreen("Операция", readableError(error), function () { return showTransaction(action, label); });
      return false;
    }
  }

  var paymentStatuses = {
    pending_confirmation: ["Ожидает вашего решения", "warn"],
    superseded: ["Заменён новой версией", ""],
    cancelled: ["Отменён", ""],
    expired: ["Срок истёк", "error"],
    submitting: ["Отправляется в банк", "warn"],
    reconciling: ["Проверяем статус", "warn"],
    accepted: ["Принят банком", "success"],
    awaiting_second_signature: ["Ожидает второй подписи", "warn"],
    executed: ["Исполнен", "success"],
    declined: ["Отклонён банком", "error"],
  };

  async function showPayment(paymentId, label, suppliedPayment) {
    if (!paymentId) return false;
    loadingScreen("Предпросмотр платежа", "Проверяю реквизиты");
    try {
      state.payment = suppliedPayment || await request("/payments/" + encodeURIComponent(paymentId));
      state.kind = "payment";
      renderPayment();
      return focusTarget('[data-screen-target="payment-summary"]', label || "Подготовил платёж");
    } catch (error) {
      errorScreen("Предпросмотр платежа", readableError(error), function () {
        return showPayment(paymentId, label, suppliedPayment);
      });
      return false;
    }
  }

  function renderPayment() {
    var payment = state.payment;
    if (!payment) return;
    var status = paymentStatuses[payment.status] || [payment.bank_status_label || payment.status, ""];
    var deciding = state.decisions[payment.id] || "";
    var valid = payment.status === "pending_confirmation" &&
      new Date(payment.expires_at).getTime() > Date.now();
    var source = payment.source
      ? '<div class="screen-payment-source"><span>Источник</span><b>' + escapeHtml(payment.source.label || payment.source.kind) + '</b></div>'
      : "";
    var forecast = payment.forecast ? renderForecast(payment.forecast) : "";
    var actions = "";
    if (payment.status === "pending_confirmation") {
      actions = '<div class="screen-payment-actions">' +
        '<button class="primary" type="button" data-payment-decision="confirm" data-payment-id="' + escapeHtml(payment.id) + '" data-version="' + payment.version + '" ' + (valid && !deciding ? "" : "disabled") + '>' +
        (deciding === "confirm" ? '<span class="screen-loader small"></span> Отправляем…' : "Подтвердить и отправить " + money(payment.amount_minor)) + '</button>' +
        '<button class="secondary" type="button" data-payment-action="edit" data-payment-id="' + escapeHtml(payment.id) + '" ' + (deciding ? "disabled" : "") + '>Изменить</button>' +
        '<button class="secondary danger" type="button" data-payment-decision="cancel" data-payment-id="' + escapeHtml(payment.id) + '" data-version="' + payment.version + '" ' + (deciding ? "disabled" : "") + '>' +
        (deciding === "cancel" ? '<span class="screen-loader small"></span> Отменяем…' : "Отменить") + '</button></div>' +
        '<p class="screen-payment-consent">Подтверждение относится только к показанной версии ' + payment.version + '. Агент не может нажать эту кнопку.</p>';
    } else if (["submitting", "reconciling", "accepted", "awaiting_second_signature"].includes(payment.status)) {
      actions = '<div class="screen-payment-actions"><button class="secondary" type="button" data-payment-action="refresh" data-payment-id="' + escapeHtml(payment.id) + '">Обновить статус</button></div>';
    } else if (payment.status === "executed" && payment.receipt) {
      actions = '<div class="screen-payment-actions">' +
        '<button class="secondary" type="button" data-payment-action="transaction" data-id="' + escapeHtml(payment.receipt.transaction_id) + '" data-account="' + escapeHtml(payment.account_id) + '">Открыть движение</button>' +
        '<button class="secondary" type="button" data-payment-action="explain" data-payment-id="' + escapeHtml(payment.id) + '">Почему такой расчёт?</button></div>';
    }
    var receipt = payment.receipt
      ? '<div class="screen-receipt"><span>Исполнен</span><b>' + moment(payment.receipt.executed_at) + '</b>' +
        '<span>Остаток после операции</span><b>' + money(payment.receipt.ledger_after_minor) + '</b></div>'
      : "";
    var body =
      '<div class="agent-live-heading"><div><span class="screen-kicker">Платёжное поручение</span><h1>Проверьте платёж</h1>' +
      '<p>Решение принимает только пользователь. После подтверждения реквизиты этого снимка отправляются в банк.</p></div>' +
      '<button class="secondary" type="button" data-screen-action="chat">К агенту</button></div>' +
      '<section class="card screen-payment-card" data-screen-target="payment-summary">' +
      '<div class="screen-payment-head"><div><span class="screen-status ' + status[1] + '" data-screen-target="payment-status">' + escapeHtml(status[0]) + '</span>' +
      '<h2>' + money(payment.amount_minor) + '</h2><p>' + escapeHtml(payment.recipient_name) + '</p></div>' +
      '<span class="screen-version">Версия ' + payment.version + '</span></div>' +
      '<div class="screen-payment-grid">' +
      paymentRow("Получатель", payment.recipient_name) + paymentRow("УНП", payment.recipient_unp) +
      paymentRow("Счёт получателя", payment.recipient_number) + paymentRow("Банк", [payment.recipient_bank, payment.recipient_bic].filter(Boolean).join(" · ")) +
      paymentRow("Счёт списания", payment.account_name + " · " + payment.account_number) +
      paymentRow("Доступно до решения", money(payment.available_minor)) +
      paymentRow("Назначение", payment.purpose) + paymentRow("Срок решения", moment(payment.expires_at)) +
      '</div>' + source + forecast + receipt + actions + '</section>';
    pageShell("Предпросмотр платежа", "", body, "home");
  }

  function paymentRow(label, value) {
    return '<div class="screen-payment-row"><span>' + escapeHtml(label) + '</span><b>' + escapeHtml(value || "—") + '</b></div>';
  }

  function renderForecast(forecast) {
    var warning = forecast.first_shortfall_date
      ? '<div class="screen-warning"><b>Нехватка ' + money(forecast.shortfall_minor) + '</b><span>Первая дата: ' + day(forecast.first_shortfall_date) + '</span></div>'
      : '<div class="screen-safe"><b>По известным обязательствам денег достаточно</b></div>';
    return '<details class="screen-forecast"><summary>Показать расчёт после платежа</summary>' +
      '<div class="screen-forecast-grid"><span>После платежа</span><b>' + money(forecast.after_candidate_minor) + '</b>' +
      '<span>Минимум в периоде</span><b>' + money(forecast.minimum_minor) + '</b></div>' + warning +
      '<p>Учтены только известные обязательства. Незапланированные поступления не включены.</p></details>';
  }

  function bindScreenActions() {
    document.querySelectorAll("[data-screen-statement]").forEach(function (button) {
      button.onclick = function () {
        showStatement({ account_id: button.dataset.screenStatement }, "Открываю выписку");
      };
    });
    document.querySelectorAll("[data-screen-transaction]").forEach(function (row) {
      row.onclick = function () {
        showTransaction({ transaction_id: row.dataset.screenTransaction }, "Открываю операцию");
      };
    });
    document.querySelectorAll("[data-screen-action]").forEach(function (button) {
      button.onclick = function () {
        var action = button.dataset.screenAction;
        if (action === "overview") {
          pauseFollowing("Открыт ручной просмотр");
          showOverview();
        } else if (action === "chat") {
          window.openAgentChat && window.openAgentChat();
        } else if (action === "retry" && state.retry) {
          state.retry();
        } else if (action === "statement-reset") {
          pauseFollowing("Фильтры изменены вручную");
          showStatement({ account_id: state.accountId || (state.accounts[0] && state.accounts[0].id) }, "Выписка обновлена");
        } else if (action === "resume") {
          resumeFollowing();
        } else if (action === "stop") {
          if (window.vadarodAgent && window.vadarodAgent.stopRun) window.vadarodAgent.stopRun(state.activeRunId);
        }
      };
    });
    document.querySelectorAll("[data-payment-decision]").forEach(function (button) {
      button.onclick = function () { decide(button); };
    });
    document.querySelectorAll("[data-payment-action]").forEach(function (button) {
      button.onclick = function () {
        var action = button.dataset.paymentAction;
        if (action === "edit") {
          window.vadarodAgent && window.vadarodAgent.editPayment(button.dataset.paymentId);
        } else if (action === "refresh") {
          refreshPayment(button.dataset.paymentId);
        } else if (action === "explain") {
          window.vadarodAgent && window.vadarodAgent.explainPayment(button.dataset.paymentId);
        } else if (action === "transaction") {
          showTransaction({ transaction_id: button.dataset.id, account_id: button.dataset.account }, "Открываю исполненную операцию");
        }
      };
    });
  }

  async function decide(button) {
    var paymentId = button.dataset.paymentId;
    var decision = button.dataset.paymentDecision;
    var version = Number(button.dataset.version);
    if (state.decisions[paymentId] || !window.vadarodAgent) return;
    state.decisions[paymentId] = decision;
    renderPayment();
    try {
      await window.vadarodAgent.decidePayment(paymentId, decision, version);
      await refreshPayment(paymentId, true);
    } finally {
      delete state.decisions[paymentId];
      if (state.kind === "payment") renderPayment();
    }
  }

  async function refreshPayment(paymentId, quiet) {
    try {
      var payment = await request("/payments/" + encodeURIComponent(paymentId));
      state.payment = payment;
      if (state.kind === "payment") {
        renderPayment();
        if (!quiet) await focusTarget('[data-screen-target="payment-status"]', "Статус обновлён");
      }
      return payment;
    } catch (error) {
      if (!quiet) errorScreen("Предпросмотр платежа", readableError(error), function () { return refreshPayment(paymentId); });
      return null;
    }
  }

  function updatePayment(payment) {
    if (!payment) return;
    if (state.payment && state.payment.id === payment.id) state.payment = payment;
    if (state.kind === "payment" && state.payment && state.payment.id === payment.id) renderPayment();
  }

  function readableError(error) {
    if (!error) return "Неизвестная ошибка.";
    if (error.status === 404) return "Данные не найдены в этой демосессии.";
    if (error.status === 401) return "Демосессия истекла. Войдите снова через чат.";
    if (!error.status) return "Нет связи с банковским API. Проверьте подключение и повторите.";
    return error.message || "Банк временно не вернул данные.";
  }

  function cssEscape(value) {
    return window.CSS && CSS.escape ? CSS.escape(String(value)) : String(value).replace(/["\\]/g, "\\$&");
  }

  function ensureCursor() {
    if (state.cursor && state.cursor.isConnected) return state.cursor;
    var cursor = document.createElement("div");
    cursor.className = "agent-screen-cursor";
    cursor.setAttribute("aria-hidden", "true");
    cursor.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 3 19 12l-7 2-3 7Z"/></svg><span>Агент</span>';
    document.body.appendChild(cursor);
    state.cursor = cursor;
    return cursor;
  }

  function clearFocus() {
    document.querySelectorAll(".agent-focus-target").forEach(function (node) {
      node.classList.remove("agent-focus-target", "agent-focus-pulse");
      node.removeAttribute("data-agent-label");
    });
    if (state.cursor) state.cursor.classList.remove("visible");
    state.focusTarget = null;
  }

  async function focusTarget(selector, label) {
    var target = document.querySelector(selector);
    if (!target) return false;
    clearFocus();
    target.scrollIntoView({
      block: "center",
      behavior: reducedMotion() ? "auto" : "smooth",
    });
    await delay(reducedMotion() ? 0 : 180);
    target = document.querySelector(selector);
    if (!target) return false;
    var cursor = ensureCursor();
    var rect = target.getBoundingClientRect();
    var startX = state.cursorX || Math.max(28, window.innerWidth - 520);
    var startY = state.cursorY || 96;
    cursor.style.transform = "translate3d(" + startX + "px," + startY + "px,0)";
    cursor.classList.add("visible");
    await new Promise(function (resolve) { requestAnimationFrame(resolve); });
    var x = Math.max(14, Math.min(window.innerWidth - 92, rect.left + Math.min(72, rect.width / 3)));
    var y = Math.max(14, Math.min(window.innerHeight - 58, rect.top + Math.min(34, rect.height / 2)));
    cursor.style.transform = "translate3d(" + x + "px," + y + "px,0)";
    state.cursorX = x;
    state.cursorY = y;
    await delay(reducedMotion() ? 0 : 340);
    target.classList.add("agent-focus-target", "agent-focus-pulse");
    target.dataset.agentLabel = label || "Действие агента";
    state.focusTarget = target;
    setTimeout(function () { target.classList.remove("agent-focus-pulse"); }, 720);
    return true;
  }

  function followEnabled() {
    if (state.followPaused || state.stopped) return false;
    if (window.vadarodAgent && window.vadarodAgent.followAgentEnabled) {
      return window.vadarodAgent.followAgentEnabled();
    }
    return !state.session || !state.session.preferences || state.session.preferences.follow_agent !== false;
  }

  function pauseFollowing(message) {
    state.followPaused = true;
    updateBar(message || "Вы изменили экран вручную");
  }

  function resumeFollowing() {
    state.followPaused = false;
    updateBar("Возвращаюсь к последнему действию");
    if (state.lastUi) applyUi(state.lastUi.ui, state.lastUi.meta, true);
  }

  function stopFollowing(runId) {
    if (runId && state.activeRunId && runId !== state.activeRunId) return;
    state.stopped = true;
    clearFocus();
    updateBar("Агент остановлен. Данные на экране сохранены.");
  }

  function followPreferenceChanged(enabled) {
    if (!enabled) {
      state.followPaused = false;
      clearFocus();
      updateBar("Показ действий выключен");
    } else {
      state.stopped = false;
      if (state.lastUi) applyUi(state.lastUi.ui, state.lastUi.meta, true);
    }
  }

  function applyUi(ui, meta, force) {
    if (!ui || !ui.action) return;
    meta = meta || {};
    if (typeof meta.seq === "number" && meta.seq < state.lastSeq) return;
    state.lastSeq = Math.max(state.lastSeq, typeof meta.seq === "number" ? meta.seq : state.lastSeq);
    state.lastRunId = meta.runId || state.activeRunId || state.lastRunId;
    state.activeRunId = state.lastRunId;
    state.lastUi = { ui: ui, meta: meta };
    state.activeLabel = meta.label || actionLabel(ui.action);
    state.stopped = false;
    updateBar(state.activeLabel);
    if (!force && !followEnabled()) return;
    state.pending = { ui: ui, meta: meta };
    pumpUi();
  }

  async function pumpUi() {
    if (state.processing) return;
    state.processing = true;
    while (state.pending) {
      var item = state.pending;
      state.pending = null;
      if (!followEnabled() && !item.meta.force) continue;
      try {
        await handleUi(item.ui, item.meta);
      } catch (error) {
        errorScreen("Банковский экран", readableError(error), function () {
          return handleUi(item.ui, item.meta);
        });
      }
    }
    state.processing = false;
  }

  async function handleUi(ui, meta) {
    var label = meta.label || actionLabel(ui.action);
    state.activeLabel = label;
    state.kind = "processing";
    if (ui.action === "open_statement") {
      return showStatement(ui, label);
    }
    if (ui.action === "highlight_transaction") {
      return showTransaction(ui, label);
    }
    if (ui.action === "show_payment") {
      return showPayment(ui.payment_id, label);
    }
    return false;
  }

  function actionLabel(action) {
    return {
      open_statement: "Открываю выписку",
      highlight_transaction: "Выделяю найденную операцию",
      show_payment: "Проверяю платёж",
    }[action] || "Действие агента";
  }

  function notifyRun(run) {
    if (!run) return;
    var active = ["queued", "running", "waiting_input", "waiting_confirmation"].includes(run.status);
    state.activeRunId = active ? run.id : state.activeRunId;
    if (active) {
      var current = (run.steps || []).filter(function (step) { return step.status === "running"; }).slice(-1)[0];
      state.activeLabel = current ? (current.action_label || current.label) :
        run.status === "waiting_input" ? "Нужен ответ пользователя" :
        run.status === "waiting_confirmation" ? "Платёж ждёт вашего решения" :
        state.activeLabel || "Агент работает";
      updateBar(state.activeLabel);
    } else if (run.status === "cancelled") {
      stopFollowing(run.id);
    } else if (state.activeRunId === run.id) {
      state.activeLabel = run.status === "failed" ? "Агент завершил работу с ошибкой" : "Агент завершил действие";
      state.activeRunId = null;
      updateBar(state.activeLabel);
    }
  }

  function ensureBar() {
    if (state.bar && state.bar.isConnected) return state.bar;
    var bar = document.createElement("div");
    bar.id = "screen-agent-bar";
    bar.className = "screen-agent-bar";
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "Действия агента на экране");
    bar.innerHTML =
      '<span class="screen-agent-orbit" aria-hidden="true"></span>' +
      '<div class="screen-agent-copy"><b>Агент на экране</b><span id="screen-agent-label" role="status" aria-live="polite">Готов помочь</span></div>' +
      '<button type="button" class="secondary" data-screen-agent="resume" hidden>Вернуться к действиям</button>' +
      '<button type="button" class="secondary" data-screen-agent="chat">Открыть чат</button>' +
      '<button type="button" class="danger" data-screen-agent="stop" hidden>Остановить</button>';
    document.body.appendChild(bar);
    bar.querySelector('[data-screen-agent="chat"]').onclick = function () {
      window.openAgentChat && window.openAgentChat();
    };
    bar.querySelector('[data-screen-agent="resume"]').onclick = resumeFollowing;
    bar.querySelector('[data-screen-agent="stop"]').onclick = function () {
      if (window.vadarodAgent && window.vadarodAgent.stopRun) {
        bar.querySelector('[data-screen-agent="stop"]').disabled = true;
        bar.querySelector('[data-screen-agent="stop"]').textContent = "Останавливаю…";
        Promise.resolve(window.vadarodAgent.stopRun(state.activeRunId)).finally(function () {
          updateBar(state.activeLabel);
        });
      }
    };
    state.bar = bar;
    return bar;
  }

  function updateBar(label) {
    var bar = ensureBar();
    bar.hidden = !state.session && !state.activeRunId;
    var copy = bar.querySelector("#screen-agent-label");
    if (copy) copy.textContent = label || "Готов помочь";
    var resume = bar.querySelector('[data-screen-agent="resume"]');
    if (resume) resume.hidden = !state.followPaused;
    var stop = bar.querySelector('[data-screen-agent="stop"]');
    if (stop) {
      stop.hidden = !state.activeRunId || state.stopped;
      stop.disabled = state.stopped || !window.vadarodAgent || !window.vadarodAgent.canStopRun();
      stop.textContent = state.stopped ? "Остановлено" : "Остановить";
    }
    bar.classList.toggle("stopped", state.stopped);
  }

  async function syncSession(session, accounts) {
    state.session = session;
    state.accounts = accounts && accounts.length ? accounts : (await request("/accounts")).items || [];
    state.accountId = state.accountId || (state.accounts[0] && state.accounts[0].id) || null;
    state.kind = "overview";
    state.stopped = false;
    updateBar("Данные демосессии загружены");
    return showOverview();
  }

  function reset() {
    state.session = null;
    state.accounts = [];
    state.statement = null;
    state.payment = null;
    state.lastUi = null;
    state.activeRunId = null;
    state.activeLabel = "";
    state.followPaused = false;
    state.stopped = false;
    clearFocus();
    if (state.bar) state.bar.hidden = true;
  }

  document.addEventListener("click", function (event) {
    if (state.applying || !state.activeRunId) return;
    var navigation = event.target.closest("#drawer [data-page], #app [data-page], #app [data-action='Назад']");
    if (navigation) pauseFollowing("Открыт другой раздел");
  }, true);

  window.vadarodScreen = {
    applyUi: applyUi,
    notifyRun: notifyRun,
    updatePayment: updatePayment,
    syncSession: syncSession,
    followPreferenceChanged: followPreferenceChanged,
    stopFollowing: stopFollowing,
    reset: reset,
    showOverview: showOverview,
    showStatement: function (accountId) {
      return showStatement({ account_id: accountId }, "Открываю выписку");
    },
    showTransaction: showTransaction,
    showPayment: showPayment,
    showLast: function () {
      if (!state.lastUi) return false;
      return applyUi(state.lastUi.ui, state.lastUi.meta, true);
    },
    openSource: function (kind, id) {
      if (kind === "overview" || kind === "account") return showStatement({ account_id: id }, "Открываю выписку");
      if (kind === "statement") return showStatement({ account_id: id }, "Открываю выписку");
      if (kind === "transaction") return showTransaction({ transaction_id: id }, "Открываю операцию");
      if (kind === "payment") return showPayment(id, "Открываю предпросмотр");
      return false;
    },
    pauseFollowing: pauseFollowing,
    resumeFollowing: resumeFollowing,
  };
}());
