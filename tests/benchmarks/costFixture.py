"""Fictional store used only for the optimizer comparison."""


from math import floor

DIVISOR = 10


def discount_units(amount):
    return floor(amount / DIVISOR)


def line_cost(count, price):
    return count * price


def rebate(amount):
    return discount_units(amount)


def payable(count, price):
    subtotal = line_cost(count, price)
    return subtotal - rebate(subtotal)


def safety_stock():
    return 4


def in_stock(units, held):
    return units - held


def available(units, held):
    return max(0, in_stock(units, held) - safety_stock())


def caption(count):
    return f"{count} item(s)"


def ship_weight(units):
    return 2 * units + 1


def packing_label(units):
    return caption(units), ship_weight(units)


def reorder(units):
    return units <= safety_stock()
