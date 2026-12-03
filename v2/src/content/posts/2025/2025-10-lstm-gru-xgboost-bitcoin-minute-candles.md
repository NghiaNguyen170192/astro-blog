---
title: "LSTM, GRU, XGBoost, LightGBM and Random Forest on 1.4 million Bitcoin candles, and why none of them made money"
date: 2025-10-08
tags: [AI, Machine Learning]
excerpt: "Five models predicting the next minute's Bitcoin price. The LSTM won on RMSE, every model had a negative R², direction accuracy was a coin flip, and the trading simulation lost 93% while buy-and-hold made 68%. What went wrong, and how I'd set up the comparison now."
---

With eight years of minute candles collected (see the [pipeline post](/binance-klines-airflow-minio-postgres/)), our team compared five models for predicting Bitcoin's price: two recurrent neural networks, LSTM and GRU, and three tree ensembles, XGBoost, LightGBM and Random Forest. The notebook ran on Colab, with models saved to Google Drive so a disconnected session didn't mean retraining.

The headline result looks like a win for the LSTM. The details say none of the models learned anything useful, and working out why taught me more than a good result would have.

## The setup

- **Data:** 1,466,303 one-minute candles from August 2017 to August 2025. That's 500 per day, not 1,440, because of the paging bug in the previous post, so consecutive rows are usually one minute apart but jump about 16 hours at the end of each day.
- **Features:** 53 added to the raw columns, 63 in total: returns, simple and exponential moving averages over 5 to 50 periods, RSI, MACD, Bollinger Bands, volume ratios, momentum, volatility, hour and weekday, lags 1 to 10 of price, volume and returns, and rolling statistics.
- **Target:** the next row's close price.
- **Split:** chronological, 70% training (1,025,776 rows), 15% validation, 15% test (219,810 rows). Infinite values replaced, gaps filled, features capped at five standard deviations of the training data and standardised with statistics from the training set only.

The models were kept small to fit Colab's time limits:

| Model | Configuration |
|---|---|
| Random Forest | 50 trees, depth 10 |
| XGBoost | 50 trees, depth 6, learning rate 0.1, early stopping |
| LightGBM | 50 trees, 31 leaves, learning rate 0.1, early stopping |
| LSTM | 30-step windows; LSTM(50) → LSTM(25) → Dense(1), dropout 0.2, 20 epochs |
| GRU | the same shape with GRU layers |

## The results

| Model | RMSE ($) | MAE ($) | R² | MAPE | Direction accuracy |
|---|---:|---:|---:|---:|---:|
| Random Forest | 27,163 | 21,014 | −0.89 | 20.5% | 51.6% |
| XGBoost | 29,487 | 23,256 | −1.23 | 22.9% | 51.7% |
| LightGBM | 29,464 | 23,243 | −1.22 | 22.9% | 51.5% |
| **LSTM** | **26,119** | **20,431** | −0.75 | 20.1% | 49.6% |
| GRU | 30,619 | 23,849 | −1.40 | 23.4% | 49.8% |

The notebook printed "Best performing model (by RMSE): LSTM". Then it ran a trading simulation: buy when the model predicts a rise, sell when it predicts a fall, with a 0.1% fee per trade, starting from $10,000.

| Strategy | Return |
|---|---:|
| Buy and hold | **+67.8%** |
| LightGBM | −93.2% (2,472 trades) |
| XGBoost | −94.7% (2,804 trades) |
| Random Forest | −100% (22,040 trades) |

## Reading the numbers honestly

**A negative R² means worse than predicting the average.** R² compares a model with a constant prediction of the test set's mean. All five models scored below zero.

**An error of $26,000 on a one-minute forecast is enormous.** The notebook's own statistics put the standard deviation of one-row returns at about 0.18%. At $100,000 that's a move of around $180. A model that predicts "the next close equals this close" would have an RMSE of a few hundred dollars, about a hundred times better than our best model. We never computed that baseline, and it's the first thing I'd add.

**Direction accuracy of 50% is a coin flip.** For trading, direction is what matters, and no model beat chance.

**The losses come from fees and noise.** With no real signal, each trade is a coin flip that pays 0.1%. Random Forest flipped its prediction 22,040 times, and 0.1% that many times eats any capital. The boosted models traded less and lost a little less.

## Why the models failed

**1. Trees can't predict prices they've never seen.** A decision tree predicts the average of the training rows in a leaf, so no tree ensemble can output a value above the highest price in its training data. Training covered roughly 2017 to early 2023, when Bitcoin peaked near $69,000. The test period, roughly mid-2024 to August 2025, spent most of its time above that and reached $124,000. Every prediction in that range was capped, and the error grew as the price rose. Capping test features at the training range made the same problem worse for the inputs.

**2. Predicting the price level instead of the change.** The level is non-stationary: its mean and spread change over the years, so what the model learns about $10,000 Bitcoin says little about $100,000 Bitcoin. Predicting the **return** (the percentage or log change to the next row) puts every period on the same scale. It also makes the trivial baseline explicit: predicting a return of zero is the same as "no change".

**3. The rows weren't evenly spaced.** Because of the 500-candles-a-day bug, the "next row" was one minute ahead for most rows and about 16 hours ahead for the last row of each day. Rolling windows and lags crossed those gaps too. A feature called `sma_20` sometimes averaged 20 minutes and sometimes two different days.

**4. The neural networks were scored on a different sample.** To save time, the window builder used every second window, so the LSTM and GRU were evaluated on 109,890 test windows, the trees on 219,810 rows. RMSE over different samples isn't a fair ranking, even before the other problems.

**5. Filling gaps backwards leaks the future.** The cleaning step filled missing values forward and then backward. On the validation and test sets, a backward fill copies a later value into an earlier row. Here the forward fill handled almost every gap first, so it barely mattered, but in a time series it's a habit to drop.

## How I'd set it up now

- **Fix the data first**: full 1,440-minute days, gaps marked rather than bridged.
- **Predict log returns**, and convert back to prices only for display.
- **Report baselines next to every model**: persistence ("same as last minute") and zero return. A model that doesn't beat them isn't finished.
- **Walk-forward evaluation**: train on a window, test on the next period, slide forward, repeat. One split tells you about one stretch of the market; several tell you whether a result holds.
- **Score every model on the same rows**, and include direction accuracy and a trading simulation with fees. RMSE alone rewarded a model that was useless for the thing people actually wanted.
- **Choose a horizon that matters.** At one minute, the price is mostly noise. An hour or a day ahead is harder to fake and closer to a decision anyone would make.

The notebook's own closing advice ("use model versioning", "A/B testing", "automated retraining") was all reasonable, but it came after a comparison that hadn't shown any model was worth deploying. Getting the evaluation right comes before any of that. The [last post in this series](/serving-bitcoin-predictions-fallback-drift/) covers what we did deploy, and what it showed users.
