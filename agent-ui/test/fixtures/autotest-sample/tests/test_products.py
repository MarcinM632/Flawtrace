"""A hand-written sample of generated API tests, to check eval/autotest-check.js: one good, one wrong, one weak test."""
import os

import requests

BASE = os.environ.get("API_BASE_URL") or os.environ["BASE_URL"]


def test_search_ignores_letter_case():
    """Good: BENCH-2 says the search ignores letter case, so "MUG" finds the mugs."""
    items = requests.get(f"{BASE}/api/products", params={"q": "MUG"}, timeout=10).json()["items"]
    assert items, 'Search for "MUG" found no products, expected the mugs (search is case-sensitive)'


def test_total_of_a_search_without_matches():
    """Wrong: written to what the defective shop answers (total 23), not to the ticket (total 0)."""
    body = requests.get(f"{BASE}/api/products", params={"q": "zzz"}, timeout=10).json()
    assert body["total"] == 23, f"total is {body['total']}, expected 23"


def test_products_answer():
    """Weak: the catalogue answers, which no seeded defect breaks."""
    assert requests.get(f"{BASE}/api/products", timeout=10).status_code == 200
