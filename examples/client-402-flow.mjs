#!/usr/bin/env node
import assert from "node:assert/strict";

import { createGatewayServer } from "../src/http_server.mjs";
import {
  b64urlDecodeJson,
  createTestCredential,
  encodeAuthorizationHeader,
  parseWwwAuthenticate,
} from "../src/mpp.mjs";

const secretKey = "demo-secret-key-for-local-402-flow";
const server = createGatewayServer({
  secretKey,
  realm: "demo.listingrail.local",
  allowTestProofs: true,
  executeSearch: async (input, { maxListings }) => ({
    source: input.source,
    location: input.location,
    type: input.type || "rent",
    count: 2,
    maxListingsAllowed: maxListings,
    listings: [
      {
        id: "demo-101",
        source: input.source,
        title: "2 Bed Apartment, South Congress",
        city: "Austin",
        region: "TX",
        country: "US",
        price: 2350,
        currency: "USD",
        price_period: "month",
        beds: 2,
        baths: 2,
        url: "https://listingrail.com/docs/",
      },
      {
        id: "demo-102",
        source: input.source,
        title: "1 Bed Loft, East Austin",
        city: "Austin",
        region: "TX",
        country: "US",
        price: 1890,
        currency: "USD",
        price_period: "month",
        beds: 1,
        baths: 1,
        url: "https://listingrail.com/docs/",
      },
    ],
  }),
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;

try {
  // 1. Free discovery (HTTP 200)
  const sourcesRes = await fetch(`${baseUrl}/v1/sources`);
  assert.equal(sourcesRes.status, 200);
  const sourcesJson = await sourcesRes.json();
  console.log(`Discovery OK: ${sourcesJson.portalCount} portals across ${sourcesJson.countries.length} countries`);

  // 2. Unauthenticated paid call -> HTTP 402 + WWW-Authenticate: Payment
  const firstRes = await fetch(`${baseUrl}/v1/listings/search`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source: "zumper", location: "Austin, TX", type: "rent", limit: 10 }),
  });
  assert.equal(firstRes.status, 402);
  const wwwAuth = firstRes.headers.get("www-authenticate");
  const challenges = parseWwwAuthenticate(wwwAuth);
  assert.equal(challenges.length, 2);
  console.log(`Received HTTP 402 with rails: ${challenges.map((c) => `${c.method} (${c.requestDecoded.amount} ${c.requestDecoded.currencySymbol || c.requestDecoded.currency})`).join(", ")}`);

  // 3. Fulfill Tempo USDC challenge and retry with Authorization: Payment <base64url>
  const tempoChallenge = challenges.find((c) => c.method === "tempo");
  const cred = createTestCredential(tempoChallenge, secretKey, "agent:demo-buyer");
  const paidRes = await fetch(`${baseUrl}/v1/listings/search`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: encodeAuthorizationHeader(cred),
    },
    body: JSON.stringify({ source: "zumper", location: "Austin, TX", type: "rent", limit: 10 }),
  });
  assert.equal(paidRes.status, 200);
  const receipt = b64urlDecodeJson(paidRes.headers.get("payment-receipt"));
  const body = await paidRes.json();
  assert.equal(body.count, 2);
  console.log(`Settled HTTP 200: ${body.count} listings returned, receipt ${receipt.challengeId} (${receipt.method} ${receipt.amount} ${receipt.currency})`);
} finally {
  server.close();
}
