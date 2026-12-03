---
title: "A session recommender for 12 million shopping sessions: co-visitation candidates and a LightGBM ranker"
date: 2025-08-22
tags: [AI, Machine Learning]
excerpt: "Building a recommender for the OTTO e-commerce dataset: streaming 12.9 million sessions with orjson, counting which products are viewed together, scoring candidates for clicks, carts and orders, and re-ranking them with LightGBM."
---

The first assignment of my Computational Machine Learning course was the OTTO recommender challenge: given the start of a shopping session (clicks, cart additions and orders on an e-commerce site), predict the next products the user will click, add to their cart and order. The training file has **12,899,779 sessions** as JSON lines; the test file has **1,671,803**.

The approach has two stages: generate candidate products per session cheaply, then rank them with a model.

## Reading 12.9 million sessions

Loading the whole file with `pandas.read_json` isn't an option on a Colab machine, so the file is read line by line with `orjson`, which parses JSON several times faster than the standard library. Cleaning keeps what the model needs:

- **A 14-day window.** Only events within 14 days of the latest timestamp in the data.
- **One event per product and type.** If a user clicked the same product five times, only the latest click is kept, so repeats don't inflate co-occurrence counts.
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

The cleaned sessions are written back as JSON lines, so later steps start from the smaller file.

## Candidates: which products are viewed together

A **co-visitation matrix** counts, for every product, which other products appear near it in the same session. Within a session, every pair of events less than an hour apart adds to the pair's count, weighted by what the user did: a click counts 1, a cart addition 3, an order 6.

```python
for i in range(len(events)):
    for j in range(i + 1, len(events)):
        if abs(events[j]["ts"] - events[i]["ts"]) > time_window_sec:
            break                                   # events are sorted, so nothing later is closer
        covisitation_counts[aid_i][aid_j] += weights[events[j]["type"]]
        covisitation_counts[aid_j][aid_i] += weights[events[i]["type"]]
```

For each product, only the 20 strongest neighbours are kept. The result covers **632,080 products**. It's saved as JSON so it never has to be rebuilt, with a pickle checkpoint of the raw counts in case the Colab session dies halfway.

Of the products in the test sessions, 416,373 have a row in the matrix and 367,113 don't. Sessions without useful candidates fall back to the 20 most-carted products in the test data.

## A first submission from weighted scores

The first submission scores candidates by hand for each event type:

- **Orders:** products already in the session's cart score highest, then neighbours of the last product viewed.
- **Carts:** products clicked often in the session, then neighbours of the last product.
- **Clicks:** the last product's co-visitation neighbours, topped up from the fallback list.

Candidates are the session's own products, the last product's co-visitation neighbours and the fallback list. Generating predictions for all 1.67 million test sessions takes under a minute and a half.

## Re-ranking with LightGBM

For the second stage, each session and candidate pair gets a few features:

| Feature | Meaning |
|---|---|
| `ts_diff` | time since the candidate was last seen in the session |
| `type_num` | its most recent event type (click, cart, order) |
| `position` | how far from the end of the session it appears |
| `count` | how often it appears in the session |
| `is_last` | whether it's the last product viewed |

The label is whether the candidate is one of the session's products. Candidate generation over the filtered training sessions produced 7.1 million session rows to build features from. Sessions are split 80/20 so none appears in both sets:

```text
Number of train sessions: 4878844
Number of validation sessions: 1219711
Overlap in sessions: 0
Early stopping, best iteration is:
[1]  train's auc: 1  valid's auc: 1
```

On the validation sessions, recall at different list lengths:

| Recall@ | Co-visitation | LightGBM |
|---:|---:|---:|
| 1 | 0.405 | 0.760 |
| 5 | 0.694 | 0.997 |
| 10 | 0.834 | 1.000 |
| 20 | 1.000 | 1.000 |

The final submission ranks each test session's co-visitation candidates with the LightGBM model and uses the same top 20 for clicks, carts and orders, with the most-carted fallback list for sessions that have no candidates.
