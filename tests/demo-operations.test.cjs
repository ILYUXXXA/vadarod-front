const assert = require("node:assert/strict");
const { test } = require("node:test");
const { chromium } = require("playwright");

const origin = process.env.FRONTEND_URL || "http://127.0.0.1:8124";
const code = process.env.DEMO_TEST_CODE;

test("manual transfer, payroll and supplier from the live bank", async () => {
  assert.ok(code);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE });
  try {
    const page = await browser.newPage({ baseURL: origin, viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(12_000);
    await page.goto(origin);
    await page.getByRole("button", { name: "Войти в демосессию" }).click();
    assert.equal(await page.getByText("Открыть сценарий без сервера").count(), 0);
    await page.locator("#demo-code").fill(code);
    await page.locator("#demo-code").press("Enter");
    await page.locator("#recent-operations li").first().waitFor();
    await page.locator("#agent-chat-content").getByRole("button", { name: "Закрыть чат" }).click();
    await page.locator("#hamb").click();
    assert.deepEqual(await page.locator("#navItems button").allTextContents(), ["Деньги и события", "Расчёты", "Выписка", "Зарплата"]);
    await page.locator("#closeDrawer").click();
    await page.getByRole("button", { name: "Между своими счетами", exact: true }).first().click();
    await page.getByLabel("Сумма, BYN").fill("300");
    await page.getByRole("button", { name: "Проверить реквизиты" }).click();
    await page.getByRole("button", { name: /Подтвердить и отправить/ }).press("Enter");
    await page.getByRole("button", { name: "Открыть зачисление" }).waitFor();
    await page.getByRole("button", { name: "Открыть зачисление" }).click();
    await page.getByRole("button", { name: "Основной", exact: true }).waitFor();
    await page.getByRole("button", { name: "Основной", exact: true }).click();
    await page.getByRole("button", { name: "Открыть документ" }).click();
    await page.getByRole("heading", { name: "Квитанция", exact: true }).waitFor();

    await page.locator("#hamb").click();
    await page.getByRole("button", { name: "Зарплата", exact: true }).click();
    await page.getByText("Заработная плата за 09.2026").waitFor();
    await page.getByRole("button", { name: "Выплатить зарплату", exact: true }).click();
    await page.getByText("Иванова Елена Сергеевна", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Проверить реквизиты" }).click();
    await page.getByRole("button", { name: /Подтвердить и отправить/ }).click();
    await page.getByRole("heading", { name: "Квитанция", exact: true }).waitFor();
    assert.equal(await page.getByText(/Выплачено/).count(), 3);

    await page.locator("#hamb").click();
    await page.getByRole("button", { name: "Расчёты", exact: true }).click();
    await page.getByRole("button", { name: "Оплатить поставщику", exact: true }).click();
    const matches = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname.endsWith("/counterparties") && url.searchParams.get("q") === "Вектор";
    });
    await page.getByLabel("Поиск по названию или УНП").fill("Вектор");
    await matches;
    await page.locator('option[value="party_vector_log"]').waitFor({ state: "attached" });
    assert.equal(await page.locator('select[name="party"] option').count(), 3);
    await page.getByLabel("Получатель", { exact: true }).selectOption("party_vector_log");
    await page.getByLabel("Сумма, BYN").fill("125,50");
    await page.getByLabel("Назначение", { exact: true }).fill("Оплата доставки");
    await page.getByRole("button", { name: "Проверить реквизиты" }).click();
    await page.getByRole("button", { name: /Подтвердить и отправить/ }).click();
    await page.getByRole("heading", { name: "Квитанция", exact: true }).waitFor();
    await page.reload();
    await page.getByText("Оплата доставки", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Оплата доставки", exact: true }).click();
    await page.getByRole("button", { name: "Открыть документ" }).click();
    await page.getByText("Вектор Логистика", { exact: true }).waitFor();
    await page.locator("#hamb").click();
    await page.locator('#navItems [data-page="statement"]').click();
    const csv = page.waitForEvent("download");
    await page.getByRole("button", { name: "Скачать загруженные строки CSV" }).click();
    assert.equal((await csv).suggestedFilename(), "vypiska.csv");
    await page.locator('[data-screen-agent="chat"]').click();
    await page.getByRole("button", { name: "Настройки общения" }).click();
    await page.getByRole("button", { name: "Выйти из демосессии" }).click();
    await page.getByRole("button", { name: "Войти в демосессию" }).waitFor();
  } finally {
    await browser.close();
  }
});

test("agent prepares all three operations and handles unavailable currency exchange", async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE });
  try {
    const page = await browser.newPage({ baseURL: origin, viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(55_000);
    await page.goto(origin);
    await page.getByRole("button", { name: "Войти в демосессию" }).click();
    await page.locator("#demo-code").fill(code);
    await page.locator("#demo-code").press("Enter");
    const composer = page.locator("#composer-text");
    const send = async text => {
      await composer.fill(text);
      await composer.press("Enter");
    };
    for (const [command, label, amount] of [
      ["Переведи 300 рублей с основного на резервный", "Перевод между своими счетами", 30_000],
      ["Подготовь зарплату всем за декабрь с основного счёта", "Зарплатная ведомость", 285_000],
      ["Повтори последний платёж Альфе", "Платёжное поручение", 84_050],
    ]) {
      await send(command);
      await page.getByRole("heading", { name: label, exact: true }).waitFor();
      const confirmation = page.locator('[data-payment-decision="confirm"]');
      const paymentId = await confirmation.getAttribute("data-payment-id");
      const preview = await page.request.get("/api/v2/payments/" + paymentId);
      assert.equal((await preview.json()).amount_minor, amount);
      await confirmation.click();
      await page.getByRole("heading", { name: "Квитанция", exact: true }).waitFor();
      await page.waitForFunction(() => !window.vadarodAgent.getActiveRun());
    }
    await send("Купи 100 долларов");
    await page.getByText(/Обмен валют в демо недоступен/).waitFor();
  } finally {
    await browser.close();
  }
});
