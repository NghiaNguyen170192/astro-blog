---
title: "From a flat CSV to a Dynamics 365 data model: two designs and their trade-offs"
date: 2025-02-11
tags: [Dynamics 365 & Power Platform, Dataverse]
excerpt: "A CRM interview case study gave me a flat shopping-trends CSV and asked how I'd bring it into Dynamics 365 Sales. How I reviewed the schema, the two data models I proposed (attribute table vs choice columns), and the options for keeping it in sync."
---

When I interviewed for a CRM specialist role, the case study started with a file: a flat CSV of shopping data from an online merchandise shop, about twenty columns per row. The task was to explain how I'd connect this new data source to Dynamics 365 Sales: review the schema, map the fields, and propose how to keep it synchronized.

It's a small exercise, but it's the same problem every CRM integration starts with. This post is what I presented, plus what I'd add now.

## Step 1: read the columns as entities, not as a table

The columns were things like:

```text
Customer ID, Age, Gender, Item Purchased, Category, Purchase Amount (USD),
Location, Size, Color, Season, Review Rating, Subscription Status,
Payment Method, Shipping Type, Discount Applied, Promo Code Used,
Previous Purchases, Preferred Payment Method, Frequency of Purchases
```

A flat file mixes several entities in each row. Grouping the columns by what they describe:

| Columns | Entity |
| --- | --- |
| Customer ID, Age, Gender | **Customer** (Contact). Personal data, so it needs care. |
| Item Purchased, Category, Size, Color, Season | **Product** and its attributes |
| Payment Method, Preferred Payment Method | **Payment method**. A customer has many, one preferred (1:N). |
| Shipping Type | **Shipping** |
| Purchase Amount, Discount Applied, Promo Code Used | **Order / order line** |
| Review Rating | **Review** (customer + product) |

And, just as important, the columns I **couldn't** place without asking:

- **Location**: the customer's address or the shipping destination?
- **Subscription Status**: a flag on the customer, or a separate subscription record (customer 1:N subscriptions)?
- **Frequency of Purchases**: a stored value from the source, or something we should calculate from orders?
- **Purchase Amount**: per line or per order, and in which currency at which date?

I put these in a "needs clarification" column in the mapping table instead of guessing. In an interview, and in a real project, showing which questions you'd ask the business is worth more than a confident wrong mapping.

## Step 2: two ways to model products

The interesting design decision was products and their attributes (category, size, color, season). I proposed two models.

### Solution 1: an attribute table

```mermaid
erDiagram
  PRODUCT ||--o{ PRODUCT_ATTRIBUTE_VALUE : has
  ATTRIBUTE ||--o{ PRODUCT_ATTRIBUTE_VALUE : defines
  CUSTOMER ||--o{ PAYMENT_METHOD : owns
  CUSTOMER ||--o{ REVIEW : writes
  PRODUCT ||--o{ REVIEW : receives
```

`Product` and `Attribute` are separate tables, joined by `ProductAttributeValue` (product, attribute, value). It's the classic entity-attribute-value pattern.

- **Pro:** users define new attributes and products themselves. Adding "Material" needs no customization or deployment. Attributes are reusable across products.
- **Con:** nothing stops a user from attaching an irrelevant attribute or a misspelled value to a product. Reporting is harder, because "all red products in size L" is a query over rows, not columns.

### Solution 2: choice columns on the product

`Category`, `Size`, `Color` and `Season` become **choice** columns on `Product`, multi-select where a product can have several values. The values come straight from the data: four categories, four sizes, 25 colors, four seasons.

- **Pro:** clean, validated data. Forms, views, filters and reports work out of the box.
- **Con:** only a system customizer can add a column or a value, and that's a solution deployment. A new attribute is a change request, not a data entry task.

Neither is "right". Solution 1 fits a catalogue that changes weekly; Solution 2 fits one where data quality and reporting matter more than flexibility. I'd ask how often new attributes appear, and who should be allowed to add them.

## Step 3: the field mapping

For each column the mapping table listed the target entity and column, the Dataverse data type, whether it's a direct mapping or needs transformation, and whether it takes part in **duplicate detection**. A few decisions worth explaining:

- **Customer ID** maps to a whole-number column used as the duplicate detection key, separate from the Dataverse primary key. Never use an external system's id as your record id.
- **Gender** becomes a choice column with values from the publisher's prefix range. Choice values are numbers; labels can change without breaking data.
- **Discount Applied** and **Promo Code Used** become Yes/No columns on the order.
- **Preferred Payment Method** becomes an "is default" flag on the payment method record, not a text field on the customer.

## Step 4: keeping it in sync

I presented three options, from heavy to light:

1. **Azure Data Factory** for large volumes: built-in connectors on both sides, configurable batch size and schedule, proper ETL.
2. **Power Automate** cloud flows triggered by new data in the source, transforming and upserting records. Quick to build, fine for low volume, harder to keep fast and observable at scale.
3. A **scheduled console app or function** in C#, with a mapping table in SQL Server. Full control over transformation and error handling, at the cost of writing and running code.

What I'd add today: whichever tool you pick, use **upserts with alternate keys** (the external customer id as an alternate key on Contact) so re-running a sync never creates duplicates, and log every rejected row somewhere a person will actually look.

## What the exercise is really testing

The data in the CSV was simple. The case study was really asking three things: can you see entities in flat data, can you explain a design trade-off instead of declaring one answer, and do you know which questions to ask before building. Those are the same skills I use on every integration since.
