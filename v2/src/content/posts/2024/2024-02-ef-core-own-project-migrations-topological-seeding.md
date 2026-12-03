---
title: "EF Core in its own project: migrations without the API, and seed data in dependency order"
date: 2024-02-20
tags: [.NET, C#, Containers]
excerpt: "Moving the DbContext, configurations and migrations out of the API into an infrastructure project, then running them from a small console app. Migration tasks and seeds declare what they depend on, and a topological sort decides the order, so adding a seed never means renumbering the others."
---

The default EF Core setup puts the `DbContext`, the migrations and `Database.Migrate()` inside the web API. It works until the second process needs the database, or until two API replicas start at once and both try to migrate. In my donation API I split it into three pieces:

```text
NetCore.Donation.Infrastructure.Database   DbContext, entity configurations, repositories, Migrations/
NetCore.Donation.Migration                 console app: deletes, migrates and seeds, in dependency order
NetCore.Donation.Api                       uses the DbContext, never migrates
```

This post covers how the pieces fit together, and the small topological sort that orders both migration tasks and seed data.

## Step 1: the DbContext lives in infrastructure

The infrastructure project holds `ApplicationDatabaseContext`, one `IEntityTypeConfiguration<T>` per entity, and the `Migrations` folder. The context picks the configurations up by assembly:

```csharp
protected override void OnModelCreating(ModelBuilder modelBuilder)
{
    modelBuilder.ApplyConfigurationsFromAssembly(typeof(ApplicationDatabaseContext).Assembly);
    base.OnModelCreating(modelBuilder);
}
```

Both the API and the migration runner register the context through the same extension method, so they can't drift apart. The method also tells EF where the migrations are:

```csharp
services.AddDbContext<ApplicationDatabaseContext>(builder =>
    builder.UseNpgsql(connectionString, npgsql =>
    {
        npgsql.MigrationsAssembly(databaseConfiguration.MigrationsAssembly);   // "NetCore.Donation.Infrastructure.Database"
        npgsql.EnableRetryOnFailure();
    }));
```

`MigrationsAssembly` matters as soon as the migrations aren't in the startup project. Without it, EF looks for migrations in the assembly of whichever app is running, finds none, and `Migrate()` quietly does nothing.

## Step 2: a design-time factory, so `dotnet ef` doesn't need the API

`dotnet ef migrations add` has to build a context. By default it starts your startup project's host to get one, which means the API's whole configuration, secrets included. A design-time factory in the infrastructure project avoids that:

```csharp
public class DesignTimeDbContextFactory : IDesignTimeDbContextFactory<ApplicationDatabaseContext>
{
    public ApplicationDatabaseContext CreateDbContext(string[] args)
    {
        var options = new DbContextOptionsBuilder<ApplicationDatabaseContext>()
            .UseNpgsql(new NpgsqlConnection(), o => o.MigrationsAssembly(GetType().Assembly.FullName))
            .Options;
        return new ApplicationDatabaseContext(options);
    }
}
```

The connection has no connection string, and that's deliberate: **adding a migration only compares the model with the last snapshot, it never connects**. So the project can be its own startup project:

```bash
dotnet ef migrations add AddTransactionStatus --project src/NetCore.Donation.Infrastructure.Database
```

Applying migrations is the runner's job, not `dotnet ef database update`'s.

## Step 3: a runner made of tasks

The migration runner is a console app with three tasks, chosen by command-line flags:

| Task | Flag | Does |
|---|---|---|
| `DeleteDatabaseTask` | `-d` | drops the database (local development only) |
| `ApplyPendingMigrationTask` | `-m` | `GetPendingMigrationsAsync()`, then `MigrateAsync()` if there are any |
| `SeedDataTask` | `-s` | runs every registered seed |

The order is obviously delete, migrate, seed. I could hard-code that, but the same ordering problem shows up again with seeds, where it's less obvious and grows over time. So each task **declares what it depends on**:

```csharp
public interface IMigrationTask
{
    IEnumerable<Type> Dependencies { get; }
    Task ExecuteAsync(string[] args);
}

public class SeedDataTask : IMigrationTask
{
    public IEnumerable<Type> Dependencies => [typeof(ApplyPendingMigrationTask)];
    // ...
}
```

Tasks are discovered by assembly scanning (Scrutor), and the runner sorts them before running:

```csharp
sortedMigrationTasks = migrationTasks.TopologicalSort(x => x.Dependencies).ToList();
```

## The topological sort

It's Kahn's algorithm, about twenty lines:

```csharp
public static IEnumerable<TNode> TopologicalSort<TNode>(
    this IEnumerable<TNode> nodes, Func<TNode, IEnumerable<Type>> dependencySelector)
{
    var remaining = nodes.ToDictionary(node => node, node => new HashSet<Type>(dependencySelector(node)));
    var ready = new Queue<TNode>(remaining.Where(x => x.Value.Count == 0).Select(x => x.Key));

    while (ready.Count > 0)
    {
        var node = ready.Dequeue();
        yield return node;
        remaining.Remove(node);

        foreach (var (other, dependencies) in remaining)
        {
            if (dependencies.Remove(node.GetType()) && dependencies.Count == 0)
                ready.Enqueue(other);
        }
    }

    if (remaining.Count > 0)
        throw new ArgumentException($"Circular dependency detected among: {string.Join(", ", remaining.Keys.Select(x => x.GetType().Name))}");
}
```

Start with everything that depends on nothing. Each time a node is emitted, remove it from everyone else's dependency set; anything left with no dependencies is ready. If nodes remain when the queue is empty, they depend on each other.

Look at the condition inside the loop: `dependencies.Remove(...) && dependencies.Count == 0`. My first version checked only `Count == 0`, which looks the same but isn't. A node that was *already* ready, with an empty set, is enqueued again every time any other node is emitted. With one independent seed you never notice; with two, one of them runs twice. Idempotent seeds hid it from me until I added log lines. Enqueue a node only when **this** removal emptied its set.

Another subtlety: a dependency on a type that **isn't registered** never gets removed, so that node is reported as "circular" too. The message is misleading, and I've lost ten minutes to it. Checking up front that every dependency type is in the node list gives a clearer error.

## Seeds use the same sort

Seeds implement a similar interface, and the seed runner sorts them the same way:

```mermaid
flowchart LR
  D[DeleteDatabaseTask] --> M[ApplyPendingMigrationTask] --> S[SeedDataTask]
  S --> C[CountrySeed] --> N[DonationSeed]
```

```csharp
public class CountrySeed(ISender dispatcher, ICountryRepository countries) : IDataSeed
{
    public IEnumerable<Type> Dependencies => [];
    // reads App_Data/Seeds/countries.csv, sends CreateCountryCommand for each country that doesn't exist yet
}

public sealed class DonationSeed(/* ... */) : IDataSeed
{
    public IEnumerable<Type> Dependencies => [typeof(CountrySeed)];
    // skips if any contact exists, otherwise creates 10,000 donations
}
```

Adding a seed means writing a class and naming what it needs. I never renumber files or edit a central list, and two people adding seeds on separate branches don't conflict.

Two choices in the seeds made them more useful than I expected:

- **Seeds go through the application layer.** They send the same MediatR commands as the API (`CreateCountryCommand`, `UserMakesDonationCommand`), so seed data passes the same validation and raises the same domain events. Seed data that the API couldn't have created is a common source of "works on my machine" bugs, and this rules it out.
- **Seeds are idempotent and deterministic.** Countries are inserted only if missing, donations only if there are no contacts, and the fake data uses Bogus with a fixed seed (`Randomizer.Seed = new Random(10_000)`), so every developer gets the same 10,000 donations. Clearing the change tracker after each donation keeps the loop from slowing down as the context fills.

## Let failures reach the exit code

The runner catches exceptions to log them. Make sure it **rethrows** (or sets a non-zero exit code) afterwards. Whatever starts the runner, whether a CI job, a Kubernetes Job or a script, only sees the exit code. A runner that logs an error and exits with 0 reports a failed migration as a success, and the API then starts against a half-migrated database.

## Why bother

- **The API never migrates.** It starts faster, can run with a database user that isn't allowed to alter tables, and scaling to several replicas can't cause concurrent migrations.
- **One command builds a working database** from nothing, the same locally, in CI and in a container.
- **Order is declared, not maintained.** Each task and seed states its own dependencies, and the sort handles the rest.

**Update, December 2026:** two years on, the runner is started by an Aspire AppHost with `WaitForCompletion`, and the exit-code advice above turned out to be the part I hadn't actually followed: my runner logged the exception and still exited with 0. The [Aspire AppHost post](/aspire-apphost-postgres-migrations/) has the story. It now returns 1 on failure, the sort fix is in, and it also rejects a dependency on a type that isn't registered, instead of reporting it as a cycle.
