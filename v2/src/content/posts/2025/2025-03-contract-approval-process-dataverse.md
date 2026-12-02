---
title: "Designing a multi-step approval process in Dataverse with status reasons"
date: 2025-03-11
tags: [Dynamics 365 & Power Platform, Dataverse]
excerpt: "The second part of a CRM interview case study: contracts that need a team lead's approval, cross-checks by team members and the customer's sign-off. A data model, a status model built on status and status reason, and a Power Automate flow to drive it."
---

The other half of the CRM case study I described [last month](/mapping-flat-data-feed-to-dataverse/) was a development task. The requirements, in short:

- A **contract** has a start date, an end date, a customer and a person handling it.
- A **team lead** must approve it.
- **Other team members** must cross-check it.
- Then it goes to the **customer**, who can accept or reject it.

It's a typical approval process, and the interesting part is how much of it you can express in the data model before writing any automation.

## The data model

```mermaid
erDiagram
  CONTACT ||--o{ CONTRACT : "customer of"
  SYSTEMUSER ||--o{ CONTRACT : handles
  CONTRACT ||--o{ APPROVAL : needs
  SYSTEMUSER ||--o{ APPROVAL : gives
  SYSTEMUSER }o--o{ TEAM : "member of"
```

- **Contract**: customer (lookup to Contact), handling person (lookup to user), start and end dates, a "customer approved" flag, plus status and status reason.
- **Approval**: one row per approver per contract, with the approver (user), the approval date and its own status. Because several team members cross-check one contract, Contract to Approval is **1:N**.
- Users belong to **teams**, which tells the process who the team members and team lead are.

Making approvals their own table, rather than a few columns on the contract, is the key decision. It gives you a history of who approved what and when, any number of approvers, and something a flow can create, assign and react to.

## Status and status reason do the heavy lifting

Every Dataverse table has two built-in columns: **Status** (`statecode`, usually Active/Inactive) and **Status Reason** (`statuscode`, a choice whose values belong to a status). They're easy to overlook, but they're a ready-made state machine: you define which reasons exist under each status, and you can even restrict which transitions are allowed.

For the contract I proposed:

| Status | Status reason |
| --- | --- |
| Active | New |
| | Started |
| | Processing |
| | Pending team lead approval |
| | Team lead approved |
| | Team lead rejected |
| | Pending team member approval |
| | Team member completely approved |
| | Team member partially approved |
| | Team member completely disapproved |
| | Approvals collected |
| | Sent to customer |
| Inactive | Completed |
| | Failed |

And for each approval row: Active/*Active* while waiting, then Inactive with reason *Approved* or *Rejected*.

Why this is better than a custom "stage" choice column:

- Views like "contracts waiting for team lead approval" are a filter on one column.
- **Inactive** contracts become read-only by default, so a completed contract can't be edited by accident.
- Status reason transitions can be enforced by the platform, not only by the flow.
- Reports and dashboards understand status out of the box.

## The flow

```mermaid
flowchart TD
  new([New contract]) --> started[Contract started] --> processing[Contract processing]
  processing --> lead{Team lead approval}
  lead -->|rejected| processing
  lead -->|approved| members{Team member approvals}
  members -->|rejected| processing
  members -->|approved| collected[Contract has all approvals]
  collected --> send[Send to customer]
  send --> customer{Customer approval}
  customer -->|rejected| processing
  customer -->|approved| done([Contract completed])
```

A Power Automate cloud flow watches the contract's status reason and moves it along:

1. When a contract reaches *Processing*, create an approval row for the team lead and set *Pending team lead approval*.
2. When the team lead's approval is completed, either continue (create approval rows for the team members) or send the contract back to *Processing* with the rejection.
3. When the last team member's approval completes, count the results: all approved, partially approved or all rejected. Only "all approved" moves on to *Approvals collected*.
4. Send to the customer; their response either completes the contract or sends it back.

Every rejection loops back to *Processing*, so a contract is never stuck in a dead end, and the approval rows keep the history of every round.

## Choices I'd discuss in a real project

The case study had a fixed scope, but in a real project I'd raise a few questions:

- **Partial approval**: is two out of three team members enough? The status model has a reason for it, but the business rule has to come from someone.
- **Built-in approvals**: Power Automate's Approvals connector gives approvers a Teams and email experience for free. The Approval table is still worth keeping as the record of decisions inside Dataverse.
- **Who can change status**: field-level security or a plug-in can stop users from setting *Team lead approved* by hand and skipping the process.
- **Plug-in or flow**: if an approval must be validated in the same transaction as the save (for example, "you can't approve your own contract"), that check belongs in a synchronous plug-in. Notifications and orchestration fit a flow.

The general lesson I took from this exercise: model the process in the data first, with a proper child table and a clear status model. The automation then becomes a thin layer that moves records between states, and anyone can see where a contract stands by opening a view.
