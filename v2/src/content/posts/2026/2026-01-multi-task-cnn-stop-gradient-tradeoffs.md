---
title: "One CNN, three tasks: stop-gradient, shared features and the task that lost"
date: 2026-01-28
tags: [AI, Machine Learning]
excerpt: "A multi-task network for 3,000 tiny images: a 10-class label, a 32-class label and a number to regress. Our first design shared features from one head to another and blocked gradients from the third. The final one dropped both, improved two tasks a lot, and pushed the hardest one down to chance."
---

The group project in Deep Learning was a **multi-task learning** problem: one network, one input, three outputs. Each input is a 32×32 grayscale image, and for each image the model predicts:

- **Task A:** one of 10 classes, about 300 images each.
- **Task B:** one of 32 classes, between 75 and 113 images each.
- **Task C:** a number between 0 and 1.

There are only **3,000 images**, split 2,400 for training and 600 for validation, stratified by Task A. No pretrained models were allowed. With so little data per class, especially for Task B, the bet behind multi-task learning is that the three tasks share structure: features learned for one should help the others.

## The basic shape

A multi-task network has a shared **backbone** of convolutional layers and one **head** per task. The total loss is a weighted sum of the task losses, and the weights decide how much each task pulls on the shared layers:

```text
loss = w_A · crossentropy_A + w_B · crossentropy_B + w_C · MSE_C
```

In Keras that's one `Model` with three named outputs and a `loss_weights` dictionary. The interesting decisions are what the heads share and which gradients reach the backbone.

## The first design: share A with B, isolate C

```mermaid
flowchart TB
  X[32×32 image] --> S[Shared conv backbone: 32 → 64 → 128 filters]
  S --> A[Head A: conv, pooling, Dense 64]
  A --> OA[10 classes]
  S --> B[Head B: conv, Flatten]
  A -. A's features .-> CAT[Concatenate]
  B --> CAT --> B2[Dense 256] --> OB[32 classes]
  S --> SG[StopGradient] --> C[Head C: pooling, Dense 32] --> OC[sigmoid, 0 to 1]
```

Two ideas went into it:

- **Feed Task A's features into Task B.** B was the hardest task, so its head received A's 64-dimensional features next to its own. If the 10 coarse classes say something about the 32 fine ones, B can use it.
- **Stop Task C's gradients at the backbone.** The worry was that a regression loss would pull the shared features towards whatever predicts the number, at the expense of the two classification tasks. A custom layer that calls `tf.stop_gradient` sits between the backbone and head C, so head C trains on the shared features but can't change them. (A plain `Lambda` layer wouldn't reload from a saved model in Keras 3, so it had to be a registered subclass.)

```python
@tf.keras.utils.register_keras_serializable(package="Custom")
class StopGradientLayer(layers.Layer):
    def call(self, inputs):
        return tf.stop_gradient(inputs)
```

Loss weights were 1.0 for A, 1.5 for B (to push the hardest task) and 0.3 for C. We trained with three seeds (42, 43 and 44), early stopping on B's validation accuracy, and on the validation set the first version reached:

| Task | First design | Chance level |
|---|---:|---:|
| A accuracy | 23.7% | 10% |
| B accuracy | 6.7% | 3.1% |
| C mean absolute error | 0.212 | about 0.25 for predicting the mean |

Everything beat chance, but not by much, and C was barely better than always guessing the average.

## The final design: simpler, and no stop-gradient

The version we submitted a week later was simpler: a two-layer shared stem (32 and 64 filters), a deeper head for A with a dense layer, global average pooling for B and C, no feature sharing from A to B, and **no stop-gradient**. Loss weights became 1.2, 0.7 and 0.4, with a lower learning rate (3e-4).

| Task | First design | Final design |
|---|---:|---:|
| A accuracy | 23.7% | **37.7%** |
| B accuracy | **6.7%** | 3.2% |
| C mean absolute error | 0.212 | **0.142** |

Task C improved the most: its error fell by a third, and its predictions correlated 0.79 with the true values (R² 0.63). A plausible reason is that once C's gradients reached the backbone, the shared features could learn what C needed instead of making do with features shaped only by the classification tasks. The stop-gradient was there to protect the other tasks from a problem we had never measured.

Task A improved too. And Task B fell to **3.2%, chance level for 32 classes**. Looking at its predictions, it chose the same few classes again and again, whatever the image.

## What the comparison can and can't say

It's tempting to say "removing stop-gradient helped A and C and hurt B". The honest version is weaker: between the two designs we changed the backbone, all three heads, the feature sharing, the stop-gradient, the loss weights and the learning rate. Any of those could explain any of the changes. Lowering B's weight from 1.5 to 0.7 and replacing its head with a single pooled dense layer are at least as likely to explain B's collapse as anything else.

A few more things I'd do differently:

- **Don't pick the best seed on the validation set and then report that seed's validation score.** Choosing the best of three seeds by B's validation accuracy and quoting that number is optimistic by construction. Report the mean and spread over seeds, or keep a separate test set for the final number.
- **Look at the confusion matrix, not just accuracy.** An accuracy just above chance can hide a model that predicts two classes for everything. The per-class predictions showed it immediately.
- **Keep regression outputs in range.** The final model's linear output for C produced values down to −0.08 for a target defined on 0 to 1. A sigmoid, or clipping at prediction time, is free.

## What I took from it

- In multi-task learning, **tasks compete for the shared layers**, and the loss weights decide who wins. A gain on two tasks can hide a collapse on the third, so read every task's metric, every time.
- **Stop-gradient is a strong intervention.** It stops a task from shaping the shared features, which protects the others only if that task really was hurting them. Measure that before adding it.
- **Change one thing per experiment.** Six changes at once gave us a better model and no idea why.
