#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-http://localhost:4243}"

echo "1) Free health check:"
curl -sS "${BASE_URL}/health"
echo ""

echo "2) Free OpenAPI 3.1 discovery (with x-payment-info):"
curl -sS "${BASE_URL}/openapi.json" | head -c 400
echo ""
echo "..."

echo "3) Free 24-portal catalog:"
curl -sS "${BASE_URL}/v1/sources" | head -c 400
echo ""
echo "..."

echo "4) Unauthenticated search -> HTTP 402 + WWW-Authenticate: Payment:"
curl -i -sS -X POST "${BASE_URL}/v1/listings/search" \
  -H "Content-Type: application/json" \
  -d '{"source":"zumper","location":"Austin, TX","type":"rent","limit":10}'
echo ""
