---
title: "Typed form scripts for Dynamics 365 with TypeScript and XrmDefinitelyTyped"
date: 2025-06-10
tags: [Dynamics 365 & Power Platform, Productivity]
excerpt: "Form scripts break silently when a column is renamed. Generating TypeScript typings from your own environment's metadata turns that into a build error. How the web resource project in my Dynamics 365 template works: typings, namespaces, build and minify."
---

JavaScript form scripts are where Dynamics 365 projects collect their worst code. `formContext.getAttribute("new_contactmethod")` compiles whether or not that column exists, whether it's on this form, and whether it's a choice or a text column. You find out when a user opens the form. The web resource project in my [Dynamics 365 template](/dynamics-365-project-template/) uses TypeScript with typings generated from the environment, so those mistakes show up at build time.

## Two sources of types

- **`@types/xrm`** describes the client API itself: `Xrm.ExecutionContext`, `formContext.ui`, `Xrm.WebApi` and so on. Install it from npm.
- **XrmDefinitelyTyped** connects to your environment, reads the metadata, and generates typings for **your** tables: every form as its own type, with its actual controls, tabs and columns, plus `const enum`s for option sets.

The generated file for the template's development environment was about 12,000 lines covering just account and contact, including a namespace per form:

```typescript
declare namespace Form.contact.Main {
  // generated: each column on this form, typed by column type
}
declare const enum contact_preferredcontactmethodcode {
  // generated: one member per option, with its numeric value
}
```

Running the generator is a script in the repository. You point its config at your **development** environment, run it, and commit the result. Keep credentials out of that config file in source control; a local, git-ignored copy or an interactive sign-in is safer than a checked-in connection string.

## Writing a form script

Each table gets a folder under `src/`, and each script is a TypeScript namespace, which compiles to a single global object. That's exactly what form event handlers need: in the form designer you register `ProjectName.Contact.onLoad`.

```typescript
namespace ProjectName.Contact {
  export function onLoad(executionContext: Xrm.ExecutionContext<any, any>) {
    const formContext = <Form.contact.Main.Contact>executionContext.getFormContext();

    const method = formContext.getAttribute("preferredcontactmethodcode");
    if (method.getValue() === contact_preferredcontactmethodcode.Email) {
      formContext.getControl("emailaddress1").setFocus();
    }
  }
}
```

Casting the form context to the generated form type is what makes this work. `getAttribute` now only accepts column names that are on that form, its return type knows it's a choice column, and the comparison uses a named enum member instead of a magic number like `2`.

If someone removes the column from the form or renames it, regenerating the typings turns this script into a compile error.

## The build

The project compiles with plain `tsc` and minifies with `uglifyjs-folder`:

```json
"scripts": {
  "build": "tsc && npm run minify",
  "watch": "tsc --watch",
  "minify": "uglifyjs-folder ./out -o ./out.min -e"
}
```

A few `tsconfig.json` settings matter for form scripts:

- **`"target": "ES6"`**: everything the current Unified Interface browsers support, without polyfills.
- **`"strict": true`** and **`"noEmitOnError": true`**: a type error means no JavaScript, so a broken script can't be uploaded by accident.
- **`"paths"`** pointing at the `typings/` folder, so the generated and library typings resolve without imports.
- **`"removeComments": true`** and no source maps for the production output.

The project also has a `.csproj` with the `Microsoft.TypeScript.MSBuild` package, so it builds from Visual Studio alongside the plug-in projects. Running `npm run watch` while editing is quicker, though.

## What I'd add next

- **Upload from the command line.** The template stops at `out.min/`. Adding the minified files to a solution (or uploading them with the Power Platform CLI as part of the solution build) would close the loop.
- **Modules instead of namespaces**, bundled with a tool like esbuild, once scripts start sharing code. Namespaces are simple, but shared helpers across several web resources get awkward, and load order between them becomes your problem.
- **Lint rules** that ban `Xrm.Page`, which is deprecated, and `alert`, which the sample script still uses for "hello world".

## Is it worth it for small scripts?

For a three-line script that hides a field, TypeScript feels like ceremony. But form scripts rarely stay three lines, and the cost is front-loaded: once the project and the typings exist, each new script is no harder to write than JavaScript. What you get back is refactoring without fear, which in my experience is what form script code needs most.
