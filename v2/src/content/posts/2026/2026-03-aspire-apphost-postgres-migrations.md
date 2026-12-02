---
title: "An Aspire AppHost for a real project: PostgreSQL volumes, a migration runner and the WaitFor trap"
date: 2026-03-10
tags: [.NET, DevOps, Containers]
excerpt: "Aspire turns 'clone, read the README, start five things' into one command. Setting it up for my donation API taught me three things the samples skip: why the Postgres password must be stable, how to run migrations before the API, and why WaitFor isn't WaitForCompletion."
---

The donation API from [last month's post](/domain-events-outbox-idempotency-dotnet/) has an API, a Blazor UI, an admin app, PostgreSQL, Redis and a migration runner. Before Aspire, starting it meant Docker Compose for the databases, then three `dotnet run`s in the right order, with ports and connection strings copied between them. With an Aspire **AppHost**, it's one command:

```powershell
dotnet run --project src/client/NetCore.Donation.AppHost
```

This post shows the AppHost and the three lessons that cost me the most time.

## The AppHost

```csharp
var builder = DistributedApplication.CreateBuilder(args);

var postgresPassword = builder.AddParameter("postgres-password", secret: true);
var postgres = builder.AddPostgres("postgres", password: postgresPassword).WithDataVolume();
var appDb = postgres.AddDatabase("netcore-donation-db");
var redis = builder.AddRedis("redis");

var migrator = builder.AddProject<Projects.NetCore_Donation_Migration>("migration")
    .WithReference(appDb)
    .WaitFor(appDb)
    .WithArgs("-m", "-s")
    .ExcludeFromManifest();

var api = builder.AddProject<Projects.NetCore_Donation_Api>("api")
    .WithReference(appDb)
    .WithReference(redis)
    .WaitFor(migrator)
    .WithHttpEndpoint(port: 6000, name: "api-http")
    .WithHttpsEndpoint(port: 6001, name: "api-https");

builder.AddProject<Projects.NetCore_Donation_UI>("ui")
    .WithReference(api)
    .WithEnvironment("ApiBaseAddress", () => api.GetEndpoint("api-http").Url);

await builder.Build().RunAsync();
```

`WithReference` is the part that removes the copy-pasting: Aspire injects the connection string for `appDb` and `redis` into each project's configuration, and the UI gets the API's URL. The dashboard shows every resource, its logs and its traces, because each project calls the shared `ServiceDefaults` (OpenTelemetry, health checks, service discovery and HTTP resilience).

## Lesson 1: a data volume needs a stable password

`WithDataVolume()` keeps the database files in a Docker volume, so data survives AppHost restarts. The catch: by default Aspire **generates** a Postgres password. PostgreSQL stores the password in the data directory when it first initializes it, so on the next run Aspire generates a new password, the container starts with the old data, and the connection fails. The resource sits in *Waiting* forever.

The fix is a **parameter** with a fixed value for local development:

```json
// AppHost appsettings.Development.json (development only)
{ "Parameters": { "postgres-password": "a-local-only-password" } }
```

If you've already hit the problem, delete the volume once (`docker volume ls`, then remove the one named after your AppHost and `postgres-data`) and start again. I put both the explanation and the recovery steps in a comment above the code and in the README, because everyone hits this exactly once.

## Lesson 2: migrations as their own project

Applying EF Core migrations in the API's startup works until you run two API instances, or the migration takes longer than the health check allows. I prefer a separate **migration runner**: a small console app with tasks, each switched on by an argument:

| Flag | Task |
| --- | --- |
| `-d` | Delete the database |
| `-m` | Apply pending migrations |
| `-s` | Seed reference and sample data |

Tasks declare dependencies on each other (seeding depends on migrations), and the runner orders them with a **topological sort**, so adding a task doesn't mean editing a fixed sequence. Seeds are idempotent: countries, a journal and a sample donation are inserted only if they don't exist.

A warning from my own setup: I originally passed `-d` from the AppHost too. That deletes and recreates the database on **every** start, which makes the persistent volume from lesson 1 pointless. It's handy for a clean demo, but for daily development `-m -s` is what you want, with `-d` run by hand when you need a reset.

## Lesson 3: WaitFor isn't WaitForCompletion

The API declares `.WaitFor(migrator)`, which reads like "start the API after the migrations". It isn't quite: `WaitFor` waits until the resource is **running** (and healthy, if it has a health check). A console app is "running" the moment it starts, so the API can start while migrations are still applying.

Aspire has a method for exactly this case:

```csharp
var api = builder.AddProject<Projects.NetCore_Donation_Api>("api")
    .WaitForCompletion(migrator);   // start only after the migrator exits successfully
```

`WaitForCompletion` waits for the resource to **finish**, and if it exits with a non-zero code, the dependent resource doesn't start. That second part exposed another bug in my runner: it caught every exception, logged it and exited normally, so a failed migration looked like success. A runner should let the failure reach the exit code:

```csharp
catch (Exception exception)
{
    logger.Error(exception, "Migration failed");
    Environment.ExitCode = 1;   // or rethrow
}
```

With both changes, a broken migration stops the API from starting and shows up red in the dashboard, which is what you want.

## Small things that help

- **Fixed ports** (`WithHttpEndpoint(port: 6000)`) for anything a person types into a browser or a tool like Postman. Aspire's random ports are fine for service-to-service calls.
- **`ExcludeFromManifest()`** on the migration runner keeps local-only resources out of deployment manifests.
- **Environment variables in the AppHost** (`Database__Provider`, the migrations assembly) instead of separate `appsettings` per project, so the local setup is described in one file.

Aspire's promise is "the README becomes code". That holds, but only if the AppHost encodes the same care a good README would: stable secrets for persistent data, explicit ordering, and failures that actually fail.
