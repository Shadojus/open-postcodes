"""Command line interface for shadojus-postcodes."""

import argparse
import json
import sys
from .client import PostcodeDirectory, country_code, validate, parse


def main(args=None):
    """Entry point for CLI commands."""
    parser = argparse.ArgumentParser(
        prog="shadojus-postcodes",
        description="Global postal grammar and geocoding directory CLI",
    )
    parser.add_argument("--json", action="store_true", default=False, help="Output JSON format")
    parser.add_argument("--db", type=str, default=None, help="Path to SQLite database")

    subparsers = parser.add_subparsers(dest="command", help="Command to execute")

    def add_common(p):
        p.add_argument("--db", type=str, default=argparse.SUPPRESS, help="Path to SQLite database")
        p.add_argument("--json", action="store_true", default=argparse.SUPPRESS, help="Output JSON format")

    # lookup
    p_lookup = subparsers.add_parser("lookup", help="Search postcode in directory")
    p_lookup.add_argument("code", help="Postcode to lookup")
    p_lookup.add_argument("--country", "-c", type=str, default="", help="Country code, name, or alias")
    p_lookup.add_argument("--limit", "-l", type=int, default=20, help="Maximum number of matches")
    add_common(p_lookup)

    # validate
    p_validate = subparsers.add_parser("validate", help="Validate postcode format against country grammar")
    p_validate.add_argument("code", help="Postcode to validate")
    p_validate.add_argument("country", help="Country code, name, or alias")
    add_common(p_validate)

    # parse
    p_parse = subparsers.add_parser("parse", help="Extract postcode and country hint from free text")
    p_parse.add_argument("text", nargs="+", help="Free text")
    add_common(p_parse)

    # nearest / reverse
    p_nearest = subparsers.add_parser("nearest", aliases=["reverse"], help="Find nearest postcode point to coordinates")
    p_nearest.add_argument("coords", nargs="+", help="Latitude and longitude as '<lat> <lng>' or '<lat>,<lng>'")
    p_nearest.add_argument("--country", "-c", type=str, default="", help="Optional country filter")
    p_nearest.add_argument("--max-km", type=float, default=25.0, help="Search radius in kilometers")
    add_common(p_nearest)

    # countries
    p_countries = subparsers.add_parser("countries", help="List all 250 countries and territories")
    add_common(p_countries)

    # coverage
    p_coverage = subparsers.add_parser("coverage", help="Directory coverage manifest")
    p_coverage.add_argument("--country", "-c", type=str, default="", help="Optional country filter")
    add_common(p_coverage)

    parsed = parser.parse_args(args)
    if not parsed.command:
        parser.print_help()
        sys.exit(1)

    json_mode = bool(getattr(parsed, "json", False))
    db_path = getattr(parsed, "db", None)

    if parsed.command == "validate":
        cc = country_code(parsed.country) or parsed.country
        res = validate(parsed.code, cc)
        if json_mode:
            print(json.dumps(res, indent=2))
        else:
            status = "VALID" if res["valid"] else "INVALID"
            print(f"[{status}] code='{res['input']}' country='{res['country']}' form='{res['form']}'")
            if res["reason"]:
                print(f"Reason: {res['reason']}")
        sys.exit(0 if res["valid"] else 1)

    if parsed.command == "parse":
        res = parse(" ".join(parsed.text))
        if json_mode:
            print(json.dumps(res, indent=2))
        else:
            if res["code"]:
                hint = f" country={res['countryHint']}" if res["countryHint"] else ""
                rest = f" rest={res['rest']!r}" if res["rest"] else ""
                print(f"code={res['code']}{hint}{rest}")
            else:
                print("no postcode found")
        sys.exit(0 if res["code"] else 1)

    with PostcodeDirectory(path=db_path) as directory:
        if parsed.command == "lookup":
            res = directory.search(parsed.code, country=parsed.country, limit=parsed.limit)
            if json_mode:
                print(json.dumps(res, indent=2))
            else:
                if res["status"] != "ok":
                    print(f"Status: {res['status']}")
                for m in res["matches"]:
                    print(f"{m['country']} {m['code']}: {m['place']}, {m['region']} ({m['lat']}, {m['lng']}) [{m['countryName']}]")
            sys.exit(0 if res["status"] == "ok" else 1)

        elif parsed.command in ("nearest", "reverse"):
            parts = parsed.coords
            if len(parts) == 1 and "," in parts[0]:
                lat_s, lng_s = parts[0].split(",", 1)
            elif len(parts) >= 2:
                lat_s, lng_s = parts[0].rstrip(","), parts[1]
            else:
                print("shadojus-postcodes: nearest needs <lat> <lng> or <lat>,<lng>", file=sys.stderr)
                sys.exit(2)
            res = directory.nearest(lat_s.strip(), lng_s.strip(), country=parsed.country, max_km=parsed.max_km)
            if json_mode:
                print(json.dumps(res, indent=2))
            else:
                if res["status"] != "ok":
                    print(f"Status: {res['status']}")
                for m in res["matches"]:
                    print(f"{m['country']} {m['code']}: {m['place']} ({m['km']} km away) [{m['countryName']}]")
            sys.exit(0 if res["status"] == "ok" else 1)

        elif parsed.command == "countries":
            res = directory.countries()
            if json_mode:
                print(json.dumps(res, indent=2))
            else:
                for c in res:
                    print(f"{c['code']}\t{c['name']:<30}\t{c['system']:<8}\t{c['rows']} rows")
            sys.exit(0)

        elif parsed.command == "coverage":
            res = directory.coverage(country=parsed.country)
            print(json.dumps(res, indent=2))
            sys.exit(0)


if __name__ == "__main__":
    main()
