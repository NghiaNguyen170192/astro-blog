---
title: "Stock and money that always add up: ledgers, reversals and the double-reversal race"
date: 2026-04-14
tags: [Tips & Tricks]
excerpt: "I built a small order management system for cafés: POS, recipes that deduct ingredients, basic accounting. The rules that kept the numbers right were old accounting ideas: a ledger of movements, no edits to posted documents, reversals instead. And one race condition that a unique constraint fixed."
---

Small cafés and food stalls need something simpler than a full retail platform: take orders at the counter, deduct ingredients automatically when a drink is sold, track stock receipts from suppliers, and see the day's cash and profit. I built that as a side project on the full-stack FastAPI template (FastAPI, SQLModel, Alembic, PostgreSQL, a React front end with a generated API client), organized as a **modular monolith**: catalog, inventory, purchasing, recipes, ordering, payments, accounting, reporting, each a folder with its models, schemas, service and routes.

The features are ordinary. What made the project interesting was keeping **stock and money correct** under real use: two cashiers, flaky Wi-Fi, people double-tapping buttons, and mistakes that need correcting. The rules that worked are much older than software.

## Rule 1: stock is a ledger, not a number

There is no `stock_quantity` column that code updates. Every change to stock is a row in `inventory_movements`, pointing at the document that caused it: a supplier receipt, a sale, an adjustment, a return. The balance is the **sum of movements**, and a test checks that the cached balance always equals that sum.

That gives you, for free:

- A full history: "why do we have 2 kg of coffee beans?" is a query, not a mystery.
- Correct costs: each movement carries its cost, so cost of goods sold is the sum of the sale movements' values.
- Auditing: nothing changes without a document behind it.

## Rule 2: recipes deduct, and versions don't rewrite history

A drink is a menu item with a **versioned recipe**, in each ingredient's base unit:

```text
Iced milk coffee, version 2 (effective from today)
  coffee beans     20 g
  condensed milk   30 ml
  ice             150 g
  cup               1
```

When an order is completed, the system finds the recipe version that applies at that moment, multiplies by the number of servings, adds up shared ingredients across the order, checks availability and posts the consumption movements, **all in the same transaction as the completion**. The order line records which recipe version it used and its cost. Changing the recipe tomorrow creates version 3; yesterday's sales still say 18 g or 20 g, whatever they actually used.

The same idea applies to prices: each order line **snapshots** the name, price, discount and tax at the time of sale.

## Rule 3: posted documents are never edited

A completed order, a payment, a refund, a stock receipt, a cash adjustment: once posted, they're never updated or deleted. If something's wrong, you post a **reversing document** that cancels it, and then a correct one if needed. The data model and the API simply have no "edit posted receipt" operation.

Accountants have done this for centuries for good reason: the history stays truthful, every number on a report can be traced, and "who changed this and when" never has an answer of "someone, sometime".

## Rule 4: everything that moves money or stock is idempotent and atomic

Completing an order, taking a payment, issuing a refund, posting a receipt: each takes an **idempotency key** from the client, enforced by a unique constraint in the database. The café's Wi-Fi drops; the tablet retries; the second request returns the first one's result instead of charging twice.

Each of these use cases is one transaction: either every row is written or none is. A test injects a failure after the stock movements are written and checks that nothing remains.

And where two requests can touch the same stock rows (two cashiers selling the last two croissants), the code locks the rows with `SELECT ... FOR UPDATE` **in sorted id order**, so two orders can't deadlock by locking the same ingredients in different orders. (I'd met that ordering rule years earlier with [application locks](/application-locks-sql-server-postgresql/); it applies to row locks just the same.)

## The bug: two reversals of one adjustment

Rule 3 has a subtle hole. A cash adjustment ("opening float: 500,000 VND") can be reversed. The service checked that the adjustment hadn't been reversed yet, then posted the reversal. Two people (or one person on two devices) pressed *Reverse* at the same moment, each request with its own idempotency key:

1. Request A checks: not reversed yet.
2. Request B checks: not reversed yet.
3. A posts a reversal. B posts a reversal.

The cash moved back twice. Idempotency keys didn't help, because they were two different requests. A check-then-insert in application code is a race whenever two transactions run it at once.

The fix was to let the database enforce the rule:

```python
def upgrade():
    op.create_unique_constraint(
        "uq_cash_adjustments_reversal_of_id",
        "cash_adjustments",
        ["reversal_of_id"],
    )
```

A reversal row points at the adjustment it reverses through `reversal_of_id`, and now only one row can ever point at a given adjustment. The second insert fails, the service turns that into a clear `AdjustmentAlreadyReversed` error, and the cash moves exactly once.

The test runs two real threads against PostgreSQL, each reversing the same adjustment with a different key, and asserts that exactly one wins, one gets the error, and the cash drawer moved once. Concurrency tests like this are run repeatedly, because a race that passes once proves little.

## What I'd tell anyone building something similar

- **Model money and stock as ledgers.** Balances are derived, never edited.
- **Never edit posted documents.** Reverse them.
- **Use `Decimal`** (`Numeric(18,2)` for money, `Numeric(18,4)` for quantities). Never `float`, not even "just for display".
- **Put invariants in the database**: unique constraints, check constraints, foreign keys. Application checks are for friendly error messages; constraints are for correctness.
- **Test concurrency for real**, with threads and a real database, not by reasoning about it.

A shop owner never sees any of this. What they see is that the stock count matches the shelf and the cash report matches the drawer, which is the whole point.
