---
title: "Domain-driven design in a small .NET API: aggregates, invariants and ids instead of navigation"
date: 2026-11-14
tags: [.NET, C#, ASP.NET Core]
excerpt: "DDD is often explained with huge systems. My donation API is small enough to show the parts that pay off anyway: entities that can't be put in an invalid state, an aggregate root that owns its rules, references by id, and domain events instead of side effects."
---

Domain-driven design gets explained with large systems and a lot of vocabulary. I find it easier to see in a small codebase where each idea has to earn its place. My donation API (.NET 10, PostgreSQL, MediatR, the same project behind the [outbox post](/domain-events-outbox-idempotency-dotnet/)) has contacts, payment methods, payment schedules, transactions, journals and receipts. This post walks through how its domain layer is built and why.

## The layers

The solution follows the usual clean architecture split:

```text
NetCore.Donation.Domain                     entities, value objects, domain events, repository interfaces
NetCore.Donation.Application                MediatR commands, queries and handlers
NetCore.Donation.Infrastructure.Database    EF Core DbContext, configurations, repositories, migrations
NetCore.Donation.Api                        controllers, OData, Problem Details
```

The rule that matters is the direction of references: **the domain project references nothing else in the solution**, not EF Core and not MediatR. Repository interfaces (`IPaymentScheduleRepository`, `ITransactionRepository`) and `IUnitOfWork` live in the domain; their implementations live in infrastructure. The domain describes what the business needs, and infrastructure decides how.

## Entities that can't be invalid

Every entity has private setters and is created through a static factory that validates first:

```csharp
public class Transaction : Entity
{
    public decimal Amount { get; private set; }
    public Guid PaymentScheduleId { get; private set; }
    public TransactionStatus Status { get; private set; }
    public DateOnly BookDate { get; private set; }
    public DateOnly ReceivedDate { get; private set; }

    public static Transaction CreatePending(decimal amount, Guid paymentScheduleId, /* ... */ DateOnly bookDate, bool isRecurring)
    {
        Validate(amount, paymentScheduleId, /* ... */ bookDate, bookDate);
        var transaction = new Transaction { Id = Guid.NewGuid(), Amount = amount, Status = TransactionStatus.Pending, /* ... */ };
        transaction.AddDomainEvent(new TransactionPendingDomainEvent(transaction.Id, /* ... */ isRecurring));
        return transaction;
    }
}
```

`Validate` checks what must always be true: the amount is positive, the ids aren't empty, the payment type is a defined enum value, and the received date isn't before the book date. Because nothing outside the class can set `Amount` or `Status`, **the only way to get a `Transaction` is through code that enforces those rules**. A handler can't forget a check, because there is nowhere else to put a value.

The status works the same way. A transaction starts as `Pending` and can only move on through methods:

```csharp
public void MarkSucceeded()
{
    EnsurePending();
    Status = TransactionStatus.Succeeded;
    ReceivedDate = DateOnly.FromDateTime(DateTime.UtcNow);
    AddDomainEvent(new TransactionSucceededDomainEvent(Id, ContactId, PaymentScheduleId, Amount));
}

private void EnsurePending()
{
    if (Status != TransactionStatus.Pending)
        throw new InvalidOperationException($"Transaction '{Id}' cannot leave status '{Status}'.");
}
```

A succeeded transaction can't fail later and a failed one can't succeed. That rule is a few lines in one place, instead of a check repeated in every handler that touches a transaction.

## The aggregate root owns the rules between entities

Some rules involve more than one entity: a journal entry or a receipt may only exist for a **succeeded** transaction that **belongs to this donation**. Those rules go on the aggregate root, `PaymentSchedule`, which marks itself with `IAggregateRoot`:

```csharp
public Receipt IssueReceipt(Transaction transaction)
{
    EnsureOwns(transaction);
    if (transaction.Status != TransactionStatus.Succeeded)
        throw new InvalidOperationException("Receipts can only be generated for succeeded transactions.");

    return Receipt.Create(ContactId, transaction.Id, Id);
}

private void EnsureOwns(Transaction transaction)
{
    if (transaction.PaymentScheduleId != Id || transaction.ContactId != ContactId)
        throw new InvalidOperationException("The transaction does not belong to this donation.");
}
```

The schedule also creates its own transactions with `StartTransaction`, copying its amount, contact and payment method. Nothing creates a `Transaction` with an amount that disagrees with its schedule, because handlers ask the schedule for one.

`Receipt.Create` and `Journal.Create` are still public factories, so a determined developer could bypass the root. I accept that: the methods on the root are the obvious path, and code review catches the rest. Making every child constructor `internal` would be stricter, but it fights EF Core and tests for little gain in a codebase this size.

## References by id, not navigation properties

`Transaction` holds `PaymentScheduleId`, `ContactId` and `PaymentMethodId`, not `PaymentSchedule`, `Contact` and `PaymentMethod` objects. The EF configuration still creates real foreign keys:

```csharp
builder.HasOne<PaymentSchedule>()
    .WithMany()
    .HasForeignKey(transaction => transaction.PaymentScheduleId)
    .OnDelete(DeleteBehavior.Restrict);
```

The database keeps referential integrity, but the object model has **no path from one aggregate into another**. That has practical benefits:

- Loading a transaction never drags in a contact graph, so there are no surprise lazy loads or huge includes.
- A handler that changes a transaction can't accidentally change the contact through a navigation property and save both.
- Aggregates stay small enough to load, change and save in one transaction, which is what an aggregate is for.

When a handler needs data from several aggregates, it loads each through its own repository. The one exception is `Contact.Country`, a lookup that's read far more than written; I kept that navigation because it simplifies every read model and Country is reference data, not something a contact changes.

## Domain events instead of side effects

When a donation is created, a receipt should be generated and messages should go out. The entity doesn't do any of that. It records what happened:

```csharp
schedule.RaiseDonationCreated(request.PaymentType);   // adds DonationCreatedDomainEvent
await paymentScheduleRepository.AddAsync(schedule, cancellationToken);
await unitOfWork.SaveChangesAsync(cancellationToken);
```

The base `Entity` keeps a private list of `IDomainEvent`s, and `SaveChangesAsync` turns them into outbox rows in the same database transaction (the details are in the [outbox post](/domain-events-outbox-idempotency-dotnet/)). The domain stays free of HTTP calls, PDF generation and message brokers, and the reactions can't happen for a change that didn't commit.

## Identity and equality

The `Entity` base class defines equality by `Id` and type, and treats two unsaved entities (`Id == Guid.Empty`) as different. `ValueObject` defines equality by components. That split is the textbook one, and the practical reason for it is collections: a `HashSet<Contact>` or a `Distinct()` over entities behaves correctly only if equality means "same row", not "same reference".

## What the handler looks like as a result

With the rules in the domain, the application layer is coordination only:

```csharp
var contact = await contactRepository.FindByEmailAsync(request.Email, cancellationToken)
              ?? Contact.Create(/* ... */);
var paymentMethod = PaymentMethod.Create(contact.Id, request.PaymentMethodName);
var schedule = PaymentSchedule.Create(contact.Id, paymentMethod.Id, request.Amount, today, interval);
schedule.RaiseDonationCreated(request.PaymentType);
// add to repositories, then one SaveChangesAsync
```

The handler reads like the use case: find or create the donor, record how they pay, record what they promised. Every "is this allowed?" question is answered by the entities.

## What I'd tell myself at the start

- **Start with factories and private setters.** It's the cheapest DDD habit and catches the most bugs.
- **Put a rule on the aggregate root when it spans entities**, and keep aggregates small enough to save in one go.
- **Reference other aggregates by id.** Keep the foreign key in the database, drop the navigation in the model.
- **Record events, react elsewhere.** It keeps the domain testable without mocks: create an entity, call a method, assert on its state and its events.

None of this needs a big system. A small one is where it's cheapest to start.
