"""Unit tests for shadojus_postcodes package."""

import json
import os
import pathlib
import sqlite3
import subprocess
import sys
import tempfile
import unittest

# Ensure python/ directory is on sys.path
TEST_DIR = pathlib.Path(__file__).resolve().parent
PYTHON_DIR = TEST_DIR.parent
if str(PYTHON_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_DIR))

import shadojus_postcodes as pc  # noqa: E402
from shadojus_postcodes import (  # noqa: E402
    PostcodeDirectory,
    validate,
    parse,
    is_bulk_recipient,
    is_military_mail,
    normalise,
    spelled,
    parent_of,
    family,
    family_of,
    precision_of,
    country_code,
    country_name,
    NO_POSTAL_SYSTEM,
    COUNTRIES,
)


class TestPostcodes(unittest.TestCase):
    """Test suite covering grammar, validation, directory, sqlite, and CLI."""

    def setUp(self):
        self.directory = PostcodeDirectory()

    def tearDown(self):
        self.directory.close()

    def test_01_de_10115_berlin_lookup(self):
        """1. DE 10115 Berlin lookup."""
        res = self.directory.search("10115", country="DE")
        self.assertEqual(res["status"], "ok")
        self.assertEqual(res["country"], "DE")
        self.assertTrue(len(res["matches"]) >= 1)
        match = res["matches"][0]
        self.assertEqual(match["place"], "Berlin")
        self.assertEqual(match["country"], "DE")
        self.assertEqual(match["countryName"], "Germany")

    def test_02_gb_sw1a_1aa_valid_and_partial(self):
        """2. GB SW1A 1AA valid + 'SW1A' partial."""
        val_full = validate("SW1A 1AA", "GB")
        self.assertTrue(val_full["valid"])
        self.assertTrue(val_full["plausible"])
        self.assertEqual(val_full["form"], "full")
        self.assertEqual(val_full["reason"], "")

        val_part = validate("SW1A", "GB")
        self.assertFalse(val_part["valid"])
        self.assertTrue(val_part["plausible"])
        self.assertEqual(val_part["form"], "gb-district")
        self.assertEqual(val_part["reason"], "partial-code")

    def test_03_crown_dependencies_shared_with_parent_gb(self):
        """3. JE/GG/IM shared with parent GB."""
        self.assertEqual(parent_of("JE"), "GB")
        self.assertEqual(parent_of("GG"), "GB")
        self.assertEqual(parent_of("IM"), "GB")
        self.assertEqual(family_of("JE"), "GB")

        val_je = validate("JE2 3AA", "JE")
        self.assertTrue(val_je["valid"])
        self.assertEqual(val_je["system"], "shared")
        self.assertEqual(val_je["parent"], "GB")

        # Searching GB includes crown dependencies
        res_gb = self.directory.search("JE2 3AA", country="GB")
        self.assertEqual(res_gb["status"], "ok")
        self.assertTrue(any(m["country"] == "JE" for m in res_gb["matches"]))

    def test_04_no_postal_system(self):
        """4. 52 no-postal-system (e.g. HK, AE)."""
        self.assertEqual(len(NO_POSTAL_SYSTEM), 52)
        self.assertIn("HK", NO_POSTAL_SYSTEM)
        self.assertIn("AE", NO_POSTAL_SYSTEM)

        val_hk = validate("999077", "HK")
        self.assertFalse(val_hk["valid"])
        self.assertFalse(val_hk["plausible"])
        self.assertEqual(val_hk["system"], "none")
        self.assertEqual(val_hk["reason"], "no-postal-system")

        val_ae = validate("12345", "AE")
        self.assertFalse(val_ae["valid"])
        self.assertEqual(val_ae["reason"], "no-postal-system")

    def test_05_unknown_country(self):
        """5. unknown country."""
        val = validate("12345", "UNKNOWN_TERRITORY")
        self.assertFalse(val["valid"])
        self.assertFalse(val["plausible"])
        self.assertEqual(val["system"], "unknown")
        self.assertEqual(val["reason"], "unknown-country")

        res = self.directory.search("12345", country="UNKNOWN_TERRITORY")
        self.assertEqual(res["status"], "country_unknown")

    def test_06_lu_stored_prefix_valid(self):
        """6. LU 'L-4968' stored prefix valid."""
        val1 = validate("L-4968", "LU")
        self.assertTrue(val1["valid"])
        self.assertEqual(val1["reason"], "")

        val2 = validate("4968", "LU")
        self.assertTrue(val2["valid"])
        self.assertEqual(val2["reason"], "")

        res1 = self.directory.search("L-4968", country="LU")
        self.assertEqual(res1["status"], "ok")
        self.assertEqual(res1["matches"][0]["place"], "Sanem")

        res2 = self.directory.search("4968", country="LU")
        self.assertEqual(res2["status"], "ok")
        self.assertEqual(res2["matches"][0]["place"], "Sanem")

    def test_07_nearest_berlin(self):
        """7. nearest Berlin coordinates."""
        res = self.directory.nearest(52.52, 13.40)
        self.assertEqual(res["status"], "ok")
        self.assertTrue(len(res["matches"]) >= 1)
        best = res["matches"][0]
        self.assertIn(best["code"], ("10115", "10117"))
        self.assertEqual(best["place"], "Berlin")
        self.assertLess(best["km"], 5.0)

    def test_08_252_countries(self):
        """8. 252 countries enumeration and full 252-country catalog coverage."""
        countries_list = self.directory.countries()
        self.assertEqual(len(countries_list), 252)
        self.assertEqual(len(COUNTRIES), 252)
        c_map = {c["code"]: c for c in countries_list}
        self.assertIn("DE", c_map)
        self.assertEqual(c_map["DE"]["name"], "Germany")
        self.assertIn("Deutschland", c_map["DE"]["aliases"])
        self.assertGreater(c_map["DE"]["rows"], 0)
        self.assertEqual(sum(1 for c in countries_list if c["rows"] > 0), 252)
        ae = self.directory.search_place("Dubai", country="AE")
        self.assertEqual(ae["status"], "ok")
        self.assertFalse(ae["hasPostalCodes"])
        self.assertGreater(len(ae["matches"]), 0)

    def test_09_ca_k1a_0b1(self):
        """9. CA K1A 0B1."""
        val = validate("K1A 0B1", "CA")
        self.assertTrue(val["valid"])
        self.assertEqual(val["form"], "full")
        self.assertEqual(val["reason"], "")

        val_fsa = validate("K1A", "CA")
        self.assertFalse(val_fsa["valid"])
        self.assertEqual(val_fsa["form"], "ca-fsa")
        self.assertEqual(val_fsa["reason"], "partial-code")

    def test_10_nl_1012_ab(self):
        """10. NL 1012 AB."""
        val = validate("1012 AB", "NL")
        self.assertTrue(val["valid"])
        self.assertEqual(val["form"], "full")

        val_pc4 = validate("1012", "NL")
        self.assertFalse(val_pc4["valid"])
        self.assertEqual(val_pc4["form"], "nl-pc4")
        self.assertEqual(val_pc4["reason"], "partial-code")

    def test_11_us_90210_1234_extended(self):
        """11. US 90210-1234 extended."""
        val_zip4 = validate("90210-1234", "US")
        self.assertTrue(val_zip4["valid"])
        self.assertEqual(val_zip4["form"], "zip+4")

        val_zip = validate("90210", "US")
        self.assertTrue(val_zip["valid"])
        self.assertEqual(val_zip["form"], "full")

    def test_12_sqlite_path_temp_db(self):
        """12. sqlite path using a temp DB created with postal schema."""
        with tempfile.NamedTemporaryFile(suffix=".sqlite", delete=False) as f:
            temp_db = f.name

        try:
            conn = sqlite3.connect(temp_db)
            conn.execute("PRAGMA user_version=2;")
            conn.execute("CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);")
            conn.execute("""CREATE TABLE postal (
                country TEXT NOT NULL, code TEXT NOT NULL, normalized TEXT NOT NULL,
                place TEXT NOT NULL, region TEXT NOT NULL DEFAULT '', district TEXT NOT NULL DEFAULT '',
                lat REAL, lng REAL, accuracy INTEGER NOT NULL DEFAULT 0,
                source TEXT NOT NULL, precision TEXT NOT NULL DEFAULT 'postcode-area'
            );""")
            manifest_data = {
                "version": 2,
                "builtAt": "2026-11-28T00:00:00Z",
                "mode": "test",
                "rows": 1,
                "countries": {"DE": {"rows": 1, "coverage": "sample"}},
            }
            conn.execute("INSERT INTO metadata (key, value) VALUES (?, ?)", ("manifest", json.dumps(manifest_data)))
            conn.execute(
                """INSERT INTO postal (country, code, normalized, place, region, district, lat, lng, accuracy, source, precision)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                ("DE", "10115", "10115", "Berlin", "Berlin", "Mitte", 52.5323, 13.3846, 4, "geonames-postal", "postcode-area"),
            )
            conn.commit()
            conn.close()

            with PostcodeDirectory(path=temp_db) as db_dir:
                search_res = db_dir.search("10115", country="DE")
                self.assertEqual(search_res["status"], "ok")
                self.assertEqual(len(search_res["matches"]), 1)
                self.assertEqual(search_res["matches"][0]["place"], "Berlin")

                near_res = db_dir.nearest(52.52, 13.40)
                self.assertEqual(near_res["status"], "ok")
                self.assertEqual(near_res["matches"][0]["code"], "10115")

                cov = db_dir.coverage()
                self.assertEqual(cov["mode"], "test")
        finally:
            if os.path.exists(temp_db):
                os.unlink(temp_db)

    def test_13_cli_json_lookup_via_subprocess(self):
        """13. CLI lookup --json via subprocess."""
        cmd = [sys.executable, "-m", "shadojus_postcodes", "lookup", "10115", "--country", "DE", "--json"]
        proc = subprocess.run(cmd, capture_output=True, text=True, cwd=str(PYTHON_DIR))
        self.assertEqual(proc.returncode, 0, f"CLI stderr: {proc.stderr}")
        data = json.loads(proc.stdout)
        self.assertEqual(data["status"], "ok")
        self.assertTrue(len(data["matches"]) >= 1)
        self.assertEqual(data["matches"][0]["place"], "Berlin")

    def test_14_cli_json_validate_via_subprocess(self):
        """14. CLI validate --json via subprocess."""
        cmd = [sys.executable, "-m", "shadojus_postcodes", "validate", "SW1A 1AA", "GB", "--json"]
        proc = subprocess.run(cmd, capture_output=True, text=True, cwd=str(PYTHON_DIR))
        self.assertEqual(proc.returncode, 0, f"CLI stderr: {proc.stderr}")
        data = json.loads(proc.stdout)
        self.assertTrue(data["valid"])
        self.assertEqual(data["country"], "GB")

    def test_15_cli_json_nearest_and_countries_via_subprocess(self):
        """15. CLI nearest and countries --json via subprocess."""
        cmd_near = [sys.executable, "-m", "shadojus_postcodes", "nearest", "52.52", "13.40", "--json"]
        proc_near = subprocess.run(cmd_near, capture_output=True, text=True, cwd=str(PYTHON_DIR))
        self.assertEqual(proc_near.returncode, 0, f"CLI stderr: {proc_near.stderr}")
        data_near = json.loads(proc_near.stdout)
        self.assertEqual(data_near["status"], "ok")
        self.assertIn(data_near["matches"][0]["code"], ("10115", "10117"))
        self.assertEqual(data_near["matches"][0]["place"], "Berlin")

        cmd_c = [sys.executable, "-m", "shadojus_postcodes", "countries", "--json"]
        proc_c = subprocess.run(cmd_c, capture_output=True, text=True, cwd=str(PYTHON_DIR))
        self.assertEqual(proc_c.returncode, 0, f"CLI stderr: {proc_c.stderr}")
        data_c = json.loads(proc_c.stdout)
        self.assertEqual(len(data_c), 252)

    def test_16_normalise_and_spelled(self):
        """16. Normalise and spelled string processing."""
        self.assertEqual(normalise("  sw1a  1aa "), "SW1A1AA")
        self.assertEqual(normalise("10115-001"), "10115001")
        self.assertEqual(spelled(" sw1a   1aa "), "SW1A 1AA")
        self.assertEqual(spelled("90210 - 1234"), "90210-1234")

    def test_17_country_code_resolution(self):
        """17. Case and accent insensitive country code lookup."""
        self.assertEqual(country_code("Deutschland"), "DE")
        self.assertEqual(country_code("germany"), "DE")
        self.assertEqual(country_code("DE"), "DE")
        self.assertEqual(country_code("United States"), "US")
        self.assertEqual(country_code("USA"), "US")
        self.assertEqual(country_code("UK"), "GB")
        self.assertEqual(country_code("Great Britain"), "GB")
        self.assertEqual(country_name("DE"), "Germany")

    def test_18_precision_of(self):
        """18. Precision rank and note resolution."""
        p_centroid = precision_of("postcode-address-centroid")
        self.assertEqual(p_centroid["rank"], 5)
        self.assertEqual(p_centroid["note"], "")

        p_point = precision_of("post-office-point")
        self.assertEqual(p_point["rank"], 4)
        self.assertEqual(p_point["note"], "post office location")

        p_unknown = precision_of("something-custom-locality")
        self.assertEqual(p_unknown["rank"], 2)

    def test_19_empty_and_pattern_mismatch(self):
        """19. Empty input and pattern mismatch validation reasons."""
        val_empty = validate("", "DE")
        self.assertFalse(val_empty["valid"])
        self.assertEqual(val_empty["reason"], "empty")

        val_mismatch = validate("INVALIDCODE!!!", "DE")
        self.assertFalse(val_mismatch["valid"])
        self.assertEqual(val_mismatch["reason"], "pattern-mismatch")

    def test_20_coverage_method(self):
        """20. Directory coverage queries."""
        cov_all = self.directory.coverage()
        self.assertIn("rows", cov_all)
        self.assertIn("countries", cov_all)

        cov_de = self.directory.coverage("DE")
        self.assertGreater(cov_de["rows"], 0)

    def test_21_parse_free_text(self):
        """21. parse() extracts postcode and country hints from free text."""
        r_de = parse("D-80331 München")
        self.assertEqual(r_de["code"], "80331")
        self.assertEqual(r_de["countryHint"], "DE")
        self.assertEqual(r_de["hintSource"], "prefix")
        self.assertEqual(r_de["rest"], "München")

        r_au = parse("Sydney NSW 2000")
        self.assertEqual(r_au["code"], "2000")
        self.assertEqual(r_au["countryHint"], "AU")
        self.assertEqual(r_au["rest"], "Sydney")

        r_gb = parse("London SW1A 1AA")
        self.assertEqual(r_gb["code"], "SW1A 1AA")
        self.assertEqual(r_gb["countryHint"], "GB")

        r_us = parse("Beverly Hills CA 90210-1234")
        self.assertEqual(r_us["code"], "90210-1234")
        self.assertEqual(r_us["countryHint"], "US")

        r_none = parse("no postcode here")
        self.assertEqual(r_none["code"], "")

    def test_22_bulk_recipient_and_military_mail_filtering(self):
        """22. DE bulk recipients yield and US military mail is excluded in nearest()."""
        self.assertTrue(is_bulk_recipient({"country": "DE", "accuracy": 0, "place": "Finanzamt Berlin"}))
        self.assertTrue(is_bulk_recipient({"country": "DE", "accuracy": 0, "place": "Stadtsparkasse München"}))
        self.assertFalse(is_bulk_recipient({"country": "DE", "accuracy": 4, "place": "Finanzamt Berlin"}))
        self.assertFalse(is_bulk_recipient({"country": "DE", "accuracy": 0, "place": "Kleinhausen"}))
        self.assertTrue(is_military_mail({"country": "US", "place": "APO AE"}))
        self.assertFalse(is_military_mail({"country": "US", "place": "Beverly Hills"}))

        # Finanzamt Berlin (10891) is at exact (52.5320, 13.3845), 10115 Berlin is 0.03 km away.
        res = self.directory.nearest(52.5320, 13.3845)
        self.assertEqual(res["status"], "ok")
        self.assertEqual(res["matches"][0]["code"], "10115")

        # US military mail rows in a custom DB must never be returned by nearest()
        with tempfile.NamedTemporaryFile(suffix=".sqlite", delete=False) as f:
            temp_db = f.name
        try:
            conn = sqlite3.connect(temp_db)
            conn.execute("CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);")
            conn.execute("""CREATE TABLE postal (
                country TEXT NOT NULL, code TEXT NOT NULL, normalized TEXT NOT NULL,
                place TEXT NOT NULL, region TEXT NOT NULL DEFAULT '', district TEXT NOT NULL DEFAULT '',
                lat REAL, lng REAL, accuracy INTEGER NOT NULL DEFAULT 0,
                source TEXT NOT NULL, precision TEXT NOT NULL DEFAULT 'postcode-area'
            );""")
            conn.execute(
                "INSERT INTO postal VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                ("US", "09012", "09012", "APO AE", "Armed Forces Europe", "", 49.44, 7.60, 4, "geonames-postal", "postcode-area"),
            )
            conn.commit()
            conn.close()
            with PostcodeDirectory(path=temp_db) as d:
                r = d.nearest(49.44, 7.60)
                self.assertEqual(r["status"], "not_found")
        finally:
            if os.path.exists(temp_db):
                os.unlink(temp_db)

    def test_23_cli_comma_reverse_parse_and_leading_json(self):
        """23. CLI supports comma coords, reverse alias, parse, and --json before command."""
        p1 = subprocess.run(
            [sys.executable, "-m", "shadojus_postcodes", "--json", "reverse", "48.8566,2.3522"],
            capture_output=True, text=True, cwd=str(PYTHON_DIR),
        )
        self.assertEqual(p1.returncode, 0, p1.stderr)
        self.assertEqual(json.loads(p1.stdout)["matches"][0]["country"], "FR")

        p2 = subprocess.run(
            [sys.executable, "-m", "shadojus_postcodes", "parse", "D-80331 München", "--json"],
            capture_output=True, text=True, cwd=str(PYTHON_DIR),
        )
        self.assertEqual(p2.returncode, 0, p2.stderr)
        self.assertEqual(json.loads(p2.stdout)["countryHint"], "DE")

    def test_24_crown_dependency_guernsey_maps_to_gg_not_gy(self):
        """24. GeoNames GB-stored GY postcodes belong to Guernsey (GG), not Guyana (GY)."""
        with tempfile.NamedTemporaryFile(suffix=".sqlite", delete=False) as f:
            temp_db = f.name
        try:
            conn = sqlite3.connect(temp_db)
            conn.execute("CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);")
            conn.execute("""CREATE TABLE postal (
                country TEXT NOT NULL, code TEXT NOT NULL, normalized TEXT NOT NULL,
                place TEXT NOT NULL, region TEXT NOT NULL DEFAULT '', district TEXT NOT NULL DEFAULT '',
                lat REAL, lng REAL, accuracy INTEGER NOT NULL DEFAULT 0,
                source TEXT NOT NULL, precision TEXT NOT NULL DEFAULT 'postcode-area'
            );""")
            conn.execute(
                "INSERT INTO postal VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                ("GB", "GY1 1AA", "GY11AA", "St Peter Port", "Guernsey", "", 49.4555, -2.5368, 6, "geonames-postal", "postcode-area"),
            )
            conn.commit()
            conn.close()

            with PostcodeDirectory(path=temp_db) as d:
                by_gg = d.search("GY1 1AA", country="GG")
                self.assertEqual(by_gg["status"], "ok")
                self.assertEqual(by_gg["matches"][0]["country"], "GG")
                self.assertEqual(by_gg["matches"][0]["countryName"], "Guernsey")

                unfiltered = d.search("GY1 1AA")
                self.assertEqual(unfiltered["matches"][0]["country"], "GG")

                near_gg = d.nearest(49.4555, -2.5368, country="GG")
                self.assertEqual(near_gg["status"], "ok")
                self.assertEqual(near_gg["matches"][0]["country"], "GG")
        finally:
            if os.path.exists(temp_db):
                os.unlink(temp_db)

    def test_25_cli_validate_resolves_country_names_and_aliases(self):
        """25. CLI validate accepts country names and aliases like the Node CLI."""
        proc = subprocess.run(
            [sys.executable, "-m", "shadojus_postcodes", "validate", "K1A 0B1", "Canada", "--json"],
            capture_output=True, text=True, cwd=str(PYTHON_DIR),
        )
        self.assertEqual(proc.returncode, 0, f"CLI stderr: {proc.stderr}, stdout: {proc.stdout}")
        data = json.loads(proc.stdout)
        self.assertTrue(data["valid"])
        self.assertEqual(data["country"], "CA")

    def test_26_parse_matches_js_country_format_detectors(self):
        """26. parse() detects GH, BN, KZ, IR, KY, LC, and MS formats like src/grammar.mjs."""
        cases = [
            ("GA-183-8164", "GA-183-8164", "GH"),
            ("KA1131", "KA1131", "BN"),
            ("Z05H9K3", "Z05H9K3", "KZ"),
            ("13145-13555", "13145-13555", "IR"),
            ("KY1-1001", "KY1-1001", "KY"),
            ("LC04 101", "LC04 101", "LC"),
            ("MSR 1110", "MSR 1110", "MS"),
        ]
        for raw, expected_code, expected_cc in cases:
            res = parse(raw)
            self.assertEqual(res["code"], expected_code, raw)
            self.assertEqual(res["countryHint"], expected_cc, raw)
            self.assertFalse(res["weak"], raw)


if __name__ == "__main__":
    unittest.main()
