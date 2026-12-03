---
title: "Aspire for everyday local development: one command, one dashboard, no README steps"
date: 2026-11-20
tags: [.NET, Observability, Containers]
excerpt: "What .NET Aspire does for my donation API day to day: Postgres, Redis, a migration runner, an API and two front ends from one dotnet run, connection strings that still work without Aspire, telemetry in one dashboard, and the small choices that make it pleasant."
---

In March I wrote about [the traps I hit setting up an Aspire AppHost](/aspire-apphost-postgres-migrations/): a Postgres password that has to stay stable, migrations as their own project, and `WaitFor` versus `WaitForCompletion`. This post is about the other side: what Aspire is like to **live with** once it's set up, and the choices that made it pleasant.

## One command

```bash
dotnet run --project src/client/NetCore.Donation.AppHost
```

That starts seven things in the right order:

```mermaid
flowchart LR
  PG[(postgres<br/>+ data volume)] --> DB[(netcore-donation-db)]
  R[(redis)]
  DB --> MIG[migration<br/>-d -m -s]
  R --> MIG
  MIG --> API[api :6000/6001]
  DB --> API
  R --> API
  API --> UI[ui :6010/6011]
  API --> ADMIN[admin :6020/6021]
```

Before Aspire, the README had a "getting started" section with Docker commands, connection strings to copy, and an order to start things in. Now it has one line, and a new machine needs only the .NET SDK and Docker.

## The AppHost is short

```csharp
var postgresPassword = builder.AddParameter("postgres-password", secret: true);
var postgres = builder.AddPostgres("postgres", password: postgresPassword).WithDataVolume();
var appDb = postgres.AddDatabase("netcore-donation-db");
var redis = builder.AddRedis("redis");

var migrator = builder.AddProject<Projects.NetCore_Donation_Migration>("migration")
    .WithReference(appDb).WithReference(redis)
    .WaitFor(appDb)
    .WithArgs("-m", "-s", "-d")
    .ExcludeFromManifest();

var api = builder.AddProject<Projects.NetCore_Donation_Api>("api")
    .WithReference(appDb).WithReference(redis)
    .WaitFor(migrator)
    .WithHttpEndpoint(port: 6000, name: "api-http")
    .WithHttpsEndpoint(port: 6001, name: "api-https");

builder.AddProject<Projects.NetCore_Donation_UI>("ui")
    .WithReference(api)
    .WithEnvironment("ApiBaseAddress", () => api.GetEndpoint("api-http").Url)
    .WithHttpEndpoint(port: 6010, name: "ui-http")
    .WithHttpsEndpoint(port: 6011, name: "ui-https");
```

It's C#, so it's refactored, reviewed and type-checked like everything else. `Projects.NetCore_Donation_Api` is generated from the project reference, so renaming a project breaks the build instead of the startup.

## Connection strings that work with and without Aspire

`WithReference(appDb)` gives the API an environment variable `ConnectionStrings__netcore-donation-db`. I didn't want the apps to *require* Aspire, though: there's still a Docker Compose file that starts just Postgres and Redis, for running a single project from the IDE, and the tests have their own configuration. So the infrastructure registration prefers the Aspire value and falls back to normal configuration:

```csharp
var aspireConnectionString = configuration.GetConnectionString("netcore-donation-db");
if (!string.IsNullOrWhiteSpace(aspireConnectionString))
{
    databaseConfiguration.ApplicationConnectionString = aspireConnectionString;
}
```

Aspire then becomes a convenience, not a dependency. If it went away tomorrow, every project would still start with its own `appsettings`.

## Fixed ports for the things I open in a browser

Aspire assigns random ports by default, which is fine for services that only talk to each other. For the API and the two front ends I pinned the ports (6000/6001, 6010/6011, 6020/6021): Swagger is a bookmark, OAuth redirect URIs have to name an exact address, and I'd rather not look ports up in the dashboard every morning. Postgres and Redis stay on dynamic ports, because nothing outside the AppHost needs to find them.

The front ends get the API's address as `ApiBaseAddress`, computed from the endpoint. Aspire's service discovery could replace that (an `HttpClient` with base address `https+http://api`), and `AddServiceDiscovery()` is already in the service defaults. I kept the explicit setting because a front end started on its own from the IDE reads the same `ApiBaseAddress` from its appsettings, where a plain URL is simpler.

## A fresh database on every run

The migrator gets `-d -m -s`: **drop, migrate, seed**. Every start gives a database with the latest schema and the same 10,000 seeded donations (the runner and its dependency-ordered seeds are in the [EF Core post](/ef-core-own-project-migrations-topological-seeding/)).

That's a deliberate trade-off. I never debug against leftovers from last week's experiment, and a migration that only works on top of old data can't hide. The cost is waiting for the seed at every startup. When I'm working on something that needs data to survive restarts, I remove `-d` locally. The data volume and the stable password still matter, because without them Postgres itself wouldn't come back up after a restart.

`ExcludeFromManifest()` keeps the migrator, with its drop flag, out of anything generated for deployment.

## Service defaults: telemetry without thinking about it

Each service calls `builder.AddServiceDefaults()` from a shared ServiceDefaults project:

- **OpenTelemetry logs, metrics and traces**, with ASP.NET Core, HttpClient and runtime instrumentation. In development the sampler is `AlwaysOnSampler`, so every request shows up.
- **The OTLP exporter only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set.** Aspire sets it to its dashboard; outside Aspire it's unset and nothing is exported. The same code runs in both places.
- **Health endpoints** `/health` (everything) and `/alive` (only checks tagged `live`). Adding `.WithHttpHealthCheck("/health")` to a resource in the AppHost makes `WaitFor` wait for that endpoint, not just for the process to start.
- **A standard resilience handler** (retries, timeouts, circuit breaker) on every `HttpClient`.

The payoff is the dashboard. A request from the UI shows up as one trace across the UI and the API, and the structured logs from every service can be filtered by trace id in one place. That's the feature I'd miss most.

One gap I noticed: the API registers its `DbContext` with plain `UseNpgsql`, so **database calls don't appear in the traces**. The Aspire client integration (`builder.AddNpgsqlDbContext<T>("netcore-donation-db")`) adds Npgsql tracing, health checks and retries in one line. I've left the manual registration because the migrations-assembly and fallback logic live there, but adding Npgsql's OpenTelemetry instrumentation to the tracing setup gets the SQL spans without changing it.

## Small things

- **The dashboard runs unsecured locally** (`ASPIRE_ALLOW_UNSECURED_TRANSPORT`, `Dashboard:Otlp:AuthMode = Unsecured`), configured only in the AppHost's own settings. It saves a login token every morning and doesn't leave the machine.
- **The secret parameter has a development value** in `appsettings.Development.json`, so nobody runs `dotnet user-secrets` before their first start, and production never sees that file.
- **When something stays "Waiting"**, it's almost always a port still held by the previous run or an old volume with a different password. Both are in the README, which is now two short paragraphs instead of two pages.

## Would I use it again?

Yes, for any solution with more than two processes. The orchestration is the obvious win, but the bigger one is that telemetry, health checks and resilience come set up by default, so local development looks much more like production than it used to.
