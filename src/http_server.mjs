#!/usr/bin/env node
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  fetchDemoSamples,
  getListingDetails,
  getListingHistory,
  searchListings,
} from "./listingrail.mjs";
import {
  ReplayGuard,
  buildChallenges,
  encodeReceiptHeader,
  formatWwwAuthenticate,
  parseAuthorizationHeader,
  verifyCredential,
} from "./mpp.mjs";
import { buildOpenApiSpec } from "./openapi.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

export function loadCatalog(catalogPath = path.join(REPO_ROOT, "catalog.json")) {
  return JSON.parse(fs.readFileSync(catalogPath, "utf8"));
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

export function createGatewayServer(options = {}) {
  const catalog = options.catalog || loadCatalog();
  const sourcesByName = new Map(catalog.sources.map((s) => [s.source, s]));
  const replayGuard = options.replayGuard || new ReplayGuard();
  const secretKey = options.secretKey || process.env.MPP_SECRET_KEY || "dev-mpp-secret-change-in-production";
  const realm = options.realm || process.env.MPP_REALM || "listingrail-mpp-gateway.local";
  const baseUrl = options.baseUrl || process.env.MPP_BASE_URL || "http://localhost:4243";
  const llmsPath = path.join(REPO_ROOT, "llms.txt");

  const execSearch = options.executeSearch || searchListings;
  const execDetails = options.executeDetails || getListingDetails;
  const execHistory = options.executeHistory || getListingHistory;
  const execDemo = options.executeDemo || fetchDemoSamples;

  async function requirePayment(req, res, endpointSpec, resourcePath) {
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      const challenges = buildChallenges(endpointSpec, resourcePath, {
        realm,
        secretKey,
        ttlSeconds: options.ttlSeconds,
        nowMs: options.nowMs,
      });
      sendJson(
        res,
        402,
        {
          error: "payment_required",
          protocol: "MPP",
          resource: resourcePath,
          service: "Listingrail",
          pricingUrl: catalog.pricingUrl,
          signupUrl: catalog.signupUrl,
          challenges: challenges.map(({ requestDecoded, ...wire }) => ({
            ...wire,
            details: requestDecoded,
          })),
        },
        { "WWW-Authenticate": formatWwwAuthenticate(challenges) }
      );
      return null;
    }

    let credential;
    try {
      credential = parseAuthorizationHeader(authHeader);
    } catch (err) {
      sendJson(res, 400, { error: "invalid_authorization_header", message: err.message });
      return null;
    }
    if (!credential) {
      sendJson(res, 400, {
        error: "invalid_authorization_scheme",
        message: "Expected Authorization: Payment <base64url>.",
      });
      return null;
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
      sendJson(
        res,
        402,
        {
          error: verification.error,
          message: verification.message,
          challenges: freshChallenges.map(({ requestDecoded, ...wire }) => ({
            ...wire,
            details: requestDecoded,
          })),
        },
        { "WWW-Authenticate": formatWwwAuthenticate(freshChallenges) }
      );
      return null;
    }

    return verification;
  }

  return http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", baseUrl);
    const pathname = url.pathname;

    if (req.method === "GET" && pathname === "/health") {
      return sendJson(res, 200, {
        ok: true,
        service: catalog.service,
        protocol: "MPP/draft-httpauth-payment",
        rails: ["tempo", "stripe"],
        portals: catalog.sources.length,
        countries: catalog.countries.length,
        verifiedAt: catalog.verifiedAt,
      });
    }

    if (req.method === "GET" && pathname === "/openapi.json") {
      return sendJson(res, 200, buildOpenApiSpec(catalog, baseUrl));
    }

    if (req.method === "GET" && pathname === "/llms.txt") {
      const content = fs.existsSync(llmsPath) ? fs.readFileSync(llmsPath, "utf8") : "# Listingrail MPP Gateway\n";
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end(content);
    }

    if (req.method === "GET" && pathname === "/v1/sources") {
      return sendJson(res, 200, {
        service: catalog.service,
        baseUrl: catalog.baseUrl,
        docsUrl: catalog.docsUrl,
        verifiedAt: catalog.verifiedAt,
        portalCount: catalog.sources.length,
        countries: catalog.countries,
        sources: catalog.sources,
      });
    }

    if (req.method === "GET" && pathname === "/v1/demo") {
      try {
        const query = {
          source: url.searchParams.get("source") || undefined,
          city: url.searchParams.get("city") || undefined,
          type: url.searchParams.get("type") || undefined,
        };
        const result = await execDemo(query, { upstreamUrl: options.upstreamUrl });
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, err.status || 502, { error: "upstream_listingrail_error", message: err.message });
      }
    }

    if (req.method === "POST" && pathname === "/v1/listings/search") {
      const verification = await requirePayment(req, res, catalog.endpoints.search, "/v1/listings/search");
      if (!verification) return;

      let body = {};
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, 400, { error: "invalid_json_body", message: err.message });
      }

      if (!body.source || !sourcesByName.has(body.source)) {
        return sendJson(res, 400, {
          error: "invalid_source",
          message: `Unknown source "${body.source || ""}". Call GET /v1/sources for the 24 supported portals.`,
        });
      }
      if (!body.location || typeof body.location !== "string") {
        return sendJson(res, 400, { error: "missing_location", message: "Field 'location' is required." });
      }

      try {
        const maxListings = verification.request.listingsIncluded || catalog.endpoints.search.defaultListingsIncluded;
        const result = await execSearch(body, {
          maxListings,
          apiKey: options.apiKey,
          upstreamUrl: options.upstreamUrl,
        });
        return sendJson(
          res,
          200,
          { ...result, receipt: verification.receipt },
          { "Payment-Receipt": encodeReceiptHeader(verification.receipt) }
        );
      } catch (err) {
        return sendJson(res, err.status || 502, { error: "upstream_listingrail_error", message: err.message });
      }
    }

    if (req.method === "POST" && pathname === "/v1/listings/details") {
      const verification = await requirePayment(req, res, catalog.endpoints.details, "/v1/listings/details");
      if (!verification) return;

      let body = {};
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, 400, { error: "invalid_json_body", message: err.message });
      }

      const src = sourcesByName.get(body.source);
      if (!src || !src.details) {
        return sendJson(res, 400, {
          error: "details_not_supported",
          message: `Details endpoint supports only portals with details=true (realtor, redfin-rentals, craigslist).`,
        });
      }
      if (!body.url || typeof body.url !== "string") {
        return sendJson(res, 400, { error: "missing_url", message: "Field 'url' is required." });
      }

      try {
        const result = await execDetails(body, { apiKey: options.apiKey, upstreamUrl: options.upstreamUrl });
        return sendJson(
          res,
          200,
          { ...result, receipt: verification.receipt },
          { "Payment-Receipt": encodeReceiptHeader(verification.receipt) }
        );
      } catch (err) {
        return sendJson(res, err.status || 502, { error: "upstream_listingrail_error", message: err.message });
      }
    }

    const histMatch = pathname.match(/^\/v1\/listings\/([a-z0-9-]+)\/(.+)\/history$/);
    if (req.method === "GET" && histMatch) {
      const source = histMatch[1];
      const listingId = decodeURIComponent(histMatch[2]);
      if (!sourcesByName.has(source)) {
        return sendJson(res, 400, { error: "invalid_source", source });
      }

      const resourcePath = `/v1/listings/${source}/${encodeURIComponent(listingId)}/history`;
      const verification = await requirePayment(req, res, catalog.endpoints.history, resourcePath);
      if (!verification) return;

      try {
        const result = await execHistory(source, listingId, {
          apiKey: options.apiKey,
          upstreamUrl: options.upstreamUrl,
        });
        return sendJson(
          res,
          200,
          { ...result, receipt: verification.receipt },
          { "Payment-Receipt": encodeReceiptHeader(verification.receipt) }
        );
      } catch (err) {
        return sendJson(res, err.status || 502, { error: "upstream_listingrail_error", message: err.message });
      }
    }

    return sendJson(res, 404, { error: "not_found", path: pathname });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4243);
  const server = createGatewayServer({ baseUrl: process.env.MPP_BASE_URL || `http://localhost:${port}` });
  server.listen(port, () => {
    console.log(`Listingrail MPP Gateway listening on http://localhost:${port} (OpenAPI: /openapi.json)`);
  });
}
