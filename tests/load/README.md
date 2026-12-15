# Load tests (k6)

Scenarios from the spec (section 10) are added per phase:

| Scenario | Phase | Script |
|---|---|---|
| Browse (home, category, product, search), 1k → 3k VUs | 3 | `browse.js` |
| Add/update cart, 300 VUs | 4 | `cart.js` |
| Checkout burst, 100 orders/s; flash sale (50 units, 1,000 buyers) | 4 | `checkout.js`, `flash-sale.js` |
| Admin order list with filters, 30 staff | 5 | `admin-orders.js` |
| Admin bulk update 5,000 products | 6 | `admin-bulk.js` |

Run against staging seeded with `supabase/seed.sql`, never production.
