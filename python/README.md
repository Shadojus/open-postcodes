# shadojus-postcodes

Zero-dependency Python SDK and CLI for global 250-territory postal grammar validation, local geocoding lookup, and reverse geocoding.

## Installation

```bash
pip install .
```

## Features

- **Zero dependencies**: standard library only (`sqlite3`, `re`, `unicodedata`, `json`).
- **250 countries and territories**: full ISO 3166-1 coverage plus XK (Kosovo).
- **Validation**: validates postcode formats, detecting full codes and partial codes.
- **Directory**: local offline geocoding and reverse geocoding via bundled seed or optional SQLite database.

## Python API

```python
from shadojus_postcodes import PostcodeDirectory, validate, country_code

# Validation
res = validate("SW1A 1AA", "GB")
print(res["valid"])  # True

# Directory lookup
directory = PostcodeDirectory()
results = directory.search("10115", country="DE")
print(results["matches"][0]["place"])  # Berlin

# Reverse geocoding (nearest)
near = directory.nearest(52.52, 13.40)
print(near["matches"][0]["code"])  # 10115
```

## CLI

```bash
python -m shadojus_postcodes lookup 10115 --country DE
python -m shadojus_postcodes validate "SW1A 1AA" GB
python -m shadojus_postcodes nearest 52.52 13.40
python -m shadojus_postcodes countries --json
```

## License

MIT
