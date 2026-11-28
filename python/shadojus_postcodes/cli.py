"""Command line interface for shadojus-postcodes."""

import argparse
import json
import sys
from .client import PostcodeDirectory, validate


def main(args=None):
    """Entry point for CLI commands."""
    parser = argparse.ArgumentParser(
        prog="shadojus-postcodes",
        description="Global postal grammar and geocoding directory CLI",
    )
    parser.add_argument("--json", action="store_true", help="Output JSON format")
    parser.add_argument("--db", type=str, default=None, help="Path to SQLite database")

    subparsers = parser.add_subparsers(dest="command", help="Command to execute")

    # lookup
    p_lookup = subparsers.add_parser("lookup", help="Search postcode in directory")
    p_lookup.add_argument("code", help="Postcode to lookup")
    p_lookup.add_argument("--country", "-c", type=str, default="", help="Country code, name, or alias")
    p_lookup.add_argument("--limit", "-l", type=int, default=20, help="Maximum number of matches")
    p_lookup.add_argument("--db", type=str, default=None, help="Path to SQLite database")
    p_lookup.add_argument("--json", action="store_true", help="Output JSON format")

    # validate
    p_validate = subparsers.add_parser("validate", help="Validate postcode format against country grammar")
    p_validate.add_argument("code", help="Postcode to validate")
    p_validate.add_argument("country", help="Country code, name, or alias")
    p_validate.add_argument("--json", action="store_true", help="Output JSON format")

    # nearest
    p_nearest = subparsers.add_parser("nearest", help="Find nearest postcode point to coordinates")
    p_nearest.add_argument("lat", type=float, help="Latitude (-90 to 90)")
    p_nearest.add_argument("lng", type=float, help="Longitude (-180 to 180)")
    p_nearest.add_argument("--country", "-c", type=str, default="", help="Optional country filter")
    p_nearest.add_argument("--max-km", type=float, default=25.0, help="Search radius in kilometers")
    p_nearest.add_argument("--db", type=str, default=None, help="Path to SQLite database")
    p_nearest.add_argument("--json", action="store_true", help="Output JSON format")

    # countries
    p_countries = subparsers.add_parser("countries", help="List all 250 countries and territories")
    p_countries.add_argument("--db", type=str, default=None, help="Path to SQLite database")
    p_countries.add_argument("--json", action="store_true", help="Output JSON format")

    # coverage
    p_coverage = subparsers.add_parser("coverage", help="Directory coverage manifest")
    p_coverage.add_argument("--country", "-c", type=str, default="", help="Optional country filter")
    p_coverage.add_argument("--db", type=str, default=None, help="Path to SQLite database")
    p_coverage.add_argument("--json", action="store_true", help="Output JSON format")

    parsed = parser.parse_args(args)
    if not parsed.command:
        parser.print_help()
        sys.exit(1)

    json_mode = bool(getattr(parsed, "json", False))
    db_path = getattr(parsed, "db", None)

    if parsed.command == "validate":
        res = validate(parsed.code, parsed.country)
        if json_mode:
            print(json.dumps(res, indent=2))
        else:
            status = "VALID" if res["valid"] else "INVALID"
            print(f"[{status}] code='{res['input']}' country='{res['country']}' form='{res['form']}'")
            if res["reason"]:
                print(f"Reason: {res['reason']}")
        sys.exit(0 if res["valid"] else 1)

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

        elif parsed.command == "nearest":
            res = directory.nearest(parsed.lat, parsed.lng, country=parsed.country, max_km=parsed.max_km)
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
            if json_mode:
                print(json.dumps(res, indent=2))
            else:
                print(json.dumps(res, indent=2))
            sys.exit(0)


if __name__ == "__main__":
    main()
