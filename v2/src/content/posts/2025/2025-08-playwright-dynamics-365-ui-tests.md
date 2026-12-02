---
title: "UI tests for Dynamics 365 with Playwright: sign in once, even with MFA"
date: 2025-08-12
tags: [Dynamics 365 & Power Platform, DevOps]
excerpt: "The hardest part of automating Dynamics 365 in a browser is the sign-in, especially with MFA. Playwright's setup projects and saved storage state solve it: sign in once by hand, reuse the session in every test. Plus the locators that survive Unified Interface updates."
---

Every attempt I've seen at browser-testing Dynamics 365 hit the same wall first: signing in. Microsoft Entra ID sign-in pages change, conditional access asks for MFA, and test accounts that bypass MFA are exactly what security teams don't want. I built a small Playwright starter to get past that once, so the tests themselves can focus on forms and processes.

## Sign in once with a setup project

Playwright has the concept of **projects** in its config, and one project can depend on another. The starter has two:

```typescript
projects: [
  {
    name: 'setup',
    testMatch: /.*\.setup\.ts/,
  },
  {
    name: 'chromium-auth',
    use: {
      ...devices['Desktop Chrome'],
      storageState: 'playwright/.auth/user.json',
    },
    testIgnore: /.*\.setup\.ts/,
  },
],
```

The **setup** project opens the app and waits until it's signed in, then saves the browser's cookies and local storage to a file. The **chromium-auth** project starts every test with that saved state, so the tests open already signed in.

## Handling MFA without automating it

The setup test doesn't try to type passwords or answer MFA prompts. It opens the environment and waits for the app's URL:

```typescript
setup('authenticate once and persist storage state', async ({ page }) => {
  await page.goto(process.env.CRM_URL!, { waitUntil: 'domcontentloaded' });

  const appUrl = /dynamics\.com\/main\.aspx/i;
  try {
    await page.waitForURL(appUrl, { timeout: 120_000 });
  } catch {
    if (page.isClosed()) throw new Error('Browser closed before sign-in completed.');
    console.log('Finish signing in in the browser window.');
    await page.waitForURL(appUrl, { timeout: manualAuthTimeoutMs });
  }

  await page.context().storageState({ path: 'playwright/.auth/user.json' });
});
```

You run it headed (`npm run test:setup`), sign in by hand including MFA, and the test saves the session when the app loads. Single sign-on often completes on its own, in which case nothing needs typing at all. The setup test's timeout is generous (several minutes) because a person is in the loop.

Then `npm run test:headed` runs the real tests with the saved session until it expires. If a test lands on the sign-in page, it fails immediately with a message telling you to run setup again, rather than timing out on a missing button:

```typescript
if (/login\.microsoftonline\.com/i.test(page.url())) {
  throw new Error('Saved session was rejected. Run `npm run test:setup` again.');
}
```

## Locators that survive Unified Interface updates

Model-driven app markup is generated and changes between releases. CSS classes are meaningless and nested `div`s shift. Two kinds of locator have held up:

- **`data-id` attributes**, which the platform puts on fields and commands and which include stable names:
  ```typescript
  page.locator("[data-id*='firstname'] input")
  page.locator("button[data-id*='NewRecord']")
  ```
- **Roles and accessible names**, which follow what the user sees:
  ```typescript
  page.getByRole('treeitem', { name: /Contacts?/i })   // site map entry
  page.getByRole('menuitem', { name: /Save/i })         // command bar
  ```

Avoid XPath copied from DevTools. It works today and breaks with the next platform update.

## A first test: create a contact

```typescript
test('create a contact', async ({ page }) => {
  await page.goto(`${process.env.CRM_URL}main.aspx?appid=${process.env.APP_ID}`);
  await page.getByRole('treeitem', { name: /Contacts?/i }).first().click();
  await page.locator("button[data-id*='NewRecord']").first().click();

  await page.locator("[data-id*='firstname'] input").fill(`Auto-${Date.now()}`);
  await page.locator("[data-id*='lastname'] input").fill('Playwright');
  await page.getByRole('menuitem', { name: /Save/i }).first().click();

  await expect(page.getByText(/Saved/i).first()).toBeVisible();
});
```

Opening the app with its **`appid`** in the URL makes the test independent of whichever app the user opened last. A timestamp in the name keeps each run's record unique, so reruns don't collide with duplicate detection.

## Settings that make failures debuggable

```typescript
use: {
  baseURL: process.env.CRM_URL,
  trace: 'on-first-retry',
  screenshot: 'only-on-failure',
  video: 'retain-on-failure',
  headless: process.env.HEADLESS === 'true',
},
retries: 1,
```

A Playwright **trace** is the most useful artefact here: a timeline of every action with DOM snapshots, network calls and console output. For a flaky model-driven form, it usually shows the answer straight away (a field that wasn't loaded yet, a dialog that appeared). A `SLOW_MO` environment variable slows actions down when you want to watch a run.

## Keeping secrets out

- Environment URL, app id and anything account-related come from a **`.env`** file that's git-ignored, with an `.env.example` committed.
- The saved session in **`playwright/.auth/` is git-ignored too**. It's a live session token: treat it like a password.
- Use a dedicated test user with only the security roles the tests need, in a non-production environment.

## Where this fits

UI tests are the slowest, most fragile layer, so I keep them for what only they can check: that a form loads, a business rule shows the right field, a command button appears for the right role, a save succeeds end to end. Logic belongs in plug-in unit tests, which run in seconds. But a handful of smoke tests through the real UI after each deployment catches the problems users would otherwise report first, and once sign-in is solved, they're surprisingly pleasant to write.
