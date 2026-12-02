---
title: "Upgrading a payment gateway integration without touching its callers"
date: 2026-09-08
tags: [Dynamics 365 & Power Platform, Azure, Plug-ins]
excerpt: "Moving a fundraising solution to a new version of its payment gateway's API, I kept every plug-in, button and flow unchanged: callers send ids instead of payloads, and the function answers in the old response envelope. Plus one exception forced by Dataverse transactions."
---

The fundraising solution from [last month's post](/porting-dataverse-solution-script-pipeline/) takes card payments through an external payment gateway. All communication with the gateway goes through one **Azure Functions** app; plug-ins, ribbon buttons, HTML pages and Power Automate flows call the function, never the gateway directly. As part of the port, the function had to move from version 3 of the gateway's API to **version 5**, which changed endpoints, payloads and responses.

I wanted to do that without changing the dozen or so callers. Here's how the function was redesigned, as a .NET 8 isolated Functions app with 32 tests that fake both the gateway and Dataverse.

## Decision 1: callers send ids, the function reads the rest

In the old design, each caller gathered everything the payment needed (card token, merchant account, donor, currency, test mode) and copied it into a payload for the function to forward. That spread knowledge of the gateway's requirements across plug-ins, scripts and flows, and every API change meant changing all of them.

Now **callers send ids**:

```json
{ "Action": "payment", "TransactionId": "..." }
{ "Action": "refund", "TransactionId": "...", "RefundId": "..." }
```

The function reads everything else from Dataverse itself, with FetchXML through the SDK, and builds the version 5 request. The callers know which record to charge; only the function knows what the gateway needs.

A payment in version 5 is a short conversation (create an auth key, set the transaction details, set the payment method, process), and a refund is a new transaction referencing the original one. All of that lives in one place.

## Decision 2: answer in the old envelope

The callers also **read** the function's response: a response parser in the plug-ins, the transaction ribbon, a card retry flow. Changing the response shape would have meant changing all of those too.

So the function returns the **same result envelope the callers already understand** (version 3's response objects), filled from the version 5 response, plus one extra property holding the raw version 5 body:

```text
{
  "APIResponse": { ... },     <- v3 shape, mapped from v5
  "TxnResp":     { ... },     <- v3 shape, mapped from v5
  "<raw v5>":    { ... }     <- the untouched v5 response, for logging and future callers
}
```

Old callers keep working unchanged; new code can read the raw response. Only the function knows which API version is behind it, which also means the next upgrade is a change in one project. It's the adapter pattern applied at a service boundary, and it's the cheapest way I know to upgrade a dependency with many consumers.

## The exception: synchronous plug-ins can't be "read by id"

Decision 1 has one exception, and it comes from how Dataverse transactions work.

The plug-ins that post a transaction or a refund run **synchronously**, inside the save of that very record. While the plug-in runs, the record **isn't committed yet**. If the plug-in calls the function and the function tries to read that record back from Dataverse, the read either can't see the uncommitted row or waits on its lock, and the save itself is waiting for the function. That's a deadlock with an HTTP call in the middle.

So for those two plug-in steps, the plug-in sends **that record's own values inline**, and the function reads only the related records (card, package, processor, donor, original transaction), which are already committed:

```json
{ "Action": "payment", "TransactionId": "...", "Transaction": { "Amount": ..., "Currency": ... } }
```

The general rule I took from this: **code called from a synchronous plug-in must not read back the record being saved**. If it needs those values, pass them in. Everything else can be read normally.

The function's FetchXML queries use `no-lock`, so reading the related records doesn't block other transactions either.

## The other functions

Besides payments and refunds, the app handles the card capture flow and housekeeping:

| Function | Called by | Does |
|---|---|---|
| Payment processing | post transaction / post refund plug-ins, transaction ribbon *Retry*, card retry flow | charge a stored token, or refund an original transaction |
| Get auth key | add card page | start a hosted card capture, then complete it and create the payment method |
| Update card | update card page | the same for an existing payment method |
| Delete token | custom workflow activity | remove a stored card token at the gateway |
| Outbound IP | support | report the app's outbound IP, which the gateway has to allow-list |

The card capture works with an auth key and a card form script from the gateway: the function starts the capture and completes it, and what Dataverse stores is the gateway's token, not the card number.

## Testing it

The 32 tests fake the gateway's HTTP API and the Dataverse organization service, so they run anywhere without credentials. They cover the request sequences, the mapping from version 5 responses into the old envelope, and the inline-values path for synchronous plug-ins.

## Takeaways

- **Put a single service in front of any external API** with many callers.
- **Make callers send identifiers, not copies of data**, so the service owns what the external API needs.
- **Keep the response contract stable** and map new versions into it, exposing the raw response alongside.
- **Mind the transaction boundary**: synchronous plug-ins can't have their own record read back by anything they call.
