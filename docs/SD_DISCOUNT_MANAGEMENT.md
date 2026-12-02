# SD Discount Management

Centralized commercial discounts for POS and sales orders.

## Ownership

| Concern | Owner |
| --- | --- |
| Discount templates, assignments, exclusions, audit | SD (`SdDiscount*`) |
| Selling / list price | SD Product Catalog |
| Inventory / COGS | MM (unchanged) |
| Optional sales-discount G/L | FICO account determination (`SALES_DISCOUNT`) |

## Rules

- Types: `PERCENT`, `FIXED_AMOUNT` only.
- Scope: product assignment wins over category assignment.
- Same priority: largest absolute reduction wins (no stacking).
- Branch-limited templates apply only when the sale has a matching `branchId`.
- Validity: `validFrom` / `validTo` (inclusive UTC day) + `ACTIVE` status.
- Category exclusions remove individual products from a category assignment.
- New products inherit active category discounts automatically (no product row required).
- A direct assignment already covered by the same template's category rule is rejected as redundant; use another template only when a true product-level override is intended.
- Below-cost: company setting `discountBelowCostPolicy` = `WARN` (default) or `REQUIRE_APPROVAL`.

## Snapshots

Each sales-order line stores:

- `listUnitPrice`
- `discountTemplateId`, `discountCode`, `discountName`
- `discountType`, `discountValue`, `discountAmount` (per unit)

Template edits never rewrite historical lines. POS header `discountAmount` remains a separate cashier override and is not a template.

## Runtime

1. POS quote/checkout and retail sales-order create call `DiscountResolutionService`.
2. Line unit prices are rewritten to the discounted selling price before totals verification.
3. FICO POS revenue posting stays **net** by default.
4. When account determination resolves `SALES_DISCOUNT`, posting uses **gross revenue credit + sales-discount debit** for line + header discount totals.

## UI / permissions

- Screen: `/modules/sd/discounts` (`sd.discounts*`)
- Legacy `/modules/sd/pricing-conditions` redirects here; tier/promo UI retired.
- Product form shows a discount preview when company + product are known.

## Soft retirement

`SdPricingCondition` tier/promo rows and APIs remain for history/compat. New commercial discounts must use Discount Templates—not pricing conditions or hardcoded storefront promo maps.
