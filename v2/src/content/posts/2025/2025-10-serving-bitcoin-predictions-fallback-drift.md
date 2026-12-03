---
title: "Serving Bitcoin forecasts: Prophet with a fallback model, drift checks and news sentiment"
date: 2025-10-24
tags: [AI, Machine Learning, Containers]
excerpt: "The Flask app on top of our Bitcoin data: Prophet with news-sentiment regressors and a statistical fallback, XGBoost and LightGBM trained alongside, statistical drift checks that decide when to retrain, and an RSS feed scored for sentiment."
---

The last part of our Computational Machine Learning project is the part users see: a Flask web app, in its own container next to the [Airflow data platform](/binance-klines-airflow-minio-postgres/). You log in, pick a date and a number of days ahead (1 to 30), and get a forecast with a confidence band, a chart, and the news articles behind the trend. There are buttons to retrain, check for drift and clear the logs.

## The app

| Endpoint | What it does |
|---|---|
| `/dashboard` | charts, the latest candle and the controls |
| `/predict` | forecast for a date and a number of days |
| `/retrain` | trains all models on the latest data |
| `/check_drift` | runs the drift checks against the training baseline |
| `/retrain_with_drift_detection` | retrains only if the checks say so |
| `/fetch_data` | loads data in the background, with a `/progress` endpoint for the UI |
| `/prediction_logs` | the history of forecasts made |
| `/health` | for the container's health check |

It reads candles from the `binance_klines` table and news from `crypto_news`, both filled by Airflow.

## Four models and a fallback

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

**Prophet** is Meta's forecasting library: it fits a trend with changepoints plus yearly and weekly seasonality. Ours uses multiplicative seasonality, since Bitcoin's swings grow with its price, and a 95% interval:

```python
Prophet(
    yearly_seasonality=True, weekly_seasonality=True, daily_seasonality=False,
    seasonality_mode="multiplicative",
    changepoint_prior_scale=0.05, seasonality_prior_scale=10.0,
    interval_width=0.95,
)
```

**XGBoost and LightGBM** train on engineered features (technical indicators, lags and the news features) and record their RMSE, and the training summary reports the model with the lowest RMSE.

The **statistical fallback** fits a ridge-regularised linear trend on log prices with a momentum term and a volatility band. It needs only NumPy and scikit-learn, which the app installs anyway, so there's always a model to answer with, even if Prophet's compiled Stan backend fails to install in a container. Forecasts use Prophet when it's loaded and the fallback otherwise.

## Drift detection

After each training run, the app saves statistics of the training prices as a baseline. A drift check compares new data against it:

- a two-sample **Kolmogorov–Smirnov test** (are the two samples from the same distribution?) at p < 0.05,
- t- and F-tests on the mean and variance,
- a change of more than 50% in volatility (the coefficient of variation),
- a change of more than 30% in the average price,
- and a time rule: retrain after seven days regardless.

```python
ks_stat, ks_pvalue = stats.ks_2samp(self.baseline_stats["prices"], new_prices)
if ks_pvalue < self.drift_threshold:
    drift_results["drift_detected"] = True
    drift_results["recommendations"].append("Distribution change detected - retrain model")
```

Any failed check marks drift and lists the reasons, which the dashboard shows next to the retrain button. At least 100 new samples are needed before the checks run.

## News sentiment

An RSS script fetches crypto news into the `crypto_news` table. Each article gets a keyword-based score: polarity is `(positive − negative) / (positive + negative)` over two word lists, with a class of positive, negative or neutral and a subjectivity estimate, stored as JSONB.

For Prophet, the scores become three daily regressors: average polarity, average subjectivity, and the share of positive articles. Days without news get neutral values (polarity 0, positive share 0.5).

```python
if news_data is not None and not news_data.empty:
    self.prophet_model.add_regressor("avg_polarity")
    self.prophet_model.add_regressor("avg_subjectivity")
    self.prophet_model.add_regressor("positive_ratio")
```

Each forecast shows the predicted price with its upper and lower bound, a text explanation of trend and seasonality, and the most relevant recent articles for the forecast date, picked by matching their sentiment to the predicted direction.

## Running it

The app has its own Dockerfile and Compose file and joins the orchestration stack's network to reach Postgres. A `manage-app.sh` script wraps start, stop, restart, status and logs, and the project's `start.sh` brings up the data platform and the app together.
