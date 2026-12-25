export function buildOpenApiSpec(catalog, baseUrl = "http://localhost:4243") {
  const sourceEnum = catalog.sources.map((s) => s.source);
  const detailsEnum = catalog.sources.filter((s) => s.details).map((s) => s.source);
  const { search, details, history } = catalog.endpoints;

  return {
    openapi: "3.1.0",
    info: {
      title: "Listingrail MPP Gateway (HTTP 402 + Stripe SPT & Tempo USDC)",
      version: "1.0.0",
      description:
        "Machine Payments Protocol (MPP) HTTP 402 and MCP JSON-RPC -32042 gateway for Listingrail's 24-portal real estate API (US, UK, EU, UAE). Agents can inspect /openapi.json, /v1/sources, and /v1/demo without payment, then pay per search, details, or price history call with Tempo USDC or Stripe Shared Payment Tokens (SPT).",
      guidance:
        "Call GET /v1/sources to inspect the 24 supported portals, accepted filters, and location formats. Call POST /v1/listings/search without Authorization to receive HTTP 402 WWW-Authenticate: Payment challenges for Tempo USDC and Stripe SPT, then retry with Authorization: Payment <base64url>.",
      contact: {
        name: "Listingrail",
        url: catalog.baseUrl,
      },
      license: {
        name: "MIT",
        url: "https://opensource.org/licenses/MIT",
      },
    },
    servers: [{ url: baseUrl }],
    paths: {
      "/health": {
        get: {
          summary: "Gateway health check",
          operationId: "getHealth",
          responses: {
            "200": {
              description: "Gateway is running",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      ok: { type: "boolean" },
                      protocol: { type: "string" },
                      portals: { type: "integer" },
                    },
                  },
                },
              },
            },
          },
        },
      },
      "/v1/sources": {
        get: {
          summary: "List all 24 supported property portals (free)",
          operationId: "listSources",
          responses: {
            "200": {
              description: "Supported property portals across 13 countries with location formats and filters",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      service: { type: "string" },
                      verifiedAt: { type: "string" },
                      portalCount: { type: "integer" },
                      sources: { type: "array", items: { type: "object" } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      "/v1/demo": {
        get: {
          summary: "Read keyless sample property listings (free)",
          operationId: "getDemo",
          parameters: [
            { name: "source", in: "query", required: false, schema: { type: "string" } },
            { name: "city", in: "query", required: false, schema: { type: "string" } },
            { name: "type", in: "query", required: false, schema: { type: "string", enum: ["rent", "sale"] } },
          ],
          responses: {
            "200": {
              description: "Sample cities or five real stored listings without an API key or payment",
            },
          },
        },
      },
      "/v1/listings/search": {
        post: {
          summary: "Search live sale or rental listings across 24 portals (MPP HTTP 402)",
          description: search.description,
          operationId: "searchListings",
          "x-payment-info": {
            offers: [
              {
                method: "tempo",
                intent: "charge",
                amount: search.mppUsdcAmount,
                currency: "USDC",
                description: `Up to ${search.defaultListingsIncluded} normalized listings via Tempo USDC`,
              },
              {
                method: "stripe",
                intent: "charge",
                amount: search.mppStripeAmount,
                currency: "USD",
                description: `Up to ${search.stripeBatchListingsIncluded} normalized listings via Stripe Shared Payment Token (SPT)`,
              },
            ],
          },
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["source", "location"],
                  properties: {
                    source: { type: "string", enum: sourceEnum },
                    location: { type: "string", example: "Austin, TX" },
                    type: { type: "string", enum: ["rent", "sale"] },
                    limit: { type: "integer", minimum: 1, maximum: 250, default: 25 },
                    minPrice: { type: "integer", minimum: 0 },
                    maxPrice: { type: "integer", minimum: 0 },
                    minBeds: { type: "integer", minimum: 0 },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "Normalized property listings with Payment-Receipt header",
              headers: {
                "Payment-Receipt": {
                  description: "Base64url-encoded MPP payment receipt JSON",
                  schema: { type: "string" },
                },
              },
            },
            "402": {
              description: "Payment Required (IETF Payment HTTP Authentication Scheme)",
              headers: {
                "WWW-Authenticate": {
                  description: "Tempo USDC and Stripe SPT Payment challenges",
                  schema: { type: "string" },
                },
              },
            },
          },
        },
      },
      "/v1/listings/details": {
        post: {
          summary: "Fetch full listing record by URL (MPP HTTP 402)",
          description: details.description,
          operationId: "getListingDetails",
          "x-payment-info": {
            offers: [
              {
                method: "tempo",
                intent: "charge",
                amount: details.mppUsdcAmount,
                currency: "USDC",
                description: "Full single-listing details record via Tempo USDC",
              },
              {
                method: "stripe",
                intent: "charge",
                amount: details.mppStripeAmount,
                currency: "USD",
                description: "Full single-listing details record via Stripe SPT",
              },
            ],
          },
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["source", "url"],
                  properties: {
                    source: { type: "string", enum: detailsEnum },
                    url: { type: "string", format: "uri" },
                  },
                },
              },
            },
          },
          responses: {
            "200": { description: "Full listing record with Payment-Receipt header" },
            "402": { description: "Payment Required (WWW-Authenticate: Payment)" },
          },
        },
      },
      "/v1/listings/{source}/{listing_id}/history": {
        get: {
          summary: "Read stored listing price history since 2026-11-13 (MPP HTTP 402)",
          description: history.description,
          operationId: "getListingHistory",
          "x-payment-info": {
            offers: [
              {
                method: "tempo",
                intent: "charge",
                amount: history.mppUsdcAmount,
                currency: "USDC",
                description: "Stored price change history via Tempo USDC",
              },
              {
                method: "stripe",
                intent: "charge",
                amount: history.mppStripeAmount,
                currency: "USD",
                description: "Stored price change history via Stripe SPT",
              },
            ],
          },
          parameters: [
            { name: "source", in: "path", required: true, schema: { type: "string", enum: sourceEnum } },
            { name: "listing_id", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: {
            "200": { description: "Listing price history with Payment-Receipt header" },
            "402": { description: "Payment Required (WWW-Authenticate: Payment)" },
          },
        },
      },
    },
  };
}
