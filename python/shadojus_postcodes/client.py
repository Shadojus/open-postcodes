"""Core postcode grammar and directory client."""

import json
import math
import os
import pathlib
import re
import sqlite3
import unicodedata

DATA_DIR = pathlib.Path(__file__).resolve().parent / "data"
GRAMMAR_FILE = DATA_DIR / "grammar.json"
SEED_FILE = DATA_DIR / "seed.json"

with open(GRAMMAR_FILE, "r", encoding="utf-8") as f:
    _GRAMMAR = json.load(f)

with open(SEED_FILE, "r", encoding="utf-8") as f:
    _SEED = json.load(f)

VERSION = "1.0.0"
NO_POSTAL_SYSTEM = tuple(_GRAMMAR.get("noPostalSystem", []))
POSTAL_PARENT = dict(_GRAMMAR.get("postalParent", {}))
STORED_PREFIX = dict(_GRAMMAR.get("storedPrefix", {}))
_STORED_PREFIX = STORED_PREFIX
GB_AREAS = frozenset(_GRAMMAR.get("gbAreas", []))
_GB_AREAS = GB_AREAS
MT_LOCALITIES = tuple(_GRAMMAR.get("mtLocalities", []))
_PRECISION = dict(_GRAMMAR.get("precision", {}))
COUNTRIES = tuple(_GRAMMAR.get("countries", []))

# Pre-compile formats regexes
_FORMATS = {}
for cc, entry in _GRAMMAR.get("formats", {}).items():
    item = dict(entry)
    item["full_compiled"] = [re.compile(f"^(?:{src})$") for src in entry.get("full", [])]
    item["partial_compiled"] = [(kind, re.compile(f"^(?:{src})$")) for kind, src in entry.get("partial", [])]
    item["extended_compiled"] = [(kind, re.compile(f"^(?:{src})$")) for kind, src in entry.get("extended", [])]
    _FORMATS[cc] = item

_CHILDREN = {}
for child, parent in POSTAL_PARENT.items():
    _CHILDREN.setdefault(parent, []).append(child)


def _slim(value):
    s = str(value or "")
    s = unicodedata.normalize("NFKD", s).lower().replace("ß", "ss").replace("&", "and")
    s = "".join(c for c in s if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]", "", s)


_ALIASES = {}
_NAMES = {}
for entry in COUNTRIES:
    c_code = entry["code"]
    c_name = entry["name"]
    _NAMES[c_code] = c_name
    k = _slim(c_code)
    if k and k not in _ALIASES:
        _ALIASES[k] = c_code
    k = _slim(c_name)
    if k and k not in _ALIASES:
        _ALIASES[k] = c_code
    for alias in entry.get("aliases", []):
        k = _slim(alias)
        if k and k not in _ALIASES:
            _ALIASES[k] = c_code


def country_code(value):
    """Resolve ISO country code case- and accent-insensitively from code, name, or alias."""
    return _ALIASES.get(_slim(value), "")


countryCode = country_code


def country_name(value):
    """Return English country name for code, name, or alias."""
    cc = country_code(value)
    return _NAMES.get(cc, "")


countryName = country_name


def parent_of(cc):
    """Return postal parent territory code if shared, or empty string."""
    return POSTAL_PARENT.get(str(cc or "").strip().upper(), "")


parentOf = parent_of


def family(cc):
    """Return [cc, ...children] sharing the postal system."""
    code = str(cc or "").strip().upper()
    if not code:
        return []
    return [code] + list(_CHILDREN.get(code, []))


def family_of(cc):
    """Return parent code or code itself."""
    return parent_of(cc) or str(cc or "").strip().upper()


familyOf = family_of


def normalise(code):
    """Normalise postcode: NFKC, stripped, uppercase, whitespace and dashes removed."""
    s = unicodedata.normalize("NFKC", str(code or "")).strip().upper()
    return re.sub(r"[\s\-\u2010-\u2014]+", "", s)


normalize = normalise


def spelled(code):
    """Spelled format: NFKC, stripped, uppercase, single spaces, dashes collapsed."""
    s = unicodedata.normalize("NFKC", str(code or "")).strip().upper()
    s = re.sub(r"[\u2010-\u2014]", "-", s)
    s = re.sub(r"\s*-\s*", "-", s)
    s = re.sub(r"\s+", " ", s)
    return s


