import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createMcpHandler } from "../src/mcp_server.mjs";
import {
  MCP_CREDENTIAL_META_KEY,
  MCP_PAYMENT_REQUIRED_CODE,
  MCP_RECEIPT_META_KEY,
  createTestCredential,
} from "../src/mpp.mjs";

const SECRET = "test-secret-mcp-listingrail";
const REALM = "mcp.listingrail.local";

describe("Listingrail MPP MCP JSON-RPC -32042 Server", () => {
  const handle = createMcpHandler({
    secretKey: SECRET,
    realm: REALM,
    allowTestProofs: true,
    executeDemo: async () => ({ samples: [{ source: "zumper", city: "Austin", type: "rent" }] }),
    executeSearch: async (args, { maxListings }) => ({
      source: args.source,
      location: args.location,
      maxListingsAllowed: maxListings,
      count: 1,
      listings: [{ id: "mcp-1", price: 1950, currency: "USD" }],
    }),
    executeDetails: async (args) => ({ source: args.source, url: args.url, price: 1950 }),
    executeHistory: async (source, id) => ({ source, id, price_changes: [] }),
  });

  it("handles initialize, tools/list, and free discovery tools", async () => {
    const init = await handle({ jsonrpc: "2.0", id: 1, method: "initialize" });
    assert.equal(init.result.serverInfo.name, "listingrail-mpp-gateway");

    const list = await handle({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    assert.equal(list.result.tools.length, 6);

    const sources = await handle({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "list_sources", arguments: { country: "GB" } },
    });
    const parsedSources = JSON.parse(sources.result.content[0].text);
    assert.equal(parsedSources.count, 2);

    const est = await handle({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "estimate_search_cost", arguments: { listings: 50 } },
    });
    const parsedEst = JSON.parse(est.result.content[0].text);
    assert.equal(parsedEst.mppTempoUsdcUsd, 0.1);
    assert.equal(parsedEst.mppStripeSptUsd, 0.5);
  });

  it("returns -32042 on unpaid search_listings, then settles with _meta credential and blocks replay", async () => {
    const unpaid = await handle({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "search_listings",
        arguments: { source: "zillow", location: "Austin, TX", limit: 10 },
      },
    });
    assert.equal(unpaid.error.code, MCP_PAYMENT_REQUIRED_CODE);
    assert.equal(unpaid.error.data.httpStatus, 402);
    assert.equal(unpaid.error.data.challenges.length, 2);

    const stripeChallenge = unpaid.error.data.challenges.find((c) => c.method === "stripe");
    const cred = createTestCredential(stripeChallenge, SECRET, "agent:mcp-stripe");

    const paid = await handle({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: {
        name: "search_listings",
        arguments: { source: "zillow", location: "Austin, TX", limit: 10 },
        _meta: { [MCP_CREDENTIAL_META_KEY]: cred },
      },
    });
    assert.ok(paid.result);
    assert.equal(paid.result._meta[MCP_RECEIPT_META_KEY].method, "stripe");
    assert.equal(paid.result._meta[MCP_RECEIPT_META_KEY].status, "success");

    const payload = JSON.parse(paid.result.content[0].text);
    assert.equal(payload.maxListingsAllowed, 250);

    // Replay rejected
    const replay = await handle({
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: {
        name: "search_listings",
        arguments: { source: "zillow", location: "Austin, TX", limit: 10 },
        _meta: { [MCP_CREDENTIAL_META_KEY]: cred },
      },
    });
    assert.equal(replay.error.code, MCP_PAYMENT_REQUIRED_CODE);
    assert.equal(replay.error.data.reason, "challenge_replayed");
  });
});
