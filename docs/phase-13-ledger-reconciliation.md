# Phase 13 inventory and supplier ledger verification

## Scope

Verified inventory stock caches against the append-only `stock_movements` ledger and supplier purchase/return flows on a fresh disposable PostgreSQL 16 database. The check used unique local fixtures and did not touch the browser QA database or production.

## Evidence

- `test/inventory.integration-spec.ts`: 13 tests passed. Coverage includes reservations, concurrent last-unit sales, quarantine and release, shortage cost reconciliation, recipes, duplicate movement protection, cross-shop boundaries, immutable movement history, model/shop shortage overrides, zero availability through the daily reset, pauses, restock, and barcode/PLU scope.
- `test/suppliers.integration-spec.ts`: 4 tests passed. Coverage includes purchase receipts, unnamed cash purchases, supplier credits and payments, claims, partial handovers, replacement receipts, refunds, credits, rejected claims, tenant isolation, and POS supplier-claim intake.
- `test/reporting.repository.integration-spec.ts`: 1 test passed. It covers pending and rejected POS-linked claims plus a rejected direct supplier claim.
- `test/cross-channel-recipe-race.e2e-spec.ts`: 1 HTTP test passed. An online recipe order and POS recipe sale raced for the last shared ingredient; one won. After a higher-cost receipt, the next sale snapshotted the new cost, the prior snapshot stayed unchanged, and the ledger recorded exactly two sale movements.
- Supplier reconciliation coverage runs two receipts concurrently for the same supplier and product, then compares cached `on_hand`, `reserved`, `pending_return`, and `value_minor` with sums of `quantity_delta`, `reserved_delta`, `pending_delta`, and `value_delta_minor` in `stock_movements`.
- Measured stock coverage converts two 500 g packs to 1,000 g base units, receives that quantity, and compares the cached quantity and value to the corresponding ledger totals.
- The real `SchedulerService.resetOutOfStockForNewKarachiDay()` method clears the product `is_out_of_stock` flag in the inventory integration. The same zero-stock item remains at available `0`; a temporary pause stays active until its time passes, an indefinite pause stays active until cleared, and release plus restock restores availability from the ledger.
- Identifier coverage accepts the same barcode and PLU in different shops, and rejects duplicates within one shop.
- POS supplier-claim intake is transaction-aware and idempotent by POS return line. It validates the source shop, product, `supplier_claim` disposition, restock state, quantity, and cost snapshot, links the POS line to the supplier claim for reporting, and posts one quarantine movement without a second stock receipt.
- Rejected supplier settlements enter additional COGS once, on the settlement date, at the allocated claim cost. The reporting integration covers both direct claims and POS-linked claims; customer-return cost reversal remains separate, and quarantine or handover movements are not counted as another loss.
- Scoped ESLint passed for `src/modules/inventory`, `src/modules/suppliers`, and the two integration specs.

## Result

No inventory or supplier ledger/cache mismatch reproduced. Concurrent receipts serialized successfully, and the inventory value cache increased by the exact receipt costs while remaining equal to its movement ledger. Supplier claim handover and replacement flows preserved the inventory cache reconciliation.

The disposable database container was removed after the checks. No commits or deployment were made.

## Acceptance mapping

| ID | Evidence in this checkout | Remaining boundary |
| --- | --- | --- |
| L03 | Supplier integration covers concurrent receipts, base-unit conversion, weighted value changes, and purchase/return history. The cross-channel recipe HTTP test verifies historical cost snapshots stay unchanged after a higher-cost receipt and the next sale records the new cost. | Browser pack entry remains a separate POS/UI gate. |
| L05 | Inventory integration covers model inheritance and shop overrides for shortage policy, rejects shortage through protected reservations, runs the real daily reset against zero stock, verifies temporary/indefinite pauses, and checks release/restock availability. | Owner-side POS audit and browser policy paths remain separate release gates. |
| L11 | Inventory integration verifies recipe availability is zero when its ingredient has no stock. The cross-channel recipe HTTP test verifies one online/POS contender wins the last shared ingredient and no duplicate deduction occurs. | Browser flow remains a separate gate. |
| L23 | Supplier integration verifies unnamed cash purchase stock receipt and ledger reconciliation, plus opening credit, purchases, partial payment, excess advance, automatic application to later purchase, and balance history. | Browser entry remains a separate UI gate. |
| L24 | Supplier integration verifies claim quarantine, partial handover, replacement approval/receipt, rejection, credit, refund, and cache reconciliation. Reporting integration confirms rejected direct and POS-linked claims add allocated claim cost once as additional COGS on settlement. | Browser flow remains a separate gate. |
| L18 | Supplier integration verifies a restocked POS return marked `supplier_claim` creates one linked supplier claim and one quarantine movement; retry returns the same claim. | POS transaction integration and browser flow remain separate gates. |
