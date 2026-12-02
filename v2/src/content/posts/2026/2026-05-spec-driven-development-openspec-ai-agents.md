---
title: "Spec-driven development with AI coding agents: what OpenSpec changed in my side project"
date: 2026-05-12
tags: [AI, AI Agents, Productivity]
excerpt: "I built much of my café order system with an AI coding agent, steered by OpenSpec: behaviour specs with scenarios, change proposals, verifiable tasks and a short agent guide with the domain rules. What worked, what I deleted, and why the specs mattered more than prompts."
---

Much of the [café order system](/cafe-order-system-ledger-reversals/) from last month was written with an AI coding agent, with me deciding, reviewing, testing and correcting. I've used agents for small tasks for a while, but a whole application with accounting rules is different: the agent needs to know what "correct" means across hundreds of files and many sessions. What made that work was **OpenSpec**, a lightweight spec-driven workflow, plus a carefully written agent guide.

## The pieces

```text
goals.md              product goals, written by me, the source of truth
AGENTS.md             always-on rules for any agent working in the repo
openspec/
  config.yaml         project context and rules for generated artifacts
  specs/<capability>/spec.md      current behaviour, one folder per capability
  changes/<change>/               an in-progress change
    proposal.md       why and what
    design.md         how
    specs/            spec deltas: added or changed requirements
    tasks.md          checklist, each task with how to verify it
  changes/archive/    completed changes, merged into specs/
```

## Specs describe behaviour, with scenarios

Each capability (inventory, recipes, payments, cash movements and so on, eighteen in the end) has a spec of **requirements**, each with **scenarios** in a WHEN/THEN form:

```markdown
### Requirement: Recipe versions
Saving a changed recipe SHALL create a new version with an effective-from timestamp;
earlier versions SHALL remain unchanged and readable.

#### Scenario: Change quantity
- **WHEN** a manager changes coffee beans from 18 g to 20 g effective now
- **THEN** version 2 is created and version 1 still shows 18 g

#### Scenario: Future effective date
- **WHEN** a manager saves version 3 effective tomorrow
- **THEN** sales completed today use version 2
```

Scenarios with concrete numbers turned out to be the most valuable part. They're unambiguous for the agent, they translate directly into tests, and when I reviewed code I could check it against a scenario instead of my memory of what I'd asked for.

## Changes are proposals first

New work starts as a **change**: a proposal saying why and what, a design saying how, the spec deltas, and a task list. Only then does implementation start. The proposal for automatic ingredient deduction, for example, listed the new tables, new permissions, the completion step, and the front-end pages it would add.

The **tasks** are where I put the most effort, because each one names its own verification:

```markdown
- [x] 3.1 Implement the stock.consume completion step; verify service tests for each stock-consumption scenario
- [x] 3.3 Add PostgreSQL concurrency tests: concurrent last-servings oversell and duplicate completion;
          verify both pass repeatedly (run 20 iterations)
- [x] 3.4 Add rollback test injecting a failure after movements are written;
          verify no movements remain and order is not completed
- [x] 3.5 Add reconciliation test asserting sum(line COGS) == sum(sale movement values) per order
```

"Implement X" alone invites an agent to declare victory early. "Implement X; verify Y" gives it a concrete finish line, and gives me a checklist for review.

When a change is done, it's **archived** and its deltas are merged into the main specs, so `specs/` always describes the system as it is.

## The agent guide holds the invariants

`AGENTS.md` is read at the start of every session. Mine is short and almost entirely **domain invariants**, the rules that must never be broken, whatever the task:

- Money is `Decimal` / `Numeric(18,2)`, never `float`.
- The backend is the source of truth for prices, totals, stock and permissions; the client never computes authoritative values.
- Every stock change is a movement row referencing its source document.
- Posted documents are never edited or deleted; corrections are reversing documents.
- Money and stock operations are idempotent and atomic.
- Lock stock rows with `SELECT ... FOR UPDATE` in sorted id order.

And one project rule in `config.yaml` that shaped every task list: every group of tasks that adds endpoints also includes backend tests, a migration when the schema changes, regenerating the API client, and the React page **with a Playwright test**. The agent never "forgot the front end" because the plan never allowed it.

## What I deleted

Early on I also wrote a set of agent **skills**: detailed, task-specific instructions for things like transactional workflows. Later I removed most of them, together with a pile of rules and command files, about 6,600 lines in one commit. Two reasons:

- **They duplicated the code.** Once a few modules existed, "follow the pattern in `payments/service.py`" was clearer than any written description of the pattern, and couldn't drift out of date.
- **More instructions made results worse, not better.** Long, overlapping guidance gave the agent more ways to misread what mattered. A short guide with the invariants, plus the specs, was enough.

## What I'd recommend

- **Write the goals yourself.** The agent can draft specs, but the product decisions have to be yours, or you'll get a plausible system that solves the wrong problem.
- **Use scenarios with real numbers.** They're the contract between you, the agent and the tests.
- **Make every task verifiable.** Name the test or check that proves it's done.
- **Keep the always-on guide short**, and put only what the agent can't infer from the code in it: invariants, conventions, constraints.
- **Review against the spec, not the diff alone.** A diff shows what changed; the scenarios tell you whether it's right.
- **Test the hard parts for real.** The concurrency tests exist because the task lists demanded them, and when the [double-reversal race](/cafe-order-system-ledger-reversals/) turned up later, the fix followed the same habit: a threaded test that reproduces it, then a database constraint.

The biggest change for me wasn't speed, although it was fast. It was that the project stayed coherent over weeks of sessions, because the specs carried the intent from one session to the next instead of my memory or the chat history.
