---
title: "Putting a judge between debating LLM agents: the design, and what 171 MMLU questions can and can't tell you"
date: 2025-12-16
tags: [AI, LLMs, AI Agents]
excerpt: "Debating LLM agents tend to give in to whoever sounds confident, so our team routed every message through a judge. Building it was fun; the evaluation taught me more: 3 questions per subject, two setups that differed in three ways, and a summary with the results swapped."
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

A few details made it work better in practice:

- **Different temperatures.** Agents run at 0.7, so they explore different solutions; the judge runs at 0.3, so its verdicts are consistent from round to round.
- **An "Olympiad" mode for maths.** Agents must state the domain, justify every step and give a final answer in a fixed format. The judge only verifies, never solves, and applies a *first fatal error* rule: it stops at the first step that's wrong and says which one, the way competition markers do. A judge that solves the problem itself and hands the answer over is just a third agent with extra authority; a judge that only points at the first broken step leaves the solving to the agents.

## The system

The app is a Streamlit UI in Docker Compose, next to an Ollama container. A small `SmartClient` class sends requests to the OpenAI API (gpt-5-mini) when a key is configured, falls back to a local model through Ollama (qwen2.5:1.5b) when it isn't, and falls back again to canned "simulation" responses if neither is reachable, so a demo never crashes.

That last fallback is fine for a classroom demo and dangerous anywhere else. A system that quietly replaces model output with canned text when the model is down will produce results that look real. In an evaluation run, failing loudly is the right behaviour.

## The evaluation

We compared the two designs on MMLU, a multiple-choice benchmark covering 57 subjects from abstract algebra to world religions:

- 3 questions per subject, 171 in total, the same questions for both designs.
- **Standard:** 3 agents, 2 rounds, following the original paper's scripts.
- **Mediated:** 2 agents plus a judge, 3 rounds.
- Both with gpt-5-mini, scored on the final answers.

When I went back to the result files for this post, they didn't match our project summary. The summary said standard debate scored 91.8% and mediated debate 94.7%. The files say:

| Design | Correct | Accuracy |
|---|---:|---:|
| Standard (3 agents, 2 rounds) | 159 / 171 | 93.0% |
| Mediated (2 agents + judge, 3 rounds) | 157 / 171 | 91.8% |

The two scripts were named with the opposite agent and round counts to the files they wrote (`gen_mmlu_3_2.py` runs 2 agents for 3 rounds and writes `mmlu_2_3.json`), and somewhere between the files and the write-up the two labels were swapped. I couldn't find 94.7% in any output.

And honestly, the corrected numbers don't say much either way. The two designs differ on **two questions out of 171**. They disagreed in only four subjects, each by one question out of three. A difference that size is well inside the noise: with 171 questions, the standard error of an accuracy around 92% is about two percentage points. Run the same evaluation with different questions, or even the same questions with a different random seed, and the ranking could flip.

The comparison also changed three things at once: the topology, the number of agents (3 against 2 plus a judge) and the number of rounds (2 against 3). Even with a clear difference, we couldn't have said which change caused it.

## What I'd do differently

- **Change one thing at a time.** Same number of answering agents, same rounds; the only difference should be whether messages go through the judge.
- **Use enough questions.** MMLU has about 14,000. A few hundred per configuration, sampled by subject, makes a two-point difference measurable; three per subject never will.
- **Measure the thing you claim to fix.** We said mediation reduces sycophancy but only measured accuracy. Sycophancy is observable directly: count how often an agent that was right in round 0 switches to a wrong answer later. That's the number the judge should drive down.
- **Report uncertainty.** A confidence interval next to each accuracy would have shown immediately that the designs were indistinguishable.
- **Generate the summary from the result files.** Numbers typed into a README by hand drift from the data. A short script that reads the outputs and writes the table can't swap labels.
- **Name files after what they contain.** `standard_3x2.json` and `mediated_2x3.json` would have prevented the mix-up.

The architecture is still worth exploring. Keeping agents' answers away from each other is a structural way to reduce conformity, and the first-fatal-error rule made the judge much more useful. What we didn't do was show that it works, and the most useful thing I learned was what showing it would actually take.