def form_of(code, cc, strict=False):
    """Determine format kind ('full', extended/partial kind, or '')."""
    country = str(cc or "").strip().upper()
    f = _FORMATS.get(country)
    if not f or f.get("system") == "none":
        return ""
    compact = normalise(code)
    sp = spelled(code)
    forms = [sp] if strict else [sp, compact]
    stored = normalise(f.get("stored", ""))
    if stored and compact.startswith(stored) and len(compact) > len(stored):
        forms.append(compact[len(stored):])

    if family_of(country) == "GB":
        if re.match(r"^[A-Z]{1,2}\d", compact) and not compact.startswith("GIR"):
            m = re.match(r"^[A-Z]{1,2}", compact)
            if not m or m.group(0) not in _GB_AREAS:
                return ""

    for r in f.get("full_compiled", []):
        for form in forms:
            if r.search(form):
                return "full"

    for kind, r in f.get("extended_compiled", []):
        for form in forms:
            if r.search(form):
                return kind

    for kind, r in f.get("partial_compiled", []):
        for form in forms:
            if r.search(form):
                return kind

    return ""


formOf = form_of


def plausible(code, cc):
    """Return True if the code matches full, extended, or partial grammar."""
    return bool(form_of(code, cc))


def keys_for(code, cc):
    """Return exact, stored-prefix and fallback keys for database lookups."""
    country = str(cc or "").strip().upper()
    f = _FORMATS.get(country)
    s = spelled(code)
    n = normalise(code)
    out = []
    seen = set()

    def add(key, match, kind="", to=""):
        k = normalise(key)
        if not k or k in seen:
            return
        seen.add(k)
        out.append({"key": k, "match": match, "kind": kind, "to": spelled(to or key) if match == "fallback" else ""})

    if not n:
        return out
    add(n, "exact")
    if not f or f.get("system") == "none":
        return out

    stored = normalise(f.get("stored", ""))
    if stored and not n.startswith(stored):
        add(stored + n, "stored-prefix")

    fam = family_of(country)

    def fallback(key, kind, to=""):
        add(key, "fallback", kind, to or key)

    if fam == "US" and re.match(r"^\d{9}$", n):
        fallback(n[:5], "zip+4")
    if country == "IE":
        m = re.match(r"^(D6W|[AC-FHKNPRTV-Y]\d{2}) ?[AC-FHKNPRTV-Y0-9]{4}$", s)
        if m:
            fallback(m.group(1), "eircode-routing-key")
    if country == "BR" and re.match(r"^\d{8}$", n):
        for k in range(7, 1, -1):
            key = n[:k].ljust(8, "0")
            if key != n:
                fallback(key, "cep-prefix", f"{key[:5]}-{key[5:]}")
    if country == "AR":
        m = re.match(r"^[A-HJ-NP-Z](\d{4})[A-Z]{3}$", n)
        if m:
            fallback(m.group(1), "cpa-4")
    if country == "GH":
        m = re.match(r"^([A-Z]{2})-?(\d{3,4})-(\d{4})$", s)
        if m:
            fallback(f"{m.group(1)}{m.group(2)}", "gh-postcode", f"{m.group(1)}-{m.group(2)}")
    if country == "CN" and re.match(r"^\d{6}$", n):
        if not n.endswith("00"):
            fallback(f"{n[:4]}00", "cn-area")
        if not n.endswith("0000"):
            fallback(f"{n[:2]}0000", "cn-area")
    if country == "TW" and re.match(r"^\d{5,6}$", n):
        fallback(n[:3], "tw-district")
    if country == "CL" and re.match(r"^\d{7}$", n) and not n.endswith("0000"):
        fallback(f"{n[:3]}0000", "cl-area")
    if country == "MT":
        m = re.match(r"^([A-Z]{3}) ?\d{4}$", s)
        if m:
            fallback(m.group(1), "mt-locality")
    if fam == "FR":
        m = re.match(r"^(\d{5}) ?CEDEX(?: ?(\d{1,2}))?$", s)
        if m:
            if m.group(2):
                alt = f"0{m.group(2)}" if len(m.group(2)) == 1 else m.group(2).lstrip("0")
                add(f"{m.group(1)}CEDEX{alt}", "exact")
                fallback(f"{m.group(1)}CEDEX", "cedex-base", f"{m.group(1)} CEDEX")
            fallback(m.group(1), "cedex-base")
    if fam == "GB":
        m = re.match(r"^([A-Z]{1,2}\d[A-Z\d]?) ?(\d)([A-Z]{2})?$", s)
        if m and (m.group(3) or " " in s):
            if m.group(3):
                fallback(f"{m.group(1)}{m.group(2)}", "gb-sector", f"{m.group(1)} {m.group(2)}")
            fallback(m.group(1), "gb-district")
    if country == "CA":
        m = re.match(r"^([A-Z]\d[A-Z]) ?\d[A-Z]\d$", s)
        if m:
            fallback(m.group(1), "ca-fsa")
    if country == "NL":
        m = re.match(r"^(\d{4}) ?[A-Z]{2}$", s)
        if m:
            fallback(m.group(1), "nl-pc4")
    if country == "PT" and re.match(r"^\d{7}$", n):
        fallback(n[:4], "pt-cp4")

    return out


