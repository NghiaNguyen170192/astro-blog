---
title: "Mapping reference data between Salesforce and Dataverse: lookups, choices and nulls"
date: 2025-10-14
tags: [Dynamics 365 & Power Platform, Dataverse, C#]
excerpt: "Most of my integration bug fixes weren't about APIs. They were about reference data: a lookup resolved by a code that isn't unique, a choice label that doesn't match, a null that means 'clear it' or 'leave it'. Lessons from mapping Salesforce records into Dataverse."
---

Looking back at my commits on the [integration platform](/integration-platform-salesforce-dataverse-finance/), a pattern stands out: "fix curriculum lookup", "fix nationality", "fix gender mapping for parents", "include mapping null to sub status", "fix mapping country, section, nationality". Very few of them were about HTTP, authentication or performance. Almost all were about **reference data**: the small tables and option lists that every record points to.

This post collects what those fixes taught me. The examples are from Salesforce to Dataverse, but the lessons apply to any two systems.

## 1. A lookup needs a key that's actually unique

Salesforce sends business codes, not Dataverse ids. To set a lookup, the function resolves the code to a record:

```csharp
payload["edu_Curriculum@odata.bind"] = $"/edu_curriculums({curriculumId})";
```

The first version found the curriculum through the student's academic year record. Then we found that the **same curriculum code exists at several schools**, each as its own Dataverse record. Resolving by code alone picks one of them, sometimes the wrong school's.

The fix was to resolve by **code and school together**:

```csharp
// Curriculum -> lookup using both the curriculum code and the school,
// because the same code exists at several schools.
var curriculumId = await ResolveCurriculumByCodeAndSchoolAsync(
    dataverse, curriculumCode, schoolProfileId, logger, ct);
```

The lesson: before writing a lookup, ask **what makes this record unique in the target system**. It's often a combination (code + school, code + company, code + academic year). If Dataverse has an alternate key defined for it, use that key directly in the URL; if not, your query has to include every part of it.

## 2. Choices: map labels to values in one place

Dataverse choice columns store integers; Salesforce sends labels. The mapping is a table of label and value:

```csharp
private static readonly (string Label, int Value)[] GenderOptions =
{
    ("Male", 1),
    ("Female", 2),
    // custom values from the publisher's range
};
```

Three things went wrong with these over time:

- **Case and whitespace.** "male", "Male " and "MALE" all arrive eventually. Compare with `OrdinalIgnoreCase` and `Trim()` the input.
- **Values that don't map.** A new label in Salesforce that nobody added to the table. Silently writing nothing hides the problem for months. We started logging a warning with the unmapped value, which turned "why is gender empty?" into a search in Application Insights.
- **The same table in several places.** The gender options existed in more than one function class, with slightly different helper methods next to them. One table, one helper, shared by everything, is the only way the copies don't drift.

### The `FirstOrDefault` trap with tuples

One of those helper variants is worth showing:

```csharp
var match = options.FirstOrDefault(o => o.Label.Equals(input, StringComparison.OrdinalIgnoreCase));
return match.Value != 0 ? match.Value : null;
```

When nothing matches, `FirstOrDefault` on a value tuple returns `default`: `(null, 0)`. Checking `Value != 0` works only as long as no real option has the value 0. Checking whether **the label** is null is the correct test, because a real match always has one. Better still, use a `Dictionary<string, int>` with a case-insensitive comparer and `TryGetValue`, which makes "not found" explicit.

## 3. Decide what null means, field by field

When a field is missing or null in the payload, there are two possible intentions:

- **"I don't know"**: leave the current Dataverse value alone.
- **"It's empty now"**: clear the Dataverse value.

Treating them the same breaks one case or the other. One of my fixes was exactly this: a sub-status field had no mapping for an empty value, so the mapping had to say explicitly what null should do. The rule I'd apply everywhere: **omit the column from the update payload** when the source didn't send it, and send an explicit `null` only when the source explicitly cleared it. With the Web API's `PATCH`, omitted columns are left unchanged, which is exactly the "don't know" behaviour.

## 4. Derived values need an owner

One fix added a fallback: when a parent's gender is empty, derive it from their relationship to the student (father or mother). It fixed a real data gap, but rules like this are business decisions hiding in mapping code. They need to be agreed with whoever owns the data, written down, and logged when they fire, so nobody is surprised later by a value they never entered. The code logs each time the fallback applies.

## 5. Don't copy foreign system metadata into records

Early payloads copied Salesforce's record id and record URL into several Dataverse tables. Later commits removed most of them. Keeping the **one** external id you need for matching (as an alternate key) is useful; spreading the other system's URLs and ids across many tables just creates columns that go stale.

## 6. Log the inbound payload

The single most useful change for debugging mappings was logging the incoming payload on the single-record endpoints. "Gender is wrong" often turned out to be "gender was never sent". Being able to show the exact payload settled those questions in minutes instead of a meeting.

## A checklist for every mapped field

- What's the source field and its possible values, including empty?
- For lookups: what combination of fields is unique in the target?
- For choices: where's the mapping table, and what happens to an unknown value?
- Does null mean "leave it" or "clear it"?
- Is any value derived, and who agreed to that rule?
- Is it the same in the single-record and the bulk path?

That last one deserves its own warning: the platform has both single-record and bulk endpoints, and more than one bug was a mapping fixed in one path and not the other. Sharing the mapper between both paths is the real fix.
