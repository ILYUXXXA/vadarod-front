const protectedLabel = /подпис|печат|штамп|завер|утверж|согласован|инициал|sign(?:ature|atory|ed|ing)?\b|\binitials?\b|\bstamp\b|\bseal\b|\bapprov\w*/iu;
const maxPixels = 5_000_000;

function intersects(a, b) {
  return Math.min(a[2], b[2]) > Math.max(a[0], b[0]) &&
    Math.min(a[3], b[3]) > Math.max(a[1], b[1]);
}

export function safePlacement(bounds, protectedBoxes, occupied = []) {
  return bounds.length === 4 && bounds.every(value => Number.isFinite(value) && value >= 0 && value <= 1000) &&
    bounds[2] > bounds[0] && bounds[3] > bounds[1] &&
    ![...protectedBoxes, ...occupied].some(other => intersects(bounds, other));
}

function makeCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width);
  canvas.height = Math.ceil(height);
  return canvas;
}

async function loadImage(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, Math.sqrt(maxPixels / (image.naturalWidth * image.naturalHeight)));
    const canvas = makeCanvas(image.naturalWidth * scale, image.naturalHeight * scale);
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally { URL.revokeObjectURL(url); }
}

async function loadPdf(blob) {
  const pdfjs = await import("./assets/vendor/pdfjs/pdf.min.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("./assets/vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
  const task = pdfjs.getDocument({data: await blob.arrayBuffer(), isEvalSupported: false, useWasm: false});
  try { return await task.promise; }
  catch (error) { await task.destroy(); throw error; }
}

export function pdfPreset(annotations, viewport, plan) {
  const fields = [];
  const protectedBoxes = [];
  const values = new Map(plan.fields.map(field => [field.field_name, field.value]));
  for (const widget of annotations) {
    if (widget.subtype !== "Widget" || !widget.rect) continue;
    const rect = viewport.convertToViewportRectangle(widget.rect);
    const bounds = [
      Math.min(rect[0], rect[2]) / viewport.width * 1000,
      Math.min(rect[1], rect[3]) / viewport.height * 1000,
      Math.max(rect[0], rect[2]) / viewport.width * 1000,
      Math.max(rect[1], rect[3]) / viewport.height * 1000
    ];
    const label = widget.fieldName || "";
    if (widget.fieldType !== "Tx" || widget.readOnly || widget.fieldValue ||
        protectedLabel.test(label + " " + (widget.alternativeText || ""))) {
      protectedBoxes.push(bounds);
      continue;
    }
    if (values.has(label)) fields.push({label, value: values.get(label), box: bounds});
  }
  return {fields, protectedBoxes};
}

function drawValue(ctx, field, width, height) {
  const [x1, y1, x2, y2] = field.box;
  const x = x1 * width / 1000;
  const y = y1 * height / 1000;
  const boxWidth = (x2 - x1) * width / 1000;
  const boxHeight = (y2 - y1) * height / 1000;
  const padding = Math.min(6, boxHeight / 7, boxWidth / 8);
  const maxWidth = boxWidth - padding * 2;
  const minimum = 0.008 * width;
  let size = Math.min(boxHeight * .68, width * .035);
  const value = field.value.replace(/\s+/gu, " ").trim();
  if (!value) return true;
  do {
    ctx.font = size + "px Arial, sans-serif";
    if (ctx.measureText(value).width <= maxWidth) {
      ctx.fillStyle = "#182226";
      ctx.textBaseline = "middle";
      ctx.fillText(value, x + padding, y + boxHeight / 2);
      return true;
    }
    size -= .5;
  } while (size >= minimum);
  return false;
}

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, fn, className = "btn") {
  const node = el("button", label, className);
  node.type = "button";
  node.onclick = fn;
  return node;
}

