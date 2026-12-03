/* Live bank surface driven by the allowlisted UI hints from the agent run. */
(function () {
  "use strict";

  var API = "/api/v2";
  var spinner = '<span class="screen-loader small" aria-hidden="true"></span>';
  var state = {
    session: null,
    accounts: [],
    kind: "local",
    accountId: null,
    statement: null,
    manualStatement: null,
    payment: null,
    lastUi: null,
    pending: [],
    processing: false,
    activeRunId: null,
    activeLabel: "",
    followPaused: false,
    stopped: false,
    navigation: 0,
    paymentId: null,
    paymentOpening: false,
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
      timeZone: "Europe/Minsk",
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

  async function request(path, signal) {
    var response = await fetch(API + path, {
      method: "GET",
      headers: { Accept: "application/json", "X-Request-ID": uuid() },
      credentials: "same-origin",
      cache: "no-store",
      signal: signal,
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

  function pageShell(title, subtitle, body, activePage) {
    var app = document.getElementById("app");
    if (!app) return;
    app.innerHTML =
      '<div class="page-title agent-bank-title"><button class="back-arrow" type="button" data-screen-action="overview" aria-label="К обзору">‹</button>' +
      '<span>' + escapeHtml(title) + '</span>' + (subtitle ? '<small>' + escapeHtml(subtitle) + '</small>' : '') +
      '</div><div class="wrap agent-live-wrap">' + body + '</div>';
    window.vadarodBank.updateNavigation(activePage);
    bindScreenActions();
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

  async function refreshAccounts() {
    var session = state.session;
    if (!session) return;
    var requestId = state.accountRequest = (state.accountRequest || 0) + 1;
    state.accountsLoading = true;
    var button = document.querySelector('[data-screen-action="refresh-accounts"]');
    if (button) {
      button.disabled = true;
      button.setAttribute("aria-label", "Обновляем счета");
      button.setAttribute("aria-busy", "true");
      button.innerHTML = spinner;
    }
    try {
      var snapshot = await request("/accounts");
      if (state.session !== session || requestId !== state.accountRequest) return;
      state.accounts = snapshot.items || [];
      state.accountError = "";
    } catch (error) {
      if (state.session !== session || requestId !== state.accountRequest) return;
      state.accountError = readableError(error);
    }
    state.accountsLoading = false;
    if (state.kind === "overview") {
      var highlighted = state.focusTarget?.dataset.screenTarget;
      window.vadarodBank.refresh();
      if (highlighted) focusTarget('[data-screen-target="' + cssEscape(highlighted) + '"]');
    }
  }

  async function showOverview(options) {
    options = options || {};
    if (!state.session) return false;
    var navigation = startNavigation();
    state.kind = "overview";
    window.vadarodBank.renderPage("home");
    if (options.refresh !== false) await refreshAccounts();
    if (options.focus && navigation === state.navigation) {
      var target = options.accountId ? "account:" + options.accountId : "overview";
      return focusTarget('[data-screen-target="' + cssEscape(target) + '"]', options.label || "Показываю счета");
    }
    return true;
  }

  async function showPayroll(ui, label) {
    var navigation = startNavigation("Открываю раздел «Зарплата»…");
    state.kind = "payroll";
    try {
      await window.vadarodBank.renderPage("salary");
      if (navigation !== state.navigation) return false;
      var target = ui.employee_id ? "employee:" + ui.employee_id : "payroll-directory";
      return focusTarget('[data-screen-target="' + cssEscape(target) + '"]', label);
    } finally {
      finishNavigation(navigation);
    }
  }

  function statementFilters(action) {
    var currentDay = new Intl.DateTimeFormat("sv-SE", {
      year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Europe/Minsk",
    }).format(new Date());
    return {
      from: action.from || shiftDay(today(), -90),
      to: action.to || shiftDay(currentDay > today() ? currentDay : today(), 1),
      direction: action.direction || "",
      counterpartyId: action.counterparty_id || null,
    };
  }

  function statementAction(data) {
    return {
      account_id: data.accountId,
      from: data.filters.from,
      to: data.filters.to,
      direction: data.filters.direction,
      counterparty_id: data.filters.counterpartyId,
    };
  }

  async function showStatement(action, label, options) {
    options = options || {};
    if (!state.session) return false;
    var accountId = action.account_id || state.accountId || state.accounts[0]?.id;
    var filters = statementFilters(action);
    var previous = options.append ? state.statement : null;
    var navigation = startNavigation(options.automatic ? "Загружаю операции…" : "");
    state.kind = "statement";
    var data = {
      accountId: accountId,
      filters: filters,
      through: shiftDay(filters.to, -1),
      items: previous?.items || [],
      nextCursor: previous?.nextCursor || null,
      loading: true,
      loadingMore: !!previous,
      submitted: !!options.submitted,
    };
    state.statement = data;
    state.retry = function () {
      if (previous) state.statement = previous;
      return showStatement(action, label, Object.assign({}, options, { automatic: false }));
    };
    if (!options.automatic || window.vadarodBank.currentPage() === "statement") {
      window.vadarodBank.renderPage("statement");
    }
    try {
      if (!accountId) throw new Error("В демосессии нет доступного счёта.");
      var params = new URLSearchParams({ from: filters.from, to: filters.to, limit: "100" });
      if (filters.direction) params.set("direction", filters.direction);
      if (filters.counterpartyId) params.set("counterparty_id", filters.counterpartyId);
      if (previous?.nextCursor) params.set("cursor", previous.nextCursor);
      var result = await request("/accounts/" + encodeURIComponent(accountId) + "/transactions?" + params, state.navigationRequest.signal);
      if (navigation !== state.navigation) return false;
      state.accountId = accountId;
      data.items = data.items.concat(result.items || []);
      if (options.pinned && !data.items.some(function (item) { return item.id === options.pinned.id; })) {
        data.items.unshift(options.pinned);
      }
      data.nextCursor = result.next_cursor || null;
      data.loading = false;
      data.loadingMore = false;
      window.vadarodBank.renderPage("statement");
      if (options.focus === false) return true;
      var target = options.transactionId ? "transaction:" + options.transactionId : "statement-table";
      return focusTarget('[data-screen-target="' + cssEscape(target) + '"]', label);
    } catch (error) {
      if (navigation !== state.navigation) return false;
      data.loading = false;
      data.loadingMore = false;
      data.error = error.status || error instanceof TypeError ? readableError(error) : error.message;
      window.vadarodBank.renderPage("statement");
      return false;
    } finally {
      finishNavigation(navigation);
    }
  }

  async function showTransaction(action, label, automatic) {
    var transactionId = action.transaction_id || action.id;
    if (!transactionId) return false;
    var navigation = startNavigation(automatic ? "Загружаю операцию…" : "");
    if (!automatic) loadingScreen("Операция", "Проверяю найденную операцию");
    try {
      var transaction = await request("/transactions/" + encodeURIComponent(transactionId), state.navigationRequest.signal);
      if (navigation !== state.navigation) return false;
      var booked = String(transaction.booked_at || today()).slice(0, 10);
      var statementAction = {
        account_id: action.account_id || transaction.account_id,
        from: action.from || shiftDay(booked, -1),
        to: action.to || shiftDay(booked, 2),
        direction: action.direction || "",
        counterparty_id: Object.hasOwn(action, "counterparty_id")
          ? action.counterparty_id : transaction.counterparty_id,
      };
      return showStatement(statementAction, label || "Нашёл операцию", {
        transactionId: transaction.id,
        pinned: transaction,
        automatic: automatic,
      });
    } catch (error) {
      if (navigation !== state.navigation) return false;
      errorScreen("Операция", readableError(error), function () { return showTransaction(action, label); });
      return false;
    } finally {
      finishNavigation(navigation);
    }
  }

  async function showTransactionDetails(id) {
    pauseFollowing("Операция открыта вручную");
    var navigation = startNavigation();
    loadingScreen("Операция", "Загружаем реквизиты");
    try {
      var item = await request("/transactions/" + encodeURIComponent(id), state.navigationRequest.signal);
      if (navigation !== state.navigation) return;
      pageShell("Операция", "", '<section class="card screen-payment-card"><h2>' + escapeHtml(item.purpose) + '</h2>' +
        '<div class="screen-payment-grid">' +
        paymentRow("Дата проводки", moment(item.booked_at)) +
        paymentRow("Счёт", account(item.account_id)?.name) +
        paymentRow("Сумма", (item.direction === "debit" ? "−" : "+") + money(item.amount_minor)) +
        (item.counterparty_name ? paymentRow("Получатель или отправитель", item.counterparty_name) : "") +
        '</div><div class="screen-payment-actions">' +
        '<button class="secondary" type="button" data-screen-statement="' + escapeHtml(item.account_id) + '">К выписке</button>' +
        (item.document_id ? '<button class="secondary" type="button" data-screen-document="' + escapeHtml(item.document_id) + '">Открыть документ</button>' : '') +
        '</div></section>', "statement");
    } catch (error) {
      if (navigation === state.navigation) errorScreen("Операция", readableError(error), function () { showTransactionDetails(id); });
    }
  }

  async function showDocument(id) {
    pauseFollowing("Документ открыт вручную");
    var navigation = startNavigation();
    loadingScreen("Документ", "Загружаем банковский документ");
    try {
      var item = await request("/documents/" + encodeURIComponent(id), state.navigationRequest.signal);
      if (navigation !== state.navigation) return;
      if (item.payment_id) return showPayment(item.payment_id, "Открываю квитанцию");
      pageShell("Документ", "", '<section class="card screen-payment-card"><h2>Платёжное поручение</h2>' +
        '<div class="screen-payment-grid">' +
        paymentRow("Номер", item.number || item.id) +
        paymentRow("Дата", day(item.date)) +
        paymentRow("Статус", item.status.label) +
        paymentRow("Сумма", item.amount_minor == null ? "—" : money(item.amount_minor)) +
        paymentRow("Получатель", item.counterparty?.name) +
        paymentRow("Назначение", item.purpose) + '</div>' +
        (item.transaction_id ? '<div class="screen-payment-actions"><button class="secondary" type="button" data-screen-detail="' +
          escapeHtml(item.transaction_id) + '">Открыть операцию</button></div>' : '') + '</section>', "statement");
    } catch (error) {
      if (navigation === state.navigation) errorScreen("Документ", readableError(error), function () { showDocument(id); });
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

  var paymentGuides = {
    confirm: {
      selector: '[data-screen-target="payment-confirm"]:enabled',
      label: "Здесь можно подтвердить и отправить",
      unavailable: "Сейчас подтверждение этой операции недоступно.",
    },
    cancel: {
      selector: '[data-screen-target="payment-cancel"]:enabled',
      label: "Здесь можно отменить черновик",
      unavailable: "Сейчас отмена этой операции недоступна.",
    },
    decisions: {
      selector: '[data-screen-target="payment-decisions"]:has(button:enabled)',
      label: "Здесь принять решение по черновику",
      unavailable: "У этой операции сейчас нет доступных действий подтверждения или отмены.",
    },
    forecast: {
      selector: '[data-screen-target="payment-forecast"]',
      label: "Здесь раскрывается расчёт",
      unavailable: "Для этой операции расчёт после платежа недоступен.",
    },
    credit: {
      selector: '[data-screen-target="payment-credit"]',
      label: "Здесь открыть зачисление в выписке",
      unavailable: "Ссылка на зачисление появится в квитанции исполненного перевода между своими счетами.",
    },
  };

  async function guidePayment(paymentId, target) {
    var guide = paymentGuides[target];
    if (!guide || !paymentId || !state.session) {
      return { shown: false, message: "Сначала откройте нужный черновик или квитанцию." };
    }
    suspendNavigation();
    var shown = await showPayment(paymentId, guide.label, false, null, guide.selector);
    if (shown) return { shown: true, message: guide.label + "." };
    return {
      shown: false,
      message: state.kind === "payment" && state.paymentId === paymentId
        ? guide.unavailable : "Не удалось показать нужное действие. Откройте платёж и повторите.",
    };
  }

  async function showPayment(paymentId, label, automatic, suppliedPayment, targetSelector) {
    if (!paymentId || !state.session) return false;
    var navigation = startNavigation(automatic && !suppliedPayment ? "Загружаю платёж…" : "");
    state.paymentId = paymentId;
    state.payment = null;
    state.paymentOpening = true;
    if (!automatic) loadingScreen("Предпросмотр платежа", "Проверяю реквизиты");
    try {
      var payment = suppliedPayment || await request("/payments/" + encodeURIComponent(paymentId), state.navigationRequest.signal);
      if (navigation !== state.navigation) return false;
      window.vadarodAgent.cachePayment(payment);
      state.paymentOpening = false;
      updatePayment(window.vadarodAgent.getPayment(paymentId));
      state.kind = "payment";
      renderPayment();
      return focusTarget(targetSelector || '[data-screen-target="payment-summary"]', label || "Подготовил платёж");
    } catch (error) {
      if (navigation !== state.navigation) return false;
      state.paymentOpening = false;
      errorScreen("Предпросмотр платежа", readableError(error), function () {
        return showPayment(paymentId, label, false, null, targetSelector);
      });
      return false;
    } finally {
      finishNavigation(navigation);
    }
  }

  function renderPayment() {
    var payment = state.payment;
    if (!payment) return;
    var status = paymentStatuses[payment.status] || [payment.bank_status_label || payment.status, ""];
    var payroll = payment.kind === "payroll";
    var transfer = payment.kind === "own_transfer";
    var title = payroll ? "Зарплатная ведомость" : transfer ? "Перевод между своими счетами" : "Платёжное поручение";
    var deciding = state.decisions[payment.id] || "";
    var decisionState = window.vadarodAgent.paymentDecisionState(payment.id);
    var refreshButton = '<button class="secondary" type="button" data-payment-action="refresh" data-payment-id="' + escapeHtml(payment.id) + '"' +
      (decisionState.refreshing ? ' disabled aria-busy="true">' + spinner + ' Обновляем статус…' : '>Обновить статус') + '</button>';
    var valid = payment.status === "pending_confirmation" &&
      new Date(payment.expires_at).getTime() > Date.now();
    var source = payment.source
      ? '<div class="screen-payment-source"><span>Источник</span><b>' + escapeHtml(payment.source.label || payment.source.kind) + '</b></div>'
      : "";
    var forecast = payment.forecast ? renderForecast(payment.forecast) : "";
    var actions = "";
    if (payment.status === "pending_confirmation") {
      actions = '<div class="screen-payment-actions"' + (valid ? ' data-screen-target="payment-decisions"' : '') + '>' +
        '<button class="primary" type="button" data-screen-target="payment-confirm" data-payment-decision="confirm" data-payment-id="' + escapeHtml(payment.id) + '" data-version="' + payment.version + '" ' + (valid && !deciding && !decisionState.uncertain ? "" : "disabled") + '>' +
        (deciding === "confirm" ? '<span class="screen-loader small"></span> Отправляем…' : "Подтвердить и отправить " + money(payment.amount_minor)) + '</button>' +
        (payment.chat_id && !transfer && !payroll ? '<button class="secondary" type="button" data-payment-action="edit" data-payment-id="' +
          escapeHtml(payment.id) + '" ' + (deciding ? "disabled" : "") + '>Изменить</button>' : "") +
        '<button class="secondary danger" type="button"' + (valid ? ' data-screen-target="payment-cancel"' : '') +
        ' data-payment-decision="cancel" data-payment-id="' + escapeHtml(payment.id) + '" data-version="' + payment.version + '" ' + (deciding ? "disabled" : "") + '>' +
        (deciding === "cancel" ? '<span class="screen-loader small"></span> Отменяем…' : "Отменить") + '</button></div>' +
        '<p class="screen-payment-consent">Подтверждение относится только к показанной версии ' + payment.version + '. Агент не может нажать эту кнопку.</p>' +
        (decisionState.uncertain ? '<p role="status">Ответ на отправку потерян. Проверьте текущий статус платежа.</p>' +
          refreshButton : "");
    } else if (["submitting", "reconciling", "accepted", "awaiting_second_signature"].includes(payment.status)) {
      actions = '<div class="screen-payment-actions">' + refreshButton + '</div>';
    } else if (payment.status === "executed" && payment.receipt) {
      actions = '<div class="screen-payment-actions">' +
        '<button class="secondary" type="button" data-payment-action="transaction" data-id="' + escapeHtml(payment.receipt.transaction_id) + '" data-account="' + escapeHtml(payment.account_id) + '">Открыть движение</button>' +
        (payment.receipt.credit_transaction_id ? '<button class="secondary" type="button" data-screen-target="payment-credit" data-payment-action="transaction" data-id="' +
          escapeHtml(payment.receipt.credit_transaction_id) + '" data-account="' + escapeHtml(payment.destination_account_id) + '">Открыть зачисление</button>' : "") +
        (!transfer && !payroll ? '<button class="secondary" type="button" data-screen-document="' +
          escapeHtml(payment.receipt.document_id) + '">Открыть документ</button>' : "") +
        '</div>';
    }
    var receipt = payment.receipt
      ? '<div class="screen-receipt"><span>Исполнен</span><b>' + moment(payment.receipt.executed_at) + '</b>' +
        '<span>Остаток на счёте списания</span><b>' + money(payment.receipt.ledger_after_minor) + '</b>' +
        (payment.receipt.credit_transaction_id ? '<span>Остаток на счёте зачисления</span><b>' +
          money(payment.receipt.credit_ledger_after_minor) + '</b>' : "") + '</div>'
      : "";
    var recipient = payroll ? paymentRow("Месяц", payment.payroll_period) :
      paymentRow(transfer ? "Счёт зачисления" : "Получатель", payment.recipient_name + (transfer ? " · " + payment.recipient_number : "")) +
      (transfer ? "" : paymentRow("УНП", payment.recipient_unp) + paymentRow("Счёт получателя", payment.recipient_number) +
        paymentRow("Банк", [payment.recipient_bank, payment.recipient_bic].filter(Boolean).join(" · ")));
    var employees = payroll ? '<ul class="bank-rows" aria-label="Получатели ведомости">' +
      payment.payroll_items.map(function (item) { return '<li><div>' + escapeHtml(item.name) +
        '<small>Счёт ••' + escapeHtml(item.number.slice(-4)) + (payment.receipt ? ' · Выплачено' : '') +
        '</small></div><b>' + money(item.amount_minor) + '</b></li>'; }).join("") + '</ul>' : "";
    var body =
      '<div class="agent-live-heading"><div><h1>' + (payment.status === "executed" ? "Квитанция" : title) + '</h1></div>' +
      '<button class="secondary" type="button" data-screen-action="chat">К агенту</button></div>' +
      '<section class="card screen-payment-card" data-screen-target="payment-summary">' +
      '<div class="screen-payment-head"><div><span class="screen-status ' + status[1] + '" data-screen-target="payment-status">' + escapeHtml(status[0]) + '</span>' +
      '<h2>' + money(payment.amount_minor) + '</h2><p>' + escapeHtml(payment.recipient_name) + '</p></div>' +
      '<span class="screen-version">Версия ' + payment.version + '</span></div>' +
      '<div class="screen-payment-grid">' +
      recipient +
      paymentRow("Счёт списания", payment.account_name + " · " + payment.account_number) +
      paymentRow("Доступно до решения", money(payment.available_minor)) +
      paymentRow("Назначение", payment.purpose) + paymentRow("Срок решения", moment(payment.expires_at)) +
      '</div>' + employees + source + forecast + receipt + actions +
      (decisionState.error || payment.reason ? '<p role="status">' + escapeHtml(decisionState.error || payment.reason) + '</p>' : '') + '</section>';
    pageShell(title, "", body, payroll ? "salary" : "calculations");
    queuePaymentRefresh(payment);
  }

  function queuePaymentRefresh(payment) {
    if (state.paymentPoll || state.paymentPolls >= 20 ||
        !["submitting", "accepted"].includes(payment.status)) return;
    state.paymentPoll = setTimeout(function () {
      state.paymentPoll = null;
      if (state.kind !== "payment" || state.paymentId !== payment.id) return;
      state.paymentPolls += 1;
      window.vadarodAgent.refreshPayment(payment.id);
    }, 850);
  }

  function paymentRow(label, value) {
    return '<div class="screen-payment-row"><span>' + escapeHtml(label) + '</span><b>' + escapeHtml(value || "—") + '</b></div>';
  }

  function renderForecast(forecast) {
    var warning = forecast.first_shortfall_date
      ? '<div class="screen-warning"><b>Нехватка ' + money(forecast.shortfall_minor) + '</b><span>Первая дата: ' + day(forecast.first_shortfall_date) + '</span></div>'
      : '<div class="screen-safe"><b>По известным обязательствам денег достаточно</b></div>';
    return '<details class="screen-forecast"><summary data-screen-target="payment-forecast">Показать расчёт после платежа</summary>' +
      '<div class="screen-forecast-grid"><span>После платежа</span><b>' + money(forecast.after_candidate_minor) + '</b>' +
      '<span>Минимум в периоде</span><b>' + money(forecast.minimum_minor) + '</b></div>' + warning +
      '<p>Учтены только известные обязательства. Незапланированные поступления не включены.</p></details>';
  }

  function bindScreenActions() {
    var form = document.querySelector("[data-live-statement-form]");
    if (form) form.onsubmit = function (event) {
      event.preventDefault();
      var values = new FormData(form);
      var from = values.get("from");
      var through = values.get("through");
      if (from > through) {
        var field = form.elements.through;
        field.setCustomValidity("Дата окончания должна быть не раньше начала периода.");
        field.reportValidity();
        field.setCustomValidity("");
        return;
      }
      pauseFollowing("Фильтры изменены вручную");
      state.manualStatement = {
        account_id: values.get("account_id"), from: from, to: shiftDay(through, 1),
        direction: values.get("direction"),
        counterparty_id: values.has("keep_counterparty") ? state.statement.filters.counterpartyId : null,
      };
      showStatement(state.manualStatement, "", { focus: false, submitted: true });
    };
    document.querySelectorAll("[data-screen-statement]").forEach(function (button) {
      button.onclick = function () {
        pauseFollowing("Выписка открыта вручную");
        showStatement({ account_id: button.dataset.screenStatement }, "", { focus: false });
      };
    });
    document.querySelectorAll("[data-screen-transaction]").forEach(function (row) {
      row.onclick = function (event) {
        if (!event.target.closest("button")) showTransactionDetails(row.dataset.screenTransaction);
      };
    });
    document.querySelectorAll("[data-screen-detail]").forEach(function (button) {
      button.onclick = function () { showTransactionDetails(button.dataset.screenDetail); };
    });
    document.querySelectorAll("[data-screen-document]").forEach(function (button) {
      button.onclick = function () { showDocument(button.dataset.screenDocument); };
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
          state.manualStatement = null;
          showStatement({}, "", { focus: false });
        } else if (action === "refresh-accounts") {
          refreshAccounts();
        } else if (action === "statement-more" && state.statement?.nextCursor && !state.statement.loading) {
          pauseFollowing("Выписка открыта вручную");
          showStatement(statementAction(state.statement), "", { append: true, focus: false });
        } else if (action === "statement-export") {
          var data = state.statement;
          window.vadarodBank.csv("vypiska.csv", [["Дата", "Счёт", "Операция", "Контрагент", "Сумма", "Валюта"],
            ...data.items.map(function (item) {
              return [moment(item.booked_at), account(data.accountId)?.name, item.purpose, item.counterparty_name,
                (item.direction === "debit" ? -1 : 1) * minor(item.amount_minor), item.currency];
            })]);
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
          pauseFollowing("Операция открыта вручную");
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
    } finally {
      delete state.decisions[paymentId];
      if (state.kind === "payment" && state.paymentId === paymentId) renderPayment();
    }
  }

  async function refreshPayment(paymentId) {
    var navigation = state.navigation;
    try {
      var payment = await window.vadarodAgent.refreshPayment(paymentId);
      if (navigation === state.navigation && state.kind === "payment" && state.paymentId === paymentId) {
        if (!payment) renderPayment();
        if (payment) await focusTarget('[data-screen-target="payment-status"]', "Статус обновлён");
      }
      return payment;
    } catch (error) {
      if (navigation === state.navigation) {
        errorScreen("Предпросмотр платежа", readableError(error), function () { return showPayment(paymentId); });
      }
      return null;
    }
  }

  function paymentChanged(payment) {
    if (state.kind === "overview") refreshAccounts();
    if (payment.status !== "executed" || state.kind !== "statement" || window.vadarodBank.currentPage() !== "statement") return;
    var data = state.statement;
    if (data?.accountId === payment.account_id || data?.accountId === payment.destination_account_id) {
      showStatement(statementAction(data), "", { focus: false, automatic: true });
    }
  }

  function updatePayment(payment) {
    if (!payment || state.paymentId !== payment.id) return;
    if (state.payment && state.payment.revision > payment.revision) return;
    state.payment = payment;
    if (state.kind === "payment" && !state.paymentOpening) renderPayment();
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
    var cursor = document.createElement("span");
    cursor.className = "agent-screen-cursor";
    cursor.setAttribute("aria-hidden", "true");
    cursor.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 3 19 12l-7 2-3 7Z"/></svg><span></span>';
    document.body.appendChild(cursor);
    state.cursor = cursor;
    return cursor;
  }

  function clearFocus() {
    document.querySelectorAll(".agent-focus-target").forEach(function (node) {
      node.classList.remove("agent-focus-target", "agent-focus-pulse");
      node.removeAttribute("data-agent-label");
    });
    if (state.cursor) {
      state.cursor.parentElement?.classList.remove("agent-cursor-anchor");
      state.cursor.remove();
      state.cursor = null;
    }
    state.focusTarget = null;
  }

  function startNavigation(loadingLabel) {
    clearTimeout(state.paymentPoll);
    state.paymentPoll = null;
    state.paymentPolls = 0;
    state.kind = "loading";
    state.paymentId = null;
    state.paymentOpening = false;
    state.navigationRequest?.abort();
    state.navigationRequest = new AbortController();
    state.navigationLoading = loadingLabel || "";
    updateBar(state.activeLabel);
    clearFocus();
    return ++state.navigation;
  }

  function finishNavigation(navigation) {
    if (navigation !== state.navigation || !state.navigationLoading) return;
    state.navigationLoading = "";
    updateBar(state.activeLabel);
  }

  async function focusTarget(selector, label) {
    var navigation = state.navigation;
    var target = document.querySelector(selector);
    if (!target) return false;
    var previous = state.cursor?.getBoundingClientRect();
    clearFocus();
    target.scrollIntoView({
      block: "center",
      behavior: reducedMotion() ? "auto" : "smooth",
    });
    await delay(reducedMotion() ? 0 : 180);
    if (navigation !== state.navigation) return false;
    target = document.querySelector(selector);
    if (!target) return false;
    var cursor = ensureCursor();
    var startX = (previous?.left ?? Math.max(28, window.innerWidth - 520)) + window.scrollX;
    var startY = (previous?.top ?? 96) + window.scrollY;
    cursor.style.transform = "translate3d(" + startX + "px," + startY + "px,0)";
    cursor.classList.add("visible");
    await new Promise(function (resolve) { requestAnimationFrame(resolve); });
    if (navigation !== state.navigation || state.cursor !== cursor) return false;
    var anchor = target.cells?.[0] || target;
    var rect = anchor.getBoundingClientRect();
    var offsetX = Math.min(72, rect.width / 3);
    var offsetY = Math.min(34, rect.height / 2);
    var x = rect.left + offsetX + window.scrollX;
    var y = rect.top + offsetY + window.scrollY;
    cursor.style.transform = "translate3d(" + x + "px," + y + "px,0)";
    await delay(reducedMotion() ? 0 : 340);
    if (navigation !== state.navigation || state.cursor !== cursor) return false;
    target = document.querySelector(selector);
    if (!target) return false;
    target.classList.add("agent-focus-target", "agent-focus-pulse");
    target.dataset.agentLabel = label || "Действие агента";
    anchor = target.cells?.[0] || target;
    anchor.classList.add("agent-cursor-anchor");
    cursor.classList.add("parked");
    cursor.style.transform = "translate3d(" + offsetX + "px," + offsetY + "px,0)";
    anchor.appendChild(cursor);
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
    suspendNavigation();
    if (state.activeRunId || state.lastUi) {
      state.followPaused = true;
      state.activeLabel = message || "Вы изменили экран вручную";
      updateBar(state.activeLabel);
    }
  }

  function resumeFollowing() {
    state.followPaused = false;
    updateBar(state.activeLabel);
    if (state.lastUi) applyUi(state.lastUi.ui, state.lastUi.meta, true);
  }

  function suspendNavigation() {
    state.pending.length = 0;
    state.navigationRequest?.abort();
    state.navigation++;
    state.paymentOpening = false;
    state.navigationLoading = "";
    var data = state.statement;
    if (data?.loading) {
      data.loading = false;
      data.loadingMore = false;
      data.error = "Загрузка прервана.";
      if (state.kind === "statement" && window.vadarodBank.currentPage() === "statement") {
        window.vadarodBank.refresh();
      }
    }
    clearFocus();
  }

  function stopFollowing(runId) {
    if (runId !== state.activeRunId) return;
    state.activeRunId = null;
    state.stopped = true;
    state.followPaused = false;
    suspendNavigation();
    state.activeLabel = "Агент остановлен";
    updateBar(state.activeLabel);
  }

  function followPreferenceChanged(enabled) {
    state.followPaused = false;
    if (!enabled) suspendNavigation();
    updateBar(enabled ? state.activeLabel : "Показ действий выключен");
  }

  function applyUi(ui, meta, force) {
    if (!state.session || !ui || !["show_accounts", "open_statement", "highlight_transaction", "show_payment", "open_payroll"].includes(ui.action)) return;
    meta = meta || {};
    if (!force) {
      if (state.stopped) return;
      var previous = state.lastUi;
      state.lastUi = { ui: ui, meta: meta };
      updateBar(state.activeLabel);
      if (previous && previous.meta.runId === meta.runId &&
          JSON.stringify(previous.ui) === JSON.stringify(ui)) return;
    }
    if (!force && !followEnabled()) return;
    if (force) suspendNavigation();
    state.pending.push({ ui: ui, meta: meta, force: !!force });
    pumpUi();
  }

  async function pumpUi() {
    if (state.processing) return;
    state.processing = true;
    try {
      while (state.pending.length) {
        var item = state.pending.shift();
        if (!item.force && !followEnabled()) continue;
        await handleUi(item.ui, item.meta, !item.force);
      }
    } finally {
      state.processing = false;
    }
  }

  async function handleUi(ui, meta, automatic) {
    var label = meta.label || actionLabel(ui.action);
    if (ui.action === "show_accounts") {
      return showOverview({ focus: true, accountId: ui.account_id, label: label });
    }
    if (ui.action === "open_statement") {
      return showStatement(ui, label, { automatic: automatic });
    }
    if (ui.action === "highlight_transaction") {
      return showTransaction(ui, label, automatic);
    }
    if (ui.action === "show_payment") {
      return showPayment(ui.payment_id, label, automatic, window.vadarodAgent.getPayment(ui.payment_id));
    }
    if (ui.action === "open_payroll") return showPayroll(ui, label);
    return false;
  }

  function actionLabel(action) {
    return {
      show_accounts: "Показываю счета",
      open_statement: "Открываю выписку",
      highlight_transaction: "Выделяю найденную операцию",
      show_payment: "Проверяю платёж",
      open_payroll: "Показываю сотрудников",
    }[action] || "Действие агента";
  }

  function notifyRun(run) {
    if (!run) {
      state.activeRunId = null;
      state.activeLabel = "";
      updateBar();
      return;
    }
    var active = ["queued", "running", "waiting_input", "waiting_confirmation"].includes(run.status);
    if (active) {
      if (state.activeRunId !== run.id) {
        state.stopped = false;
        state.pending.length = 0;
      }
      state.activeRunId = run.id;
      var current = (run.steps || []).filter(function (step) { return step.status === "running"; }).slice(-1)[0];
      state.activeLabel = current ? (current.action_label || current.label) :
        run.status === "waiting_input" ? "Нужен ответ пользователя" :
        run.status === "waiting_confirmation" ? "Платёж ждёт вашего решения" :
        "Агент работает";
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
      '<span class="screen-agent-orbit" aria-hidden="true"></span>' + spinner +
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
        var runId = state.activeRunId;
        bar.querySelector('[data-screen-agent="stop"]').disabled = true;
        bar.querySelector('[data-screen-agent="stop"]').innerHTML = spinner + " Останавливаю…";
        bar.querySelector('[data-screen-agent="stop"]').setAttribute("aria-busy", "true");
        window.vadarodAgent.stopRun(runId).then(function (stopped) {
          if (!stopped && runId === state.activeRunId) state.activeLabel = "Остановка не удалась. Повторите.";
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
    document.getElementById("chat").hidden = !bar.hidden;
    var copy = bar.querySelector("#screen-agent-label");
    if (copy) copy.textContent = state.navigationLoading || label || "Готов помочь";
    bar.classList.toggle("is-loading", !!state.navigationLoading);
    var resume = bar.querySelector('[data-screen-agent="resume"]');
    if (resume) resume.hidden = !state.followPaused || !state.lastUi;
    var stop = bar.querySelector('[data-screen-agent="stop"]');
    if (stop) {
      stop.hidden = !state.activeRunId || state.stopped;
      stop.disabled = !window.vadarodAgent || !window.vadarodAgent.canStopRun(state.activeRunId);
      if (!stop.disabled || stop.hidden) {
        stop.removeAttribute("aria-busy");
        stop.textContent = "Остановить";
      }
    }
    bar.classList.toggle("stopped", state.stopped);
  }

  async function syncSession(session, accounts) {
    state.session = session;
    state.accounts = accounts || [];
    state.accountId = state.accounts[0]?.id || null;
    state.accountError = "";
    state.accountsLoading = false;
    state.stopped = false;
    updateBar("Данные демосессии загружены");
    var current = window.vadarodBank.currentPage();
    if (current === "home") return showOverview({ refresh: false });
    if (current === "statement") return showStatement({}, "", { focus: false });
    window.vadarodBank.refresh();
  }

  function reset() {
    var showHome = state.kind === "payment";
    startNavigation();
    state.session = null;
    state.accounts = [];
    state.accountId = null;
    state.statement = null;
    state.manualStatement = null;
    state.payment = null;
    state.kind = "local";
    switchChat();
    if (showHome) window.vadarodBank.renderPage("home");
    else window.vadarodBank.refresh();
  }

  function navigateBankPage(page) {
    if (!state.session || !["home", "statement"].includes(page)) return false;
    pauseFollowing("Открыт другой раздел");
    if (page === "home") showOverview();
    else {
      var filters = state.manualStatement?.account_id === state.accountId ? state.manualStatement : {};
      showStatement(filters, "", { focus: false });
    }
    return true;
  }

  function switchChat() {
    suspendNavigation();
    state.lastUi = null;
    state.followPaused = false;
    state.stopped = false;
    notifyRun(null);
  }

  window.vadarodScreen = {
    read: request,
    applyUi: applyUi,
    notifyRun: notifyRun,
    updatePayment: updatePayment,
    paymentChanged: paymentChanged,
    bankView: function () {
      if (!state.session) return null;
      return {
        session: state.session,
        accounts: state.accounts,
        accountError: state.accountError,
        accountsLoading: state.accountsLoading,
        statement: state.statement,
      };
    },
    bindBankActions: bindScreenActions,
    navigateBankPage: navigateBankPage,
    syncSession: syncSession,
    followPreferenceChanged: followPreferenceChanged,
    stopFollowing: stopFollowing,
    switchChat: switchChat,
    reset: reset,
    showOverview: showOverview,
    showStatement: function (accountId) {
      return showStatement({ account_id: accountId }, "Открываю выписку");
    },
    showTransaction: showTransaction,
    showPayment: showPayment,
    guidePayment: guidePayment,
    currentPaymentId: function () { return state.kind === "payment" ? state.paymentId : null; },
    leaveScreen: function () {
      pauseFollowing("Открыт другой раздел");
      state.kind = "local";
      state.paymentId = null;
    },
    showLast: function () {
      if (!state.lastUi) return false;
      return applyUi(state.lastUi.ui, state.lastUi.meta, true);
    },
    openSource: function (kind, id, filters) {
      pauseFollowing("Источник открыт вручную");
      if (kind === "overview") return showOverview();
      if (kind === "account" || kind === "statement") {
        return showStatement(Object.assign({ account_id: id }, filters), "Открываю выписку");
      }
      if (kind === "transaction") return showTransaction({ transaction_id: id }, "Открываю операцию");
      if (kind === "payment") return showPayment(id, "Открываю предпросмотр");
      return false;
    },
    pauseFollowing: pauseFollowing,
    resumeFollowing: resumeFollowing,
  };
  bindScreenActions();
  window.vadarodAgent?.initialize();
}());
