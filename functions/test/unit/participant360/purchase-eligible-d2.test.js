/* global describe, test, expect */
/**
 * purchase tool fix D2 (#12065, 2026-12-03): each eligible add-on carries the delivery facts its products doc stores
 * (Product Designer dialog-add-product.component.ts:262-283) — mode, startsAtEvent (Event Mode / Installation Event
 * Mode), deliveryplanning, selfbooking, unlimited, deliverytypeIds. No goal / duration exists in the data
 * (goalAndDurationInData: false). Pure projection only. No real project is touched.
 */
const { installFirebaseMocks, requireFresh } = require("./helpers/fake-firestore");
installFirebaseMocks();

const ref = (p) => ({ path: p, id: p.split("/").pop() });
const NOW = new Date("2026-11-17T06:00:00.000Z");
const PU = () => requireFresh("tools/purchase");
const catalog = {
  journeys: [{ id: "bigc", journey: "B!G Continuity", addonproducts: ["Business Accelerator", "Disruptive AI Engineering for Entrepreneurs & Engineers", "Coaching Pack"] }],
  products: [
    { id: "ba", product: "Business Accelerator", mode: "Event Mode", deliverytype: [ref("delivery type/live"), ref("delivery type/online")], deliveryplanning: "monthly", selfbooking: false, unlimited: false },
    { id: "ai", product: "Disruptive AI Engineering for Entrepreneurs & Engineers", mode: "Installation Event Mode", deliverytype: null, selfbooking: true },
    { id: "cp", product: "Coaching Pack", mode: "Priority Mode", selfbooking: "yes", unlimited: true },
  ],
};

describe("productFactsOf", () => {
  test("null product -> null; strings are not booleans", () => {
    expect(PU().productFactsOf(null)).toBeNull();
    expect(PU().productFactsOf({ selfbooking: "yes", unlimited: 1 })).toMatchObject({ selfbooking: null, unlimited: null, mode: null, startsAtEvent: null, deliverytypeIds: [] });
  });
});

describe("eligible add-ons (D2)", () => {
  test("ticket scenario: B!G Continuity add-ons with how each is delivered", () => {
    const e = PU().project({ pmd: { activejourney: "bigc" }, psps: [], catalog }, { now: NOW }).data.summary.eligibleProducts;
    expect(e.addons.map((a) => [a.productid, a.product])).toEqual([
      ["ba", { mode: "Event Mode", startsAtEvent: true, deliveryplanning: "monthly", selfbooking: false, unlimited: false, deliverytypeIds: ["live", "online"] }],
      ["ai", { mode: "Installation Event Mode", startsAtEvent: true, deliveryplanning: null, selfbooking: true, unlimited: null, deliverytypeIds: [] }],
      ["cp", { mode: "Priority Mode", startsAtEvent: false, deliveryplanning: null, selfbooking: null, unlimited: true, deliverytypeIds: [] }],
    ]);
    expect(e.goalAndDurationInData).toBe(false);
  });

  test("regression: notYetHeld / alreadyHeld unchanged; unmatched add-on has product null", () => {
    const cat = { ...catalog, journeys: [{ ...catalog.journeys[0], addonproducts: ["Business Accelerator", "Typo"] }] };
    const e = PU().project({ pmd: { activejourney: "bigc" }, psps: [{ productref: ref("products/ba"), status: "ongoing" }], catalog: cat }, { now: NOW }).data.summary.eligibleProducts;
    expect(e.addons).toEqual([
      expect.objectContaining({ name: "Business Accelerator", alreadyHeld: true, status: "ongoing" }),
      expect.objectContaining({ name: "Typo", productid: null, product: null }),
    ]);
    expect(e.notYetHeld).toEqual(["Typo"]);
  });
});