export async function showFormPreview(container, plan, attachmentUrl) {
  const dialog = el("dialog", "", "form-fill-dialog");
  dialog.setAttribute("aria-label", "Проверка заполненного бланка");
  const heading = el("h2", "Проверьте бланк");
  const close = button("Закрыть", () => dialog.close());
  const header = el("header", "", "form-preview-header");
  header.append(heading, close);
  const body = el("div", "", "form-preview-body");
  const status = el("p", "Загружаем исходный файл…");
  status.setAttribute("role", "status");
  const canvas = makeCanvas(1, 1);
  canvas.setAttribute("aria-label", "Предпросмотр страницы");
  canvas.hidden = true;
  const controls = el("div", "", "form-preview-fields");
  const pagination = el("div", "", "card-actions");
  const download = button("Скачать PNG", downloadPage, "btn primary");
  download.disabled = true;
  const actions = el("footer", "", "form-preview-actions");
  actions.append(pagination, download);
  body.append(status, canvas, controls);
  dialog.append(header, body, actions);
  // Keep the modal outside the replaceable chat markup while SSE updates arrive.
  container.append(dialog);
  dialog.showModal();
  close.focus();

  let pdf;
  let base;
  let fields = [];
  let protectedBoxes = [];
  let pageNumber = 1;
  let pageCount = 1;
  const drafts = new Map();
  dialog.addEventListener("close", () => {
    if (pdf) void pdf.destroy();
    dialog.remove();
  }, {once: true});

  const previous = button("Предыдущая", () => openPage(pageNumber - 1));
  const next = button("Следующая", () => openPage(pageNumber + 1));
  const pageLabel = el("span");
  pagination.append(previous, pageLabel, next);
  pagination.hidden = true;

  function redraw() {
    const ctx = canvas.getContext("2d");
    ctx.drawImage(base, 0, 0);
    const occupied = [];
    let count = 0;
    for (const field of fields) {
      const blank = !field.value.trim();
      const allowed = safePlacement(field.box, protectedBoxes, occupied);
      const fits = allowed && drawValue(ctx, field, canvas.width, canvas.height);
      field.status.textContent = blank ? "Поле пропущено" : fits ? "" : allowed ?
        "Значение не помещается. Сократите текст или пропустите поле." :
        "Позиция пересекается с другим полем или защищённой областью.";
      if (fits && !blank) { occupied.push(field.box); count++; }
    }
    status.textContent = count ? "Проверьте текст и его положение. Пустые поля будут пропущены." :
      "На этой странице нет значений для записи.";
    download.disabled = count === 0;
  }

  function showFields() {
    controls.replaceChildren();
    for (const field of fields) {
      const row = el("div", "", "form-preview-field");
      const label = el("label", field.label, "field");
      const input = el("input");
      input.type = "text";
      input.maxLength = 320;
      input.value = field.value;
      input.oninput = () => { field.value = input.value; redraw(); };
      label.append(input);
      field.status = el("span", "", "muted");
      field.status.setAttribute("role", "status");
      row.append(label, field.status);
      if (!pdf) {
        const move = el("div", "", "card-actions");
        for (const [title, arrow, dx, dy] of [
          ["Влево", "←", -3, 0], ["Вправо", "→", 3, 0],
          ["Вверх", "↑", 0, -3], ["Вниз", "↓", 0, 3]
        ]) {
          const control = button(arrow, () => {
            const moved = field.box.map((coordinate, index) => coordinate + (index % 2 ? dy : dx));
            const occupied = fields.filter(other => other !== field && other.value.trim()).map(other => other.box);
            if (safePlacement(moved, protectedBoxes, occupied)) {
              field.box = moved;
              redraw();
            } else field.status.textContent = "В этом направлении поле выходит за допустимую область.";
          }, "btn small");
          control.setAttribute("aria-label", title + ": " + field.label);
          move.append(control);
        }
        row.append(move);
      }
      controls.append(row);
    }
  }

  async function openPage(index) {
    if (index < 1 || index > pageCount) return;
    previous.disabled = next.disabled = download.disabled = true;
    status.textContent = "Готовим страницу…";
    canvas.hidden = true;
    controls.replaceChildren();
    try {
      if (pdf) {
        const page = await pdf.getPage(index);
        const initial = page.getViewport({scale: 1});
        const scale = Math.min(2, Math.sqrt(maxPixels / (initial.width * initial.height)));
        const viewport = page.getViewport({scale});
        const annotations = await page.getAnnotations({intent: "display"});
        const preset = pdfPreset(annotations, viewport, plan);
        base = makeCanvas(viewport.width, viewport.height);
        await page.render({canvas: base, viewport}).promise;
        protectedBoxes = preset.protectedBoxes;
        fields = drafts.get(index) || preset.fields.filter(field => safePlacement(field.box, protectedBoxes));
      } else {
        protectedBoxes = plan.protected_boxes || [];
        fields = plan.fields.filter(field => !protectedLabel.test(field.label) &&
          safePlacement(field.box, protectedBoxes)).map(field => ({...field, box: [...field.box]}));
      }
      if (!dialog.open) return;
      drafts.set(index, fields);
      pageNumber = index;
      canvas.width = base.width;
      canvas.height = base.height;
      canvas.hidden = false;
      pageLabel.textContent = String(index) + " / " + pageCount;
      previous.disabled = index === 1;
      next.disabled = index === pageCount;
      showFields();
      redraw();
    } catch (error) {
      if (dialog.open) {
        status.textContent = error.message || "Не удалось отобразить страницу.";
        previous.disabled = index === 1;
        next.disabled = index === pageCount;
      }
    }
  }

  function downloadPage() {
    const filename = plan.name.replace(/\.[^.]+$/, "") + "-filled" + (pageCount > 1 ? "-" + pageNumber : "") + ".png";
    const snapshot = makeCanvas(canvas.width, canvas.height);
    snapshot.getContext("2d").drawImage(canvas, 0, 0);
    snapshot.toBlob(blob => {
      snapshot.width = snapshot.height = 1;
      if (!blob) { status.textContent = "Не удалось сохранить PNG."; return; }
      const url = URL.createObjectURL(blob);
      const link = el("a");
      link.href = url;
      link.download = filename;
      dialog.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, "image/png");
  }

  try {
    const response = await fetch(attachmentUrl, {credentials: "same-origin", cache: "no-store"});
    if (!response.ok) throw new Error("Не удалось загрузить исходный файл.");
    const blob = await response.blob();
    if (!dialog.open) return;
    if (plan.media_type === "application/pdf") {
      pdf = await loadPdf(blob);
      if (!dialog.open) { await pdf.destroy(); return; }
      pageCount = pdf.numPages;
      pagination.hidden = pageCount === 1;
    } else base = await loadImage(blob);
    await openPage(1);
  } catch (error) {
    if (dialog.open) status.textContent = error.message || "Не удалось открыть бланк.";
  }
}
