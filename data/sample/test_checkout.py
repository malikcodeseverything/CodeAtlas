from checkout import create_invoice
from pricing import calculate_total

def test_discount():
    assert calculate_total([{'price': 10, 'quantity': 2}], .1) == 18

def test_invoice():
    assert create_invoice([])['total'] == 0
