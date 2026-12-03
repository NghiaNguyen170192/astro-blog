---
title: "Modelling fundraising in Dataverse: donors, transactions, schedules and the coding behind every gift"
date: 2026-11-26
tags: [Dynamics 365 & Power Platform, Dataverse, Plug-ins]
excerpt: "A tour of the core tables in a nonprofit fundraising solution: why a promise and a payment are different records, why a transaction copies the donor's details, how soft credits and memberships become extra transactions, and how every dollar is coded to a campaign, appeal and package."
---

The fundraising solution I [ported onto plain Dataverse](/porting-dataverse-solution-script-pipeline/) is built on the data model of Microsoft's Fundraising and Engagement (F&E) package, extended over the years by the organisation that used it. It has 123 tables, but a handful carry almost all of the business. This post walks through them and the modelling decisions behind them, because the same decisions apply to any system that takes money from supporters.

## The core tables

```mermaid
erDiagram
  CONTACT_OR_ACCOUNT ||--o{ PAYMENT_METHOD : owns
  CONTACT_OR_ACCOUNT ||--o{ PAYMENT_SCHEDULE : "promises (donor)"
  CONTACT_OR_ACCOUNT ||--o{ TRANSACTION : "gives (donor)"
  PAYMENT_SCHEDULE ||--o{ TRANSACTION : "fulfilled by"
  PAYMENT_METHOD ||--o{ TRANSACTION : "charged to"
  PAYMENT_PROCESSOR ||--o{ TRANSACTION : "processed by"
  TRANSACTION ||--o{ TRANSACTION : "parent of (soft credits, split donations)"
  TRANSACTION ||--o{ REFUND : "refunded by"
  TRANSACTION ||--o{ RESPONSE : "gateway responses"
  CAMPAIGN ||--o{ APPEAL : contains
  APPEAL ||--o{ PACKAGE : contains
  PACKAGE ||--o{ TRANSACTION : codes
  PACKAGE ||--o{ PAYMENT_SCHEDULE : codes
```

| Table | What one row is |
|---|---|
| **Contact / Account** | a supporter: a person, or an organisation such as a company or trust |
| **Payment method** | how they pay: a tokenised card, a PayPal agreement or a bank account. Never the card number itself |
| **Payment processor** | which gateway or bank process handles a payment, with its configuration |
| **Payment schedule** | a promise: "$30 every month" or "$5,000 in four instalments" |
| **Transaction** | one gift or payment that actually happened, or was attempted |
| **Refund** | money returned against a transaction |
| **Response** | a raw response from the payment gateway, kept for audit and support |
| **Campaign → appeal → package** | the coding that says which fundraising activity a dollar came from |

## Decision 1: a promise and a payment are different records

The most important line in the diagram is **payment schedule → transaction**. A schedule is a commitment; a transaction is money. A monthly donor who has given for six years has one schedule and about 72 transactions, some completed, some failed and retried, maybe one refunded.

Keeping them apart answers questions that a single "donation" table can't:

- **What did we receive?** Sum completed transactions.
- **What are we owed?** Active schedules, their next payment date and amount.
- **Who is at risk?** Schedules whose recent transactions failed.

The same schedule table models several kinds of promise through a schedule type: **recurring donations** (open-ended, every month or four weeks), **pledge schedules** (a fixed total paid in instalments), donation schedules, memberships and matched gifts. They share the fields that matter for processing: amount, frequency and interval, first, next and last payment dates, end date, and counters for payments, successes and failures. How a schedule turns into transactions is the subject of the [next post](/recurring-gifts-payment-schedule-processing-dataverse/).

## Decision 2: a transaction is a snapshot

A transaction created from a schedule doesn't just point at the donor. It **copies** the donor's name, organisation name, billing address, anonymity preference and description, plus all the coding, at the moment it's created.

That looks like duplication, and it's deliberate. A transaction is a historical record: the receipt for a 2019 gift must show the address the donor had in 2019, and a report on last year's appeal must not change because someone recoded a schedule today. Lookups give you the current state; snapshots give you what was true when the money moved. Financial records need the second.

The donor itself is a polymorphic **customer** lookup (contact *or* account), and the transaction also fills a separate contact lookup and account lookup. Polymorphic lookups are awkward in views, rollups and some connectors, so the typed copies make every downstream query simpler.

## Decision 3: everything is coded

Fundraisers need to know which activity brought each dollar in. Every transaction and schedule carries a three-level coding:

- **Campaign**: the big initiative, for example the annual winter appeal.
- **Appeal**: one ask within it, such as a mail-out or a TV slot.
- **Package**: one version of that ask, for example a letter variant with its own **activity code** printed on the reply form.

When a gift comes in with only an activity code (from a reply slip, a website or an import file), a plug-in looks up the package and fills appeal and campaign from it. Coding is copied onto the transaction at creation (decision 2), so results by campaign stay stable. The recurring-gift flow refuses to create a payment for a schedule with missing coding and marks the schedule **Invalid** instead: an uncoded dollar costs more to fix later than a payment one hour late.

## Decision 4: soft credits and split gifts are transactions too

Two situations need more than one row for one payment.

**Soft credits.** When a company pays a gift that an agency or fundraiser secured, the payer gets the **hard credit** and the agency should be recognised too. A plug-in creates a second transaction of type *Soft Credit*: the customer is the related constituent, the amount and coding are copied, and the parent transaction lookup points at the real gift. Reports on money exclude soft credits; reports on relationships include them. Nobody double-counts revenue, and nobody loses the recognition.

**Memberships that include a donation.** A membership category can bundle a donation. When a membership transaction is created, the category's amounts (membership, tax and total) are copied onto it, and the donation part is created as a **child transaction** with its own donation coding. The split matters because the parts are treated differently for tax and receipting: the transaction keeps separate columns for receipted, non-receiptable, tax and membership amounts.

## Decision 5: status is a lifecycle, and nothing is deleted

A transaction's status reason tells its story: **In Progress** while the gateway is being asked, then **Completed** or **Failed**, and later perhaps **Refund**. Other statuses cover cancelled, written-off and timed-out payments.

Changes in state add records rather than rewrite them:

- **Every gateway response becomes a Response record** linked to the transaction, including errors and unreadable responses. When a donor calls about a declined card, support can see exactly what the bank said.
- **A refund is its own record**, linked to the transaction. Its amounts are copied to the transaction's refund columns and the status becomes Refund, but the original amounts stay. The money in and the money out are both visible.
- **A failed payment keeps its retry state** on the transaction: the retry cycle, retries remaining and the next retry date. A lookup table of response codes classifies each decline (a soft decline such as insufficient funds is worth retrying; a hard decline such as a cancelled card isn't).

## Decision 6: configuration is data

Gateway URLs, retry cycles and periods, and the days after which unused cards are deactivated all live in a single active **configuration** row that transactions and schedules reference. Plug-ins and flows read it at run time, so changing the retry policy is a data change in each environment, not a deployment.

## What I'd keep for any donation system

- Separate the **promise** (schedule) from the **money** (transaction).
- **Snapshot** donor details and coding onto financial records.
- **Code every dollar** at creation, and block what can't be coded.
- Model recognition (soft credits) and splits (membership plus donation) as **linked transactions**, not as flags on one row.
- Never overwrite money: responses, refunds and retries are **records**.

My [NetCore donation API](/domain-driven-design-dotnet-donation-api/) follows the same shape at a much smaller scale, with payment schedules, transactions, journals and receipts. It isn't a coincidence: these are the decisions a fundraising system ends up making anyway, and they're cheaper to make on day one.
