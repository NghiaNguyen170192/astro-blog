---
title: "The text sanitizer that deleted Arabic: strip control characters, not non-ASCII"
date: 2025-11-11
tags: [.NET, C#, Dynamics 365 & Power Platform]
excerpt: "An address field broke a downstream system, so we 'sanitized' it to printable ASCII. That fixed the error and silently replaced every Arabic address with spaces. What we should have removed, how to do it with one regex, and how to test text handling properly."
---

This is a small bug with a lesson I won't forget. On the [integration platform](/integration-platform-salesforce-dataverse-finance/), an address field called *building* occasionally contained characters that broke a later step in the pipeline. The fix that went in seemed obvious: clean the text before writing it. It worked, the errors stopped, and it quietly blanked the field for every family who wrote their address in Arabic. Months later it landed on my desk.

## The first fix: printable ASCII only

The sanitizer that had been added looked like this:

```csharp
private static string? SanitizeToAscii(string? value)
{
    if (string.IsNullOrEmpty(value)) return value;

    // Keep only printable ASCII: space (0x20) through tilde (0x7E)
    return Regex.Replace(value, @"[^\x20-\x7E]", " ");
}
```

It removes control characters, which was the goal. It also replaces **every non-ASCII character** with a space. The schools are in a region where many families write addresses in Arabic. An address like "برج الخليج، الطابق ١٢" became a row of spaces. Accented Latin letters ("Rémy", "Müller") lost characters too.

No error, no warning. The field just became wrong.

## What was actually breaking

The usual culprits in a single-line field like this are **control characters**: tabs, line breaks, and invisible characters pasted from another application. They cause trouble in anything that expects one line of text, such as flat-file exports, fixed-format integrations and hand-built JSON or XML.

Non-ASCII letters aren't a problem for any of the systems involved: Dataverse, Salesforce and Finance & Operations all store Unicode. Blocking them treated the symptom with a much wider net than the cause needed.

## The fix: remove control characters, keep everything else

My first step was to remove the sanitizer from that field entirely, once we'd confirmed it legitimately contains Arabic text. That brought the addresses back, but also the original problem characters. The version that stayed replaces **only control characters**:

```csharp
private static string? SanitizeToAsciiV2(string? value)
{
    if (string.IsNullOrEmpty(value)) return value;

    // Replace control characters (C0 range and DEL) with a space.
    // Letters in any script are kept.
    return Regex.Replace(value, @"[\x00-\x1F\x7F]", " ");
}
```

Arabic, accents, Chinese and emoji survive; tabs and stray line breaks don't. .NET regular expressions can say the same thing with a Unicode category: `\p{Cc}` matches all control characters, which adds the rarely seen C1 range (`\x80-\x9F`). I tried that too; either works.

In hindsight the name should have changed with the fix. "SanitizeToAscii**V2**" still describes the bug, not the behaviour, and the old ASCII-only method is still sitting next to it, ready for someone to call again. Something like `ReplaceControlCharacters`, with the old method deleted, would have been safer.

Removing nothing and removing everything non-ASCII were both wrong; choosing the specific characters to remove was the fix.

## Other characters worth knowing about

If you're cleaning user-entered text, control characters are the main category, but a few others cause similar trouble:

| Category | Regex | Examples | Usually |
| --- | --- | --- | --- |
| Control | `\p{Cc}` | tab, CR, LF, NUL | Replace with space |
| Format | `\p{Cf}` | zero-width space, bidi marks, soft hyphen | Think carefully: Arabic and Hebrew text **uses** directional marks |
| Separators | `\p{Zl}`, `\p{Zp}` | Unicode line and paragraph separators | Replace with space |
| Unusual spaces | `\p{Zs}` | non-breaking space | Normalize to a regular space if you compare text |

Note the warning on **format characters**: removing them all would break some right-to-left text, the same mistake in a subtler form. And if you compare or deduplicate names, also apply **Unicode normalization** (`value.Normalize(NormalizationForm.FormC)`), because "é" can be stored as one code point or as "e" plus a combining accent.

## Testing text handling

The ASCII version passed its tests because the tests only used English addresses. Tests for anything that touches text should include, at minimum:

```csharp
[Theory]
[InlineData("Tower 5\tFloor 3", "Tower 5 Floor 3")]   // control char replaced
[InlineData("برج الخليج", "برج الخليج")]              // Arabic unchanged
[InlineData("Rémy Müller", "Rémy Müller")]             // accents unchanged
[InlineData("Line1\r\nLine2", "Line1  Line2")]         // CR LF replaced
[InlineData("", "")]
[InlineData(null, null)]
public void Sanitize_keeps_letters_and_removes_controls(string? input, string? expected) =>
    Assert.Equal(expected, Sanitizer.Clean(input));
```

Two non-English scripts (one right-to-left), accented Latin, and the actual problem characters. If your users are global, your test data should be too.

## The broader lesson

"Sanitize" is not a specification. Before cleaning any input, write down **which characters are a problem, and why**, and remove exactly those. Allow-listing a character range feels safe, but for human text it's almost always too narrow: the world doesn't write in ASCII, and an integration that quietly deletes people's names and addresses is worse than one that fails loudly.
