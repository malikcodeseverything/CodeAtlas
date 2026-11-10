from pricing import calculate_total

def create_invoice(items, discount=0):
    total = calculate_total(items, discount)
    return {'total': total, 'currency': 'USD'}

def checkout(items):
    invoice = create_invoice(items)
    return {'invoice': invoice, 'status': 'pending'}
