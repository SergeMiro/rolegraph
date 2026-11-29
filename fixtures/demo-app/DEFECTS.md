# Known defects planted in demo-app

RoleGraph must find every one of these. Each line gives the expected finding id.

| # | Defect | Where | Expected finding |
|---|--------|-------|------------------|
| 1 | `DELETE /api/users/[id]` has no role check: any role (even anonymous) deletes users | `app/api/users/[id]/route.ts` | `api_leak:client:DELETE:/api/users/:id` (and the other non-admin roles) |
| 2 | A client reads another client's order by direct id (API and page) | `app/api/orders/[id]/route.ts`, `app/orders/[id]/page.tsx` | `api_leak:client:GET:/api/orders/:id`, `api_leak:client:GET:/orders/:id` (horizontal) |
| 3 | `/admin/reports` is in the spec but not implemented | — | `missing:route:/admin/reports` |
| 4 | Technicians see the "Export" button, the spec allows it for administrators only | `app/requests/page.tsx` | `unexpected:ui:technician:button:Export` |
| 5 | Order form: quantity 0 passes validation and crashes with 500 (DB CHECK constraint) | `app/api/orders/route.ts`, `components/OrderForm.tsx` | `test_failure:explore:client:/orders/new:form:Place order#quantity=min(0)` |
| 6 | Billing form: type "Company" reveals the INN field, the server checks the INN checksum. Not a bug — without an LLM it must end up as `blocked_form`, with an LLM it must pass | `components/BillingForm.tsx`, `app/api/billing/route.ts` | `blocked_form:client:/billing:form:Save billing profile#customer-type=Company` (no LLM) |

Accounts (password `demo1234`): `admin@`, `admin2@`, `client@`, `client2@`, `tech@`, `tech2@`, `dev@`, `dev2@` — all `@demo.test`.
The second user of each role is the "peer" for horizontal checks.

## Which stage finds what

| Defect | Stage | Command |
|---|---|---|
| 1, 2 | 2 — permission matrix (no browser, no LLM) | `rolegraph matrix` |
| 4, 5, 6 | 3 — UI exploration | `rolegraph explore` |
| 3 | 5 — spec expectations (after a human approves them) | `rolegraph spec` |
| 1 for every non-admin role | 5 — approved expectations feed the matrix | `rolegraph matrix` |

The repair-request lifecycle (`rolegraph/flows.yaml`) has no planted defect: its 13 generated tests pass.
