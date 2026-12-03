(function () {
  "use strict";

  const app = document.getElementById("app");
  const drawer = document.getElementById("drawer");
  const menuButton = document.getElementById("hamb");
  const pages = { home: "Деньги и события", calculations: "Расчёты", statement: "Выписка", salary: "Зарплата" };
  const labels = { own_transfer: "Между своими счетами", supplier: "Оплатить поставщику", payroll: "Выплатить зарплату" };
  const statuses = {
    pending_confirmation: "Ожидает подтверждения", superseded: "Заменён", cancelled: "Отменён",
    expired: "Срок истёк", submitting: "Отправляется", reconciling: "На сверке", accepted: "Принят банком",
    awaiting_second_signature: "Ожидает второй подписи", executed: "Исполнен", declined: "Отклонён",
  };
  const money = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const date = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Minsk" });
  let page = "home";
  let renderId = 0;
  let recent = null;

  function escape(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[char]);
  }

  function amount(minor) {
    return money.format(minor / 100) + " BYN";
  }

  function decimal(value) {
    const match = /^(\d+)(?:[,.](\d{1,2}))?$/.exec(String(value ?? "").trim());
    if (!match) return null;
    const minor = Number(match[1]) * 100 + Number((match[2] || "").padEnd(2, "0"));
    return Number.isSafeInteger(minor) && minor > 0 && minor <= 10 ** 15 ? minor : null;
  }

  function displayDate(value) {
    return value ? date.format(new Date(value)) : "";
  }

  function action(kind, accountId) {
    return '<button class="secondary" type="button" data-bank-create="' + kind +
      '" data-account="' + escape(accountId) + '">' + labels[kind] + '</button>';
  }

  function loginPrompt() {
    const loading = window.vadarodAgent.loadingBankSession();
    return '<section class="card bank-login-prompt"><p role="status">' +
      (loading ? "Подключаемся к банку…" : "Войдите в демосессию, чтобы увидеть банковские данные.") +
      '</p>' + (loading ? "" : '<button type="button" class="primary" data-screen-action="chat">Войти в демосессию</button>') +
      '</section>';
  }

  function updateNavigation(active) {
    for (const button of drawer.querySelectorAll("[data-page]")) {
      const current = button.dataset.page === active;
      button.classList.toggle("active", current);
      if (current) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    const client = document.getElementById("bank-client");
    const name = window.vadarodScreen?.bankView()?.session?.client?.name;
    client.textContent = name || "";
    client.hidden = !name;
  }

  function navigate(next) {
    if (drawer.open) drawer.close();
    if (window.vadarodScreen?.navigateBankPage(next)) return;
    window.vadarodScreen?.leaveScreen();
    renderPage(next);
    window.scrollTo(0, 0);
  }

  function renderPage(next) {
    page = next;
    return refresh();
  }

  function refresh() {
    const id = ++renderId;
    const data = window.vadarodScreen?.bankView();
    if (!data) recent = null;
    updateNavigation(page);
    const heading = '<div class="bank-heading"><h1>' + pages[page] + '</h1></div>';
    let body;
    if (!data) body = loginPrompt();
    else if (page === "home") body = overview(data);
    else if (page === "statement") body = statement(data);
    else body = operationHistory(data, page);
    app.innerHTML = '<div class="wrap' + (page === "statement" ? " statement-wrap live-statement" : "") + '">' + heading + body + '</div>';
    window.vadarodScreen?.bindBankActions();
    app.querySelectorAll("[data-bank-create]").forEach(button => {
      button.onclick = () => openForm(button.dataset.bankCreate, button.dataset.account);
    });
    if (data && page === "home") loadRecent(data, id);
    if (data && (page === "calculations" || page === "salary")) loadHistory(page === "salary", id);
    if (data && page === "salary") return loadPayrollDirectory(data, id);
  }

  function overview(data) {
    const accounts = data.accounts.filter(item => item.status === "active");
    const total = accounts.reduce((sum, item) => sum + item.available_minor, 0);
    return '<div class="bank-overview-top"><section class="card bank-total"><span>Всего доступно</span><strong>' +
      amount(total) + '</strong></section><section class="card"><h2>Быстрые действия</h2><div class="bank-actions">' +
      action("own_transfer") + action("supplier") + action("payroll") + '</div></section></div>' +
      '<section class="card" data-screen-target="overview"><div class="panel-head"><h2>Счета</h2>' +
      '<button class="secondary" type="button" data-screen-action="refresh-accounts" ' +
      (data.accountsLoading ? 'disabled aria-busy="true">Обновляем счета…' : '>Обновить счета') + '</button></div>' +
      (data.accountError ? '<p class="bank-error" role="alert">' + escape(data.accountError) + '</p>' : '') +
      '<div class="bank-account-list">' + accounts.map(item =>
        '<article class="bank-account" data-screen-target="account:' + escape(item.id) + '"><div><b>' + escape(item.name) +
        '</b> <span class="muted">••' + escape(item.last_four) + '</span></div><strong>' + amount(item.available_minor) +
        '</strong><div class="bank-actions"><button type="button" class="secondary" data-screen-statement="' + escape(item.id) +
        '">Выписка</button>' + action("own_transfer", item.id) + '</div></article>'
      ).join("") + '</div></section>' +
      '<section class="card"><div class="panel-head"><h2>Последние операции</h2>' +
      '<button type="button" class="linkbtn" id="open-statement">Вся выписка</button></div><div id="recent-operations">' +
      recentContent(recent) + '</div></section>';
  }

  function recentContent(items) {
    if (!items) return '<p role="status">Загружаем операции…</p>';
    if (!items.length) return '<p>По счетам пока нет операций.</p>';
    return '<ul class="bank-rows">' + items.map(item =>
      '<li><div><button type="button" class="linkbtn" data-screen-detail="' + escape(item.id) + '">' +
      escape(item.purpose) + '</button><small>' + escape(item.accountName) + ' · ' + displayDate(item.booked_at) +
      '</small></div><b class="bank-amount">' + (item.direction === "credit" ? "+" : "−") + amount(item.amount_minor) +
      '</b></li>'
    ).join("") + '</ul>';
  }

  async function loadRecent(data, id) {
    const recentPanel = app.querySelector("#recent-operations");
    app.querySelector("#open-statement").onclick = () => navigate("statement");
    try {
      const pages = await Promise.all(data.accounts.map(item =>
        window.vadarodScreen.read("/accounts/" + encodeURIComponent(item.id) + "/transactions?limit=5")
          .then(result => result.items.map(operation => ({ ...operation, accountName: item.name })))
      ));
      if (id !== renderId || !recentPanel.isConnected) return;
      recent = pages.flat().sort((a, b) => Date.parse(b.booked_at) - Date.parse(a.booked_at) || b.id.localeCompare(a.id)).slice(0, 5);
      recentPanel.innerHTML = recentContent(recent);
      window.vadarodScreen.bindBankActions();
    } catch (error) {
      if (id !== renderId || !recentPanel.isConnected) return;
      recentPanel.innerHTML = '<p class="bank-error" role="alert">' + escape(error.message) +
        '</p><button class="secondary" type="button">Повторить</button>';
      recentPanel.querySelector("button").onclick = () => loadRecent(data, id);
    }
  }

  function statement(data) {
    const report = data.statement;
    const filters = report?.filters || {};
    const items = report?.items || [];
    const current = data.accounts.find(item => item.id === report?.accountId);
    const directions = [["", "Все операции"], ["debit", "Списания"], ["credit", "Поступления"]];
    const updating = !!report?.loading;
    return '<form class="card" data-live-statement-form><div class="live-bank-filters">' +
      '<label class="field">Счёт<select name="account_id">' + accountOptions(data.accounts, report?.accountId, true) + '</select></label>' +
      '<label class="field">С даты<input name="from" type="date" value="' + escape(filters.from) + '" required></label>' +
      '<label class="field">По дату включительно<input name="through" type="date" value="' + escape(report?.through) + '" required></label>' +
      '<label class="field">Направление<select name="direction">' + directions.map(([id, label]) =>
        '<option value="' + id + '" ' + ((filters.direction || "") === id ? "selected" : "") + '>' + label + '</option>'
      ).join("") + '</select></label>' +
      (filters.counterpartyId ? '<label><input type="checkbox" name="keep_counterparty" checked> Фильтр по контрагенту</label>' : '') +
      '</div><div class="bank-actions"><button class="primary" type="submit" ' +
      (!current || updating ? 'disabled' : '') + (updating ? ' aria-busy="true">Загружаем…' : '>Сформировать выписку') + '</button>' +
      '<button class="linkbtn" type="button" data-screen-action="statement-reset">Сбросить фильтры</button></div></form>' +
      (report?.error ? '<p class="bank-error" role="alert">' + escape(report.error) +
        ' <button class="secondary" type="button" data-screen-action="retry">Повторить</button></p>' : '') +
      (updating && !items.length ? '<p class="card" role="status">Загружаем операции…</p>' : '') +
      (report && (items.length || (!updating && !report.error)) ?
        '<section class="card screen-statement-card" data-screen-target="statement-table"><div class="panel-head"><div><h2>Выписка по счетам</h2><span class="small">' +
        escape(current?.name) + ' · ••' + escape(current?.last_four) + ' · Загружено: ' + items.length + '</span></div>' +
        (items.length ? '<button class="secondary" type="button" data-screen-action="statement-export">Скачать загруженные строки CSV</button>' : '') +
        '</div><div class="screen-table-wrap"><table class="screen-statement-table"><thead><tr><th>Дата</th><th>Операция</th><th>Контрагент</th><th>Сумма</th><th>Валюта</th></tr></thead><tbody>' +
        (items.map(item => '<tr class="screen-transaction-row" data-screen-transaction="' + escape(item.id) + '" data-screen-target="transaction:' + escape(item.id) +
          '"><td>' + displayDate(item.booked_at) + '</td><td>' + escape(item.purpose) +
          '</td><td><button class="screen-transaction-link" type="button" data-screen-detail="' + escape(item.id) + '">' +
          escape(item.counterparty_name || 'Детали операции') + '</button></td><td class="screen-' + item.direction + '">' +
          (item.direction === "debit" ? "−" : "+") + amount(item.amount_minor) + '</td><td>BYN</td></tr>').join("") ||
          '<tr><td colspan="5"><div class="screen-empty">Операции не найдены</div></td></tr>') + '</tbody></table></div>' +
        (report.nextCursor && !report.error ? '<button class="secondary live-statement-more" type="button" data-screen-action="statement-more" ' +
          (updating ? 'disabled aria-busy="true">Загружаем операции…' : '>Загрузить ещё') + '</button>' : '') + '</section>' : '');
  }

  function operationHistory(data, section) {
    const payroll = section === "salary";
    return '<section class="card"><div class="bank-actions">' +
      (payroll ? action("payroll") : action("own_transfer") + action("supplier")) + '</div></section>' +
      (payroll ? '<section class="card" data-screen-target="payroll-directory"><h2>Сотрудники</h2><div id="payroll-directory" role="status">Загружаем список…</div></section>' : '') +
      '<section class="card"><h2>' + (payroll ? "История ведомостей" : "История расчётов") +
      '</h2><div id="payment-history" role="status">Загружаем историю…</div></section>';
  }

  function currentPeriod(data) {
    return data.session.business_date.slice(0, 7);
  }

  async function loadPayrollDirectory(data, id) {
    const directory = app.querySelector("#payroll-directory");
    try {
      const result = await window.vadarodScreen.read("/payroll/employees?period=" + currentPeriod(data));
      if (id !== renderId || !directory.isConnected) return;
      directory.innerHTML = result.items.length ? '<ul class="bank-rows">' + result.items.map(person =>
        '<li data-screen-target="employee:' + escape(person.id) + '"><div>' + escape(person.name) +
        '<small>Счёт ••' + escape(person.last_four) + '</small></div><b class="bank-amount">' +
        amount(person.default_minor) + '</b></li>'
      ).join("") + '</ul>' : '<p>Сотрудники не найдены.</p>';
    } catch (error) {
      renderLoadError(directory, id, error, () => loadPayrollDirectory(data, id));
    }
  }

  async function loadHistory(payroll, id) {
    const panel = app.querySelector("#payment-history");
    try {
      const groups = await Promise.all((payroll ? ["payroll"] : ["own_transfer", "supplier"]).map(kind =>
        window.vadarodScreen.read("/payments?kind=" + kind)
      ));
      if (id !== renderId || !panel.isConnected) return;
      const records = groups.flatMap(group => group.items).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
      panel.innerHTML = records.length ? '<ul class="bank-rows">' + records.map(item =>
        '<li><div><button type="button" class="linkbtn" data-payment-history="' + escape(item.id) + '">' +
        escape(item.kind === "supplier" ? item.recipient_name : item.purpose) + '</button><small>' +
        escape(statuses[item.status] || item.status) + ' · ' + displayDate(item.created_at) + '</small></div><b class="bank-amount">' +
        amount(item.amount_minor) + '</b></li>'
      ).join("") + '</ul>' : '<p>Операций пока нет. Создайте первую на этом экране.</p>';
      panel.querySelectorAll("[data-payment-history]").forEach(button => {
        button.onclick = () => window.vadarodScreen.openSource("payment", button.dataset.paymentHistory);
      });
    } catch (error) {
      renderLoadError(panel, id, error, () => loadHistory(payroll, id));
    }
  }

  function renderLoadError(panel, id, error, retry) {
    if (id !== renderId || !panel.isConnected) return;
    panel.innerHTML = '<p class="bank-error" role="alert">' + escape(error.message) +
      '</p><button class="secondary" type="button">Повторить</button>';
    panel.querySelector("button").onclick = retry;
  }

  function accountOptions(accounts, selected, includeInactive) {
    return accounts.filter(item => includeInactive || item.status === "active").map(item =>
      '<option value="' + escape(item.id) + '" ' + (item.id === selected ? "selected" : "") + '>' +
      escape(item.name) + ' · ••' + escape(item.last_four) + '</option>'
    ).join("");
  }

  function openForm(kind, sourceId) {
    const data = window.vadarodScreen.bankView();
    if (!data) return;
    const id = ++renderId;
    const returnPage = page;
    window.vadarodScreen.leaveScreen();
    const accounts = data.accounts.filter(item => item.status === "active");
    const source = sourceId || accounts[0]?.id;
    const month = currentPeriod(data);
    const amountField = '<label class="field">Сумма, BYN<input name="amount" inputmode="decimal" placeholder="0,00" required aria-describedby="payment-form-error"></label>';
    let extra;
    if (kind === "own_transfer") {
      extra = '<label class="field">Счёт зачисления<select name="destination" required></select></label>' + amountField;
    } else if (kind === "supplier") {
      extra = '<label class="field">Поиск по названию или УНП<input name="query" type="search" placeholder="Например, Вектор"></label>' +
        '<div class="field"><label for="supplier-recipient">Получатель</label><select id="supplier-recipient" name="party" required></select></div>' + amountField +
        '<label class="field">Назначение<textarea name="purpose" maxlength="210" rows="2" required></textarea></label>';
    } else {
      extra = '<label class="field">Месяц<input type="month" name="period" required value="' + month + '"></label>';
    }
    app.innerHTML = '<div class="wrap"><div class="bank-heading"><h1>' + labels[kind] +
      '</h1></div><form class="card bank-form"><div class="bank-form-grid"><label class="field">Счёт списания<select name="source" required>' +
      accountOptions(accounts, source) + '</select></label>' + extra + '</div>' +
      (kind === "payroll" ? '<fieldset><legend>Сотрудники</legend><div class="bank-employee-list" role="status">Загружаем список…</div></fieldset>' : '') +
      '<p id="payment-form-error" class="bank-error" role="alert"></p><div class="bank-actions">' +
      '<button class="primary" type="submit">Проверить реквизиты</button><button type="button" class="secondary" data-form-back>Назад</button></div></form></div>';
    const form = app.querySelector("form");
    const submit = form.querySelector('[type="submit"]');
    const errorPanel = form.querySelector("#payment-form-error");
    const fields = form.elements;
    const syncDestination = () => {
      const previous = fields.destination.value;
      fields.destination.innerHTML = accountOptions(accounts.filter(item => item.id !== fields.source.value), previous);
    };
    form.querySelector("[data-form-back]").onclick = () => navigate(returnPage);
    if (kind === "own_transfer") {
      fields.source.onchange = syncDestination;
      syncDestination();
    }
    if (kind === "supplier") {
      let searchVersion = 0;
      let searchTimer;
      const search = async () => {
        const version = ++searchVersion;
        const previous = fields.party.value;
        fields.party.disabled = true;
        submit.disabled = true;
        fields.party.innerHTML = '<option value="">Ищем получателей…</option>';
        try {
          const result = await window.vadarodScreen.read("/counterparties?q=" + encodeURIComponent(fields.query.value));
          if (id !== renderId || version !== searchVersion || !form.isConnected) return;
          fields.party.innerHTML = '<option value="">' + (result.items.length ? "Выберите получателя" : "Получатели не найдены") + '</option>' +
            result.items.map(item => '<option value="' + escape(item.id) + '">' + escape(item.name) + ' · УНП ' + escape(item.unp) + '</option>').join("");
          if (result.items.some(item => item.id === previous)) fields.party.value = previous;
          fields.party.disabled = false;
          submit.disabled = false;
          errorPanel.textContent = "";
        } catch (error) {
          if (id === renderId && version === searchVersion && form.isConnected) {
            fields.party.innerHTML = '<option value="">Измените запрос для повтора</option>';
            errorPanel.textContent = error.message;
          }
        }
      };
      fields.query.oninput = () => {
        clearTimeout(searchTimer);
        ++searchVersion;
        submit.disabled = true;
        searchTimer = setTimeout(search, 180);
      };
      search();
    }
    if (kind === "payroll") {
      let loadVersion = 0;
      const employeePanel = form.querySelector(".bank-employee-list");
      const loadEmployees = async () => {
        const version = ++loadVersion;
        submit.disabled = true;
        employeePanel.textContent = "Загружаем список…";
        try {
          const result = await window.vadarodScreen.read("/payroll/employees?period=" + encodeURIComponent(fields.period.value));
          if (id !== renderId || version !== loadVersion || !form.isConnected) return;
          employeePanel.innerHTML = result.items.map(item =>
            '<div class="bank-employee"><label><input type="checkbox" data-employee="' + escape(item.id) + '" ' +
            (item.paid ? 'disabled' : 'checked') + '> ' + escape(item.name) + (item.paid ? ' · выплачено' : '') +
            '</label><label class="field">Сумма для ' + escape(item.name) + '<input data-payroll-amount="' + escape(item.id) +
            '" inputmode="decimal" value="' + (item.default_minor / 100).toFixed(2).replace(".", ",") + '" ' +
            (item.paid ? 'disabled' : '') + '></label></div>'
          ).join("") || '<p>Сотрудники не найдены.</p>';
          submit.disabled = !result.items.some(item => !item.paid);
          errorPanel.textContent = "";
        } catch (error) {
          if (id === renderId && version === loadVersion && form.isConnected) {
            employeePanel.innerHTML = '<button type="button" class="secondary">Повторить</button>';
            employeePanel.querySelector("button").onclick = loadEmployees;
            errorPanel.textContent = error.message;
          }
        }
      };
      fields.period.onchange = loadEmployees;
      loadEmployees();
    }

    let attempt;
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      errorPanel.textContent = "";
      const payload = { kind, account_id: fields.source.value };
      if (kind === "payroll") {
        payload.period = fields.period.value;
        payload.items = [...form.querySelectorAll("[data-employee]:checked")].map(check => ({
          employee_id: check.dataset.employee,
          amount_minor: decimal(check.closest(".bank-employee").querySelector("[data-payroll-amount]").value),
        }));
        if (!payload.items.length || payload.items.some(item => !item.amount_minor)) {
          errorPanel.textContent = "Выберите сотрудников и укажите положительные суммы с точностью до копейки.";
          return;
        }
      } else {
        payload.amount_minor = decimal(fields.amount.value);
        if (!payload.amount_minor) {
          fields.amount.setAttribute("aria-invalid", "true");
          fields.amount.focus();
          errorPanel.textContent = "Укажите положительную сумму с точностью до копейки.";
          return;
        }
        fields.amount.removeAttribute("aria-invalid");
        if (kind === "own_transfer") payload.destination_account_id = fields.destination.value;
        else {
          payload.counterparty_id = fields.party.value;
          payload.purpose = fields.purpose.value.trim();
        }
      }
      const signature = JSON.stringify(payload);
      if (attempt?.signature !== signature) attempt = { signature, key: crypto.randomUUID() };
      submit.disabled = true;
      submit.setAttribute("aria-busy", "true");
      submit.textContent = "Готовим предпросмотр…";
      try {
        const payment = await window.vadarodAgent.createBankPayment(payload, attempt.key);
        if (id !== renderId || !form.isConnected) return;
        await window.vadarodScreen.showPayment(payment.id, "Предпросмотр готов", false, payment);
      } catch (error) {
        if (id !== renderId || !form.isConnected) return;
        errorPanel.textContent = error.message;
      } finally {
        submit.disabled = false;
        submit.removeAttribute("aria-busy");
        submit.textContent = "Проверить реквизиты";
      }
    };
    fields.source.focus({ preventScroll: true });
  }

  function csv(filename, rows) {
    const content = rows.map(row => row.map(cell => {
      let text = String(cell ?? "");
      if (typeof cell === "string" && /^[\s]*[=+@-]/.test(text)) text = "'" + text;
      return '"' + text.replaceAll('"', '""') + '"';
    }).join(";")).join("\r\n");
    const url = URL.createObjectURL(new Blob(["\uFEFF", content], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  menuButton.onclick = () => {
    drawer.showModal();
    menuButton.setAttribute("aria-expanded", "true");
  };
  drawer.addEventListener("close", () => menuButton.setAttribute("aria-expanded", "false"));
  document.getElementById("closeDrawer").onclick = () => drawer.close();
  document.getElementById("chat").onclick = () => window.openAgentChat();
  drawer.querySelectorAll("[data-page]").forEach(button => button.onclick = () => navigate(button.dataset.page));

  window.vadarodBank = {
    renderPage,
    refresh,
    currentPage: () => page,
    updateNavigation,
    csv,
  };
  refresh();
}());
