#!/usr/bin/env node
import readline from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  fetchDemoSamples,
  getListingDetails,
  getListingHistory,
  searchListings,
} from "./listingrail.mjs";
import { loadCatalog } from "./http_server.mjs";
import {
  MCP_CREDENTIAL_META_KEY,
  MCP_RECEIPT_META_KEY,
  ReplayGuard,
  buildChallenges,
  buildMcpPaymentRequiredError,
  verifyCredential,
} from "./mpp.mjs";

const SERVER_INFO = {
  name: "listingrail-mpp-gateway",
  version: "1.0.0",
};

export function createMcpHandler(options = {}) {
  const catalog = options.catalog || loadCatalog();
  const sourcesByName = new Map(catalog.sources.map((s) => [s.source, s]));
  const replayGuard = options.replayGuard || new ReplayGuard();
  const secretKey = options.secretKey || process.env.MPP_SECRET_KEY || "dev-mpp-secret-change-in-production";
  const realm = options.realm || process.env.MPP_REALM || "listingrail-mpp-gateway.local";

  const execSearch = options.executeSearch || searchListings;
  const execDetails = options.executeDetails || getListingDetails;
  const execHistory = options.executeHistory || getListingHistory;
  const execDemo = options.executeDemo || fetchDemoSamples;

  const tools = [
    {
      name: "list_sources",
      description:
        "List all 24 supported Listingrail property portals across 13 countries with accepted filters, location formats, and details support (free, no payment required).",
      inputSchema: {
        type: "object",
        properties: {
          country: { type: "string", description: "Optional ISO country code filter (e.g. US, GB, DE, ES, AE)." },
        },
      },
    },
    {
      name: "estimate_search_cost",
      description:
        "Compare Listingrail direct credit plans (Free 250, $9 Quick Pack, $49/mo Starter) against MPP Tempo USDC and Stripe SPT per-call pricing (free, no payment required).",
      inputSchema: {
        type: "object",
        properties: {
          listings: { type: "integer", description: "Number of listings to estimate.", default: 25 },
        },
      },
    },
    {
      name: "demo_listings",
      description: "Fetch keyless sample property listings from Listingrail /v1/demo (free, no payment required).",
      inputSchema: {
        type: "object",
        properties: {
          source: { type: "string", description: "Optional portal key from list_sources." },
          city: { type: "string", description: "Optional sample city name." },
          type: { type: "string", enum: ["rent", "sale"] },
        },
      },
    },
    {
      name: "search_listings",
      description:
        "Search live property listings via Listingrail over MPP JSON-RPC. Returns error -32042 with HTTP 402 payment challenges (0.05 USDC Tempo or $0.50 Stripe SPT) until retried with _meta['org.paymentauth/credential'].",
      inputSchema: {
        type: "object",
        required: ["source", "location"],
        properties: {
          source: { type: "string", enum: catalog.sources.map((s) => s.source) },
          location: { type: "string", description: "City, ZIP, postcode, or portal search URL." },
          type: { type: "string", enum: ["rent", "sale"] },
          limit: { type: "integer", minimum: 1, maximum: 250, default: 25 },
          minPrice: { type: "integer", minimum: 0 },
          maxPrice: { type: "integer", minimum: 0 },
          minBeds: { type: "integer", minimum: 0 },
        },
      },
    },
    {
      name: "get_listing",
      description:
        "Fetch full details for one listing by URL (realtor, redfin-rentals, craigslist). Returns error -32042 until retried with _meta['org.paymentauth/credential'].",
      inputSchema: {
        type: "object",
        required: ["source", "url"],
        properties: {
          source: { type: "string", enum: catalog.sources.filter((s) => s.details).map((s) => s.source) },
          url: { type: "string", description: "Listing URL returned by search_listings." },
        },
      },
    },
    {
      name: "get_listing_history",
      description:
        "Fetch stored price changes and first/last seen timestamps since 2026-11-13. Returns error -32042 until retried with _meta['org.paymentauth/credential'].",
      inputSchema: {
        type: "object",
        required: ["source", "listing_id"],
        properties: {
          source: { type: "string", enum: catalog.sources.map((s) => s.source) },
          listing_id: { type: "string", description: "Listing id from search_listings." },
        },
      },
    },
  ];

  async function verifyMcpPayment(id, params, endpointSpec, resourcePath) {
    const meta = params._meta || {};
    const credential = meta[MCP_CREDENTIAL_META_KEY];
    if (!credential) {
      const challenges = buildChallenges(endpointSpec, resourcePath, {
        realm,
        secretKey,
        ttlSeconds: options.ttlSeconds,
        nowMs: options.nowMs,
      });
      return { ok: false, response: buildMcpPaymentRequiredError(id, challenges, resourcePath) };
    }

    const verification = await verifyCredential(credential, {
      realm,
      secretKey,
      expectedResource: resourcePath,
      replayGuard,
      allowTestProofs: options.allowTestProofs,
      railVerifier: options.railVerifier,
      nowMs: options.nowMs,
    });
    if (!verification.ok) {
      const freshChallenges = buildChallenges(endpointSpec, resourcePath, {
        realm,
        secretKey,
        ttlSeconds: options.ttlSeconds,
        nowMs: options.nowMs,
      });
      const errObj = buildMcpPaymentRequiredError(id, freshChallenges, resourcePath);
      errObj.error.data.reason = verification.error;
      errObj.error.message = `${verification.message} Retry with a fresh MPP credential.`;
      return { ok: false, response: errObj };
    }
    return { ok: true, verification };
  }

  return async function handleMessage(msg) {
    if (!msg || typeof msg !== "object") return null;
    const id = msg.id ?? null;

    if (msg.method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      };
    }

    if (msg.method === "notifications/initialized") {
      return null;
    }

    if (msg.method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools } };
    }

    if (msg.method === "tools/call") {
      const params = msg.params || {};
      const name = params.name;
      const args = params.arguments || {};

      if (name === "list_sources") {
        const country = args.country ? String(args.country).toUpperCase() : null;
        const rows = catalog.sources.filter((s) => !country || s.countries.includes(country));
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    service: catalog.service,
                    docsUrl: catalog.docsUrl,
                    verifiedAt: catalog.verifiedAt,
                    count: rows.length,
                    sources: rows,
                  },
                  null,
                  2
                ),
              },
            ],
          },
        };
      }

      if (name === "estimate_search_cost") {
        const listings = Math.max(1, Number(args.listings || 25));
        const searchSpec = catalog.endpoints.search;
        const tempoCalls = Math.ceil(listings / searchSpec.defaultListingsIncluded);
        const stripeCalls = Math.ceil(listings / searchSpec.stripeBatchListingsIncluded);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    listings,
                    mppTempoUsdcUsd: Number((tempoCalls * Number(searchSpec.mppUsdcAmount)).toFixed(4)),
                    mppStripeSptUsd: Number((stripeCalls * Number(searchSpec.mppStripeAmount)).toFixed(4)),
                    directQuickPackEffectiveUsd: Number(((listings / 2500) * 9).toFixed(4)),
                    directStarterEffectiveUsd: Number(((listings / 25000) * 49).toFixed(4)),
                    freeKeySignup: catalog.signupUrl,
                    pricingUrl: catalog.pricingUrl,
                  },
                  null,
                  2
                ),
              },
            ],
          },
        };
      }

      if (name === "demo_listings") {
        try {
          const result = await execDemo(args, { upstreamUrl: options.upstreamUrl });
          return {
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] },
          };
        } catch (err) {
          return { jsonrpc: "2.0", id, error: { code: -32000, message: err.message } };
        }
      }

      if (name === "search_listings") {
        if (!sourcesByName.has(args.source)) {
          return { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown portal source: ${args.source}` } };
        }
        const paid = await verifyMcpPayment(id, params, catalog.endpoints.search, "/v1/listings/search");
        if (!paid.ok) return paid.response;

        try {
          const maxListings =
            paid.verification.request.listingsIncluded || catalog.endpoints.search.defaultListingsIncluded;
          const result = await execSearch(args, {
            maxListings,
            apiKey: options.apiKey,
            upstreamUrl: options.upstreamUrl,
          });
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
              _meta: { [MCP_RECEIPT_META_KEY]: paid.verification.receipt },
            },
          };
        } catch (err) {
          return { jsonrpc: "2.0", id, error: { code: -32000, message: err.message } };
        }
      }

      if (name === "get_listing") {
        const src = sourcesByName.get(args.source);
        if (!src || !src.details) {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: `Details not supported for source: ${args.source}` },
          };
        }
        const paid = await verifyMcpPayment(id, params, catalog.endpoints.details, "/v1/listings/details");
        if (!paid.ok) return paid.response;

        try {
          const result = await execDetails(args, { apiKey: options.apiKey, upstreamUrl: options.upstreamUrl });
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
              _meta: { [MCP_RECEIPT_META_KEY]: paid.verification.receipt },
            },
          };
        } catch (err) {
          return { jsonrpc: "2.0", id, error: { code: -32000, message: err.message } };
        }
      }

      if (name === "get_listing_history") {
        if (!sourcesByName.has(args.source)) {
          return { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown portal source: ${args.source}` } };
        }
        const resourcePath = `/v1/listings/${args.source}/${encodeURIComponent(String(args.listing_id || ""))}/history`;
        const paid = await verifyMcpPayment(id, params, catalog.endpoints.history, resourcePath);
        if (!paid.ok) return paid.response;

        try {
          const result = await execHistory(args.source, args.listing_id, {
            apiKey: options.apiKey,
            upstreamUrl: options.upstreamUrl,
          });
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
              _meta: { [MCP_RECEIPT_META_KEY]: paid.verification.receipt },
            },
          };
        } catch (err) {
          return { jsonrpc: "2.0", id, error: { code: -32000, message: err.message } };
        }
      }

      return { jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown tool: ${name}` } };
    }

    return { jsonrpc: "2.0", id, error: { code: -32601, message: `Unsupported method: ${msg.method}` } };
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const handle = createMcpHandler();
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const msg = JSON.parse(trimmed);
      const reply = await handle(msg);
      if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
    } catch (err) {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: err.message } })}\n`
      );
    }
  });
}
