#!/usr/bin/env node
/**
 * Example: Wire the official `mppx` SDK (Stripe SPT + Tempo USDC) in front of Listingrail.
 *
 * Prerequisites:
 *   npm install mppx stripe
 *   export LISTINGRAIL_API_KEY="lr_..."
 *   export STRIPE_SECRET_KEY="sk_live_..."
 *   export MPP_TEMPO_RECIPIENT="0xYourTempoWalletAddress"
 *   export MPP_SECRET_KEY="$(openssl rand -hex 32)"
 *   node examples/mppx-server.mjs
 */
import http from "node:http";
import { Mppx, stripe, tempo } from "mppx/server";
import Stripe from "stripe";

import { searchListings } from "../src/listingrail.mjs";

const stripeClient = new Stripe(process.env.STRIPE_SECRET_KEY);

const mppx = Mppx.create({
  secretKey: process.env.MPP_SECRET_KEY,
  methods: [
    tempo.charge({
      currency: process.env.MPP_TEMPO_CURRENCY || "0x20c000000000000000000000b9537d11c60E8b50",
      recipient: process.env.MPP_TEMPO_RECIPIENT,
    }),
    stripe.spt({
      client: stripeClient,
      networkId: process.env.MPP_STRIPE_NETWORK_ID || "internal",
      paymentMethodTypes: ["card"],
    }),
  ],
});

const server = http.createServer(async (req, res) => {
  if (req.method === "POST" && req.url === "/v1/listings/search") {
    const result = await mppx.charge({
      amount: "0.05",
      currency: "usd",
      description: "Listingrail live 24-portal property search (up to 25 listings)",
    })(req);

    if (result.status === 402) {
      res.writeHead(402, Object.fromEntries(result.challenge.headers.entries()));
      return res.end(await result.challenge.text());
    }

    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    const listings = await searchListings(input, { maxListings: 25 });

    const response = result.withReceipt(
      new Response(JSON.stringify(listings), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    return res.end(await response.text());
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "not_found" }));
});

const port = Number(process.env.PORT || 4243);
server.listen(port, () => {
  console.log(`Listingrail mppx server listening on http://localhost:${port}`);
});
