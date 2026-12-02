---
title: "Unit testing Dataverse plug-ins with FakeXrmEasy and pipeline simulation"
date: 2025-05-13
tags: [Dynamics 365 & Power Platform, .NET, Plug-ins]
excerpt: "FakeXrmEasy gives you an in-memory Dataverse for tests. Its pipeline simulation goes further: register a plug-in step with a message, stage and filtering attributes, and check whether it actually fires. A walkthrough from my Dynamics 365 template, including two mistakes the tests should have caught."
---

Testing plug-ins against a real environment is slow, needs credentials in the build, and leaves test data behind. **FakeXrmEasy** replaces the organization service with an in-memory one: you create, update and query records as usual, and your plug-in runs against that. This post shows how the test project in my [Dynamics 365 template](/dynamics-365-project-template/) is set up, and what I learned writing about it.

## The test base class

FakeXrmEasy 2.x is built from middleware, like ASP.NET Core. Every test class in the template inherits a base that builds the fake context:

```csharp
public class PluginTestBase
{
    protected readonly IXrmFakedContext context;
    protected readonly IOrganizationService service;

    public PluginTestBase()
    {
        context = MiddlewareBuilder
            .New()
            // Add*: what the fake supports
            .AddCrud()
            .AddFakeMessageExecutors(Assembly.GetAssembly(typeof(AddListMembersListRequestExecutor)))
            .AddPipelineSimulation(new PipelineOptions { UsePluginStepAudit = true })
            // Use*: the order requests flow through
            .UsePipelineSimulation()
            .UseCrud()
            .UseMessages()
            .SetLicense(FakeXrmEasyLicense.NonCommercial)
            .Build();

        service = context.GetOrganizationService();
    }
}
```

- **`AddCrud` / `UseCrud`**: create, retrieve, update, delete and queries against the in-memory store.
- **`AddFakeMessageExecutors` / `UseMessages`**: fake implementations of SDK messages beyond CRUD.
- **`AddPipelineSimulation` / `UsePipelineSimulation`**: the interesting one. Registered plug-in steps run automatically when matching requests go through the service, just as they would in Dataverse.
- **`UsePluginStepAudit`**: records every step that fired, so tests can assert on it.

One thing to check before copying this: **FakeXrmEasy 2.x and later is not free for commercial use**. `NonCommercial` is fine for a personal template and for learning. For client work you need a commercial licence, or the older MIT-licensed 1.x line, which is what I used on a later project.

## Two styles of plug-in test

**Style 1: execute the plug-in directly.** Build a context with a `Target`, run the plug-in, check the target:

```csharp
var contact = new Entity("contact") { ["lastname"] = "nguyen" };
context.ExecutePluginWithTarget<UpperLastNamePlugin>(contact);
Assert.AreEqual("NGUYEN", contact["lastname"]);
```

Fast and focused. It tests what the plug-in *does*.

**Style 2: register a step and go through the service.** This tests *when* the plug-in runs:

```csharp
private readonly IPluginStepDefinition _createStep = new PluginStepDefinition
{
    EntityLogicalName = "contact",
    MessageName = "Create",
    Stage = ProcessingStepStage.Preoperation,
    Mode = ProcessingStepMode.Synchronous,
    FilteringAttributes = new[] { "lastname" }
};

[TestMethod]
public void Fires_on_create_when_lastname_is_set()
{
    context.RegisterPluginStep<UpperLastNamePlugin>(_createStep);

    service.Create(new Entity("contact") { ["lastname"] = "nguyen" });

    var fired = context.GetPluginStepAudit().CreateQuery().ToList();
    Assert.AreEqual(1, fired.Count);
    Assert.AreEqual(typeof(UpperLastNamePlugin), fired[0].PluginAssemblyType);
}
```

The step definition mirrors the registration you'd make in the Plugin Registration Tool, so the test documents it. If someone later changes the filtering attributes or the stage, a test says so.

## What writing this post caught

The template's original version of these tests had two mistakes, and they're worth showing because they're easy to make:

1. **The test created `new Entity()`**, with no table name and no `lastname`. It's not a contact at all, so it couldn't exercise a step registered on contact with filtering attributes. A test whose setup can't trigger the behaviour proves nothing either way.
2. **It asserted that the audited plug-in type was the *test class*** (`typeof(UpperLastNamePluginTest)`) instead of the plug-in. A copy-paste slip, and the kind that a green test run hides if the test never reaches that line.

Both point to the same rule: **watch each test fail first**. Break the plug-in, or the step registration, and make sure the test goes red. If it doesn't, the test is checking something other than what its name says.

## What's worth testing in a plug-in

From the plug-ins I've written and inherited, the tests that paid off were:

- **The happy path**, with realistic records created in the fake context first (the related account, the existing duplicates)
- **The early exits**: wrong message, missing column, missing image. Plug-ins that throw on unexpected input break bulk imports.
- **Pre- and post-images**, which are easy to misconfigure: test with and without them
- **Step registration** (style 2) for anything with filtering attributes, because that's where "why didn't my plug-in run?" comes from

And what isn't worth it: re-testing the platform. Don't assert that `Create` stores a record; assert what *your* code changes.

A fake organization service won't catch everything a real environment does (security roles, real transaction behaviour, plug-ins from other solutions). But it turns most plug-in bugs into test failures that run in seconds, which is a big improvement on finding them in a test environment a week later.
