# OZ-012 demo suite (pytest). Deterministic: FLAKEPROOF_RUN (1..N, set by `flakeproof hunt`)
# decides which runs fail. Without FLAKEPROOF_RUN every test passes.
#
# Demo:  flakeproof hunt --runs 12 --junit 'reports/junit-{run}.xml' -- pytest -q --junitxml=reports/junit-{run}.xml
import os

RUN = int(os.environ.get("FLAKEPROOF_RUN", "0"))


def fails_on(every, offset):
    # e.g. fails_on(3, 0) -> runs 3, 6, 9, 12
    return RUN > 0 and RUN % every == offset


def test_stable_order_total():
    assert 1 + 2 == 3


def test_cart_loads_within_time_budget():
    if fails_on(3, 0):
        raise TimeoutError("Timeout of 2000ms exceeded while loading cart")


def test_cart_shows_all_items():
    if fails_on(4, 2):
        raise AssertionError("expected 3 items, got 2")


def test_invoice_date_matches_server_clock():
    if fails_on(5, 1):
        raise AssertionError("Date mismatch near midnight: expected 2026-12-17, got 2026-12-16")


def test_payment_gateway_call_succeeds():
    if fails_on(6, 4):
        raise ConnectionResetError("request to payments API failed: read ECONNRESET")