keysFor = keys_for


def validate(code, cc):
    """Validate postcode against country grammar."""
    country = str(cc or "").strip().upper()
    f = _FORMATS.get(country)
    base = {
        "input": str(code or ""),
        "country": country,
        "normalized": normalise(code),
        "spelled": spelled(code),
    }
    if not f:
        return {
            **base,
            "valid": False,
            "plausible": False,
            "system": "unknown",
            "parent": "",
            "form": "",
            "reason": "unknown-country",
        }
    parent = parent_of(country)
    if f.get("system") == "none":
        return {
            **base,
            "valid": False,
            "plausible": False,
            "system": "none",
            "parent": parent,
            "form": "",
            "reason": "no-postal-system",
        }
    if not base["normalized"]:
        return {
            **base,
            "valid": False,
            "plausible": False,
            "system": f.get("system", "own"),
            "parent": parent,
            "form": "",
            "reason": "empty",
        }
    form = form_of(code, country)
    partial_kinds = [k for k, _ in f.get("partial", [])]
    is_partial = bool(form and form in partial_kinds)
    valid = bool(form and not is_partial)
    plausible_val = bool(form)
    if valid:
        reason = ""
    elif is_partial:
        reason = "partial-code"
    else:
        reason = "pattern-mismatch"
    return {
        **base,
        "valid": valid,
        "plausible": plausible_val,
        "system": f.get("system", "own"),
        "parent": parent,
        "form": form,
        "reason": reason,
    }


def precision_of(value):
    """Rank and note of any precision value."""
    key = str(value or "postcode-area")
    if key in _PRECISION:
        return dict(_PRECISION[key])
    if re.search(r"legacy|former|historic", key):
        return dict(_PRECISION["legacy-postcode"])
    if re.search(r"special|unique|large-user|bulk", key):
        return dict(_PRECISION["postcode-special-use"])
    if re.search(r"wide", key):
        return dict(_PRECISION["postcode-wide-area"])
    if re.search(r"zone", key):
        return dict(_PRECISION["postcode-zone-centre"])
    if re.search(r"municipal|commune|county|admin", key):
        return dict(_PRECISION["municipality-centre"])
    if re.search(r"centre|center|locality|town|city|village", key):
        return dict(_PRECISION["locality-centre"])
    if re.search(r"sample", key):
        return dict(_PRECISION["postcode-address-sample"])
    if re.search(r"centroid|address|boundary", key):
        return dict(_PRECISION["postcode-address-centroid"])
    return {"rank": 3, "note": "approximate area"}


precisionOf = precision_of


def distance_km(lat1, lng1, lat2, lng2):
    """Great-circle distance between two points in km."""
    r = math.pi / 180.0
    x = math.sin((lat2 - lat1) * r / 2.0)
    y = math.sin((lng2 - lng1) * r / 2.0)
    return 12742.0 * math.asin(min(1.0, math.sqrt(x * x + math.cos(lat1 * r) * math.cos(lat2 * r) * y * y)))


