# Executive Mochi — Handcrafted Footwear E-Commerce Platform

[![CI](https://github.com/MSNS-DEV/emochipk/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/MSNS-DEV/emochipk/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/MSNS-DEV/emochipk?include_prereleases&style=flat-square)](https://github.com/MSNS-DEV/emochipk/releases) [![Discussions](https://img.shields.io/github/discussions/MSNS-DEV/emochipk?style=flat-square)](https://github.com/MSNS-DEV/emochipk/discussions)
[![Live Store](https://img.shields.io/badge/Live-executivemochi.pk-f59e0b?style=flat-square)](https://executivemochi.pk)

Full-stack production e-commerce storefront and ERP platform for **Executive Mochi** ([https://executivemochi.pk](https://executivemochi.pk)), engineered with **Next.js**, **tRPC**, **Vercel Prisma Postgres**, **Cloudflare R2**, **Safepay Hosted Checkout**, and automated Pakistani courier logistics.

## 📸 Screenshots

| Storefront Hero | Catalog & Filtering |
| :---: | :---: |
| ![Executive Mochi Storefront](docs/screenshots/home.png) | ![Executive Mochi Shop](docs/screenshots/shop.png) |

## ✨ Key Features

- **Zero-Egress Media Pipeline (Cloudflare R2)**: All product images (`products/<timestamp>-<filename>`) are pre-optimized to AVIF/WebP (`npm run media:avif`) and served from Cloudflare R2 with immutable CDN caching headers.
- **Photo-Gated Catalog**: Storefront catalog queries enforce `hasImages: true` while preserving unphotographed ERP stock in admin tools.
- **PCI-DSS SAQ-A Payments & Bank BIN Discounts**: Safepay Hosted Checkout integration with HMAC-SHA256 webhook verification (`crypto.timingSafeEqual`) and dynamic 6-digit Bank BIN discounts (HBL, Bank Alfalah, Meezan Bank, Standard Chartered).
- **Automated Cron Pipelines (`/api/cron/*`)**:
  - `courier-sync`: Bi-hourly tracking sync with **PostEx / TCS / Leopards**
  - `inventory-cleanup`: Releases abandoned checkout holds every 30 minutes
  - `gmc-sync`: Daily **Google Merchant Center** feed synchronization
  - `credit-expiry` & `sitemap-ping`: Daily store credit audits and weekly SEO/`llms.txt` pings

## 🛠️ Tech Stack

| Layer | Technology |
| :--- | :--- |
| Framework | Next.js App Router, React, TypeScript |
| API & Database | tRPC, Prisma ORM (`@prisma/adapter-pg` + `pg.Pool`), Vercel Prisma Postgres |
| Storage | Cloudflare R2 (`@aws-sdk/client-s3`) |
| UI & Hosting | Tailwind CSS, Radix UI, Vercel |

## 🚀 Getting Started

```bash
git clone https://github.com/MSNS-DEV/emochipk.git
cd emochipk
npm ci
cp .env.example .env
npx prisma generate
npm run dev
```
