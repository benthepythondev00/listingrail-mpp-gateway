# Listingrail MPP Gateway: HTTP 402 and MCP JSON-RPC Payments (Stripe SPT + Tempo USDC)

**Listingrail MPP Gateway** is an MIT-licensed, zero-dependency Node.js and Python implementation of the **Machine Payments Protocol (MPP)** (`draft-httpauth-payment` and `draft-payment-transport-mcp`) for [Listingrail](https://listingrail.com/). It wraps Listingrail's 24 live property portals across 13 countries behind HTTP `402 Payment Required` and MCP JSON-RPC `-32042` paywalls so autonomous AI agents can pay per search, listing details lookup, or price history read using **Tempo USDC** micropayments or **Stripe Shared Payment Tokens (SPT)** without manual signups or static API keys.

Maintained by [Listingrail](https://listingrail.com/). All 24 portal keys, country codes, rental/sale modes, accepted filters, and details flags in `catalog.json` were verified directly against `https://listingrail.com/v1/sources` on **2026-12-25**.

## How does Machine Payments Protocol (MPP) work with Listingrail?

MPP standardizes HTTP `402 Payment Required` via the IETF `Payment` HTTP Authentication Scheme so an AI agent can discover real estate portal pricing and pay for a single query inside one request cycle:

1. **Discovery (free, HTTP 200):** The agent reads `GET /openapi.json` (excluded from 402 paywalls for MPPScan and `mpp.dev` indexing), `GET /v1/sources` (24 portals and location formats), or `GET /v1/demo` (keyless sample listings).
2. **Challenge (HTTP 402):** The agent calls `POST /v1/listings/search`, `POST /v1/listings/details`, or `GET /v1/listings/{source}/{listing_id}/history` without credentials. The gateway returns `402 Payment Required` with a `WWW-Authenticate: Payment` header containing HMAC-SHA256 bound challenges for both `tempo` (USDC) and `stripe` (SPT).
3. **Credential (retry):** The agent settles either challenge through its Tempo wallet or Stripe SPT and retries with `Authorization: Payment <base64url>`.
4. **Verification and delivery (HTTP 200):** The gateway verifies the HMAC challenge binding, expiry, replay nonce, and payment rail, calls upstream `https://listingrail.com/v1/...` with `LISTINGRAIL_API_KEY`, and returns normalized property listings alongside a `Payment-Receipt` header.

Over **Model Context Protocol (MCP)** JSON-RPC 2.0 (`src/mcp_server.mjs`), calling `search_listings`, `get_listing`, or `get_listing_history` without payment returns error `-32042` (`httpStatus: 402`) with the same challenges. Retrying with `params._meta["org.paymentauth/credential"]` executes the query and returns `result._meta["org.paymentauth/receipt"]`.

## How do MPP rails compare to direct Listingrail plans?

| Access path | Auth mechanism | Payment rail | Included volume | Best fit |
| --- | --- | --- | --- | --- |
| [Listingrail Free Key](https://listingrail.com/signup/) | `X-API-Key` / Bearer | Free (no card required) | 250 credits | Evaluating the 24-portal unified schema |
| [Listingrail Direct Plans](https://listingrail.com/pricing/) | `X-API-Key` / Bearer | Stripe ($9 Pack, $10/mo Lite, $49/mo Starter, $149/mo Growth, $499/mo Feed) | 2,500 to 250,000 credits + monitors | Recurring proptech pipelines and scheduled alerts |
| [Listingrail Hosted MCP](https://listingrail.com/mcp/) | `X-API-Key` / Bearer | Listingrail account credits (plus keyless `ask` tool) | Account balance | Claude, Cursor, Windsurf, and ChatGPT users with a key |
| MPP HTTP 402 (`tempo`) | `Authorization: Payment` | Tempo USDC (`0.05 USDC` search, `0.02 USDC` details/history) | Up to 25 listings per search | Autonomous agents paying per call with zero signup |
| MPP HTTP 402 (`stripe`) | `Authorization: Payment` | Stripe Shared Payment Token (`$0.50 USD` batch) | Up to 250 listings per search | Enterprise fiat agent wallets using Stripe SPT |
| MPP over MCP (`-32042`) | `_meta["org.paymentauth/credential"]` | Tempo USDC or Stripe SPT | Same as HTTP 402 offers | MCP clients supporting `draft-payment-transport-mcp` |

## Which 24 property portals are verified in catalog.json?

All 24 portals below were verified live against `https://listingrail.com/v1/sources` on **2026-12-25** and return one unified listing schema (`price`, `currency`, `beds`, `baths`, `area`, `address`, `lat`, `lng`, `photos`, `agent`):

| Portal (`source`) | Countries | Kinds | Details API | Sample location |
| --- | --- | --- | --- | --- |
| `zillow` | US | sale | No | `Austin, TX` |
| `realtor` | US | sale, rent | Yes | `Austin, TX` |
| `zillow-rentals` | US | rent | No | `Austin, TX` |
| `redfin` | US | sale | No | `Miami, FL` |
| `redfin-rentals` | US | rent | Yes | `San Francisco, CA` |
| `zumper` | US | rent | No | `Austin, TX` |
| `padmapper` | US, CA | rent | No | `Toronto, ON` |
| `apartments-com` | US | rent | No | `Chicago, IL` |
| `craigslist` | US | rent, sale | Yes | `sfbay` |
| `rightmove` | GB | sale, rent | No | `Manchester` |
| `zoopla` | GB | sale, rent | No | `SW11` |
| `idealista` | ES, IT, PT | sale, rent | No | `madrid` |
| `immobiliare` | IT | sale, rent | No | `milano` |
| `immobilienscout24` | DE | rent, sale | No | `berlin` |
| `kleinanzeigen` | DE | rent, sale | No | `berlin` |
| `fotocasa` | ES | sale, rent | No | `barcelona` |
| `funda` | NL | sale, rent | No | `amsterdam` |
| `leboncoin` | FR | sale, rent | No | `paris` |
| `daft` | IE | rent, sale | No | `dublin` |
| `otodom` | PL | rent, sale | No | `warszawa` |
| `imovirtual` | PT | sale, rent | No | `lisboa` |
| `hemnet` | SE | sale | No | `stockholm` |
| `bayut` | AE | rent, sale | No | `dubai` |
| `propertyfinder` | AE | sale, rent | No | `dubai` |

## Quickstart: How do you run the gateway locally?

No `npm install` is required for the core gateway, MCP server, Python helper, or test suite (Node.js 20+ and Python 3.10+ standard libraries only).

```bash
git clone https://github.com/benthepythondev00/listingrail-mpp-gateway.git
cd listingrail-mpp-gateway

# Run the automated HTTP 402 and MCP -32042 test suites
npm test
python3 -m unittest discover -s tests -p "test_*.py" -v

# Run the self-contained 402 -> Credential -> 200 Receipt demo
node examples/client-402-flow.mjs
```

### Start the HTTP 402 gateway against live Listingrail and Stripe

```bash
export LISTINGRAIL_API_KEY="lr_..." # Free 250-credit key: https://listingrail.com/signup/
export MPP_SECRET_KEY="$(openssl rand -hex 32)"
export MPP_REALM="your-gateway.example.com"
export MPP_BASE_URL="https://your-gateway.example.com"
export STRIPE_SECRET_KEY="sk_live_..."
export MPP_TEMPO_RECIPIENT="0xYourTempoWalletAddress"

npm start
```

Inspect OpenAPI 3.1 discovery and HTTP 402 challenge headers:

```bash
bash examples/curl-quickstart.sh http://localhost:4243
```

### Use with the official `mppx` SDK

`examples/mppx-server.mjs` wires `mppx/server` (`stripe.spt` + `tempo.charge`) directly in front of Listingrail's `/v1/listings/search`:

```bash
npm install mppx stripe
node examples/mppx-server.mjs
```

### Start the MCP JSON-RPC `-32042` stdio server

```bash
LISTINGRAIL_API_KEY="lr_..." MPP_SECRET_KEY="$(openssl rand -hex 32)" npm run start:mcp
```

## Security and protocol guarantees

- **Challenge binding (`draft-httpauth-payment`):** Every challenge ID is an HMAC-SHA256 digest over `(realm, method, intent, request, expires)`. Tampering with the amount, currency, resource path, or expiry invalidates the credential.
- **Replay protection:** `ReplayGuard` tracks redeemed challenge IDs until expiry and rejects duplicate submissions with HTTP `402` (`challenge_replayed`).
- **Discovery never paywalled:** `GET /health`, `GET /openapi.json`, `GET /v1/sources`, `GET /v1/demo`, and `GET /llms.txt` always return HTTP `200` so MPPScan, `mpp.dev`, and AI agents can read `x-payment-info` offers before spending.
- **Honest scope:** Live on-chain Tempo settlement requires configuring a Tempo `railVerifier` callback or running `examples/mppx-server.mjs` with `mppx`. Local CI tests use opt-in `allowTestProofs` (disabled by default in production).

## Official Listingrail links

- **Homepage:** [https://listingrail.com/](https://listingrail.com/)
- **Free API Key (250 credits, no card):** [https://listingrail.com/signup/](https://listingrail.com/signup/)
- **Pricing & Annual Plans:** [https://listingrail.com/pricing/](https://listingrail.com/pricing/)
- **API Reference:** [https://listingrail.com/docs/](https://listingrail.com/docs/)
- **Hosted MCP Server:** [https://listingrail.com/mcp/](https://listingrail.com/mcp/)

## License

MIT. See [LICENSE](LICENSE).
