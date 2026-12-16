PRICE = {"type": "number", "minimum": 0, "maximum": 1e12}
COUNT = {"type": "integer", "minimum": 0, "maximum": 1_000_000_000}


def record(required, **properties):
    return {"type": "object", "properties": properties, "required": required.split(), "additionalProperties": False}


def rows(item, limit, minimum=1):
    return {"type": "array", "items": item, "minItems": minimum, "maxItems": limit}
