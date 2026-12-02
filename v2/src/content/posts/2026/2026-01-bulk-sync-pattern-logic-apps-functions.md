---
title: "Syncing thousands of records between Dynamics 365 apps: a splitter, chunks and a finalizer"
date: 2026-01-13
tags: [DevOps, Dynamics 365 & Power Platform, Azure]
excerpt: "One record at a time works until someone sends 5,000. The bulk pattern on our integration platform: blob-triggered orchestration, a splitter function, chunk processors, a session-enabled completion queue and a tracking table. What each piece is for, and what I learned working inside it."
---

The single-record endpoints on our [integration platform](/integration-platform-salesforce-dataverse-finance/) handle the daily trickle: one family, one student, one change at a time. But some events arrive in bulk. At the start of an admissions cycle, Salesforce can send thousands of student records in one batch, and each of them must reach Dataverse and then Finance & Operations, with relationships and academic year data, in the right order.

A colleague designed the bulk pattern for the Dataverse-to-Finance leg; my work in that area has mostly been on the mappers and the contact splitting on the Salesforce side. Working inside the design taught me a lot about why each piece is there, so this post walks through it.

## Why not just loop?

A Logic App or function that loops over 5,000 records and calls Finance & Operations for each one fails in predictable ways:

- **Timeouts.** One Finance & Operations customer, with its relationships and academic year, takes several calls. Thousands of them don't fit in one execution.
- **All or nothing.** A failure at record 3,000 leaves you unsure which records were processed.
- **No visibility.** "The batch is running" is all anyone can say until it ends.

The pattern addresses each of these.

## The flow

```mermaid
flowchart TD
  done[Salesforce → Dataverse batch completes] -->|blob moved to /completed| eg[Event Grid]
  eg --> orch[Orchestrator Logic App]
  orch -->|batch id| split[Splitter function]
  split -->|chunks of 25 ids| orch
  orch -->|one message per chunk| proc[Chunk processor Logic App]
  proc --> map[Mapper functions]
  map --> fo[(Finance & Operations)]
  proc -->|result| q[[Completion queue<br/>session = batch id]]
  proc -.->|whole chunk failed| fq[[Failed queue]]
  q --> fin[Finalizer Logic App]
  fin --> track[(Tracking table)]
  proc --> track
```

### 1. The trigger: a blob move

When the Salesforce-to-Dataverse batch finishes, its file is moved from an `incoming` folder to `completed`. **Event Grid** fires on that blob event and starts the orchestrator. The batch id is part of the blob path, and the **same batch id** follows the records through every later step. That one decision makes the whole chain traceable: Salesforce batch, Dataverse records and Finance & Operations results all share an id.

### 2. The splitter: a function, not a loop

The orchestrator calls a **splitter function** with the batch id. The function reads the contact ids for the batch and returns them in chunks:

```json
{ "batchId": "...", "totalChunks": 200,
  "chunks": [ { "chunkIndex": 0, "contactIds": ["..."], "recordCount": 25 } ] }
```

Splitting in C# is fast and testable; doing it with Logic App expressions over a large array is neither. The chunk size is deliberately small (25) because each record means several Finance & Operations calls.

### 3. Fan out, fire and forget

The orchestrator loops over the chunks and starts a **chunk processor** for each one, without waiting for it to finish. It records the batch as *processing* with its total chunk count, and its job is done in a couple of minutes, regardless of how long the batch takes overall.

### 4. Chunk processors: map, check, create

Each processor handles its 25 records: call the **mapper functions** (Dataverse contact to Finance & Operations customer, relationships, academic year), then call Finance & Operations through the proxy. Two rules matter here:

- **Idempotency.** Before creating a customer, check whether it already exists. A chunk that's retried, or a batch that's re-run, must not create duplicates.
- **Per-record status.** Each record's outcome (success, failed, skipped, the Finance & Operations account number, the error message, a retry count) is written to the **tracking table**, so a failure affects one row, not the batch.

If a whole chunk fails (a timeout, Finance & Operations unavailable), the catch scope sends the chunk to a **failed queue** with its ids and the error, for retry or investigation.

### 5. The finalizer: sessions prevent races

Each processor sends a completion message to a Service Bus queue with **sessions enabled**, using the batch id as the session id. The **finalizer** reads them and updates the batch totals: chunks processed, successes, failures. When chunks processed equals total chunks, it marks the batch *completed* or *partially completed*.

Sessions are the subtle part. Without them, two finalizer runs could read "199 of 200 chunks done" at the same time, both add one, and both write 200, or worse, both miss the final count. A session guarantees that messages for one batch are processed **one at a time, in order**, so the counter updates can't race.

## The tracking table

Everything above reports into one storage table: partition key = batch id, row key = contact id, plus one `BATCH_META` row per batch with the totals. It's simple, and it answers the questions people actually ask:

- How far along is batch X?
- Which students failed, and why?
- Was this student already sent to Finance & Operations, and as which customer account?

## What I took from it

- **Carry one id end to end.** A batch id in every message, row and log entry is what makes a multi-system process debuggable.
- **Keep the orchestrator short.** Its job is to start work, not to wait for it.
- **Make every step idempotent**, because retries will happen, by design or by accident.
- **Count completion in one place, serially.** Aggregating results from parallel workers is a race unless something serializes it; a session-enabled queue does that for free.
- **Status per record beats logs.** A table people can filter is worth more than any amount of log searching.

None of these ideas are new, but seeing them combined in one working design was one of the most useful things about joining this project.
