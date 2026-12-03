---
title: "Putting a judge between debating LLM agents: a star-topology debate system evaluated on MMLU"
date: 2025-12-16
tags: [AI, LLMs, AI Agents]
excerpt: "When LLM agents debate, they tend to give in to whoever sounds confident. Our team built a debate system where agents never see each other and a judge mediates every round, with an Olympiad mode for maths, hybrid cloud and local inference, and an MMLU evaluation."
---

For the final project in Intelligent Decision Making, our team built on a 2023 paper by Du et al., *Improving Factuality and Reasoning in Language Models through Multiagent Debate*. In their setup, several copies of a language model answer a question, read each other's answers, and revise over a few rounds. The answers they agree on at the end are more often right than any single first answer.

A known weakness is **sycophancy**: models trained to be agreeable tend to adopt a confident peer's answer, even a wrong one, and the debate collapses into false agreement. Our idea was to change who talks to whom.

## From a mesh to a star

```mermaid
flowchart LR
  subgraph Standard["Standard debate"]
    A1[Agent A] <--> B1[Agent B]
    A1 <--> C1[Agent C]
    B1 <--> C1
  end
  subgraph Mediated["Mediated debate"]
    A2[Agent A] --> J[Judge]
    B2[Agent B] --> J
    J -->|feedback only| A2
    J -->|feedback only| B2
  end
```

In the **standard** debate, every agent sees every other agent's full answer and is asked to update its own. In the **mediated** debate, agents never see each other. Each round, a judge reads all the answers and writes critical feedback, and each agent revises using only that feedback and its own previous answer. If one agent is confidently wrong, the others never see its confidence, only the judge's assessment of the reasoning.

```mermaid
sequenceDiagram
  participant A as Agent A
  participant B as Agent B
  participant J as Judge
  Note over A,B: Round 0: independent answers
  loop each later round
    A->>J: answer
    B->>J: answer
    J->>A: feedback (no peer answer)
    J->>B: feedback (no peer answer)
    A->>A: revise
    B->>B: revise
  end
```

Two details shape how it behaves:

- **Different temperatures.** Agents run at 0.7, so they explore different solutions; the judge runs at 0.3, so its verdicts are consistent from round to round.
- **An "Olympiad" mode for maths.** Agents must state the domain, justify every step and give a final answer in a fixed format. The judge only verifies, never solves, and applies a *first fatal error* rule: it stops at the first step that's wrong and says which one, the way competition markers do, then returns CONSENSUS or REJECTED.

## The system

The app is a Streamlit UI in Docker Compose, next to an Ollama container:

```mermaid
flowchart LR
  UI[Streamlit UI] --> SIM[Debate engine]
  SIM --> SC[SmartClient]
  SC -->|1| O[OpenAI gpt-5-mini]
  SC -->|2| L[Ollama qwen2.5:1.5b]
  SC -->|3| D[Simulation mode]
```

A small `SmartClient` class sends requests to the OpenAI API when a key is configured, switches to a local model through Ollama when it isn't, and falls back to built-in simulated responses if neither is reachable, so a live demo keeps working without a network. `DebateAgent` and `JudgeAgent` classes hold each participant's history, system prompt and temperature, and the UI shows every round side by side.

## The evaluation

We compared the two designs on MMLU, a multiple-choice benchmark covering 57 subjects from abstract algebra to world religions. Three scripts make up the pipeline: one samples questions from the Hugging Face dataset, one runs each debate configuration, and one scores the final answers per subject.

- 3 questions per subject, 171 in total, the same questions for both designs.
- **Standard:** 3 agents, 2 rounds, following the original paper's prompts.
- **Mediated:** 2 agents plus a judge, 3 rounds.
- Both with gpt-5-mini.

| Design | Correct | Accuracy |
|---|---:|---:|
| Standard (3 agents, 2 rounds) | 159 / 171 | 93.0% |
| Mediated (2 agents + judge, 3 rounds) | 157 / 171 | 91.8% |

The two designs gave the same score in 53 of the 57 subjects. In the other four, each differed by one question out of three:

| Subject | Standard | Mediated |
|---|---:|---:|
| High school macroeconomics | 2/3 | 3/3 |
| Moral scenarios | 3/3 | 2/3 |
| Professional law | 3/3 | 2/3 |
| Security studies | 2/3 | 1/3 |

Both designs answered every question correctly in the mathematics, physics, computer science and logic subjects.