def _crown_country(row):
    if row.get("country") == "GB":
        code_norm = row.get("normalized") or normalise(row.get("code", ""))
        if re.match(r"^(?:GY|JE|IM)\d", code_norm):
            row = dict(row)
            row["country"] = code_norm[:2]
    return row


def _format_match(row):
    p = precision_of(row.get("precision", ""))
    return {
        "country": row["country"],
        "code": row["code"],
        "place": row.get("place", ""),
        "region": row.get("region", ""),
        "district": row.get("district", ""),
        "lat": row.get("lat"),
        "lng": row.get("lng"),
        "accuracy": row.get("accuracy", 0),
        "precision": row.get("precision", "postcode-area"),
        "source": row.get("source", ""),
        "countryName": country_name(row["country"]),
        "precisionNote": p.get("note", ""),
    }


class PostcodeDirectory:
    """Directory client for local geocoding and reverse lookups."""

    def __init__(self, path=None):
        self._path = path
        self._conn = None
        self._is_sqlite = False
        if path is not None and (str(path).endswith(".sqlite") or str(path).endswith(".db")):
            abs_path = os.path.abspath(path)
            uri = pathlib.Path(abs_path).as_uri() + "?mode=ro"
            self._conn = sqlite3.connect(uri, uri=True)
            self._conn.row_factory = sqlite3.Row
            self._is_sqlite = True
        else:
            self._rows = list(_SEED.get("rows", []))

    def search(self, code, country="", limit=20):
        """Search postcode records by code and optional country."""
        entered = str(code or "").strip()
        if not entered:
            return {"status": "invalid_query", "query": "", "country": "", "matches": []}

        if country:
            cc = country_code(country)
            if not cc:
                return {"status": "country_unknown", "query": entered, "country": "", "matches": []}
            fam = family(cc)
        else:
            cc = ""
            fam = []

        norm = normalise(entered)
        candidate_keys = {norm}
        if cc:
            for k in keys_for(entered, cc):
                candidate_keys.add(k["key"])
        else:
            for stored_cc, prefix in _STORED_PREFIX.items():
                p_norm = normalise(prefix)
                if not norm.startswith(p_norm):
                    candidate_keys.add(p_norm + norm)

        cap = max(1, min(100, int(limit)))

        if self._is_sqlite:
            sql_countries = list(fam)
            if any(c in ("GG", "JE", "IM") for c in sql_countries) and "GB" not in sql_countries:
                sql_countries.append("GB")

            placeholders = ",".join("?" for _ in candidate_keys)
            params = list(candidate_keys)
            q = f"SELECT * FROM postal WHERE normalized IN ({placeholders})"
            if sql_countries:
                q += f" AND country IN ({','.join('?' for _ in sql_countries)})"
                params.extend(sql_countries)
            q += " ORDER BY accuracy DESC, place, region LIMIT ?"
            params.append(cap * 4)
            cursor = self._conn.execute(q, params)
            rows = [_crown_country(dict(r)) for r in cursor.fetchall()]
            if fam:
                rows = [r for r in rows if r["country"] in fam]
        else:
            rows = []
            for r in self._rows:
                row = _crown_country(r)
                if fam and row["country"] not in fam:
                    continue
                r_norm = row.get("normalized") or normalise(row["code"])
                if r_norm in candidate_keys:
                    rows.append(row)
            rows.sort(key=lambda r: (-r.get("accuracy", 0), r.get("country", ""), r.get("place", "")))

        matches = rows[:cap]
        return {
            "status": "ok" if matches else "not_found",
            "query": entered,
            "country": cc,
            "matches": [_format_match(r) for r in matches],
        }

    def nearest(self, lat, lng, country="", max_km=25.0):
        """Reverse geocoding: locate closest postcode point."""
        try:
            la = float(lat)
            lo = float(lng)
            if not (math.isfinite(la) and math.isfinite(lo) and -90 <= la <= 90 and -180 <= lo <= 180):
                return {"status": "invalid_query", "country": "", "matches": []}
        except (ValueError, TypeError):
            return {"status": "invalid_query", "country": "", "matches": []}

        if country:
            cc = country_code(country)
            if not cc:
                return {"status": "country_unknown", "country": "", "matches": []}
            fam = family(cc)
        else:
            cc = ""
            fam = []

        radius = float(max_km)

        if self._is_sqlite:
            sql_countries = list(fam)
            if any(c in ("GG", "JE", "IM") for c in sql_countries) and "GB" not in sql_countries:
                sql_countries.append("GB")
            q = "SELECT * FROM postal WHERE lat IS NOT NULL AND lng IS NOT NULL"
            params = []
            if sql_countries:
                q += f" AND country IN ({','.join('?' for _ in sql_countries)})"
                params.extend(sql_countries)
            cursor = self._conn.execute(q, params)
            raw_rows = [_crown_country(dict(r)) for r in cursor.fetchall()]
            if fam:
                raw_rows = [r for r in raw_rows if r["country"] in fam]
        else:
            raw_rows = []
            for r in self._rows:
                if r.get("lat") is not None and r.get("lng") is not None:
                    row = _crown_country(r)
                    if not fam or row["country"] in fam:
                        raw_rows.append(row)

        candidates = []
        for r in raw_rows:
            try:
                r_lat = float(r["lat"])
                r_lng = float(r["lng"])
            except (ValueError, TypeError):
                continue
            dist = distance_km(la, lo, r_lat, r_lng)
            if dist <= radius:
                candidates.append((dist, r))

        if not candidates:
            return {"status": "not_found", "country": cc, "matches": []}

        candidates.sort(key=lambda item: item[0])
        best_dist, best_row = candidates[0]
        m = _format_match(best_row)
        m["km"] = round(best_dist, 3)
        return {"status": "ok", "country": cc, "matches": [m]}

    def countries(self):
        """List all 250 countries with system, parent, and stored row count."""
        counts = {}
        if self._is_sqlite:
            cursor = self._conn.execute("SELECT country, normalized, code FROM postal")
            for r in cursor.fetchall():
                row = _crown_country(dict(r))
                c = row["country"]
                counts[c] = counts.get(c, 0) + 1
        else:
            for r in self._rows:
                row = _crown_country(r)
                c = row["country"]
                counts[c] = counts.get(c, 0) + 1

        out = []
        for c in COUNTRIES:
            code = c["code"]
            f = _FORMATS.get(code, {})
            system = f.get("system", "own")
            parent = parent_of(code)
            rows_count = counts.get(code, 0)
            cov = "no-postal-system" if system == "none" else ("sample" if rows_count > 0 else "not-loaded")
            out.append({
                "code": code,
                "name": c["name"],
                "aliases": list(c.get("aliases", [])),
                "system": system,
                "parent": parent,
                "rows": rows_count,
                "coverage": cov,
            })
        return out

    def coverage(self, country=""):
        """Return directory manifest or country coverage statistics."""
        if self._is_sqlite:
            row = self._conn.execute("SELECT value FROM metadata WHERE key = 'manifest'").fetchone()
            manifest = json.loads(row[0]) if row else {"version": 2, "mode": "sqlite", "rows": 0, "countries": {}}
        else:
            counts = {}
            for r in self._rows:
                row = _crown_country(r)
                c = row["country"]
                counts[c] = counts.get(c, 0) + 1
            countries_map = {}
            for code, cnt in counts.items():
                countries_map[code] = {"rows": cnt, "coverage": "sample"}
            for code in NO_POSTAL_SYSTEM:
                if code not in countries_map:
                    countries_map[code] = {"rows": 0, "coverage": "no-postal-system"}
            manifest = {
                "version": _SEED.get("version", 2),
                "builtAt": _SEED.get("builtAt", ""),
                "mode": "seed",
                "rows": len(self._rows),
                "countries": countries_map,
            }

        if country:
            cc = country_code(country)
            return manifest.get("countries", {}).get(cc, {"rows": 0, "coverage": "not-loaded", "country": cc})
        return manifest

    def close(self):
        """Close SQLite connection if open."""
        if self._conn:
            self._conn.close()
            self._conn = None

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        self.close()
