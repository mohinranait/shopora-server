# Shopora API

[![CI](https://github.com/mohinranait/shopora-server/actions/workflows/ci.yml/badge.svg)](https://github.com/mohinranait/shopora-server/actions/workflows/ci.yml)

The REST API for Shopora, a multi-vendor marketplace. It splits each order by seller, holds the seller's earnings in escrow and pays them out from a wallet.

**Store:** [shopora-flame.vercel.app](https://shopora-flame.vercel.app) · **Frontend code:** [shopora-frontend](https://github.com/mohinranait/shopora-frontend)

## Features

- **Orders:** guest or logged-in checkout, one sub-order per seller, invoices, cancellations and returns
- **Seller money:** commission, 7-day escrow, wallet, transaction history and payout requests
- **Catalog:** simple and variable products, attributes, brands and nested categories
- **Approval:** an admin reviews sellers and their products before customers see them
- **Access:** JWT access and refresh tokens for the admin, seller and customer roles
- **Marketing:** coupons, banners, sliders and Meta Conversions API events
- **Safety:** Zod validation, Helmet, CORS rules and rate limits on login and checkout

## How seller money moves

1. A customer orders from several sellers. The API creates one order and a sub-order for each seller.
2. When a sub-order is delivered, the seller's earnings after commission are held for 7 days.
3. A background job, or an admin, releases the money to the seller's available balance.
4. The seller requests a payout and an admin processes it.
5. If the customer returns the order, the earnings are reversed.

Each release is a single conditional database update inside a transaction. If the job and an admin release the same sub-order together, the seller is paid only once. Amounts are calculated in paisa (whole numbers) to avoid rounding errors.

## Tech stack

| Area | Tools |
|---|---|
| Runtime | Node.js 24, TypeScript (run directly, no build step) |
| Framework | Express 5 |
| Database | PostgreSQL, Prisma 8 |
| Validation and login | Zod, JSON Web Tokens, bcrypt |
| Images | Cloudinary, Multer |
| Delivery | Docker, GitHub Actions, Vercel |

## Run it locally

You need Node.js 24 and PostgreSQL.

```bash
git clone https://github.com/mohinranait/shopora-server.git
cd shopora-server
npm install
cp .env.example .env
```

Set at least these values in `.env`:

| Variable | Purpose |
|---|---|
| `NODE_ENV` | Use `development` locally. If empty, the server runs as production |
| `DATABASE_URL` | PostgreSQL connection string |
| `CLIENT_URL` | Frontend address, `http://localhost:3000` locally |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Two different secrets, 32 or more characters in production |
| `CLOUDINARY_NAME`, `CLOUDINARY_KEY`, `CLOUDINARY_SECRET` | Needed for image uploads |

`.env.example` explains the optional settings.

Create the tables, add sample data and start the server:

```bash
npm run db:extensions
npx prisma db init --yes
npm run seed
npm run dev
```

The API runs at `http://localhost:5000/api/v1`. Check it at [localhost:5000/api/health](http://localhost:5000/api/health).

> The seed creates sample accounts with known passwords. Use it only on a local database.

## Tests

The tests run real order and payout flows against PostgreSQL. They write data, so use a throwaway database.

```bash
npm run typecheck
npm test
npm run test:money
```

`test:money` checks exact totals and commission. It also sends the same escrow release and the same payout twice at once, and expects the money to move only once. GitHub Actions runs all three on every push to `main`.

## API overview

All paths start with `/api/v1`. Protected routes need an `Authorization: Bearer <token>` header.

| Path | What it covers |
|---|---|
| `/auth` | Registration, login, token refresh, password change |
| `/users` | Profile, addresses, customer management |
| `/products` | Listing, filters, search, details, approval |
| `/categories`, `/brands`, `/attributes` | Catalog data and variant combinations |
| `/cart`, `/wishlist` | Guest cart, saved products |
| `/orders` | Price quote, checkout, sub-orders, escrow, invoices |
| `/payouts` | Seller wallet and payout requests |
| `/returns` | Return requests and review |
| `/sellers` | Public stores, seller dashboard, applications |
| `/reviews`, `/questions` | Ratings, product questions and answers |
| `/marketing`, `/sliders` | Coupons, banners, home page sliders |
| `/media` | Image uploads and media library |
| `/logistics` | Packaging slips and simulated courier booking |
| `/analytics`, `/settings` | Platform reports and configuration |
| `/notifications`, `/tracking` | Notifications, Meta conversion events |

Main order and money routes:

| Method | Path | Access |
|---|---|---|
| `POST` | `/orders/quote` | Public |
| `POST` | `/orders/checkout` | Public |
| `GET` | `/orders/my-orders` | Logged in |
| `GET` | `/orders/seller/my-suborders` | Seller |
| `PATCH` | `/orders/seller/suborder/:id/status` | Seller, admin |
| `POST` | `/orders/suborders/:id/release-escrow` | Admin |
| `GET` | `/payouts/wallet` | Seller |
| `POST` | `/payouts/request` | Seller |
| `PATCH` | `/payouts/admin/:id/process` | Admin |

Example request bodies are in the [Bangla API guide](docs/api-guide.bn.md).

## Project structure

```text
prisma/            Database models, split by area
migrations/        Database migrations
src/
├── config/        Environment and database setup
├── middlewares/   Login, validation, uploads and rate limits
├── modules/       One folder per feature: routes, controller, service, validation
├── jobs/          Escrow release job
├── scripts/       Seed, database tools and tests
└── index.ts       Server entry
```

## Current limits

- Cash on delivery is the working payment method. bKash and Nagad can be switched on in settings, but no payment gateway is connected.
- Courier booking creates a sample tracking number and does not contact a courier.
- Rate limits are kept in memory, so each server instance counts separately.

## Author

**Md. Ebrahim** · [Portfolio](https://ebrahim-delta.vercel.app) · [GitHub](https://github.com/mohinranait) · [LinkedIn](https://www.linkedin.com/in/mohinrana/)
