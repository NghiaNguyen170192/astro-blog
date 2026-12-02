---
title: "Load testing a web platform with JMeter and Taurus in the pipeline"
date: 2025-01-14
tags: [DevOps, Performance, CI/CD]
excerpt: "JMeter is good at generating load and bad at fitting into a CI pipeline. Wrapping the plans in Taurus fixed that: environment placeholders, JUnit results, percentiles. Notes from load testing a case-management platform behind SAML sign-in."
---

On a case-management platform I worked on, performance mattered for a simple reason: caseworkers open the same few screens all day, and if opening a case takes four seconds, the whole working day feels slow. We had JMeter plans for the main flows, but for a long time they only ran when someone remembered to start JMeter on their own machine. This post covers how the test setup was structured and how wrapping it in **Taurus** made it something a pipeline could run.

## The test plans

There were two kinds of JMeter plan, and the split was useful:

- A **benchmark plan**: one realistic user journey (sign in, open a case, load its details and extended properties, call a few platform endpoints), run with a fixed number of threads. It answers "is this release slower than the last one?"
- A **background load plan**: steady traffic that represents everyone else using the system, so the benchmark runs against a busy server rather than an idle one.

Running the benchmark while the background load is active gives far more honest numbers than either alone.

## Fragments, not one giant plan

The plans were built from **test fragments** pulled in with Include Controllers:

- A **login fragment**, wrapped in a *Once Only Controller* so each virtual user signs in once and then reuses its session
- A **case fragment** with the case API calls
- Separate groups for platform calls and child project calls, each with its own aggregate report

Shared settings sat at the top: *HTTP Request Defaults* (protocol, host, port as variables), a *Cookie Manager* to carry the session, and *Header Managers* for the API calls. Test data came from a **CSV Data Set Config**, so each thread opened different cases instead of hammering one cached record.

Fragments meant a change to the login flow was made once, not in every plan.

## Signing in through SAML

The platform used SAML single sign-on, which is the hardest part of load testing many enterprise apps. A browser follows a chain of redirects and auto-posted forms; JMeter has to do the same thing explicitly:

1. Request the app and follow the redirect to the identity provider.
2. Extract the values the next step needs from the response with **Regular Expression Extractors** (the plan had nine of them: form actions, SAML request and response values, tokens).
3. Post them on, step by step, until the app sets its session cookie.

It's tedious to build and it breaks when the identity provider changes its HTML, but it's the only way to include real sign-in cost. We pointed load tests at a test identity provider, never the production one.

## Why Taurus

JMeter on its own is awkward in a pipeline: the plan has hard-coded hosts, results come out as JTL files, and nothing tells the build whether it passed. **Taurus** (`bzt`) is a wrapper that runs the JMeter plan for you and adds the missing pieces. The configuration was a short YAML file:

```yaml
execution:
  scenario: with_script
scenarios:
  with_script:
    script: ./jMeter/Test_Plan.jmx
    variables:
      ServerAddress: "__publishedFrontendAddress__"
      PortNumber: "__publishedFrontendPort__"
      Protocol: "__publishedFrontendProtocol__"
reporting:
- module: junit-xml
  filename: ./TEST-Jmeter.xml
  data-source: sample-labels
- module: final-stats
  summary: true
  percentiles: true
  failed-labels: true
  test-duration: true
  dump-csv: ./jMeter/Performance/PerformanceData.csv
```

What each part buys you:

- **`variables`** override JMeter user-defined variables, so one plan runs against any environment.
- **`junit-xml`** turns each sampler label into a test case. The pipeline's test tab shows which request failed, like any unit test result.
- **`final-stats`** prints averages and percentiles per label and dumps them to CSV and XML, so results can be kept and compared between runs.

## Pointing it at an environment

A small PowerShell script took the environment's URL as a parameter, split it into host and port with `System.Uri`, replaced the placeholders in the YAML and started Taurus:

```powershell
param([string]$EnvironmentAddress)

$uri = [System.Uri]$EnvironmentAddress
$plan = "$PSScriptRoot\TaurusTestPlan.yaml"
(Get-Content $plan).Replace('__publishedFrontendAddress__', $uri.Host) |
    Set-Content $plan
(Get-Content $plan).Replace('__publishedFrontendPort__', $uri.Port) |
    Set-Content $plan
(Get-Content $plan).Replace('__publishedFrontendProtocol__', 'https') |
    Set-Content $plan

bzt $plan
```

The TestCafe UI tests next to it used the same pattern: replace an `__EnvironmentAddress__` placeholder, run headless Chrome, write an xUnit report. Both scripts take nothing but an environment URL, so a pipeline step can run them right after a deployment to a test environment and publish the XML files as test results.

## What I'd keep and what I'd change

**Keep:**

- Separate benchmark and background load plans
- Fragments for login and shared flows
- Data-driven threads from CSV, so caches don't flatter the results
- Taurus for CI integration: placeholders in, JUnit and percentiles out

**Change:**

- **Pass/fail criteria.** Results were reported but didn't fail the build. Taurus has a `passfail` module (for example, "p95 of *Get Case* above 2 seconds fails the run"), and without one, regressions get noticed late.
- **Placeholder replacement in place.** The script rewrites the YAML file, so running it twice locally does nothing the second time. Writing to a copy, or passing values with Taurus's `-o` overrides, avoids that.
- **Trend tracking.** CSV dumps per run are a start; plotting p95 per release is what actually makes regressions visible.

Load testing doesn't need sophisticated tools. It needs to run every time without anyone remembering to do it. Wrapping the existing JMeter plans was the cheapest way there.
