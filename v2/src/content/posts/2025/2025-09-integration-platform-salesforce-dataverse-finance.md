---
title: "Anatomy of an Azure integration platform: Salesforce, Dataverse and Finance & Operations"
date: 2025-09-09
tags: [Dynamics 365 & Power Platform, DevOps, Azure, Infrastructure as Code]
excerpt: "Three business systems, four environments and dozens of data flows. How the Azure integration platform I work on is put together: Functions for logic, Logic Apps for orchestration, Service Bus and Event Grid for messaging, Bicep for everything, and where each piece earns its place."
---

I work on an integration platform for an education group. Admissions run in **Salesforce**, student and family records live in **Dataverse** (Dynamics 365 Customer Engagement), and billing runs in **Dynamics 365 Finance & Operations**. A family's enquiry becomes an opportunity, then an enrolled student, then a customer with fees, and each step crosses a system boundary.

This post is the map of the platform, as background for the posts that follow on mapping, data quality and concurrency. It was built by a team; my own work has been mostly in the Salesforce-to-Dataverse function app.

## The shape of it

```mermaid
flowchart TD
  sf[Salesforce] -->|REST| apim[API Management]
  apim --> fa[Function app<br/>mapping + validation]
  fa --> dv[(Dataverse)]
  dv -.->|bulk and events| la[Logic Apps<br/>orchestration]
  la --> fo[(Finance & Operations)]
  la <--> sb[[Service Bus]]
  eg[Event Grid] --> la
  sp[SharePoint] <--> la
```

Each Azure service has one job:

| Service | Job |
| --- | --- |
| **API Management** | The front door for external callers: authentication, throttling, one stable URL per API version |
| **Azure Functions** (.NET 8, isolated) | Code: mapping, validation, lookups, anything with real logic |
| **Logic Apps Standard** | Orchestration: multi-step flows, retries, waiting, fan-out over batches |
| **Service Bus** | Durable messaging between steps; sessions where order matters |
| **Event Grid** | Business events from Finance & Operations and blob events from storage |
| **Key Vault** | Secrets and certificates, read by the apps at runtime |
| **Application Insights + Log Analytics** | One place to trace a record across every hop |

## Functions for logic, Logic Apps for flow

The most useful rule on this platform is the split between Functions and Logic Apps.

**Logic Apps** are good at orchestration: call A, wait, call B for each item, retry with backoff, send failures to a queue. The designer and run history make a flow's behaviour visible to people who don't read C#.

**Functions** are good at logic. Mapping a Salesforce payload with dozens of fields into Dataverse columns, resolving lookups and validating choice values is miserable as Logic App expressions and pleasant as C# with unit tests.

So the Salesforce-facing API is a function app: one function per business operation (create a contact, post student information, update an opportunity, check outstanding fees and so on). The flows into Finance & Operations are Logic Apps that call **proxy** functions for the actual API calls. The proxies centralize authentication, paging, batching and error translation for Dataverse and Finance & Operations, so no workflow talks to those APIs directly.

## Talking to Dataverse from a function

The function app uses a small typed `HttpClient` over the Dataverse Web API rather than the full SDK. Authentication is a `DelegatingHandler` that gets a token for the environment's `/.default` scope with `Azure.Identity`, caches it, and refreshes it two minutes before expiry:

```csharp
protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
{
    await EnsureTokenAsync(ct);
    request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _cachedToken.Token);
    return await base.SendAsync(request, ct);
}
```

Registered with `AddHttpClient<IDataverseClient, DataverseClient>().AddHttpMessageHandler(...)`, every Dataverse call is authenticated without the calling code knowing about tokens. Where the platform can use **managed identities** (Logic Apps calling Graph and SharePoint, apps reading Key Vault), it does; the Dataverse and Finance & Operations connections use app registrations whose secrets live in Key Vault.

## Versioning the API

Salesforce is a client we don't deploy, so breaking its calls is expensive. The function app has an **API version middleware** (allowed versions and a default come from configuration) and a versioned router, so a contract change can go into a new version while the old one keeps working.

A second piece of middleware wraps every invocation. It snapshots the HTTP request, publishes the request and response to a Service Bus logging queue (bodies capped at 32 KB), and turns an unhandled exception into a JSON error that includes the invocation's trace id. When someone reports "the sync failed for this student", the trace id and the logged payload usually answer it.

## Infrastructure as code, four environments

Everything is **Bicep**: a main template per area (core integration services, the Salesforce-to-Dataverse platform, the Dataverse-to-Finance flows, data management) built from modules, with a parameter file per environment: **DEV, SIT, UAT and PRD**. Azure DevOps pipelines deploy them, with a separate service connection for production, so a non-production pipeline can't touch production even by mistake.

A few post-deployment steps stay scripted rather than declarative, such as granting a Logic App's managed identity access to Microsoft Graph and a SharePoint site. They're PowerShell scripts in the repository, documented next to the templates.

## What I'd tell someone joining a platform like this

- **Learn the record's journey first.** Before any code, trace one student from enquiry to invoice across all three systems. Every bug report is a step on that path.
- **Respect the boundary between orchestration and logic.** When a Logic App expression grows past one line, it wants to be a function.
- **Log the payload at the edges.** Most "integration bugs" are data the sender didn't send. Being able to show the exact inbound payload (without secrets or personal data beyond what's needed) settles those in minutes.
- **Environments are part of the product.** Four environments means four sets of configuration, connections and test data. Parameter files and pipelines are what keep them from drifting.

The next posts go into the details that took most of my time: mapping reference data between systems, a text sanitizer that destroyed Arabic names, and two integrations writing the same record at the same time.
