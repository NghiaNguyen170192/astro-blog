---
title: "A session recommender on 12 million shopping sessions, and the AUC of 1.0 that should have stopped me"
date: 2025-08-22
tags: [AI, Machine Learning]
excerpt: "Building a co-visitation recommender for the OTTO e-commerce dataset: streaming 12.9 million sessions, counting which products are viewed together, re-ranking with LightGBM, and why a perfect validation score after one boosting round meant the labels had leaked into the features."
---

The first assignment of my Computational Machine Learning course was the OTTO recommender challenge: given the start of a shopping session (clicks, cart additions and orders on an e-commerce site), predict the next products the user will click, add to their cart and order. The training file has **12,899,779 sessions** as JSON lines; the test file has **1,671,803**.

The usual approach has two stages: generate a few dozen candidate products per session cheaply, then rank them with a model. This post covers both stages. It also covers the mistake that made my ranker look perfect.

## Reading 12.9 million sessions without running out of memory

Loading the whole file with `pandas.read_json` isn't an option on a Colab machine. I read it line by line with `orjson`, which parses JSON several times faster than the standard library, and kept only what the model needed:

- **A 14-day window.** Only events within 14 days of the latest timestamp in the data. Older behaviour says less about what people buy now.
- **One event per product and type.** If a user clicked the same product five times, I kept only the latest click. Repeats inflate co-occurrence counts without adding information.
- **No single-click sessions.** A session with one click has nothing to learn from.

```python
def stream_grouped_sessions(path, chunk_size, time_window_days, output_path):
    events_by_session = defaultdict(list)
    max_ts = 0
    for chunk in read_jsonl_chunks(path, chunk_size):
        for _, row in chunk.iterrows():
            for event in row["events"]:
                max_ts = max(max_ts, event["ts"])
                events_by_session[row["session"]].append(event)
    cutoff_ts = max_ts - time_window_days * 24 * 60 * 60 * 1000
    # ...filter, deduplicate and write each session back as one JSON line
```

Looking at it again, the chunking doesn't save as much as it looks like it should: `events_by_session` keeps every event of every session until the end, because the cutoff isn't known until the last line is read. A better way is two passes: the first only finds `max_ts`, and the second filters each line as it streams past. That second pass never holds more than one session.

## Candidates: which products are viewed together

A **co-visitation matrix** counts, for every product, which other products appear near it in the same session. Within a session, every pair of events less than an hour apart adds to the pair's count. The weight depends on what the user did: a click counts 1, a cart addition 3, an order 6.

```python
for i in range(len(events)):
    for j in range(i + 1, len(events)):
        if abs(events[j]["ts"] - events[i]["ts"]) > time_window_sec:
            break                                   # events are sorted, so nothing later is closer
        covisitation_counts[aid_i][aid_j] += weights[events[j]["type"]]
        covisitation_counts[aid_j][aid_i] += weights[events[i]["type"]]
```

For each product, only the 20 strongest neighbours are kept. That gave a matrix of **632,080 products**, saved as JSON so it never had to be rebuilt, with a pickle checkpoint of the raw counts in case the Colab session died halfway.

One number deserves more attention than I gave it at the time: of the products that appear in the test sessions, **367,113 had no row in the matrix at all**, against 416,373 that did. The 14-day window and the deduplication made the matrix sharper but smaller. For almost half the products a user might be looking at, co-visitation had nothing to suggest, and those sessions fell back to the 20 most-carted products overall.

The first submission used hand-weighted scores on top of the candidates: products already in the cart score high for "orders", products clicked often in the session score high for "carts", and neighbours of the last product viewed get a boost.

## Re-ranking with LightGBM, and a perfect score

For the second stage I built features for each session and candidate pair: the time since the candidate was last seen in the session, its event type, its position from the end, how often it appeared, and whether it was the last product viewed. The label was whether the candidate was one of the session's products. Then a LightGBM binary classifier, with sessions split 80/20 so no session appeared in both sets:

```text
Number of train sessions: 4878844
Number of validation sessions: 1219711
Overlap in sessions: 0
Early stopping, best iteration is:
[1]  train's auc: 1  valid's auc: 1
```

An AUC of 1.0, **after one boosting round**, and recall@20 of 1.0 on validation. I checked the split for overlap (zero), saw that it was clean, and moved on. That was the mistake. A clean split rules out one kind of leakage, not all of them.

The problem was the label. "Was this candidate in the session?" was computed from the same events as the features. `count` is the number of times the candidate appears in the session, so `label = count > 0`. The model didn't learn to predict anything; it found the one feature that was the answer and stopped. The recall numbers had the same flaw: the "ground truth" was taken from candidates with label 1, so every session's answer was in its own candidate list by construction.

The fix is to cut each training session in time, the same way the test sessions were cut:

```mermaid
flowchart LR
  S[A training session] --> A[Events before the cut]
  S --> B[Events after the cut]
  A --> F[Features: what the user did so far]
  B --> L[Labels: what they clicked, carted, ordered next]
```

Features come only from the first part. Labels come only from the second, separately for clicks, carts and orders, since the challenge scores each type on its own. With that split, a validation AUC of 1.0 would be impossible, and a realistic recall@20 is what the ranker has to beat the co-visitation baseline on.

## What I took from it

- **Stream and filter in one pass** where you can. Chunked reading doesn't help if you keep every chunk.
- **Count your coverage.** A candidate generator that knows nothing about half the products limits every model after it, and the number takes one line of code to find.
- **Treat a perfect score as a bug report.** One boosting round to AUC 1.0 means one feature is the label. Before celebrating, ask how each label was computed and whether any feature can see the same events.
- **Build labels the way the test is built.** If the test gives the start of a session and asks for the rest, the training data has to be cut the same way.
