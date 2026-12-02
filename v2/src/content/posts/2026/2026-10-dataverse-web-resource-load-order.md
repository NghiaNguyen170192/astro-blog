---
title: "Shared JavaScript in Dataverse forms: dependencies, load order and a tiny module queue"
date: 2026-10-13
tags: [Dynamics 365 & Power Platform, Productivity]
excerpt: "Twenty form and ribbon scripts sharing one common library sounds simple until Dataverse loads them in the wrong order. Web resource dependencies help, but don't guarantee order. A ten-line queue fixed it, and a manifest kept the rewiring of forms and ribbons scriptable."
---

When I rewrote the client scripts for the [fundraising solution port](/porting-dataverse-solution-script-pipeline/), I wanted what any JavaScript developer wants: one **shared library** (form helpers, Web API calls, dialogs, validation, address and payment helpers) and small per-form scripts that use it. In Dataverse, that's harder than it sounds, because you don't control how scripts are loaded.

## The layout

| Web resource | Global | Used by |
| --- | --- | --- |
| `Scripts/Common.js` | `NQTN.Form`, `Api`, `Dialog`, `Validation`, `Address`, `Payment`, ... | every script below |
| `Account/Account.js` | `NQTN.Account` | account forms |
| `Contact/Contact.js` | `NQTN.Contact` | contact forms |
| `Transaction/TransactionRibbon.js` | `NQTN.TransactionRibbon` | complete, cancel, refund, retry buttons |
| ... | | about twenty scripts in total |

Each script exposes one global object, and form events and command bar buttons call functions on it, such as `NQTN.Account.onLoad`.

## Dependencies aren't ordering

Dataverse lets a web resource declare **dependencies**: "this script needs `Common.js`". When a form loads `Account.js`, the platform loads `Common.js` too. That solves "is the library there at all", which is why every dependent script declares it.

What it **doesn't** reliably give you is order. Forms load libraries in parallel, and I saw `Account.js` execute before `Common.js` had run. If `Account.js` immediately does `const { Form, Validation } = NQTN;`, it fails with `NQTN is undefined` on some loads and works on others, which is the worst kind of bug.

## A queue that runs modules when the library is ready

The fix is a tiny module pattern. Each dependent script doesn't run its body directly; it **pushes a function onto a global queue**:

```javascript
// Account.js: depends on Common.js
(window.NQTN_MODULES = window.NQTN_MODULES || []).push(function () {
    NQTN.Account = (function () {
        "use strict";
        const { Form, Validation, Address } = NQTN;   // safe: Common.js has run
        function onLoad(executionContext) { /* ... */ }
        return { onLoad };
    })();
});
if (window.NQTN && window.NQTN.flushModules) window.NQTN.flushModules();
```

And at the end of `Common.js`:

```javascript
NQTN.flushModules = function () {
    const queue = window.NQTN_MODULES || [];
    while (queue.length) {
        try { queue.shift()(); } catch (e) { NQTN.Log.error("module", e); }
    }
};
NQTN.flushModules();
```

Both orders now work:

- **Common.js first**: `Account.js` pushes its module, sees `flushModules` exists, and runs it immediately.
- **Account.js first**: it pushes its module and finds no `flushModules` yet. When `Common.js` runs, its final line flushes the queue and builds `NQTN.Account`.

Each module is built exactly once, and an error in one module is logged without stopping the others. The only rule for new scripts is "use the same wrapper", which is written at the top of each file.

## Ribbon buttons need the library too

Classic ribbon (command bar) actions are a special case: a button's action names a library and a function, and the platform loads only that library. To make sure `Common.js` is loaded first, the pipeline inserts an extra action in front of each one: a call to `isNaN` from the `Common.js` library. It's a harmless built-in function, and calling it from that library forces the platform to load `Common.js` before the real action runs. An odd-looking trick, but a known one, and it's applied automatically rather than by hand.

## Rewiring forms and ribbons with a manifest

The new scripts had different function names from the old ones, and those names are referenced from form XML (event handlers), ribbon XML (actions and enable rules), the modern command bar, and the app's OnLoad handler. Changing them by hand in the maker portal across dozens of forms and buttons would have been slow and error-prone.

Instead, a `manifest.json` describes the changes, and a Python step applies it to the solution package:

```json
{
  "standalone": ["Scripts/Common.js", "Scripts/Page.js"],
  "aliases":    { "old/name.js": "new/name.js" },
  "drop":       ["Account/AccountRibbon.js"],
  "functions":  { "old_library|OldFunction": "Scripts/Account/Account.js|NQTN.Account.onLoad" },
  "primaryControl": ["NQTN.TransactionRibbon.refund"]
}
```

- **`standalone`**: scripts that don't depend on `Common.js`. Every other script gets the dependency declared automatically.
- **`aliases`**: publish one source file under a second web resource name, where old references exist.
- **`drop`**: remove web resources with no references left.
- **`functions`**: rename handlers everywhere they're referenced (or remove them with `null`).
- **`primaryControl`**: functions that take the form context as their first argument. Ribbon actions calling them get a `PrimaryControl` parameter added if they pass none.

Running `python tools/webresources.py` also **checks** that every function named in the manifest is actually exported by its source file, so a typo fails the build instead of a button.

## What I'd recommend

- **Declare dependencies** on shared libraries, but don't rely on them for order.
- **Wrap dependent code in a queue** (or bundle everything into one file with a build tool, if you can live with one large web resource).
- **Expose one global per script** and keep everything else private inside it.
- **Treat form and ribbon wiring as data**: a manifest applied by a script is repeatable, reviewable and testable, and the maker portal is none of those for bulk changes.
