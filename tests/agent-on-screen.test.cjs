const assert = require("node:assert/strict");
const { mkdir, mkdtemp, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { before, after, test } = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");
const { chromium } = require("playwright");

const origin = process.env.FRONTEND_URL || "http://127.0.0.1:8124";
const code = process.env.DEMO_TEST_CODE;
let browser;

before(async () => {
  assert.ok(code, "DEMO_TEST_CODE must point to a synthetic demo session.");
  browser = await chromium.launch({
    executablePath: process.env.CHROME_EXECUTABLE || undefined,
  });
});
after(async () => { await browser?.close(); });

async function login(t, viewport) {
  const context = await browser.newContext({ baseURL: origin, viewport, reducedMotion: "reduce" });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(35_000);
  await page.goto(origin);
  await page.locator("#chat").click();
  await page.locator("#demo-code").fill(code);
  await page.locator("#demo-code").press("Enter");
  await page.locator("#composer-text").waitFor();
  return page;
}

async function command(page, text) {
  const received = page.waitForResponse(response =>
    response.request().method() === "POST" && /\/api\/v2\/chats\/[^/]+\/messages$/.test(response.url()));
  await page.locator("#composer-text").fill(text);
  await page.locator("#composer-text").press("Enter");
  const response = await received;
  assert.equal(response.status(), 202, await response.text());
  return response.json();
}

async function runState(page, runId, status) {
  const deadline = Date.now() + 35_000;
  let state;
  do {
    const response = await page.request.get("/api/v2/runs/" + runId);
    state = await response.json();
    assert.ok(response.ok(), JSON.stringify(state));
    if (state.status === status) return state;
    await delay(250);
  } while (Date.now() < deadline);
  assert.fail("Expected " + status + ", got " + JSON.stringify(state));
}

async function fitsViewport(page, selector) {
  await page.locator(selector).evaluate(node => node.scrollIntoView({ block: "center" }));
  const box = await page.locator(selector).boundingBox();
  const width = await page.evaluate(() => innerWidth);
  assert.ok(box && box.x >= -1 && box.x + box.width <= width + 1,
    selector + " overflows: " + JSON.stringify(box));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}

async function verifyPaymentAt200Percent(t, page, paymentId) {
  const userData = await mkdtemp(join(tmpdir(), "vadarod-zoom-"));
  t.after(() => rm(userData, { recursive: true, force: true }));
  await mkdir(join(userData, "Default"));
  const zoomLevel = Math.log(2) / Math.log(1.2);
  await writeFile(join(userData, "Default", "Preferences"), JSON.stringify({
    partition: { default_zoom_level: { x: zoomLevel } },
  }));
  const context = await chromium.launchPersistentContext(userData, {
    executablePath: process.env.CHROME_EXECUTABLE || undefined,
    viewport: null,
    args: ["--window-size=720,850"],
  });
  try {
    await context.addCookies(await page.context().cookies());
    const zoomed = context.pages()[0];
    await zoomed.goto(origin);
    await zoomed.locator('[data-screen-agent="chat"]').click();
    await zoomed.locator('[data-action="open-payment-screen"][data-payment="' + paymentId + '"]').last().click();
    assert.deepEqual(await zoomed.evaluate(() => [devicePixelRatio, innerWidth]), [2, 360]);
    await fitsViewport(zoomed, ".screen-payment-card");
    await fitsViewport(zoomed, '[data-payment-decision="confirm"]');
  } finally {
    await context.close();
  }
}

test("live search, manual navigation, disabled following, and history", async t => {
  const page = await login(t, { width: 1440, height: 900 });
  const found = page.locator('[data-screen-transaction="tx_alpha_last"].agent-focus-target');
  const first = await command(page, "Найди последний платёж Альфе");
  await found.waitFor();
  await runState(page, first.run_id, "completed");
  assert.equal(await page.locator(".agent-screen-cursor.visible").count(), 1);
  const movement = await found.evaluate(async row => {
    const cursor = row.querySelector(".agent-screen-cursor.parked");
    const cursorTop = cursor.getBoundingClientRect().top;
    const rowTop = row.getBoundingClientRect().top;
    const surface = document.querySelector("#app");
    surface.style.minHeight = "160vh";
    window.scrollBy({ top: 100, behavior: "instant" });
    await new Promise(resolve => requestAnimationFrame(resolve));
    const rowDelta = row.getBoundingClientRect().top - rowTop;
    const cursorDelta = cursor.getBoundingClientRect().top - cursorTop;
    surface.style.removeProperty("min-height");
    return { rowDelta, cursorDelta };
  });
  assert.ok(movement.rowDelta < -20);
  assert.ok(Math.abs(movement.cursorDelta - movement.rowDelta) < 1);

  await page.locator("#hamb").click();
  await page.locator('#drawer [data-page="calculations"]').click();
  await page.locator('[data-screen-agent="resume"]').click();
  await found.waitFor();

  await page.locator('[data-action="toggle-follow"]').click();
  await page.waitForFunction(() => !window.vadarodAgent.followAgentEnabled());
  await page.locator("#hamb").click();
  await page.locator('#drawer [data-page="calculations"]').click();
  await page.waitForFunction(() => !window.vadarodAgent.getActiveRun());
  const second = await command(page, "Найди последний платёж Альфе");
  await runState(page, second.run_id, "completed");
  await page.waitForFunction(() => !window.vadarodAgent.getActiveRun());
  assert.equal(await found.count(), 0);
  assert.equal(await page.locator(".agent-screen-cursor.visible").count(), 0);
  await page.locator('[data-action="show-screen"][data-run="' + second.run_id + '"]').last().click();
  await found.waitFor();
  await page.reload();
  await page.locator('[data-screen-agent="chat"]').click();
  await page.locator("#composer-text").waitFor();
  assert.equal(await found.count(), 0);
  assert.equal(await page.locator(".agent-screen-cursor.visible").count(), 0);
});

test("UI hints are queued and bank reads recover from empty results, 404, and 500", async t => {
  const page = await login(t, { width: 1440, height: 900 });
  const statement = "**/api/v2/accounts/acc_main/transactions?**";
  const emptyHint = { action: "open_statement", account_id: "acc_main", from: "2026-10-01", to: "2026-10-02" };
  const transactionHint = { action: "highlight_transaction", transaction_id: "tx_alpha_last" };
  const focused = page.locator('[data-screen-transaction="tx_alpha_last"].agent-focus-target');
  const empty = page.getByText("Операции не найдены", { exact: true });

  const address = page.waitForRequest(statement);
  const transactionRead = page.waitForRequest("**/api/v2/transactions/tx_alpha_last");
  await page.evaluate(({ emptyHint, transactionHint }) => {
    window.vadarodScreen.applyUi(emptyHint, { runId: "test-queue" });
    window.vadarodScreen.applyUi(transactionHint, { runId: "test-queue" });
  }, { emptyHint, transactionHint });
  const params = new URL((await address).url()).searchParams;
  assert.equal(params.get("from"), emptyHint.from);
  assert.equal(params.get("to"), emptyHint.to);
  await transactionRead;
  await focused.waitFor();
  await page.setViewportSize({ width: 390, height: 760 });
  await page.locator('[data-action="close-chat"]').click();
  await fitsViewport(page, ".screen-table-wrap");
  assert.ok(await page.locator(".screen-table-wrap").evaluate(node => node.scrollWidth > node.clientWidth));

  await page.evaluate(hint => window.vadarodScreen.applyUi(hint, { runId: "test-empty" }), emptyHint);
  await empty.waitFor();
  await page.evaluate(() => window.vadarodScreen.openSource("transaction", "tx_missing"));
  await page.getByText("Данные не найдены в этой демосессии.").waitFor();

  await page.route(statement, route => route.fulfill({
    status: 500,
    json: { message: "Тестовый сбой банковского API" },
  }), { times: 1 });
  await page.evaluate(hint => window.vadarodScreen.applyUi(hint, {}, true), emptyHint);
  await page.getByText("Тестовый сбой банковского API").waitFor();
  await page.getByRole("button", { name: "Повторить", exact: true }).click();
  await empty.waitFor();

  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  await page.route(statement, async route => {
    await delayed;
    await route.continue().catch(() => {});
  }, { times: 1 });
  const started = page.waitForRequest(statement);
  await page.evaluate(hint => window.vadarodScreen.applyUi(hint, {}, true), emptyHint);
  await started;
  try {
    await page.locator("#hamb").click();
    await page.locator('#drawer [data-page="calculations"]').click();
  } finally {
    release();
  }
  await page.getByRole("button", { name: "Вернуться к действиям" }).waitFor();
  assert.equal(await empty.count(), 0);
});

test("mobile stop controls, pending draft survival, and explicit decision", async t => {
  const page = await login(t, { width: 668, height: 760 });
  const close = page.locator('[data-action="close-chat"]');
  const bankStop = page.locator('[data-screen-agent="stop"]');
  const chatStop = page.locator('[data-action="stop-run"]');
  const draft = await command(page, "Повтори последний платёж Альфе");
  const waiting = await runState(page, draft.run_id, "waiting_confirmation");
  assert.equal(await page.locator("#bankAgent [data-decision], .agent-chat-shell [data-decision]").count(), 0);
  await chatStop.click();
  await runState(page, draft.run_id, "cancelled");
  const original = await (await page.request.get("/api/v2/payments/" + waiting.payment_id)).json();
  assert.equal(original.status, "pending_confirmation");

  const next = await command(page, "Повтори последний платёж Альфе");
  await close.click();
  await bankStop.waitFor();
  await bankStop.click();
  await runState(page, next.run_id, "cancelled");
  await bankStop.waitFor({ state: "hidden" });
  assert.match(await page.locator("#screen-agent-label").innerText(), /остановлен/);

  await page.locator('[data-screen-agent="chat"]').click();
  const openDraft = page.locator('[data-action="open-payment-screen"][data-payment="' + original.id + '"]');
  await openDraft.last().waitFor();
  await page.setViewportSize({ width: 360, height: 780 });
  await fitsViewport(page, "#composer-text");
  await openDraft.last().click();
  const confirm = '[data-payment-decision="confirm"]';
  await page.locator(confirm).waitFor();
  for (const viewport of [
    { width: 360, height: 780 }, { width: 390, height: 844 }, { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(viewport);
    await fitsViewport(page, ".screen-payment-card");
    await fitsViewport(page, confirm);
    await fitsViewport(page, "#screen-agent-bar");
  }
  await verifyPaymentAt200Percent(t, page, original.id);

  const decision = page.waitForRequest(request => request.url().endsWith("/payments/" + original.id + "/decisions"));
  await page.locator(confirm).focus();
  await page.keyboard.press("Enter");
  assert.deepEqual((await decision).postDataJSON(), { decision: "confirm", version: original.version });
  await page.locator("[data-screen-target=payment-status]").filter({ hasText: "Исполнен" }).waitFor();
  const executed = await (await page.request.get("/api/v2/payments/" + original.id)).json();
  assert.equal(executed.id, original.id);
  assert.equal(executed.version, original.version);
  assert.ok(executed.revision > original.revision);
  assert.equal(executed.receipt.ledger_after_minor, 1_898_950);
  await page.locator('[data-screen-agent="chat"]').click();
  await page.locator('.payment-card[data-payment="' + original.id + '"]').filter({ hasText: "Исполнен" }).first().waitFor();

  const another = await command(page, "Повтори последний платёж Альфе");
  const pending = await runState(page, another.run_id, "waiting_confirmation");
  await page.locator('[data-action="open-payment-screen"][data-payment="' + pending.payment_id + '"]').last().click();
  const reject = page.waitForRequest(request => request.url().endsWith("/payments/" + pending.payment_id + "/decisions"));
  await page.locator('[data-payment-decision="cancel"]').click();
  assert.deepEqual((await reject).postDataJSON(), { decision: "cancel", version: 1 });
  await page.locator("[data-screen-target=payment-status]").filter({ hasText: "Отменён" }).waitFor();
  const rejected = await (await page.request.get("/api/v2/payments/" + pending.payment_id)).json();
  assert.equal(rejected.status, "cancelled");
  assert.equal(rejected.receipt, null);
});

test("agent navigates to payroll and highlights matching employees", async t => {
  const page = await login(t, { width: 1440, height: 900 });
  const marked = target => page.locator('[data-screen-target="' + target + '"].agent-focus-target .agent-screen-cursor.parked');
  const open = await command(page, "Открой раздел «Зарплата»");
  await page.getByRole("heading", { name: "Зарплата", exact: true }).waitFor();
  await marked("payroll-directory").waitFor();
  await runState(page, open.run_id, "completed");
  await page.waitForFunction(() => !window.vadarodAgent.getActiveRun());

  const ivanova = await command(page, "Наведи курсор на сотрудницу Иванову");
  await marked("employee:emp_ivanova").waitFor();
  assert.equal((await runState(page, ivanova.run_id, "completed")).payment_id, null);
  await page.waitForFunction(() => !window.vadarodAgent.getActiveRun());

  // A shorter command uses the agent's usual model path and the same payroll directory tool.
  const kim = await command(page, "Подсвети Кима в разделе «Зарплата»");
  await marked("employee:emp_kim").waitFor();
  assert.equal((await runState(page, kim.run_id, "completed")).payment_id, null);
  assert.equal(await marked("employee:emp_ivanova").count(), 0);
  assert.equal(await page.locator("[data-payment-decision], [data-employee]").count(), 0);
});
