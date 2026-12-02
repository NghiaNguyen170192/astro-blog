---
title: "A free code quality setup for .NET: StyleCop, Sonar analyzers and a self-hosted SonarQube"
date: 2026-07-14
tags: [.NET, DevOps, CI/CD]
excerpt: "Two layers, both free: analyzers that run in every build, and a local SonarQube Community Build for dashboards and a quality gate. How I configured them for a .NET 10 solution, why every disabled rule has a reason next to it, and what the first scan found."
---

The [.NET port](/porting-fastapi-to-dotnet-10-minimal-apis/) of my café order system was a good moment to set up code quality checks properly, from the start rather than after the fact. I wanted it free (it's a private side project) and fast enough that nobody would switch it off. I ended up with two layers.

| Layer | Runs | Checks |
| --- | --- | --- |
| **StyleCop.Analyzers + SonarAnalyzer.CSharp** | Every `dotnet build`, in the IDE and CI | Style and layout; bugs, code smells, security issues |
| **SonarQube Community Build** (self-hosted) | On demand, with a script | All of the above plus duplication, ratings, history and a quality gate |

## Layer 1: analyzers in every build

Both analyzer packages are added to **every project** from `Directory.Packages.props`, with `GlobalPackageReference`, so a new project can't forget them:

```xml
<ItemGroup>
  <GlobalPackageReference Include="StyleCop.Analyzers" Version="..." />
  <GlobalPackageReference Include="SonarAnalyzer.CSharp" Version="..." />
</ItemGroup>
```

SonarAnalyzer.CSharp contains the same C# rules SonarQube uses, so most of what the server would report shows up as a build warning in the IDE, seconds after you type it.

### A global config, with reasons

Rule severities live in `analyzers.globalconfig`, not in `.editorconfig`. The difference matters for Blazor and Razor: a **global** analyzer config applies to all code in a project, including the C# generated from `.razor` files, which path-based `.editorconfig` sections never match.

The file's most useful convention: **every rule that's switched off has its reason on the line above**.

```ini
is_global = true

# No `this.` prefix (Microsoft conventions).
dotnet_diagnostic.SA1101.severity = none
# Field names: `_camelCase` / `s_camelCase` (Microsoft conventions) instead of StyleCop's rules.
dotnet_diagnostic.SA1308.severity = none
# Closely related records (DTOs, request/response schemas) live together in one file.
dotnet_diagnostic.SA1402.severity = none
# One-line guard clauses without braces are allowed: `if (x is null) return;`.
dotnet_diagnostic.SA1503.severity = none
```

StyleCop's defaults conflict with Microsoft's own C# conventions in a few places (`this.` prefixes, field naming, using placement). I aligned StyleCop with Microsoft's conventions rather than the other way round, because that's what most .NET code and documentation looks like. Without the comments, a year later nobody knows whether a rule was disabled on purpose or out of frustration.

### Zero warnings, kept at zero

The solution builds with **no analyzer warnings**. That's the only sustainable state: at zero, a new warning is noticed; at 300, it isn't. Most StyleCop layout warnings fix themselves:

```powershell
dotnet format analyzers Oms.slnx --severity warn
```

## Layer 2: SonarQube on my own machine

SonarCloud's free plan covers only public repositories, so for a private repository I run the free **SonarQube Community Build** in Docker, with its own PostgreSQL so data survives restarts:

```powershell
docker compose -f tools/sonarqube/docker-compose.yml up -d
```

After creating a token in the web UI, a script runs the analysis:

```powershell
$env:SONAR_TOKEN = "<token>"; ./scripts/sonar-scan.ps1
```

The script restores a **pinned** `dotnet-sonarscanner` from the repository's local tool manifest (so everyone gets the same scanner version), builds the solution under the scanner, and prints the dashboard link. It excludes what shouldn't count: the separate React app, build output, EF migrations, vendored Bootstrap and compiled CSS.

The Community Build's security analysis covers vulnerabilities and hotspots such as hard-coded credentials, weak cryptography, cookie flags, SQL built from strings and regex denial of service. Cross-file taint tracking (following user input through several methods into a SQL query) is only in the paid editions; worth knowing so you don't assume it's checked.

## What the first scan said

On about 20,000 lines:

- Reliability **A** (no bugs), maintainability **A**
- Duplication **0.2%**, no security hotspots
- 10 minor code smells, mostly .NET performance hints

And two honest failures:

- **The quality gate failed on coverage of new code: 0% against a required 80%**, because the port's tests haven't been written yet. Adding test projects and passing coverlet's report to the scanner (`/d:sonar.cs.opencover.reportsPaths=...`) is what clears it. The gate is doing its job: it's the most important thing missing.
- **Two "hard-coded credentials" findings** on local development defaults. Those are local-only values, but the finding is a fair reminder to keep them out of committed settings where possible and override them with user secrets.

## Would I do it again?

Yes, and I'd do it on day one of any project. The analyzers cost nothing per build and catch real issues while the code is still on screen. SonarQube adds the long view (duplication, trends, a gate), and running it locally costs only a Docker container. The discipline that makes it all work is small: zero warnings, and a reason next to every exception.
