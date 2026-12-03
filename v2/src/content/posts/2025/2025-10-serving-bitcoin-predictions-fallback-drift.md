---
title: "Serving Bitcoin forecasts: fallback models, drift checks and news sentiment, reviewed"
date: 2025-10-24
tags: [AI, Machine Learning, Containers]
excerpt: "The Flask app on top of our Bitcoin data: Prophet with a statistical fallback, a drift detector that decides when to retrain, and news sentiment as extra inputs. A look back at which parts held up, and three places where the app told users more than the models knew."
---

The last part of our Computational Machine Learning project was the part users see: a Flask web app, in its own container next to the [Airflow data platform](/binance-klines-airflow-minio-postgres/). You log in, pick a date and a number of days ahead (1 to 30), and get a forecast with a confidence band, a chart, and the news articles "driving the trend". There are buttons to retrain, check for drift and clear the logs.

This post walks through the three ideas behind it and then reviews them, because reading the code again for this post, a few of them didn't do what the UI said.

## 1. A hierarchy of models with a fallback

Training builds four models from the price history in Postgres:

```mermaid
flowchart TD
  T[Retrain] --> P[Prophet with news regressors]
  T --> X[XGBoost]
  T --> L[LightGBM]
  T --> S[Statistical fallback]
  Q[Predict request] --> C{Prophet loaded?}
  C -->|yes| P
  C -->|no| S
```

**Prophet** is Meta's forecasting library: it fits a trend with changepoints plus yearly and weekly seasonality. Ours used multiplicative seasonality, since Bitcoin's swings grow with its price, and a 95% interval:

```python
Prophet(
    yearly_seasonality=True, weekly_seasonality=True, daily_seasonality=False,
    seasonality_mode="multiplicative",
    changepoint_prior_scale=0.05, seasonality_prior_scale=10.0,
    interval_width=0.95,
)
```

The **statistical fallback** fits a ridge-regularised linear trend on log prices with a momentum term and a volatility band. It needs only NumPy and scikit-learn, which the app installs anyway, so there's always something to answer with, even when Prophet's compiled Stan backend fails to install in a container. That part I'd keep: a dependency-free fallback turns a broken build into a worse forecast instead of an error page.

What I wouldn't keep is the rest of the hierarchy. XGBoost and LightGBM were trained on every retrain, their RMSE recorded, and a "best model" chosen and shown in the training summary. But the prediction path only ever asked one question, "is Prophet loaded?", and used Prophet or the fallback. The two boosted models cost training time and never made a prediction. If models compete, the winner has to be the one that serves; otherwise the comparison is decoration.

## 2. Drift detection that decides when to retrain

The idea is sound: save statistics of the training data, compare new data against them, and retrain when they differ. Ours ran several checks on the price series:

- a two-sample **Kolmogorov–Smirnov test** (are the two samples from the same distribution?) at p < 0.05,
- t- and F-tests on the mean and variance,
- a change of more than 50% in volatility (the coefficient of variation),
- a change of more than 30% in the average price,
- and a time rule: retrain after seven days regardless.

The weakness is what the tests were run on: **raw prices**. A trending price series fails a KS test against last month's prices almost every time, because the price level moved, and with thousands of samples even a small shift is "significant". So the detector reported drift nearly always, and was really a "retrain often" button.

Two better targets:
- **Returns**, not prices. Their distribution changes when the market's behaviour changes (calmer, more volatile), not just because the price went up.
- **The model's own error.** Track the error of recent forecasts against what actually happened, and retrain when it grows. That's the drift users care about.

There was also a bug worth sharing because it's so ordinary. The "retrain with drift detection" endpoint checked `training_result["success"]`, but `train()` returned `{"status": "success", ...}`. The training ran, the models were saved, the baseline statistics were updated, and then a `KeyError` was caught and the UI reported that retraining had failed. A test that called the endpoint once would have caught it.

## 3. News sentiment as extra inputs

An RSS script fetched crypto news into the `crypto_news` table, scored each article and stored the score as JSONB. Daily averages (polarity, subjectivity and the share of positive articles) became three extra regressors for Prophet.

The scoring was a keyword count, `(positive − negative) / (positive + negative)` over two word lists. That's cheap and explainable, but it scores "Bitcoin falls less than feared" as negative, and headlines are full of sentences like that. A small pre-trained sentiment model for financial text would do much better at almost no cost.

The bigger issue is a property of Prophet regressors: **to forecast, you need their future values.** There's no news for tomorrow yet, so the future days were filled with neutral values (polarity 0, positive share 0.5). The regressors could explain the past, but over the forecast period they were constant and added nothing.

## Where the UI said more than the models knew

These are the parts I'd remove first, because they make the app look more certain than it is:

- **Invented evidence.** If no real articles were found for a date, the app generated "simulated" news from the forecast itself: a predicted rise produced lines like "institutional adoption news expected". The explanation was derived from the prediction it claimed to explain. If there's no evidence, say so.
- **A confidence number from nowhere.** Each forecast showed `confidence: 0.8`, a constant, next to a band computed at 95%. Show the interval, and drop the number.
- **A "best model" that didn't serve.** As above.

## What I took from building it

- A **fallback model** is good engineering. Make sure the fallback is the only shortcut, and that the model you compare is the model you serve.
- Run **drift checks on returns or on forecast error**, not on raw prices.
- **External regressors need future values.** If you can't know them in advance, they can't improve a forecast.
- **Everything shown to users is a claim.** Confidence numbers, explanations and "evidence" need the same honesty as the metrics in the notebook.

The infrastructure around the models (containers, scheduled ingestion, health checks, retraining from a button) was the part that held up best. With the evaluation fixed as described in the [model comparison](/lstm-gru-xgboost-bitcoin-minute-candles/), it's a reasonable skeleton to put a better model in.
