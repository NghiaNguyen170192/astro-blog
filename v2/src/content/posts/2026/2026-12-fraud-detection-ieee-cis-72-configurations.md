---
title: "Fraud detection on IEEE-CIS: 72 configurations, a chronological split, and why accuracy is the wrong number"
date: 2026-12-02
tags: [AI, Machine Learning]
excerpt: "My minor thesis compared six models, four feature sets and three ways of handling class imbalance on 590,540 card transactions. Gradient boosting led, feature engineering barely mattered, and SMOTE against undersampling was a choice between false alarms and missed fraud, not a winner."
---

My Master of AI minor thesis asked a practical question: when you build a fraud detector, which decisions actually matter? Which model, which features, and what to do about fraud being rare? I tested every combination on the IEEE-CIS Fraud Detection dataset, a Kaggle competition built on real e-commerce card transactions.

This post is the developer's version of the thesis: the setup, the results that surprised me, and what I'd tell someone building one.

## The data

- **590,540 labelled transactions**, about **3.5% fraud**.
- Two tables, transactions and identity, joined on `TransactionID`. Identity data exists for only some transactions, so many columns are mostly empty.
- Hundreds of anonymised columns. The `V1` to `V339` group alone is 339 features whose meaning isn't published, and many are almost perfectly correlated with each other.
- Time is given as `TransactionDT`, seconds from an undisclosed start date. The order is real even though the calendar isn't.

## Why the split has to follow time

The most important design decision came before any model. Fraud changes over time: new merchants, new attack patterns, new devices. A random split puts transactions from the same week, often from the same card, in both training and test, and the score measures how well the model remembers rather than how well it predicts.

So the transactions were sorted by time: the **earliest 80% for training, the latest 20% for testing** (118,108 transactions, 4,064 of them fraud). Hyperparameter tuning split the training part again the same way, earliest 80% to fit and latest 20% to validate, so the test set never influenced any choice.

As a second check, every configuration also predicted Kaggle's hidden competition data, which comes after the labelled period, and I recorded the public and private leaderboard scores. They were never used for tuning, only to see whether local results held up on data from later still.

## The 72 configurations

Every combination of:

- **4 feature sets**: the original features; the original plus engineered features (two composite identifiers built from card, address and email fields, approximating "the same customer", plus month, week, day, weekday and hour); and a **reduced** version of each.
- **3 training distributions**: the original imbalance, **SMOTE** (synthetic fraud examples interpolated between real ones) to 1:1, and **random undersampling** of legitimate transactions to 1:1.
- **6 models**: logistic regression, decision tree, random forest, LightGBM, XGBoost and CatBoost, each with class weighting.

Feature reduction ran in three steps on the training data only: drop columns with 90% or more missing values; of any pair correlated above 0.98, drop the later one; drop features with mutual information with the label below 0.001. That removed about a fifth of the columns (432 to 342, and 439 to 348 with the engineered features).

Each model and feature set got 20 Optuna trials (Bayesian search with a TPE sampler) to maximise validation ROC-AUC. The chosen hyperparameters were reused for the SMOTE and undersampling runs, so those comparisons changed only the training distribution.

## Accuracy is the wrong number

With 3.5% fraud, a model that says "legitimate" every time scores 96.5% accuracy and catches nothing. The thesis reports:

- **ROC-AUC**: how well the model ranks fraud above legitimate transactions, across all thresholds.
- **PR-AUC**: the same idea, but focused on the fraud class. On imbalanced data it's the more demanding of the two.
- **Precision and recall**: of the transactions flagged, how many were fraud; of the fraud, how much was flagged.
- **F1, balanced accuracy and MCC**, which combine those in different ways.

The gap between the two AUCs is the first lesson. In an early run, LightGBM on the original features scored a **ROC-AUC of 0.904** and a **PR-AUC of 0.527**. Its precision was 0.22: for every fraud it flagged correctly, it flagged three or four legitimate transactions.

## What the results said

**Gradient boosting led, but no single model won everything.** Averaged over the 12 feature and sampling combinations:

| Model | ROC-AUC | PR-AUC | Precision | Recall | F1 |
|---|---:|---:|---:|---:|---:|
| Logistic regression | 0.828 | 0.190 | 0.088 | **0.793** | 0.159 |
| Decision tree | 0.814 | 0.301 | 0.140 | 0.607 | 0.219 |
| Random forest | 0.886 | 0.468 | 0.392 | 0.552 | 0.363 |
| LightGBM | **0.916** | 0.548 | 0.458 | 0.594 | 0.439 |
| XGBoost | 0.916 | **0.554** | **0.523** | 0.563 | **0.468** |
| CatBoost | 0.904 | 0.509 | 0.401 | 0.612 | 0.378 |

LightGBM had the best mean ROC-AUC, locally and on both Kaggle leaderboards; XGBoost had the best PR-AUC, precision, F1 and MCC. The difference between them (0.9163 and 0.9161) is far too small to call. Logistic regression's high recall comes with a precision of 9%, which no fraud team could work with.

**Feature engineering barely mattered.** Adding the composite identifiers and time features changed the mean local ROC-AUC from 0.8775 to 0.8772, and the mean private Kaggle score went *down*, from 0.870 to 0.862. The best individual configurations did include them, but on average they didn't help.

**Feature reduction cost nothing.** Removing a fifth of the columns left the local ROC-AUC level (0.876 to 0.878) and improved the private Kaggle score (0.862 to 0.869). Fewer features, less noise, a model that generalised slightly better to later data.

**The best configurations varied by leaderboard.** The best local result was XGBoost with SMOTE and reduced engineered features (0.9217); the best private Kaggle score was LightGBM with SMOTE and the same features (0.9128). All the top configurations used gradient boosting and reduced features, but the exact winner depended on which data you scored it on, another reason not to trust a single split.

## SMOTE or undersampling: pick your error

This was the most useful result for practice. For XGBoost with reduced engineered features, on the same 4,064 test frauds:

| Training distribution | Missed fraud | False alarms |
|---|---:|---:|
| Original | 1,899 | 1,593 |
| SMOTE | 2,513 | **391** |
| Undersampling | **990** | 11,315 |

Compared with SMOTE, undersampling caught **1,523 more frauds** and raised **10,924 more false alarms**. Neither is better in general. If every alert goes to a human reviewer, SMOTE's short list is what the team can handle. If a missed fraud is expensive and alerts are cheap (an automatic step-up check, say), undersampling's net is better.

There's a catch the numbers hide. All of those counts use the default threshold of 0.5, and resampling mostly shifts where the model's probabilities fall. The ranking metrics barely moved: the original distribution actually had the best mean PR-AUC. Much of the difference between the three rows is really a difference in **threshold**. Choosing a threshold on validation data to hit a target alert volume, on the original distribution, might reach either row's trade-off without resampling at all. The thesis didn't test that, and it's the first thing I'd try next.

## What I'd tell someone building one

- **Split by time.** A random split on transaction data measures memory, not prediction.
- **Don't report accuracy.** Report PR-AUC, and precision and recall at the threshold you'll actually use.
- **Start with gradient boosting** on the raw features. In this study it beat the alternatives, and feature engineering added less than I expected.
- **Cut redundant features.** It made the models smaller without hurting them.
- **Decide the threshold from the cost of each error**, before choosing a resampling method. Resampling at a fixed threshold is a roundabout way of moving the threshold.
- **Check results on later data.** Rankings that hold from one period to the next are the ones worth trusting.
