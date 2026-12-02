---
title: "Application locks in SQL Server and PostgreSQL: one abstraction, two databases"
date: 2024-12-10
tags: [.NET, C#]
excerpt: "Row locks protect rows, not business operations. How a case-management platform I worked on used sp_getapplock on SQL Server and advisory locks on PostgreSQL behind one interface, and the details that matter: lock ordering, retries, stable hashes and lock lifetime."
---

Some operations need to be exclusive at the level of a business object, not a database row. In a case-management platform I worked on, two caseworkers could edit the same case at the same time, and a background job could be recalculating something on that case while they did. The database's row locks don't help much here: one "save the case" operation touches many rows in many tables, and what you actually want is "only one writer for case 4711 at a time".

Both SQL Server and PostgreSQL have a feature for exactly this: **application locks** on an arbitrary name you choose. The platform supported both databases, so it wrapped them behind one interface. This post walks through how that worked and the details that turned out to matter.

## The interface

The core library defined a small service, and each database project implemented it:

```csharp
public interface IEntityLockService
{
    object CallLockStoredProcedure(string resource, LockMode lockMode, LockOwner lockOwner, string lockTimeout);
}
```

`resource` is the lock name (built from the entity type and id), `LockMode` is exclusive or shared, and `LockOwner` says whether the lock belongs to the current transaction or the whole session. The application code never saw which database was underneath. It asked for an `IEntityLock` from a factory, wrapped the work in a `using` block, and the lock was held for that scope.

## SQL Server: sp_getapplock

SQL Server's version is a system stored procedure that takes a string resource name directly:

```csharp
var cmd = new SqlCommand("sp_getapplock", sqlConnection) { CommandType = CommandType.StoredProcedure };
cmd.Parameters.AddWithValue("@Resource", resource);
cmd.Parameters.AddWithValue("@LockMode", lockMode.ToString());    // Exclusive, Shared, ...
cmd.Parameters.AddWithValue("@LockOwner", lockOwner.ToString());  // Transaction or Session
cmd.Parameters.AddWithValue("@LockTimeout", lockTimeout);         // milliseconds
var result = cmd.Parameters.Add("@ReturnValue", SqlDbType.Int);
result.Direction = ParameterDirection.ReturnValue;
cmd.ExecuteNonQuery();
```

The return value tells you what happened: 0 or 1 means granted, negative values mean timeout, cancelled or deadlock victim.

## PostgreSQL: advisory locks

PostgreSQL's advisory locks take a **number**, not a string, and come as separate functions for each combination of mode and owner:

| | Exclusive | Shared |
| --- | --- | --- |
| Transaction | `pg_try_advisory_xact_lock` | `pg_try_advisory_xact_lock_shared` |
| Session | `pg_try_advisory_lock` | `pg_try_advisory_lock_shared` |

The implementation picked the function with a `switch` on mode and owner, hashed the resource name to an integer, and ran `select <function>(@key)`. The `try` variants return `true` or `false` immediately instead of waiting, so waiting and retrying is the application's job (more on that below). The service translated `true`/`false` into the same return-code convention as SQL Server, so the caller didn't care.

## Detail 1: the hash must be stable

The obvious way to turn a string into an integer in .NET is `string.GetHashCode()`. That's a trap: since .NET Core, string hash codes are **randomized per process**. Two app instances, or the same instance after a restart, would compute different numbers for "case 4711" and wouldn't block each other at all.

The platform used a small deterministic hash (a djb2-style loop over the characters) instead. Any stable hash works; what matters is that every process computes the same number for the same name. With 32-bit hashes, two different names can occasionally collide, which only means two unrelated cases briefly wait for each other. That's acceptable for locking, never for identity.

## Detail 2: always lock in the same order

Some operations needed several locks: a case, plus specific registrations inside it. If one request locks A then B while another locks B then A, you've built a deadlock. The lock class sorted its keys before taking any:

```csharp
lockingList = lockingList
    .OrderBy(x => x.SpecificLockingKey == null)  // whole-case locks first
    .ThenBy(x => x.OverallLockingKey)
    .ThenBy(x => x.SpecificLockingKey)
    .ToList();
```

A consistent global order is the classic cure for lock-ordering deadlocks, and it costs one line.

## Detail 3: retries with a time budget

Each attempt had a timeout and a maximum retry count, both from configuration. If an attempt failed, the code waited for the rest of that attempt's time budget before trying again, and after the last attempt it threw a dedicated `UnableToAcquireLockException`. The UI could then tell the user "someone else is working on this case, try again in a moment" instead of a generic error.

Two more small rules lived in the same class:

- **Don't lock entities without an id.** A new record being created can't conflict with anyone yet.
- **Wrap everything in one exception type.** Callers handle "couldn't get the lock" without knowing which database said no.

## Detail 4: who owns the lock, and for how long

This is the part I'd check first in any implementation of this pattern:

- A **transaction-owned** lock is released when the transaction ends. If there's no explicit transaction, that's the end of the statement, which makes the lock almost useless. Take it inside the transaction that does the work.
- A **session-owned** lock lives as long as the connection. With connection pooling, "closing" a connection returns it to the pool, and the pool may reset the session (Npgsql does by default), which releases session-level advisory locks. Keep the same open connection for the lock's whole lifetime, and release explicitly when done.

Getting this wrong doesn't throw. Everything appears to work in development, where there's no concurrency, and the lock simply doesn't protect anything in production.

## When to use application locks

They're the right tool when:

- The unit you protect is a business object spanning many rows or tables
- You need to coordinate between app instances or background jobs that share a database
- Optimistic concurrency (row versions) would produce too many conflicts and retries for users

They're the wrong tool for coordinating things outside the database, or across databases. And for simple single-row updates, a row version column with optimistic concurrency is simpler and doesn't block anyone.

What I took from that codebase: the abstraction was thin, but the details around it (stable names, consistent ordering, honest timeouts and the right lock owner) were where the correctness actually lived.
