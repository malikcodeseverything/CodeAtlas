def calculate_total(items, discount=0):
    """Return a nonnegative checkout total after a fractional discount."""
    subtotal = sum(item['price'] * item['quantity'] for item in items)
    return round(max(0, subtotal * (1-discount)), 2)
