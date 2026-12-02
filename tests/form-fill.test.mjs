import assert from "node:assert/strict";
import test from "node:test";

import {pdfPreset, safePlacement} from "../form-fill.mjs";

test("safePlacement accepts a free field and rejects protected or occupied areas", () => {
  assert.equal(safePlacement([100, 100, 300, 140], []), true);
  assert.equal(safePlacement([100, 100, 300, 140], [[200, 120, 250, 160]]), false);
  assert.equal(safePlacement([100, 100, 300, 140], [], [[290, 130, 400, 170]]), false);
  assert.equal(safePlacement([300, 100, 100, 140], []), false);
});

test("pdfPreset maps only blank text widgets offered by the backend", () => {
  const viewport = {
    width: 600,
    height: 420,
    convertToViewportRectangle(rect) {
      return [rect[0], 420 - rect[3], rect[2], 420 - rect[1]];
    }
  };
  const annotations = [
    {subtype: "Widget", fieldType: "Tx", fieldName: "Company", rect: [60, 200, 300, 230]},
    {subtype: "Widget", fieldType: "Tx", fieldName: "City", rect: [60, 150, 300, 180]},
    {subtype: "Widget", fieldType: "Sig", fieldName: "Signature", rect: [60, 100, 300, 130]},
    {
      subtype: "Widget",
      fieldType: "Tx",
      fieldName: "Filled",
      fieldValue: "Already supplied",
      rect: [60, 50, 300, 80]
    }
  ];
  const plan = {
    fields: [
      {field_name: "Company", value: "ООО Тестовая"},
      {field_name: "City", value: "Минск"},
      {field_name: "Signature", value: "Не должен попасть"},
      {field_name: "Filled", value: "Не должен попасть"}
    ]
  };

  const preset = pdfPreset(annotations, viewport, plan);
  assert.deepEqual(
    preset.fields.map(field => [field.label, field.value]),
    [["Company", "ООО Тестовая"], ["City", "Минск"]]
  );
  assert.equal(preset.protectedBoxes.length, 2);
});
