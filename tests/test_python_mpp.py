"""Unit tests for the Python Listingrail MPP HTTP 402 helper."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "python"))

import listingrail_mpp_gateway as mpp  # noqa: E402


class TestPythonMppHelper(unittest.TestCase):
    def test_catalog_has_24_verified_portals(self) -> None:
        catalog = mpp.load_catalog()
        self.assertEqual(catalog["service"], "Listingrail")
        self.assertEqual(catalog["portalCount"], 24)
        self.assertEqual(len(catalog["sources"]), 24)
        self.assertEqual(len(catalog["countries"]), 13)
        self.assertEqual(catalog["baseUrl"], "https://listingrail.com")

    def test_challenge_roundtrip_tempo_and_stripe(self) -> None:
        catalog = mpp.load_catalog()
        search_spec = catalog["endpoints"]["search"]
        tempo = mpp.build_challenge(
            search_spec,
            "/v1/listings/search",
            method="tempo",
            realm="py.listingrail.local",
            secret_key="py-test-secret",
        )
        stripe = mpp.build_challenge(
            search_spec,
            "/v1/listings/search",
            method="stripe",
            realm="py.listingrail.local",
            secret_key="py-test-secret",
        )
        header = mpp.format_www_authenticate([tempo, stripe])
        parsed = mpp.parse_www_authenticate(header)
        self.assertEqual(len(parsed), 2)
        self.assertEqual(parsed[0]["method"], "tempo")
        self.assertEqual(parsed[0]["requestDecoded"]["amount"], "0.05")
        self.assertEqual(parsed[0]["requestDecoded"]["listingsIncluded"], 25)
        self.assertEqual(parsed[1]["method"], "stripe")
        self.assertEqual(parsed[1]["requestDecoded"]["amount"], "0.50")
        self.assertEqual(parsed[1]["requestDecoded"]["listingsIncluded"], 250)

    def test_authorization_header_encoding(self) -> None:
        cred = {"challenge": {"id": "ch_test"}, "payload": {"txHash": "0xabc"}}
        header = mpp.encode_authorization_header(cred)
        self.assertTrue(header.startswith("Payment "))
        decoded = mpp.b64url_decode_json(header.split(" ", 1)[1])
        self.assertEqual(decoded, cred)


if __name__ == "__main__":
    unittest.main()
