import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { createGatewayServer } from "../src/http_server.mjs";
import {
  b64urlDecodeJson,
  createTestCredential,
  encodeAuthorizationHeader,
  parseWwwAuthenticate,
} from "../src/mpp.mjs";

const SECRET = "test-secret-listingrail-mpp-402";
const REALM = "test.listingrail.local";

describe("Listingrail MPP HTTP 402 Gateway", () => {
  let server;
  let baseUrl;

  before(async () => {
    server = createGatewayServer({
      secretKey: SECRET,
      realm: REALM,
      allowTestProofs: true,
      executeDemo: async () => ({
        samples: [{ source: "zumper", city: "Austin", type: "rent" }],
      }),
      executeSearch: async (input, { maxListings }) => ({
        source: input.source,
        location: input.location,
        type: input.type || "rent",
        count: 1,
        maxListingsAllowed: maxListings,
        listings: [{ id: "lr-1", source: input.source, price: 2100, currency: "USD" }],
      }),
      executeDetails: async (input) => ({
        source: input.source,
        url: input.url,
        id: "lr-det-1",
        price: 2100,
        currency: "USD",
      }),
      executeHistory: async (source, listingId) => ({
        source,
        id: listingId,
        price: 2100,
        currency: "USD",
        history_since: "2026-11-13",
        price_changes: [],
      }),
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => {
    server.close();
  });

  it("serves free discovery endpoints without HTTP 402", async () => {
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    const hJson = await health.json();
    assert.equal(hJson.ok, true);
    assert.equal(hJson.portals, 24);
    assert.deepEqual(hJson.rails, ["tempo", "stripe"]);

    const sourcesRes = await fetch(`${baseUrl}/v1/sources`);
    assert.equal(sourcesRes.status, 200);
    const sJson = await sourcesRes.json();
    assert.equal(sJson.portalCount, 24);
    assert.equal(sJson.countries.length, 13);

    const demoRes = await fetch(`${baseUrl}/v1/demo`);
    assert.equal(demoRes.status, 200);
    const dJson = await demoRes.json();
    assert.equal(dJson.samples.length, 1);

    const openapiRes = await fetch(`${baseUrl}/openapi.json`);
    assert.equal(openapiRes.status, 200);
    const spec = await openapiRes.json();
    assert.equal(spec.openapi, "3.1.0");
    assert.equal(spec.paths["/v1/listings/search"].post["x-payment-info"].offers.length, 2);
    assert.equal(
      spec.paths["/v1/listings/search"].post.requestBody.content["application/json"].schema.properties.source.enum.length,
      24
    );

    const llmsRes = await fetch(`${baseUrl}/llms.txt`);
    assert.equal(llmsRes.status, 200);
    const llmsText = await llmsRes.text();
    assert.match(llmsText, /https:\/\/listingrail\.com\//);
  });

  it("issues HTTP 402 challenges and settles Tempo USDC search with Payment-Receipt", async () => {
    const unauth = await fetch(`${baseUrl}/v1/listings/search`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "zumper", location: "Austin, TX", type: "rent" }),
    });
    assert.equal(unauth.status, 402);
    const wwwAuth = unauth.headers.get("www-authenticate");
    const challenges = parseWwwAuthenticate(wwwAuth);
    assert.equal(challenges.length, 2);
    const tempo = challenges.find((c) => c.method === "tempo");
    assert.equal(tempo.requestDecoded.amount, "0.05");
    assert.equal(tempo.requestDecoded.listingsIncluded, 25);

    const cred = createTestCredential(tempo, SECRET, "agent:tempo-buyer");
    const paid = await fetch(`${baseUrl}/v1/listings/search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: encodeAuthorizationHeader(cred),
      },
      body: JSON.stringify({ source: "zumper", location: "Austin, TX", type: "rent", limit: 15 }),
    });
    assert.equal(paid.status, 200);
    const receiptHeader = paid.headers.get("payment-receipt");
    assert.ok(receiptHeader);
    const receipt = b64urlDecodeJson(receiptHeader);
    assert.equal(receipt.status, "success");
    assert.equal(receipt.method, "tempo");
    assert.equal(receipt.challengeId, tempo.id);

    const body = await paid.json();
    assert.equal(body.maxListingsAllowed, 25);
    assert.equal(body.count, 1);

    // Replaying the same credential must fail with 402 challenge_replayed
    const replay = await fetch(`${baseUrl}/v1/listings/search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: encodeAuthorizationHeader(cred),
      },
      body: JSON.stringify({ source: "zumper", location: "Austin, TX" }),
    });
    assert.equal(replay.status, 402);
    const replayBody = await replay.json();
    assert.equal(replayBody.error, "challenge_replayed");
  });

  it("settles Stripe SPT batch search with 250-listing allowance", async () => {
    const unauth = await fetch(`${baseUrl}/v1/listings/search`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "rightmove", location: "Manchester" }),
    });
    const challenges = parseWwwAuthenticate(unauth.headers.get("www-authenticate"));
    const stripe = challenges.find((c) => c.method === "stripe");
    assert.equal(stripe.requestDecoded.amount, "0.50");
    assert.equal(stripe.requestDecoded.listingsIncluded, 250);

    const cred = createTestCredential(stripe, SECRET, "agent:stripe-buyer");
    const paid = await fetch(`${baseUrl}/v1/listings/search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: encodeAuthorizationHeader(cred),
      },
      body: JSON.stringify({ source: "rightmove", location: "Manchester", limit: 200 }),
    });
    assert.equal(paid.status, 200);
    const body = await paid.json();
    assert.equal(body.maxListingsAllowed, 250);
    assert.equal(body.receipt.method, "stripe");
  });

  it("rejects tampered challenge binding and cross-resource reuse", async () => {
    const unauth = await fetch(`${baseUrl}/v1/listings/details`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "craigslist", url: "https://sfbay.craigslist.org/sfc/apa/1.html" }),
    });
    assert.equal(unauth.status, 402);
    const [tempo] = parseWwwAuthenticate(unauth.headers.get("www-authenticate"));

    // Cross-resource attempt: use details challenge on /v1/listings/search
    const cred = createTestCredential(tempo, SECRET);
    const wrongResource = await fetch(`${baseUrl}/v1/listings/search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: encodeAuthorizationHeader(cred),
      },
      body: JSON.stringify({ source: "zillow", location: "Austin, TX" }),
    });
    assert.equal(wrongResource.status, 402);
    const wrBody = await wrongResource.json();
    assert.equal(wrBody.error, "resource_mismatch");

    // Tampered challenge ID
    const tampered = structuredClone(cred);
    tampered.challenge.id = "ch_tampered_id_12345678901234567890";
    const badRes = await fetch(`${baseUrl}/v1/listings/details`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: encodeAuthorizationHeader(tampered),
      },
      body: JSON.stringify({ source: "craigslist", url: "https://sfbay.craigslist.org/sfc/apa/1.html" }),
    });
    assert.equal(badRes.status, 402);
    const badBody = await badRes.json();
    assert.equal(badBody.error, "invalid_challenge_binding");
  });

  it("protects listing price history endpoint with HTTP 402 and settles cleanly", async () => {
    const histPath = "/v1/listings/idealista/111379612/history";
    const unauth = await fetch(`${baseUrl}${histPath}`);
    assert.equal(unauth.status, 402);
    const [tempo] = parseWwwAuthenticate(unauth.headers.get("www-authenticate"));
    assert.equal(tempo.requestDecoded.resource, histPath);

    const cred = createTestCredential(tempo, SECRET);
    const paid = await fetch(`${baseUrl}${histPath}`, {
      headers: { Authorization: encodeAuthorizationHeader(cred) },
    });
    assert.equal(paid.status, 200);
    const body = await paid.json();
    assert.equal(body.source, "idealista");
    assert.equal(body.id, "111379612");
    assert.equal(body.receipt.method, "tempo");
  });
});
