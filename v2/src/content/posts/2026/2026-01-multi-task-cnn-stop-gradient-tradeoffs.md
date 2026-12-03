---
title: "One CNN, three tasks: shared features, stop-gradient and two designs compared"
date: 2026-01-28
tags: [AI, Machine Learning]
excerpt: "A multi-task network for 3,000 tiny images: a 10-class label, a 32-class label and a number to regress. Our first design shared features from one head to another and blocked gradients from the third; the final one was simpler. How each was built and how they scored."
---

The group project in Deep Learning was a **multi-task learning** problem: one network, one input, three outputs. Each input is a 32×32 grayscale image, and for each image the model predicts:

- **Task A:** one of 10 classes, about 300 images each.
- **Task B:** one of 32 classes, between 75 and 113 images each.
- **Task C:** a number between 0 and 1.

There are only **3,000 images**, split 2,400 for training and 600 for validation, stratified by Task A, and standardised with the training set's mean and standard deviation. No pretrained models were allowed. With so little data per class, especially for Task B, the bet behind multi-task learning is that the three tasks share structure: features learned for one should help the others.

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

- **Feed Task A's features into Task B.** B is the hardest task, so its head receives A's 64-dimensional features next to its own. If the 10 coarse classes say something about the 32 fine ones, B can use it.
- **Stop Task C's gradients at the backbone.** A regression loss could pull the shared features towards whatever predicts the number, at the expense of the two classification tasks. A custom layer that calls `tf.stop_gradient` sits between the backbone and head C, so head C trains on the shared features but can't change them. A plain `Lambda` layer wouldn't reload from a saved model in Keras 3, so it's a registered subclass:

```python
@tf.keras.utils.register_keras_serializable(package="Custom")
class StopGradientLayer(layers.Layer):
    def call(self, inputs):
        return tf.stop_gradient(inputs)
```

Loss weights were 1.0 for A, 1.5 for B (to push the hardest task) and 0.3 for C. We trained with three seeds (42, 43 and 44), with checkpointing, early stopping on B's validation accuracy and a learning rate reduced on plateaus.

## The final design: simpler, no stop-gradient

The version we submitted a week later is simpler:

```python
x = Conv2D(32, 3, padding="same", activation="relu")(inputs)
x = MaxPooling2D(2)(x)
x = Conv2D(64, 3, padding="same", activation="relu")(x)
x = MaxPooling2D(2)(x)

a = Conv2D(64, 3, padding="same", activation="relu")(x)
a = Flatten()(MaxPooling2D(2)(a))
a = Dropout(0.6)(Dense(128, activation="relu")(a))
output_A = Dense(10, activation="softmax", name="output_A")(a)

b = Dropout(0.6)(Dense(64, activation="relu")(GlobalAveragePooling2D()(x)))
output_B = Dense(32, activation="softmax", name="output_B")(b)

c = Dense(64, activation="relu")(GlobalAveragePooling2D()(x))
output_C = Dense(1, activation="linear", name="output_C")(c)
```

A two-layer shared stem, a deeper head for A, global average pooling for B and C, no feature sharing from A to B and no stop-gradient. It compiles with Adam at a learning rate of 3e-4 and loss weights of 1.2 for A, 0.7 for B and 0.4 for C.

## Results

On the 600 validation images:

| Task | First design | Final design | Chance level |
|---|---:|---:|---:|
| A accuracy | 23.7% | **37.7%** | 10% |
| B accuracy | **6.7%** | 3.2% | 3.1% |
| C mean absolute error | 0.212 | **0.142** | about 0.25 for predicting the mean |

In the final design, Task C's predictions correlate 0.79 with the true values (R² 0.63, RMSE 0.173). Task A improved from 23.7% to 37.7%, and Task B went from 6.7% to 3.2%.
