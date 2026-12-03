/* global describe, test, expect */
/**
 * activeProduct tool fix D3 (#12065, 2026-12-03):
 *   - eventModeBranch: the current product's mode (deliverymode = products.mode, participantmode.js:49) is
 *     Event Mode or Installation Event Mode
 *   - lastCompletedProduct: latest completed product by statusdates.completed (journeyPlanning rule), so the
 *     no-active-product branch has the name and completion date in one tool
 * Pure projection only. No real project is touched.
 */
const { installFirebaseMocks, requireFresh, ts } = require("./helpers/fake-firestore");
installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-11-17T06:00:00.000Z");
const AP = () => requireFresh("tools/activeProduct");
const psp = (id, o = {}) => ({ id, profileid: "P1", productref: ref(`products/${id}`), deliverymode: "Priority Mode", status: "ongoing", ...o });
const names = new Map([
  ["products/ba", { product: "Business Accelerator" }],
  ["products/bt", { product: "Breakthrough" }],
  ["products/ai", { product: "Disruptive AI Engineering" }],
]);
const run = (psps) => AP().project({ pmd: {}, names, deliverables: [], requests: [], psps }, { now: NOW }).data;

describe("lastCompletedProduct (D3)", () => {
  test("ticket scenario: no active product -> latest completed named in summary and headline (IST day)", () => {
    const d = run([
      psp("bt", { status: "completed", statusdate: { initiated: ts("2026-01-05T04:00:00Z"), completed: ts("2026-03-01T10:00:00Z") } }),
      psp("ba", { status: "completed", deliverymode: "Event Mode", statusdate: { completed: ts("2026-10-31T20:00:00Z") } }),
    ]);
    expect(d.summary.lastCompletedProduct).toEqual({ participantproductid: "ba", productname: "Business Accelerator", deliverymode: "Event Mode", completedAt: "2026-10-31T20:00:00.000Z" });
    expect(d.summary.headline).toMatch(/^All products completed · last completed Business Accelerator on 2026-11-01 · /);
    expect(d.summary.eventModeBranch).toBe(false);
  });

  test("missing / single-timestamp statusdate: undated sorts last; a lone timestamp counts", () => {
    const d = run([
      psp("bt", { status: "completed" }),
      psp("ai", { status: "completed", statusdate: ts("2026-06-01T04:00:00Z") }),
    ]);
    expect(d.summary.lastCompletedProduct).toMatchObject({ participantproductid: "ai", completedAt: "2026-06-01T04:00:00.000Z" });
    expect(run([psp("bt", { status: "completed" })]).summary.lastCompletedProduct).toMatchObject({ participantproductid: "bt", completedAt: null });
    expect(run([psp("bt", { status: "completed" })]).summary.headline).toMatch(/last completed Breakthrough · /);
  });

  test("none completed -> null; headline unchanged for an active product", () => {
    const d = run([psp("bt")]);
    expect(d.summary.lastCompletedProduct).toBeNull();
    expect(d.summary.headline).not.toContain("last completed");
  });
});

describe("eventModeBranch (D3)", () => {
  test.each([["Event Mode", true], ["Installation Event Mode", true], ["Priority Mode", false], [null, false]])("current product mode %s -> %s", (mode, want) => {
    expect(run([psp("ba", { deliverymode: mode })]).summary.eventModeBranch).toBe(want);
  });
  test("only the CURRENT product decides (a completed event-mode product does not)", () => {
    const d = run([psp("ba", { status: "completed", deliverymode: "Event Mode" }), psp("bt", { deliverymode: "Priority Mode" })]);
    expect(d.summary.eventModeBranch).toBe(false);
    expect(d.summary.lastCompletedProduct.participantproductid).toBe("ba");
  });
});
