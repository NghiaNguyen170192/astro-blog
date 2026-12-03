---
title: "Auditable fields in EF Core: created and modified, set in one place"
date: 2024-09-17
tags: [.NET, C#]
excerpt: "Every table in my donation API has CreatedDate, CreatedBy, ModifiedDate and ModifiedBy, and no handler ever sets them. How SaveChanges stamps them, how to get the current user in without the domain knowing about HTTP, and the four ways audit fields quietly go wrong."
---

"Who created this record, and when was it last changed?" is the first question in almost every support ticket. So every entity in my donation API carries four audit columns, and none of its 24 command handlers ever sets them. This post shows how, including the part that isn't finished yet.

## The columns live on the base entity

```csharp
public abstract class Entity
{
    public virtual Guid Id { get; set; }

    public DateTime CreatedDate { get; set; }
    public Guid CreatedBy { get; set; }
    public DateTime ModifiedDate { get; set; }
    public Guid ModifiedBy { get; set; }

    // domain events, equality ...
}
```

Every entity derives from `Entity`, so every table gets the columns without anyone remembering to add them. The shared entity configuration indexes the two dates, because "changed since" is the most common filter in support queries and sync jobs:

```csharp
public class EntityTypeConfiguration<T> : IEntityTypeConfiguration<T> where T : Entity
{
    public virtual void Configure(EntityTypeBuilder<T> builder)
    {
        builder.HasKey(entity => entity.Id);
        builder.HasIndex(entity => entity.CreatedDate);
        builder.HasIndex(entity => entity.ModifiedDate);
    }
}
```

## SaveChanges stamps them

The `DbContext` overrides `SaveChangesAsync`. Before saving, it walks the change tracker. This is the loop with two improvements from later in this post already applied (one clock reading per save, and a real user id); the repository still reads the clock per entry and stamps `Guid.Empty`:

```csharp
private void AuditableSaveChanges()
{
    var now = DateTime.UtcNow;
    foreach (var entry in ChangeTracker.Entries<Entity>().Where(e => e.State is not EntityState.Unchanged))
    {
        entry.Entity.ModifiedDate = now;
        entry.Entity.ModifiedBy = currentUserId;

        if (entry.State != EntityState.Added) continue;

        if (entry.Entity.Id == Guid.Empty) entry.Entity.Id = Guid.NewGuid();
        entry.Entity.CreatedDate = now;
        entry.Entity.CreatedBy = currentUserId;
    }
}
```

It runs inside the same database transaction as the save and before domain events are captured into the outbox (the outbox came later, see [that post](/domain-events-outbox-idempotency-dotnet/)), so an outbox message and the row it describes always agree on when the change happened.

Two details that are easy to get wrong:

- **Use UTC.** `DateTime.Now` gives server-local time, which changes with daylight saving and with the server you deploy to. Convert to the user's time zone when displaying, never when storing.
- **Read the clock once per save.** If a command adds a schedule and its first transaction, both should carry the same timestamp. Calling `DateTime.UtcNow` per entry gives them microseconds apart, which makes "what was created together" queries harder than they need to be.

## Who is "the current user"?

Here's the honest part: in the repository today, `CreatedBy` and `ModifiedBy` are stamped with `Guid.Empty`. The API's authentication isn't wired up yet (the identity provider exists, but the API doesn't validate its tokens), so there's no user to record. The columns are in place so that turning auth on doesn't need a migration on every table.

The design for filling them is already used in the same `DbContext` for correlation ids. The domain defines a small interface:

```csharp
public interface ICurrentUserAccessor
{
    Guid UserId { get; }
}
```

The API implements it from the token's `sub` claim, and the migration runner and background jobs implement it with a fixed **system user id**, so seeded and scheduled changes are distinguishable from both real users and "unknown":

```csharp
public sealed class HttpCurrentUserAccessor(IHttpContextAccessor http) : ICurrentUserAccessor
{
    public Guid UserId =>
        Guid.TryParse(http.HttpContext?.User.FindFirstValue("sub"), out var id) ? id : SystemUsers.Anonymous;
}
```

The `DbContext` takes it as an optional constructor parameter, exactly like `ICorrelationIdAccessor`. The domain never sees `HttpContext`, and tests pass a fake.

If you prefer to keep the `DbContext` thin, the same logic fits in a `SaveChangesInterceptor` registered with `AddInterceptors(...)`. I kept it in the context because the outbox capture already lives there and the two need to run in a known order.

## Four ways audit fields go wrong

**1. Anyone can overwrite `CreatedDate`.** The properties have public setters, so an update handler that maps a DTO onto an entity can overwrite the creation date with whatever the client sent. The stamping code doesn't touch `Created*` on updates, which means a bad value would be saved. The fix is one line per column in the stamping loop for modified entries:

```csharp
entry.Property(e => e.CreatedDate).IsModified = false;
entry.Property(e => e.CreatedBy).IsModified = false;
```

Now EF never sends those columns in an `UPDATE`, whatever the entity says.

**2. Bulk operations skip the change tracker.** `ExecuteUpdateAsync`, `ExecuteDeleteAsync` and raw SQL go straight to the database, so `SaveChanges` never sees them and nothing gets stamped. Either set the columns explicitly in the bulk call:

```csharp
await db.Transactions
    .Where(t => t.Status == TransactionStatus.Pending && t.BookDate < cutoff)
    .ExecuteUpdateAsync(s => s
        .SetProperty(t => t.Status, TransactionStatus.Failed)
        .SetProperty(t => t.ModifiedDate, DateTime.UtcNow)
        .SetProperty(t => t.ModifiedBy, SystemUsers.Jobs));
```

or accept that bulk changes aren't audited and say so in the code review checklist.

**3. Database defaults written for another database.** The model builder in this project still has a convention from a SQL Server past: properties marked `[DatabaseGenerated]` get `HasDefaultValueSql("GetDate()")` or `newsequentialid()`. Nothing uses it today, but on PostgreSQL the first migration that did would fail, because those are SQL Server functions. If you want database-side defaults, make them provider-aware (`now()` and `gen_random_uuid()` on Postgres), or keep stamping in code as here, where the provider doesn't matter.

**4. Treating audit fields as an audit log.** Four columns tell you who touched a row *last*, not what changed or who changed it before. For contact details that's usually enough for support. For money it isn't: if a transaction's amount can be edited, the columns will tell you *that* it changed, not what it was. That's why I prefer corrections as new records for anything financial, as I later did in a [café ordering system](/cafe-order-system-ledger-reversals/), and it's on this API's list too, since a transaction's receipt details can still be edited in place. If you need full history, use a history table written in the same transaction, or the database's own temporal tables, not more columns.

## Summary

- Put the audit columns on the base entity and index the dates.
- Stamp them in one place (`SaveChanges` or an interceptor), in UTC, with one timestamp per save.
- Get the user through a small interface the API, jobs and tests each implement.
- Protect `Created*` from updates, remember that bulk operations bypass the stamping, and don't mistake "last modified by" for history.

**Update, December 2026:** the unfinished parts are done. `SaveChanges` reads the clock once, stamps the user from `ICurrentUserAccessor` (a fixed system id when no accessor is registered, `Guid.Empty` for anonymous requests), skips deleted rows, and marks `CreatedDate` and `CreatedBy` as not modified on updates. The SQL Server defaults are now `now()` and `gen_random_uuid()`. Three tests pin the behaviour down. API requests still record the anonymous user until the API validates tokens, which waits on replacing IdentityServer4.
