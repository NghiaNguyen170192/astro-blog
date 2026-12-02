---
title: "Porting a large Dataverse solution with a script pipeline instead of by hand"
date: 2026-08-11
tags: [Dynamics 365 & Power Platform, Dataverse, ALM]
excerpt: "I rebuilt a nonprofit fundraising solution (123 tables, about 1,600 columns, forms, flows, plug-ins, PCF controls) on plain Dataverse under a new publisher. A Python and pac CLI pipeline turned months of manual work into a command I could rerun after every fix."
---

A nonprofit fundraising solution I know well was built on Microsoft's **Fundraising and Engagement** package (the `msnfp_` tables) with two layers of customer-specific solutions on top. The base package is no longer installable, so the solution can't simply be imported into a new environment. As a personal project, I set out to rebuild it as **one unmanaged solution on plain Dataverse**, under my own publisher prefix, with everything (tables, forms, views, processes, scripts, plug-ins, PCF controls, Logic Apps) renamed consistently.

The size made one decision for me early: this couldn't be done by hand in the maker portal. It had to be a pipeline that regenerates the whole solution from the sources, so every fix is a code change and a rerun.

## The pipeline

```text
tools/
  port_solution.py    merge layers + recreate tables + rename + prune + package  -> build/
  renamer.py          the single rename rule set, used by every step
  ebmeta.py           parses early-bound C# classes as a metadata source
  preflight.py        static checks on the package before importing
  webresources.py     applies the hand-written client scripts to the package
  port_plugins.py, port_pcf.py, port_logicapps.py
  import_failures.ps1 per-component errors from the last import job
  build_all.ps1       runs everything, optionally imports
```

`build_all.ps1 -Import` takes the source solutions, produces `NqtnFundraising_1_0_0_0.zip`, and imports it into my development environment. A `port_report.json` records everything the pipeline decided: what it created, renamed, dropped and guessed.

## Step 1: one rename rule set

The heart of the port is `renamer.py`, and the most important design choice was that **every step uses the same rules**: the solution XML, form XML, FetchXML in views, JavaScript, C# plug-in source, PCF manifests and Logic App definitions.

- Old prefixes (`msnfp_` and the two customer prefixes) become `nqtn_` wherever they **start an identifier segment**. `oldprefix_msnfp_package_account` becomes `nqtn_package_account`, and a doubled `nqtn_nqtn_` collapses.
- Privileges follow: `prvReadoldprefix_x` becomes `prvReadnqtn_x`.
- C# namespaces are mapped to the new product's namespaces.
- Sales tables that don't exist on plain Dataverse (opportunity, lead, campaign and so on) are recreated as `nqtn_` tables, and their columns renamed.
- **Ambiguous names** like `name` or `customerid` are renamed **only inside that table's** forms, views, FetchXML and processes. A global search-and-replace of `name` would have destroyed the solution.

One thing deliberately doesn't change: **option values** (844060000 and so on). Data, flows and code compare against these numbers, so keeping them means existing logic keeps working.

## Step 2: recreating tables nobody has the definition for

The base package's tables had to be recreated, but there was no installable source for them. What existed were **early-bound C# classes** generated from an environment that had the package, plus a mapping file listing tables.

`ebmeta.py` parses those classes to recover each table's columns, types, option sets (global and local), status reasons and lookups with their original relationship names. That produced **123 tables and about 1,600 columns**. Where the classes didn't say enough, the pipeline uses explicit heuristics, all listed in the report: text length 400 (4,000 for description-like names), a status-reason-to-state mapping for 66 tables, decimal ranges of ±10¹¹.

Some tables existed only as names in the mapping file. They get a primary key and their lookups, and nothing else, and the report says so.

## Step 3: checking before importing

A Dataverse solution import reports problems **one at a time**: fix one error, import again (several minutes), meet the next one. With a solution this size, that's days.

So `preflight.py` checks the generated `customizations.xml` statically for the problems I'd hit:

- Form controls using custom controls without a matching control description, or descriptions without a control
- Subgrids targeting tables that don't exist in the package or the environment
- Relationship names that don't exist
- Control descriptions missing form factors

It compares against a **cached snapshot of the environment** (tables, privileges, controls, system columns) taken with the Power Platform CLI, so it knows what's already there. One preflight run surfaces dozens of problems in seconds.

## Step 4: reading import failures properly

When an import does fail or warn, the useful details are in the **import job** record, as a big XML document. `import_failures.ps1` fetches the latest job for the solution with `pac env fetch` and a FetchXML query, and a small Python script extracts every failed or warned component with its error text:

```powershell
pac env fetch --environment $env --xml "<fetch><entity name='importjob'><attribute name='data'/>
  <filter><condition attribute='solutionname' operator='eq' value='NqtnFundraising'/>
  <condition attribute='createdon' operator='last-x-hours' value='1'/></filter></entity></fetch>"
```

Instead of one cryptic message in the import dialog, I get a list: component type, name, result, error.

## Step 5: be explicit about what's left out

Not everything could be ported, and pretending otherwise would have produced a solution that imports but doesn't work. The README has a table of what's **deliberately excluded or degraded**, with the reason and where the material is:

- **Plug-in assemblies** referencing old names and keys: excluded from the first pass, rebuilt from source in a second phase as a separate solution.
- **Rollup columns** whose formulas the importer rejected: created as plain columns, formulas saved for recreating in the maker portal.
- **Controls from packages that aren't installed**: fields fall back to standard controls.
- **Activities on recreated tables**: "regarding" relationships are platform-managed, so activities must be enabled on 31 tables after import (the list is in the report).
- Org settings and privileges for tables that don't exist.

That table turns "it imported!" into an honest status, and a to-do list.

## Source control

After each build, the zip is unpacked with `pac solution unpack` into a source-control layout, so a change to the pipeline shows up as a reviewable diff of the solution itself: which forms, views or columns changed.

## What I'd recommend for any large solution migration

- **Script it, even if you think you'll only do it once.** You'll do it twenty times.
- **One rename rule set** for every artifact type, with special handling for ambiguous names.
- **Don't renumber option values.**
- **Check statically before importing**; the importer is a slow linter.
- **Write down every guess and every exclusion.** A report file and an honest README are part of the deliverable.
