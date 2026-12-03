---
title: "Recurring gifts and pledges in Dataverse: how a payment schedule becomes money"
date: 2026-11-28
tags: [Dynamics 365 & Power Platform, Dataverse, Plug-ins]
excerpt: "The processes behind recurring donations and pledge instalments: an hourly flow that turns due schedules into transactions, a plug-in that charges them, a nightly orchestration for retries and cancellations, and the date arithmetic and duplicate risks that a schedule engine has to get right."
---

In the [previous post](/modelling-fundraising-transactions-dataverse/) I described the core tables of a nonprofit fundraising solution on Dataverse. The table that keeps the lights on is the **payment schedule**: monthly donors and pledge instalments are most of a charity's predictable income. This post follows a schedule through its life, from sign-up to cancellation, and ends with the parts of a schedule engine that are easy to get wrong.

## The life of a schedule

```mermaid
stateDiagram-v2
  [*] --> Active: sign-up
  Active --> Active: payment due -> transaction created
  Active --> Invalid: missing coding
  Active --> OnHold: paused by supporter care
  OnHold --> Active
  Active --> Cancelled: supporter asks / N failures in a row
  Active --> Completed: end date or last instalment reached
  Cancelled --> [*]
  Completed --> [*]
```

A schedule holds the promise: amount, frequency and interval (every 1 month, every 4 weeks), first payment date, **next payment date**, last payment date, optional end date, and counters for payments, successes and failures. It points at a payment method and a payment processor, and carries the campaign coding that each payment will copy.

## Sign-up

When a schedule is created, a few small automations run:

- A **plug-in** marks the donor as a *regular giver*. When a schedule is cancelled, the same plug-in checks for other active schedules and clears the flag only if none remain. Segmentation and communications rely on that flag, so it lives in code, not in a nightly job that might be a day behind.
- **Flows** set the defaults: frequency (four-weekly unless chosen otherwise), the sign-up date for reporting, the end date, and the first and next payment dates.
- A welcome email goes out.

## Turning due schedules into transactions

Card and PayPal schedules are processed by a cloud flow that runs **every hour**:

1. List schedules where status is **Active**, next payment date is **on or before today** (in the organisation's time zone), and the payment type is card or PayPal.
2. For each one, check that it has a package, appeal and campaign. If it doesn't, set the schedule to **Invalid** and include it in the error alert. Nothing gets charged without coding.
3. Create a **transaction** with status **In Progress**, copying the amount, donor, billing details, payment method, processor and coding from the schedule.
4. Move the schedule on: last payment date = today, next payment date = the *previous next payment date* plus the interval (days, weeks, months or years), and point the schedule at the new transaction.

Creating the transaction triggers a **synchronous plug-in** that charges it. The plug-in sends the transaction to an Azure Function that talks to the payment gateway (the function's design is in [this post](/payment-gateway-function-dataverse/)). The response sets the transaction to **Completed**, with the gateway's receipt and transaction numbers, or to **Failed**, with the decline reason and a retry plan taken from configuration: how many retries, and how many days until the first one. Every gateway response is stored as a record, whatever the outcome.

Bank (direct debit) schedules are different: they're collected in a **bank run** that builds a file for the bank on a schedule, skipping the organisation's business closure days (a custom API checks the business closure calendar), and moves each schedule's next payment date when the file is produced.

## The nightly orchestration

Everything that doesn't need to happen within the hour runs in one flow at 2 a.m.:

1. **Deactivate stale cards.** Card payment methods that haven't been used for a configured number of days are deactivated, so the organisation doesn't keep card tokens it doesn't need.
2. **Retry failed card payments.** Transactions whose next retry date has arrived are charged again, and their remaining retries are counted down.
3. **Auto-cancel schedules after repeated failures.** For each active schedule, a custom API counts its failed or cancelled payments **in a row**: a completed payment resets the count, and payments still waiting for a retry don't count yet. If the count reaches the configured limit, the schedule is cancelled.
4. **Tidy up** transactions that should have had a receipt and don't.

A separate trigger handles **hard declines**: when a payment's decline is classified as hard (a lost card, a closed account), its retries are cancelled straight away and the change is logged. Retrying a card that the bank has declared dead only adds fees and annoys the donor's bank.

Steps 2 and 3 run as **child flows**. Each child creates a log row, answers the parent immediately with the log's id, and keeps working; the parent polls that log row in a *Do until* loop with a delay. That avoids the timeout a parent flow hits when it waits synchronously for a long child flow, and it leaves a log record per run that support can read.

## Where schedule engines go wrong

Going through these processes line by line during the port, I found the same problems every schedule engine has to solve. Some are handled; some are worth knowing before you build your own.

**Advance from the due date, not from today.** The flow adds the interval to the *previous next payment date*, not to the date it happens to run. If the flow is down for a day, the next payment stays on the donor's usual day instead of drifting. The side effect is catch-up: a schedule three months behind creates one payment per hourly run until it's current. That's usually what you want, but put a cap on it if a backlog could charge a donor several times in one day.

**Month arithmetic clips.** Adding one month to 31 January gives 28 February, and adding one month to *that* gives 28 March. A schedule anchored on the 31st slowly moves to the 28th. The fix is to compute each due date from the **anchor**: first payment date plus *n* intervals, not the last date plus one. The schedule already has the first payment date and a payment counter, which is all you need.

**Create and advance must be one step.** The flow creates the transaction, then updates the schedule. If it fails between the two, the schedule still looks due, and the next hourly run creates a **second transaction** for the same instalment, which the plug-in charges. Two defences make that impossible rather than unlikely:

- Give the transaction an **alternate key** of schedule id plus due date. A duplicate create then fails with a key violation instead of charging twice.
- Or advance the schedule **first** and create the transaction second. A failure then leaves a missed payment, which the next run or support can create, instead of a double charge. For money, a missing record is always the better failure.

**Dates are dates, in one time zone.** "Today" in the flow is computed in the organisation's time zone, and next payment dates are compared as dates. Mixing UTC timestamps with local dates moves charges by a day for anyone near midnight, and donors notice when a payment lands on the wrong day of the month.

**Keep the counters honest.** The schedule stores numbers of payments, successes and failures. They're convenient for views, but they're a cache: the transactions are the truth. A rerun or a manual fix can make counters drift, so anything that decides money (like the auto-cancel rule) counts transactions instead.

## Summary

- An **hourly flow** finds due schedules, refuses uncoded ones, creates **In Progress** transactions and advances the next payment date.
- A **plug-in** charges each new transaction through a function, records the gateway's response, and plans retries on failure.
- A **nightly orchestration** retries failed cards, cancels schedules after repeated failures, and removes stale card tokens; hard declines stop retries immediately.
- Build any schedule engine with **anchored date maths**, **one time zone**, and an **idempotency key per instalment**, so a failure can delay a payment but never take it twice.
