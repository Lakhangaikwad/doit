const assert = require("node:assert/strict");
const test = require("node:test");
require("../choice-match.js");
const { choose, assignment } = globalThis.doitMatch;
const choices = (...labels) => labels.map((label, index) => ({ label, index, type: "combobox" }));

test("exact names win, but a unique close spelling or transposed pair is accepted", () => {
  const names = choices("Fortunate Logistics", "Fortune", "Fortunate");
  assert.equal(choose(names, "fortunate", { words: true }).index, 2);
  assert.equal(choose(choices("Fortunate Logistics • Pune", "Forrest"), "Fortuante", { words: true }).index, 0);
  assert.equal(choose(choices("Pune", "Mumbai"), "Puen").index, 0);
  assert.equal(choose(choices("Pune", "Mumbai"), "Mumbaii").index, 1);
});

test("do not infer short codes, numbers or tied names", () => {
  assert.equal(choose(choices("HO", "HQ"), "HP"), null);
  assert.equal(choose(choices("HO/33"), "HO/32"), null);
  assert.equal(choose(choices("Future Travels", "Future Traders"), "Future", { words: true }), null);
  assert.equal(choose(choices("Consignor", "Consignee"), "consign"), null);
  assert.equal(choose(choices("Pune", "Pune"), "pune"), null);
});

test("simple commands accept both word orders, multi-word labels and misspellings", () => {
  const fields = choices("Consignor", "Consignee", "From (City)");
  for (const [task, fieldIndex, value] of [
    ["Select Fortunate as consignor", 0, "Fortunate"],
    ["Select consigor as Fortunate", 0, "Fortunate"],
    ["Choose Fortunate for consignee", 1, "Fortunate"],
    ["Select From City Puen", 2, "Puen"],
  ]) assert.deepEqual(assignment(task, fields)?.fields, [{ fieldIndex, value }], task);
  for (const task of ["Select Consignee", "Select consignor ABC and submit", "Find consignor ABC", "Select consign ABC"]) {
    assert.equal(assignment(task, fields), null, task);
  }
});

test("mixed Hindi and Marathi dropdown requests preserve the requested name", () => {
  const fields = choices("Consignor", "Consignee");
  for (const [task, fieldIndex, value] of [
    ["Consignor mein Fortunate select karo", 0, "Fortunate"],
    ["Consignee मध्ये Patil Transport select कर", 1, "Patil Transport"],
    ["कंसाइनर में Fortunate सेलेक्ट करो।", 0, "Fortunate"],
  ]) assert.deepEqual(assignment(task, fields)?.fields, [{ fieldIndex, value }]);
  assert.equal(assignment("Consignor mein Fortunate mat select karo", fields), null);
});
