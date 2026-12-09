# FixIt Portal — product spec

FixIt Portal is a small web portal of a home-services company. Clients order services and
open repair requests, technicians handle the requests, administrators run the company.

## Roles

There are four roles: administrator, client, technician and developer. A visitor who is not
signed in only sees the home page and the sign-in page. Everybody signs in with an email and a password.
Signing in and signing out are open to everybody. After signing in, every role lands on a dashboard
with a welcome message. When a role opens a page it may not use, it sees an access denied page.

### Client

- A client can place a new order by choosing a product and a quantity of at least 1.
- A client sees only their own orders, never the orders of other clients.
- A client can open a new repair request and sees only their own repair requests.
- A client keeps a billing profile. The customer type is either individual or company.
  For a company the client must enter the company name and a valid INN (10 digits with a check digit).

### Technician

- A technician sees all new repair requests and the requests assigned to them.
- A technician can take a new repair request in work.
- Technicians cannot export repair requests.

### Administrator

- An administrator sees all orders and all repair requests.
- An administrator closes repair requests that are in progress.
- Only administrators can export repair requests to CSV.
- Only administrators can list users and delete users.
- An administrator can open the monthly reports page at /admin/reports with revenue per product.

### Developer

- A developer can open the system health page and call the health API.
- Developers have no access to orders, repair requests, billing or users.
- Administrators can also see system health.

## Repair request lifecycle

A repair request starts as new when a client opens it. A technician takes it in work, which sets the
status to in progress. An administrator closes it, which sets the status to closed. Every role that can
see the request sees its current status.
