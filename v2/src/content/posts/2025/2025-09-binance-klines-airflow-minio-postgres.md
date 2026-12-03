---
title: "Eight years of Bitcoin minute candles with Airflow, MinIO and Postgres, and the 500-row limit I missed"
date: 2025-09-18
tags: [AI, Machine Learning, Containers]
excerpt: "The data layer of our Bitcoin prediction project: an Airflow backfill from 2017, a DAG that runs every minute, raw files in MinIO and an upsert into Postgres. What worked, and how a default page size quietly kept only a third of every day."
---

For the second assignment of Computational Machine Learning, our team built a Bitcoin price predictor end to end: data collection, models and a web app. This post is about the first part, the data platform. The models and the app get posts of their own.

The goal was simple to state: every one-minute BTC/USDT candle (open, high, low, close and volume, called a *kline* in Binance's API) from the day Binance listed the pair, kept up to date, in a form both a notebook and a web app could use.

## The stack

Everything runs in Docker Compose:

```mermaid
flowchart LR
  B[Binance REST API] --> A[Airflow DAGs]
  A -->|one CSV per day| M[(MinIO bucket)]
  A -->|upsert| P[(Postgres: binance_klines)]
  M --> N[Training notebooks]
  P --> W[Flask prediction app]
```

- **Airflow 2.8** with the Celery executor: webserver, scheduler, worker, triggerer and Flower, with Redis as the broker.
- **MinIO**, an S3-compatible object store, for the raw files.
- **Postgres** for the tables the app queries, with pgAdmin next to it.
- **nginx** in front of the web UIs.

Why two stores? MinIO holds the raw daily files: cheap, easy to reprocess, and the notebooks can read a whole year of them without touching the database. Postgres holds the same candles as rows, so the app can ask for "the last 90 days" with an index instead of opening 90 files. The `crypto_news` table sits next to it, with its sentiment as JSONB under a GIN index and trigram indexes (`pg_trgm`) on titles and text for fuzzy search.

## Backfill: one Airflow run per day since 2017

The historical load is a daily DAG with `catchup=True` and a start date of 17 August 2017, the day the pair was listed. Airflow creates one run for each day since then, and each run loads its own day:

```python
def dag_binance_backfill_task(logical_date, **kwargs):
    s3_hook = S3Hook(aws_conn_id="minio_conn")
    current_dt = pd.to_datetime(logical_date)
    object_key = f"klines/klines_{current_dt:%Y%m%d}.csv"

    if s3_hook.check_for_key(key=object_key, bucket_name=BUCKET_NAME):
        return                                     # already loaded: reruns are free

    klines = fetch_binance_klines(current_dt, current_dt + timedelta(days=1))
    # ...build a DataFrame, save it to MinIO, upsert the rows into Postgres
```

Two choices made it safe to rerun:

- **Skip a day whose file exists.** Clearing failed runs in the Airflow UI re-fetches only what's missing.
- **Upsert, don't insert.** The table has a unique key on `(open_time, symbol)`, and the load uses `INSERT ... ON CONFLICT (open_time, symbol) DO UPDATE` through psycopg2's `execute_values`, so loading a day twice changes nothing.

`max_active_runs=1` keeps the backfill to one day at a time, which also keeps it well under Binance's rate limits.

## The bug: 500 candles per day

The fetch looked harmless:

```python
def fetch_binance_klines(start_dt, end_dt, symbol="BTCUSDT", interval="1m"):
    client = Client()
    return client.get_klines(symbol=symbol, interval=interval,
                             startTime=int(start_dt.timestamp() * 1000),
                             endTime=int(end_dt.timestamp() * 1000))
```

A day has 1,440 minutes. The klines endpoint returns **500 rows by default** (1,000 at most) and doesn't complain when the range asks for more: it returns the first 500 and stops. Every daily file therefore held only the day's first 500 minutes, about eight hours.

The numbers were in front of us the whole time. When the modelling notebook loaded the bucket, it printed 2,934 files and 1,466,303 rows: almost exactly 500 per file. I didn't divide one by the other until much later. Nothing failed, the files had sensible prices, and charts at daily resolution looked fine.

The fix is to page through the range, moving the start past the last candle returned each time:

```python
def fetch_binance_klines(start_dt, end_dt, symbol="BTCUSDT", interval="1m"):
    client, rows = Client(), []
    start_ms, end_ms = int(start_dt.timestamp() * 1000), int(end_dt.timestamp() * 1000)
    while start_ms < end_ms:
        page = client.get_klines(symbol=symbol, interval=interval, limit=1000,
                                 startTime=start_ms, endTime=end_ms)
        if not page:
            break
        rows.extend(page)
        start_ms = page[-1][0] + 60_000          # next minute after the last open time
    return rows
```

python-binance's `get_historical_klines` does the same paging for you. For a one-off backfill of years, the monthly zip files on Binance's public data site are faster still. And whichever you use, **check the row count**: one assertion that a full day has 1,440 rows would have caught this on the first run.

## Real time: a DAG every minute

To keep the data current, a second DAG runs on `* * * * *`. It fetches the last minute, appends it to today's CSV in MinIO, and upserts it into Postgres. It works, but it has three problems I'd fix now:

- **It rewrites the whole day's file every minute.** Reading, appending and writing back a growing CSV 1,440 times a day is wasteful. With Postgres as the real-time store, the daily file can be written once, after midnight, by the backfill DAG.
- **It can save a candle that hasn't closed.** "The last minute" usually includes the current, still-open candle. Postgres corrects it on the next run thanks to the upsert, but the CSV de-duplicates with `keep="first"` and keeps the incomplete version. Fetch only candles whose `close_time` has passed.
- **It ignores Airflow's own time.** It uses `datetime.now()` (naive local time) and a dynamic `start_date=datetime.now() - timedelta(minutes=1)`. Airflow already passes each run its data interval; use `data_interval_start` and `data_interval_end`, in UTC, and a fixed start date. Then a delayed or retried run loads the minute it was scheduled for, not whatever minute it happens to run in.

## What I'd keep and what I'd change

Worth keeping:
- Airflow's catchup as the backfill mechanism, one run per day, so failures stay small and visible.
- Idempotent loads: skip what exists, upsert the rest.
- Raw files and queryable tables side by side.

Worth changing:
- Page every API call that can return a partial result, and assert the row count you expect.
- Use the scheduler's data interval, not the wall clock.
- Let each store do what it's good at: Postgres for the recent minutes, MinIO for closed days.

The 500-row limit didn't just cost data. It shaped every model we trained on top of it, which is where the [next post](/lstm-gru-xgboost-bitcoin-minute-candles/) picks up.
