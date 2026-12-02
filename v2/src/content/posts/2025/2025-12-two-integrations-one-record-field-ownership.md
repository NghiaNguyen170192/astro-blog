---
title: "Two integrations, one record: fixing a race with field ownership"
date: 2025-12-09
tags: [Dynamics 365 & Power Platform, Dataverse, C#]
excerpt: "Students' enrolment status kept flipping back to an older value. Two Salesforce calls were updating the same Dataverse record at nearly the same time, and the slower one won. The fix wasn't a lock: it was deciding which integration owns which fields."
---

A bug report on the [integration platform](/integration-platform-salesforce-dataverse-finance/) said that some students' status was wrong in Dataverse. Salesforce showed them as enrolled; Dataverse sometimes showed an earlier status. It didn't happen every time, and re-sending the record from Salesforce fixed it, which is the classic signature of a race condition.

## What was happening

Salesforce called two of our endpoints for the same student, close together:

- **Contact API**: the general contact update, sent whenever the person's details change. Its payload includes the student status and enrolment status, as Salesforce knew them when the message was built.
- **Post student information**: the enrolment-specific call, sent when the student's admission progresses. It sets the authoritative status, and it's also the call that links the Dataverse student profile to its Salesforce record.

Both update the same student profile row. When the Contact API call arrived **after** the student information call (because it was built earlier, retried, or simply processed more slowly), it wrote its older status values over the newer ones.

```mermaid
sequenceDiagram
  participant SF as Salesforce
  participant FA as Function app
  participant DV as Dataverse
  SF->>FA: Contact update (status: Applied)
  SF->>FA: Student information (status: Enrolled)
  FA->>DV: Student info: status = Enrolled
  FA->>DV: Contact update: status = Applied
  Note over DV: Ends up Applied: the older value wins
```

## The options

**A lock or a queue with ordering.** Serializing all calls per student (for example, a Service Bus session keyed by student id) would make them run in order of arrival. But arrival order wasn't the problem: the Contact call could carry stale data even when processed second. Ordering doesn't fix stale content.

**Optimistic concurrency.** Dataverse supports `If-Match` with the row's version. That would make the second write *fail* instead of silently overwriting, but then what? Retrying the Contact update would overwrite again; dropping it would lose its legitimate changes to name or address.

**Timestamps on every field.** Have Salesforce send a last-modified time per field and keep the newest. Correct in theory, but it needs changes on the Salesforce side and comparison logic for every field.

**Field ownership.** Decide that the student information call **owns** the status fields once it has run, and have the Contact API stop writing them from that point.

The last one matched how the business actually works, needed no change in Salesforce, and was small, so that's what I implemented.

## The fix

How do you know the student information call has already run for this student? It's the call that stamps the Salesforce record id on the student profile. So: if the existing profile already has that id, the Contact API leaves the status fields alone and updates everything else.

```csharp
// If the student profile already has a Salesforce record id (set by PostStudentInformation),
// don't overwrite its statuses from the Contact API. Other fields still update.
if (existingStudentProfileId.HasValue
    && await StudentProfileHasSfRecordIdAsync(existingStudentProfileId.Value, ct))
{
    studentPayload.Remove("edu_studentstatus");
    studentPayload.Remove("edu_studentenrolmentstatus");
    _logger.LogInformation(
        "Student profile {StudentProfileId} is linked to Salesforce; skipping status update from Contact API",
        existingStudentProfileId.Value);
}
```

The check itself is a single-column retrieve:

```csharp
private async Task<bool> StudentProfileHasSfRecordIdAsync(Guid id, CancellationToken ct)
{
    var row = await _dataverse.RetrieveRawAsync("edu_studentprofiles", id, "edu_sfrecordid", ct);
    return !string.IsNullOrWhiteSpace(row?["edu_sfrecordid"]?.ToString());
}
```

Twenty lines, and the log line means that when someone asks "why didn't the status change?", the answer is in Application Insights.

Before the profile is linked (a brand-new student), the Contact API still sets the initial status, so nothing is lost for new records.

## Why this is a pattern, not a patch

Whenever two integrations write to the same table, it's worth writing down a small ownership table:

| Fields | Owner | Others may |
| --- | --- | --- |
| Name, contact details, address | Contact API | — |
| Student status, enrolment status | Student information (once linked) | Set initial value only |
| Salesforce record id | Student information | — |

It turns "last write wins, randomly" into a rule anyone can read. It also tells you what to test: for each field with an owner, a test where the non-owner writes after the owner and the value doesn't change. That's the first test I'd write for any rule like this.

## When ownership isn't enough

Field ownership works when the business can say which process is authoritative for a field. It doesn't help when two sources are genuinely equal (two people editing the same address in two systems). Then you need real conflict handling: per-field timestamps, a merge rule, or a person reviewing conflicts.

But in my experience, most integration races are of the first kind: two technical paths for one business fact, where one of them is clearly the source of truth. Making that explicit in code is cheaper than any locking scheme.
