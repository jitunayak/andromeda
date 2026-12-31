# 168 Currency conversion in drawer search

User, 2026-12-31: "yes let's implement 17" (GitHub issue #17, from jitunayak). This lifts the feature freeze for exactly this.
Spec 61 had left currency out of the Calculator widget because it needs the network. That widget doesn't change.

## What it answers (`lib/drawerCurrency.js`, pure)

- `$200 in INR`, `200 usd to inr`, `USD 200 to GBP`, `5k eur to usd`, `how much is 20 pounds in euros?`, `usd to inr` (1 USD).
- An amount alone, `100 USD`, converts to the currency of the desktop's region (`LC_MONETARY`), or from that one to USD.
  Without a known region it's USD, and EUR from USD.
- Codes, symbols and English names. `$` is USD, `rupee` INR and `peso` MXN; other currencies with those names need their code or
  full name. `¥` is CNY in China and JPY elsewhere.
- Codes that are also words (`all`, `try`, `top`) in lowercase, and `won`, `real`, `rand`, `sol`, `franc` and `pound`, count only beside a
  clear currency. `20 pounds` stays a weight: the calculator goes first.

## The card

The calculator's card: the amount, `200 USD =`, Copy, up to 3 chips (own currency, USD, EUR, GBP, JPY, CNY) and
`1 USD = 94 INR on Dec 30, from Frankfurter`. The date is the older of the two rates. It comes after translate and the calculator, and
before time. While it shows, nothing goes to web suggestions.

## Rates (`lib/currencyRates.js`)

- `https://api.frankfurter.dev/v2/rates`: free, no key, open source, from central banks. Chosen over the ECB's own file (29
  currencies) and open.er-api.com (one company, asks for a link on every use).
- Every rate comes in one fixed request (about 13 KB), so the typed text and the currencies are never sent.
- Asked for only when a money query is typed and the rates are over 6 hours old; after a failure, not again for a minute.
  Saved in `~/.cache/andromeda/currency-rates.json`, which uninstall removes with its folder. Old rates show, with their date, while offline.
- Crypto and metals in the reply are ignored. ZWG is left out: on 2026-12-31 its rate was about 12 times off another source.

Key `drawer-currency` (b, default true), row `Currencies in search` after Calculator.

## Known limits

- These are daily reference rates, not what a bank or card charges.
- English names only. A number needs `.` for decimals.
- One maintainer: if Frankfurter closes or changes its reply, the card says it couldn't get rates and only `currencyRates.js` and
  `parseRates` need changing.
