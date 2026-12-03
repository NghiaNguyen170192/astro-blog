---
title: "LSTM, GRU, XGBoost, LightGBM and Random Forest on 1.4 million Bitcoin candles"
date: 2025-10-08
tags: [AI, Machine Learning]
excerpt: "Our team compared five models for predicting the next Bitcoin close from minute candles: two recurrent networks and three tree ensembles, 63 technical-indicator features, a chronological split, error metrics, significance tests, a risk analysis and a trading simulation with fees."
---

With eight years of minute candles collected (see the [pipeline post](/binance-klines-airflow-minio-postgres/)), our team compared five models for predicting Bitcoin's price: two recurrent neural networks, LSTM and GRU, and three tree ensembles, XGBoost, LightGBM and Random Forest. The notebook runs on Colab, with models, scalers and scaled arrays saved to Google Drive, so a disconnected session loads them instead of retraining.

## The data

1,466,303 BTC/USDT candles from August 2017 to August 2025, loaded from 2,934 daily CSV files. Over that period the price went from $4,261 to $112,363, with an annualised volatility of about 127%.

## Features

53 features are added to the raw columns, 63 in total:

- **Price:** change, percentage change, high-low range, open-close range.
- **Moving averages:** simple and exponential over 5, 10, 20 and 50 periods.
- **Indicators:** RSI (14), MACD with signal and histogram, Bollinger Bands and the position within them, ATR.
- **Volume:** 10-period average, volume ratio, price times volume.
- **Momentum and volatility:** 4-period momentum, 5-period rate of change, 10-period standard deviation.
- **Time:** hour, weekday, weekend flag.
- **Lags and rolling statistics:** lags 1, 2, 3, 5 and 10 of close, volume and returns; rolling means over 5, 10 and 20.

```python
for window in [5, 10, 20, 50]:
    df[f"sma_{window}"] = df["close"].rolling(window=window).mean()
    df[f"ema_{window}"] = df["close"].ewm(span=window).mean()

ema12 = df["close"].ewm(span=12).mean()
ema26 = df["close"].ewm(span=26).mean()
df["macd"] = ema12 - ema26
df["macd_signal"] = df["macd"].ewm(span=9).mean()
```

The target is the next row's close price.

## Split and scaling

The split is chronological, never shuffled:

| Set | Rows | Share |
|---|---:|---:|
| Training | 1,025,776 | 70% |
| Validation | 219,809 | 15% |
| Test | 219,810 | 15% |

Infinite values are replaced and gaps filled, features are capped at five standard deviations of the training data, and everything is standardised with statistics from the training set only. The target is scaled separately for the neural networks and converted back to dollars for evaluation.

## The models

The models are kept small to fit Colab's time limits:

| Model | Configuration |
|---|---|
| Random Forest | 50 trees, depth 10 |
| XGBoost | 50 trees, depth 6, learning rate 0.1, early stopping after 10 rounds |
| LightGBM | 50 trees, 31 leaves, learning rate 0.1, early stopping after 10 rounds |
| LSTM | 30-step windows; LSTM(50) → LSTM(25) → Dense(1), dropout 0.2 |
| GRU | the same shape with GRU layers |

```python
model = Sequential([
    LSTM(50, return_sequences=True, input_shape=(30, n_features)),
    Dropout(0.2),
    LSTM(25),
    Dropout(0.2),
    Dense(1),
])
model.compile(optimizer=Adam(learning_rate=0.001), loss="mse", metrics=["mae"])
callbacks = [
    EarlyStopping(monitor="val_loss", patience=5, restore_best_weights=True),
    ReduceLROnPlateau(monitor="val_loss", factor=0.5, patience=3, min_lr=1e-7),
]
model.fit(X_train_seq, y_train_seq, validation_data=(X_val_seq, y_val_seq),
          epochs=20, batch_size=64, callbacks=callbacks)
```

The recurrent networks train on every second 30-step window to save time. Each epoch takes about a minute on Colab; the GRU took about 15 minutes in total.

## Results

On the test set:

| Model | RMSE ($) | MAE ($) | R² | MAPE | Direction accuracy | Test samples |
|---|---:|---:|---:|---:|---:|---:|
| Random Forest | 27,163 | 21,014 | −0.89 | 20.5% | 51.6% | 219,810 |
| XGBoost | 29,487 | 23,256 | −1.23 | 22.9% | 51.7% | 219,810 |
| LightGBM | 29,464 | 23,243 | −1.22 | 22.9% | 51.5% | 219,810 |
| **LSTM** | **26,119** | **20,431** | −0.75 | **20.1%** | 49.6% | 109,890 |
| GRU | 30,619 | 23,849 | −1.40 | 23.4% | 49.8% | 109,890 |

By RMSE, the LSTM came first, Random Forest second and LightGBM third. XGBoost had the best direction accuracy at 51.7%.

## Statistical tests

Paired t-tests on the tree models' errors found significant differences between every pair (p < 0.000001): Random Forest's errors were lower than XGBoost's and LightGBM's, and LightGBM's lower than XGBoost's. A Shapiro–Wilk test showed the residuals aren't normally distributed.

## Risk analysis

| Model | 95% VaR of error ($) | Error volatility ($) | MAE ($) |
|---|---:|---:|---:|
| Random Forest | 49,339 | 17,225 | 21,014 |
| XGBoost | 52,344 | 18,175 | 23,256 |
| LightGBM | 52,126 | 18,169 | 23,243 |

## Trading simulation

The last section simulates a simple strategy: buy when the model predicts a rise, sell when it predicts a fall, with a 0.1% fee per trade and $10,000 of starting capital.

| Strategy | Return | Trades |
|---|---:|---:|
| Buy and hold | **+67.8%** | 1 |
| LightGBM | −93.2% | 2,472 |
| XGBoost | −94.7% | 2,804 |
| Random Forest | −100% | 22,040 |

Over the test period, buying and holding beat every model-driven strategy. The [last post in this series](/serving-bitcoin-predictions-fallback-drift/) covers the web app that serves forecasts to users.
