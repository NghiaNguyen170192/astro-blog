---
title: "Eight years of Bitcoin minute candles with Airflow, MinIO and Postgres"
date: 2025-09-18
tags: [AI, Machine Learning, Containers]
excerpt: "The data layer of our Bitcoin prediction project: an Airflow backfill from 2017, a DAG that runs every minute, raw daily files in MinIO and an idempotent upsert into Postgres, all in Docker Compose."
---

For the second assignment of Computational Machine Learning, our team built a Bitcoin price predictor end to end: data collection, models and a web app. This post is about the first part, the data platform. The models and the app get posts of their own.

The goal: every one-minute BTC/USDT candle (open, high, low, close and volume, called a *kline* in Binance's API) from the day Binance listed the pair, kept up to date, in a form both a notebook and a web app can use.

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

Why two stores? MinIO holds the raw daily files: cheap, easy to reprocess, and the notebooks can read years of them without touching the database. Postgres holds the same candles as rows, so the app can ask for "the last 90 days" with an index instead of opening 90 files.

## The schema

```sql
CREATE TABLE IF NOT EXISTS binance_klines (
    id BIGSERIAL PRIMARY KEY,
    open_time TIMESTAMP NOT NULL,
    symbol TEXT NOT NULL,
    open NUMERIC, high NUMERIC, low NUMERIC, close NUMERIC, volume NUMERIC,
    taker_buy_base_volume NUMERIC,
    taker_buy_quote_volume NUMERIC,
    UNIQUE (open_time, symbol)
);
CREATE INDEX idx_binance_klines_open_time ON binance_klines (open_time DESC);
```

The `crypto_news` table sits next to it for the news the app shows. Its sentiment is a JSONB column under a GIN index, and titles and text have trigram indexes (`pg_trgm`) for fuzzy search.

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

Two choices make it safe to rerun:

- **Skip a day whose file exists.** Clearing failed runs in the Airflow UI re-fetches only what's missing.
- **Upsert, don't insert.** The load uses `INSERT ... ON CONFLICT (open_time, symbol) DO UPDATE` through psycopg2's `execute_values`, so loading a day twice changes nothing.

```python
def upsert_to_postgres(rows):
    hook = PostgresHook(postgres_conn_id="postgres_default")
    with hook.get_conn() as conn, conn.cursor() as cursor:
        execute_values(cursor, """
            INSERT INTO binance_klines (open_time, symbol, open, high, low, close, volume,
                                        taker_buy_base_volume, taker_buy_quote_volume)
            VALUES %s ON CONFLICT (open_time, symbol) DO UPDATE SET
                open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
                close = EXCLUDED.close, volume = EXCLUDED.volume,
                taker_buy_base_volume = EXCLUDED.taker_buy_base_volume,
                taker_buy_quote_volume = EXCLUDED.taker_buy_quote_volume;
        """, rows)
        conn.commit()
```

`max_active_runs=1` keeps the backfill to one day at a time, which also keeps it well under Binance's rate limits. The candles come from python-binance's `Client.get_klines` for the day's time range. When the modelling notebook loaded the bucket, it read 2,934 daily files and 1,466,303 candles from August 2017 to August 2025.

## Real time: a DAG every minute

To keep the data current, a second DAG runs on `* * * * *` with `catchup=False` and `max_active_runs=1`. Each run:

1. fetches the latest minute from Binance,
2. appends it to today's CSV in MinIO, dropping duplicate `open_time`s,
3. upserts the new rows into Postgres.

Because both DAGs write the same daily file name (`klines/klines_YYYYMMDD.csv`) and upsert on the same key, the backfill and the real-time feed meet without special handling.

## Running it

A `start.sh` script starts the orchestration stack, waits for it, then builds and starts the prediction app, so the whole system comes up with one command on a laptop or a server. A `postgres-init` container applies the SQL migrations, and a `minio-init` container creates the `binance` bucket, so a fresh machine needs no manual setup. The [next post](/lstm-gru-xgboost-bitcoin-minute-candles/) covers the models we trained on the data.
