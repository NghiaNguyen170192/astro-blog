---
title: "Domain events, a transactional outbox and idempotent commands in a .NET 10 API"
date: 2026-02-10
tags: [.NET, ASP.NET Core, C#]
excerpt: "A donation API for a cloud computing course gave me a reason to build the reliability patterns I usually only read about: domain events captured into an outbox in the same transaction, a background processor, and a pipeline behavior that makes commands safe to retry."
---

For a cloud computing course, I extended the donation-management API I've been building on the side since 2022: donors, payment methods, recurring schedules, transactions, journal entries and receipts, in a simulated workflow with no real payments. The domain is close to the nonprofit CRM work I do in Dynamics 365, but on plain .NET 10, EF Core and PostgreSQL. It was a good excuse to implement three patterns properly: **domain events**, a **transactional outbox**, and **idempotent commands**.

## The problem these patterns solve

A donation goes through several steps: record the transaction, write a journal line, generate a receipt, notify the donor. If the API does all of that inline in one request, any failure halfway leaves things inconsistent: a transaction without a journal line, or a "thank you" email for a gift that was rolled back.

The usual answer is to save the main change, then let the follow-up work happen afterwards, reliably. "Reliably" is where it gets interesting.

## Domain events on the entities

Entities collect events when something meaningful happens to them. The base `Entity` class keeps a list:

```csharp
public abstract class Entity
{
    private readonly List<IDomainEvent> domainEvents = new();
    public IReadOnlyCollection<IDomainEvent> DomainEvents => domainEvents.AsReadOnly();

    protected void AddDomainEvent(IDomainEvent eventItem) => domainEvents.Add(eventItem);
    public void ClearDomainEvents() => domainEvents.Clear();
}
```

A transaction that succeeds raises `TransactionSucceededDomainEvent`, a generated receipt raises `DonationReceiptGeneratedDomainEvent`, and so on. Each event has handlers, discovered from the container by type:

```csharp
var handlerType = typeof(IDomainEventHandler<>).MakeGenericType(domainEvent.GetType());
foreach (var handler in serviceProvider.GetServices(handlerType))
{
    // invoke Handle(domainEvent, cancellationToken)
}
```

## The outbox: events saved with the data

The key rule: **events are stored in the same database transaction as the change that raised them**. The EF Core `DbContext` does it in `SaveChangesAsync`:

```csharp
private void CaptureDomainEventsAsOutboxMessages()
{
    var entries = ChangeTracker.Entries<Entity>().Where(e => e.Entity.DomainEvents.Any()).ToList();

    foreach (var entry in entries)
    {
        foreach (var domainEvent in entry.Entity.DomainEvents)
        {
            var message = DomainEventIntegrationMapper.Map(domainEvent, correlationId, idempotencyKey);
            if (HasOutboxMessage(message.IdempotencyKey, message.MessageType)) continue;

            OutboxMessages.Add(OutboxMessage.Create(
                message.MessageType, message.Payload, message.CorrelationId, message.IdempotencyKey));
        }
        entry.Entity.ClearDomainEvents();
    }
}
```

Each event becomes an `OutboxMessage` row (type, JSON payload, correlation id, idempotency key) and is committed atomically with the transaction or receipt row. Either both exist or neither does. There's no moment where the data is saved but the event is lost, or the event is published for data that was rolled back.

Two details I'm glad I added:

- **Duplicate check on idempotency key + message type**, both in the change tracker's local rows and in the database, so retrying the same request doesn't queue the same event twice.
- **Events on deleted or detached entities are dropped**, because a deleted entity's "created" event shouldn't fire.

## The processor

A `BackgroundService` in the API wakes up every five seconds and sends a `ProcessOutboxMessagesCommand` through MediatR. The handler takes a batch of pending messages (20 by default) and, for each one, in its own transaction:

1. Loads the message and deserializes the domain event.
2. Publishes the integration event.
3. Dispatches the domain event to its handlers.
4. Marks the message processed and saves.

If anything throws, a separate transaction records the failure on the message, so it's visible and can be retried, and the processor moves on to the next message instead of stopping.

This gives **at-least-once** delivery: if the process crashes after publishing but before marking the message processed, it will be published again. That's why the next part matters.

## Idempotent commands

Clients retry. Networks drop responses after the server has done the work. A donor double-clicks "Give". An `IdempotencyBehavior` in the MediatR pipeline handles this for commands:

```csharp
public async Task<TResponse> Handle(TRequest request, RequestHandlerDelegate<TResponse> next, CancellationToken ct)
{
    var existing = await idempotencyRepository.GetByCorrelationIdAsync(correlationId, typeof(TRequest).Name, ct);
    if (existing != null)
    {
        return DeserializeResponse(existing.ResponseData);   // same answer, no second donation
    }

    var response = await next(ct);
    // store the response with a 24-hour expiry
    return response;
}
```

The first request with a given id runs normally and its response is stored for 24 hours. A repeat returns the stored response without running the command again. Combined with idempotency keys on outbox messages, a retried request can't create a second transaction or a second set of events.

If the idempotency store itself fails, the behavior logs a warning and lets the command run, a deliberate choice for a demo app. For real payments I'd fail closed instead.

## What I'd change

- **One key concept, not two.** The behavior keys on a correlation id, the outbox on an idempotency key that falls back to the correlation id. Correlation ids are for tracing; idempotency keys are for deduplication, and they should come from the client (an `Idempotency-Key` header). Keeping them separate everywhere would be clearer.
- **Handlers must be idempotent too.** At-least-once delivery means a domain event handler can run twice. Every handler should check whether its work is already done, such as "journal line for this transaction exists".
- **Poison messages.** Failed messages are recorded, but there's no maximum attempt count yet. After N failures a message should be parked for a person to look at, not retried forever.
- **Dispatching inside the outbox transaction.** Running the domain event handlers inside the same transaction that marks the message processed is simple, but one slow handler holds the transaction open. For heavier work, handlers could enqueue their own jobs instead.

None of this needed a message broker or extra infrastructure: one table, one background service and one pipeline behavior. That's what I like most about the outbox pattern. It gets you most of the reliability of a distributed system while everything still lives in one database.
