const DEFAULT_UPSTREAM = "https://listingrail.com";

function getUpstreamConfig(options = {}) {
  const baseUrl = (options.upstreamUrl || process.env.LISTINGRAIL_API_URL || DEFAULT_UPSTREAM).replace(/\/$/, "");
  const apiKey = options.apiKey || process.env.LISTINGRAIL_API_KEY || "";
  return { baseUrl, apiKey };
}

async function parseUpstreamResponse(res) {
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text.slice(0, 400) };
  }
  if (!res.ok) {
    const msg =
      (typeof data?.detail === "string" && data.detail) ||
      data?.detail?.message ||
      data?.message ||
      `Listingrail upstream returned HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data;
}

export async function searchListings(input = {}, options = {}) {
  const { baseUrl, apiKey } = getUpstreamConfig(options);
  if (!apiKey) {
    throw new Error("LISTINGRAIL_API_KEY is required for live Listingrail searches. Get a free key at https://listingrail.com/signup/");
  }
  const maxListings = Number(options.maxListings || 25);
  const requestedLimit = Number(input.limit || maxListings);
  const limit = Math.max(1, Math.min(requestedLimit, maxListings, 500));

  const payload = {
    source: input.source,
    location: input.location,
    limit,
    ...(input.type ? { type: input.type } : {}),
    ...(input.minPrice != null ? { minPrice: input.minPrice } : {}),
    ...(input.maxPrice != null ? { maxPrice: input.maxPrice } : {}),
    ...(input.minBeds != null ? { minBeds: input.minBeds } : {}),
  };

  const res = await fetch(`${baseUrl}/v1/listings/search`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": apiKey,
      "User-Agent": "listingrail-mpp-gateway/1.0",
    },
    body: JSON.stringify(payload),
  });
  return parseUpstreamResponse(res);
}

export async function getListingDetails(input = {}, options = {}) {
  const { baseUrl, apiKey } = getUpstreamConfig(options);
  if (!apiKey) {
    throw new Error("LISTINGRAIL_API_KEY is required for live Listingrail details. Get a free key at https://listingrail.com/signup/");
  }
  const res = await fetch(`${baseUrl}/v1/listings/details`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": apiKey,
      "User-Agent": "listingrail-mpp-gateway/1.0",
    },
    body: JSON.stringify({ source: input.source, url: input.url }),
  });
  return parseUpstreamResponse(res);
}

export async function getListingHistory(source, listingId, options = {}) {
  const { baseUrl, apiKey } = getUpstreamConfig(options);
  if (!apiKey) {
    throw new Error("LISTINGRAIL_API_KEY is required for live Listingrail history. Get a free key at https://listingrail.com/signup/");
  }
  const encodedId = encodeURIComponent(String(listingId));
  const res = await fetch(`${baseUrl}/v1/listings/${encodeURIComponent(String(source))}/${encodedId}/history`, {
    method: "GET",
    headers: {
      "X-API-Key": apiKey,
      "User-Agent": "listingrail-mpp-gateway/1.0",
    },
  });
  return parseUpstreamResponse(res);
}

export async function fetchDemoSamples(query = {}, options = {}) {
  const { baseUrl } = getUpstreamConfig(options);
  const qs = new URLSearchParams();
  if (query.source) qs.set("source", String(query.source));
  if (query.city) qs.set("city", String(query.city));
  if (query.type) qs.set("type", String(query.type));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  const res = await fetch(`${baseUrl}/v1/demo${suffix}`, {
    method: "GET",
    headers: { "User-Agent": "listingrail-mpp-gateway/1.0" },
  });
  return parseUpstreamResponse(res);
}
