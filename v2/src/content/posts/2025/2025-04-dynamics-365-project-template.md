---
title: "A starter template for Dynamics 365 projects: plug-ins, tests, early-bound classes and TypeScript"
date: 2025-04-08
tags: [Dynamics 365 & Power Platform, .NET, Plug-ins]
excerpt: "Every Dynamics 365 project I join starts with the same setup work. So I put it in a template: a plug-in project, a test project on an in-memory Dataverse, early-bound classes generated with pac modelbuilder, and typed TypeScript form scripts."
---

Every Dynamics 365 project I've joined spent its first week on the same things: a plug-in project with the right SDK packages, a test project, some way of generating early-bound classes, and a folder of JavaScript form scripts that nobody dared to refactor. I finally put that setup into a template repository so the next project starts from it instead of from nothing.

This post is the overview. The next two go deeper into [testing plug-ins](/unit-testing-dataverse-plugins-fakexrmeasy/) and [TypeScript form scripts](/typescript-form-scripts-dynamics-365/).

## The layout

```text
ProjectName.sln
  ProjectName.Plugins/         plug-ins, .NET Framework 4.6.2
    Contacts/PreOperations/    one folder per table, then per pipeline stage
    Contacts/PostOperations/
  ProjectName.Plugins.Tests/   MSTest + FakeXrmEasy (in-memory Dataverse)
  ProjectName.Shared/          shared project: early-bound classes from pac modelbuilder
  ProjectName.WebResources/    TypeScript form scripts, typed from the environment's metadata
```

Each piece answers a specific question.

## Plug-ins: why .NET Framework 4.6.2 in 2025

Dataverse plug-ins still run on .NET Framework in the sandbox, so the plug-in project targets **4.6.2** with the `Microsoft.CrmSdk.CoreAssemblies` package. Modern .NET is fine for everything that runs *outside* Dataverse (Azure Functions, console tools, the TypeScript build); plug-ins aren't one of those places.

The folder convention, `<Table>/<Stage>/<Plugin>.cs`, makes the registration visible in the code. You know from the path alone that `Contacts/PreOperations/UpperLastNamePlugin.cs` runs before the contact is saved. The sample plug-in is deliberately trivial:

```csharp
public class UpperLastNamePlugin : IPlugin
{
    public void Execute(IServiceProvider serviceProvider)
    {
        var context = (IPluginExecutionContext)serviceProvider.GetService(typeof(IPluginExecutionContext));
        if (!(context.InputParameters.TryGetValue("Target", out var t) && t is Entity contact)) return;
        if (!contact.Contains("lastname")) return;

        contact["lastname"] = contact.GetAttributeValue<string>("lastname").ToUpper();
    }
}
```

(The template's version stores the context in fields. I've since learned not to: Dataverse caches plug-in instances and may run them on several threads, so any per-call state belongs in local variables.)

## Early-bound classes with pac modelbuilder

Late-bound code (`entity["lastname"]`) compiles even when you misspell a column. Early-bound classes turn those mistakes into build errors. The Power Platform CLI generates them:

```powershell
pac auth create
pac org select --environment <environment>
pac modelbuilder build --outdirectory . --settingsTemplateFile .\builderSettings.json
```

The settings file is where the value is. Generating classes for every table in an environment produces megabytes of code nobody reads, so it filters:

```json
{
  "namespace": "ProjectName.Shared",
  "serviceContextName": "ProjectNameContext",
  "entityNamesFilter": ["account", "contact"],
  "messageNamesFilter": ["searchautocomplete", "searchquery", "sample_*"],
  "generateSdkMessages": true,
  "emitFieldsClasses": true,
  "suppressGeneratedCodeAttribute": true
}
```

- **`entityNamesFilter`**: only the tables your code touches. Add one when you start using it.
- **`messageNamesFilter`**: custom APIs and actions by name or wildcard, so calling them is typed too.
- **`emitFieldsClasses`**: constants for column names, handy in FetchXML and in `ColumnSet`.

Re-running the script after a schema change updates the classes, and the diff in source control shows exactly which columns changed.

## Why a shared project for the generated code

The generated classes live in a **shared project** (`.shproj`), not a class library. A shared project has no assembly of its own: its files are compiled into every project that references it. That matters for plug-ins, because a plug-in assembly referencing another DLL needs that DLL merged in (ILRepack) or registered as a dependent assembly. With a shared project, the classes are simply part of the plug-in assembly. The template doesn't wire this reference up yet; it's the next thing I'd add, together with a strong-name key, which plug-in assemblies need.

## Web resources in TypeScript

Form scripts are written in TypeScript under `src/<table>/` and compiled to JavaScript. Types come from two places: `@types/xrm` for the client API, and **XrmDefinitelyTyped**, a tool that reads your environment's metadata and generates typings for your actual forms, columns and option sets. An npm script minifies the output into `out.min/`, ready to upload. The details are in the TypeScript post.

## What a template is for

A template doesn't make anyone a better Dynamics developer. What it does is remove the excuses: tests are already set up, so you write one; early-bound classes are one command away, so you use them; form scripts are typed, so renaming a column breaks the build instead of a user's form. The decisions are made once, and every project after that starts from them.
