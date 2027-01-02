"""Core postcode grammar and directory client."""

import gzip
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
WORLD_GZ_FILE = DATA_DIR / "world-places-postcodes.json.gz"

with open(GRAMMAR_FILE, "r", encoding="utf-8") as f:
    _GRAMMAR = json.load(f)

with open(SEED_FILE, "r", encoding="utf-8") as f:
    _SEED = json.load(f)


def _load_world_rows():
    rows = list(_SEED.get("rows", []))
    if WORLD_GZ_FILE.is_file():
        with gzip.open(WORLD_GZ_FILE, "rt", encoding="utf-8") as gf:
            raw = json.load(gf)
        precs = raw.get("precisions") or ["postcode-area"]
        srcs = raw.get("sources") or ["geonames-postal"]
        for t in raw.get("rows", []):
            rows.append({
                "country": t[0],
                "code": t[1] or "",
                "place": t[2] or "",
                "region": t[3] or "",
                "district": t[4] or "",
                "lat": t[5],
                "lng": t[6],
                "accuracy": t[7] or 0,
                "precision": precs[t[8]] if t[8] < len(precs) else "locality-centre",
                "source": srcs[t[9]] if t[9] < len(srcs) else "geonames-cities",
            })
    return rows


_ALL_BUNDLED_ROWS = None


def _get_bundled_rows():
    global _ALL_BUNDLED_ROWS
    if _ALL_BUNDLED_ROWS is None:
        _ALL_BUNDLED_ROWS = _load_world_rows()
    return _ALL_BUNDLED_ROWS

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


_CROWN_DEPENDENCIES = {"GY": "GG", "JE": "JE", "IM": "IM"}


def _crown_country(row):
    if row.get("country") == "GB":
        code_norm = row.get("normalized") or normalise(row.get("code", ""))
        if re.match(r"^(?:GY|JE|IM)\d", code_norm):
            row = dict(row)
            row["country"] = _CROWN_DEPENDENCIES[code_norm[:2]]
    return row


_MILITARY_MAIL_RE = re.compile(r"^[ADF]PO A[AEP]$")


def is_military_mail(row):
    """US military mail (APO/FPO/DPO AA|AE|AP) is a routing label, not a place."""
    if not isinstance(row, dict) or row.get("country") != "US":
        return False
    return bool(_MILITARY_MAIL_RE.match(str(row.get("place") or "").strip()))


isMilitaryMail = is_military_mail

_ORGANISATION_RE = re.compile(
    r"(?<![^\W_])(?:gmbh|mbh|ag|kg|kgaa|ohg|gbr|se|eg|e\.\s?v|co|ltd|inc|"
    r"agentur|finanzamt|amtsgericht|landgericht|landratsamt|stadtverwaltung|"
    r"gemeindeverwaltung|kreisverwaltung|verwaltung|rathaus|versorgungsamt|"
    r"zollamt|hauptzollamt|klinikum|krankenhaus|sparkasse|kreissparkasse|"
    r"volksbank|bank|versicherung|krankenkasse|aok|ikk|bkk|telekom|"
    r"deutsche post|zustellstützpunkt|filiale|verlag|postfach|handelskammer|"
    r"handwerkskammer|justizvollzugsanstalt|bundesamt|landesamt|ministerium|"
    r"steuerberater|rechtsanwalt|rechtsanwälte|universität|hochschule|team|"
    r"stadt|radio|rundfunk|fernsehen|jobcenter|arbeitsagentur|bundesagentur|"
    r"inkasso|lotto|versand|logistik|kaufhaus|warenhaus|bausparkasse|"
    r"landesbank|girozentrale|barmer|dak|techniker)(?![^\W_])",
    re.IGNORECASE | re.UNICODE,
)
_OFFICE_WORD_RE = re.compile(
    r"(?:amt|ämter|gericht|kasse|klinik|kliniken|klinikum|hospital|"
    r"versicherung|versicherungen|versicherungsanstalt|bibliothek|bücherei|"
    r"institut|ministerium|staatsminister|werke|anwaltschaft|knappschaft|"
    r"genossenschaft|gemeinschaft|präsidium|regierung|vertretung|"
    r"generalvikariat|kirchenrat|landeskirchenstelle|theater|airways|reisen|"
    r"shop|service|services|systems|club)(?![^\W_])",
    re.IGNORECASE | re.UNICODE,
)


def _is_firm_form(name):
    stripped = re.sub(r"[A-ZÄÖÜ][a-zäöüß]+", "", name)
    if re.search(r"[A-ZÄÖÜ]{3,}", stripped):
        return True
    if re.search(r"[\d&+]", name):
        return True
    if any(ch.isalpha() for ch in name) and name == name.lower():
        return True
    return False


def is_bulk_recipient(row):
    """German bulk recipient: accuracy 0 and a firm/office name. Yields to real places in nearest()."""
    if not isinstance(row, dict) or row.get("country") != "DE" or int(row.get("accuracy") or 0):
        return False
    name = str(row.get("place") or "").strip()
    return bool(_ORGANISATION_RE.search(name) or _OFFICE_WORD_RE.search(name) or _is_firm_form(name))


isBulkRecipient = is_bulk_recipient


# ── Free-text parse() ────────────────────────────────────────────────────────

_PREFIXES = {}


def _add_prefix(prefix, items):
    cur = _PREFIXES.setdefault(prefix, [])
    for cc in (items if isinstance(items, (list, tuple)) else [items]):
        if cc not in cur:
            cur.append(cc)


for _cc in _FORMATS:
    _add_prefix(_cc, _cc)

for _pfx, _lst in {
    "D": "DE", "A": "AT", "F": "FR", "I": "IT", "B": "BE", "L": "LU", "E": "ES", "P": "PT",
    "S": "SE", "N": "NO", "FIN": "FI", "H": "HU", "SLO": "SI", "IRL": "IE", "EST": "EE",
    "USA": "US", "CDN": "CA", "AUS": "AU", "FL": "LI", "RSM": "SM", "V": "VA", "AND": "AD",
    "M": "MT", "SRB": "RS", "MNE": "ME", "BIH": "BA", "NMK": "MK", "RUS": "RU", "UK": "GB",
    "GBZ": "GI", "GBG": "GG", "GBJ": "JE", "GBM": "IM", "J": "JP", "IND": "IN", "MEX": "MX",
    "RA": "AR", "RCH": "CL", "ET": ["EG", "ET"], "CL": ["CL", "LK"],
    "DEU": "DE", "AUT": "AT", "CHE": "CH", "FRA": "FR", "ITA": "IT", "ESP": "ES", "PRT": "PT",
    "NLD": "NL", "BEL": "BE", "LUX": "LU", "POL": "PL", "CZE": "CZ", "DNK": "DK", "SWE": "SE",
    "NOR": "NO", "HUN": "HU", "SVK": "SK", "SVN": "SI", "HRV": "HR", "GRC": "GR", "LVA": "LV",
    "LTU": "LT", "GBR": "GB", "CAN": "CA", "NZL": "NZ", "JPN": "JP", "BRA": "BR", "ARG": "AR",
    "CHN": "CN", "ROU": "RO", "BGR": "BG", "UKR": "UA", "TUR": "TR", "ISL": "IS", "MLT": "MT",
    "CYP": "CY",
}.items():
    _add_prefix(_pfx, _lst)

_US_STATES = frozenset(
    "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH "
    "NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split()
)
_AU_STATES = {
    "NSW": [(1000, 2599), (2619, 2899), (2921, 2999)],
    "ACT": [(200, 299), (2600, 2618), (2900, 2920)],
    "VIC": [(3000, 3999), (8000, 8999)],
    "QLD": [(4000, 4999), (9000, 9999)],
    "SA": [(5000, 5999)],
    "WA": [(6000, 6999)],
    "TAS": [(7000, 7999)],
    "NT": [(800, 999)],
}
_CA_PROVINCES = {
    "NL": "A", "NS": "B", "PE": "C", "NB": "E", "QC": "GHJ", "ON": "KLMNP",
    "MB": "R", "SK": "S", "AB": "T", "BC": "V", "NT": "X", "NU": "X", "YT": "Y",
}
_BM_AREAS = frozenset("CR DD DV FL GE HM HS MA PG SB SN WK".split())
_MT_SET = frozenset(MT_LOCALITIES)
_CONNECTORS = frozenset(
    "de del la las los el di da du des of von van am an im in bei le les".split()
)
_POSTAL_LABELS = frozenset(
    "plz postleitzahl postcode postalcode zip zipcode cp cep npa cap pc tk psc".split()
)
_STOP = frozenset(
    "a an and at by for from in near of on or the to with am auf aus bei das dem den der des "
    "die ein eine im mit nahe und von vom zu zum zur plz postleitzahl postcode zip cp cep de "
    "la le les du en el los del di da van het een et y e".split()
)

_DASH = r"[-\u2010-\u2014]"
_B_BEFORE = r"(?<![^\W_])"
_B_AFTER = r"(?![^\W_])"
_D_BEFORE = rf"(?<!\d)(?<!\d{_DASH})"
_D_AFTER = rf"(?!{_DASH}?\d)"
_OVERSEAS = r"FIQQ|SIQQ|BBND|PCRN|TKCA|STHL|ASCN|TDCU"

_DETECTORS = [
    {"cls": "distinct", "shape": "full", "re": re.compile(rf"{_B_BEFORE}(?:{_OVERSEAS}) ?1ZZ{_B_AFTER}", re.I | re.U)},
    {"cls": "distinct", "shape": "extended", "kind": "eircode", "re": re.compile(rf"{_B_BEFORE}(?:D6W|[AC-FHKNPRTV-Y]\d{{2}}) ?(?=[AC-FHKNPRTV-Y0-9]{{0,3}}[AC-FHKNPRTV-Y])[AC-FHKNPRTV-Y0-9]{{4}}{_B_AFTER}", re.I | re.U)},
    {"cls": "distinct", "shape": "full", "re": re.compile(rf"{_B_BEFORE}[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPR-TV-Z] ?\d[ABCEGHJ-NPR-TV-Z]\d{_B_AFTER}", re.I | re.U)},
    {"cls": "distinct", "shape": "full", "gb": True, "re": re.compile(rf"{_B_BEFORE}(?:GIR ?0AA|([A-Z]{{1,2}})\d[A-Z\d]? ?\d[A-Z]{{2}}){_B_AFTER}", re.I | re.U)},
    {"cls": "distinct", "shape": "extended", "kind": "cpa", "re": re.compile(rf"{_B_BEFORE}[A-HJ-NP-Z]\d{{4}}[A-Z]{{3}}{_B_AFTER}", re.I | re.U)},
    {"cls": "distinct", "shape": "extended", "kind": "mt-full", "mt": True, "re": re.compile(rf"{_B_BEFORE}([A-Z]{{3}}) ?\d{{4}}{_B_AFTER}", re.I | re.U)},
    {"cls": "distinct", "shape": "full", "nl": True, "re": re.compile(rf"{_B_BEFORE}\d{{4}} ?([A-Z]{{2}}){_B_AFTER}", re.I | re.U)},
    {"cls": "distinct", "shape": "full", "glued": True, "re": re.compile(rf"{_B_BEFORE}(?:(AD|HT|LV|MD|AZ|AI|L)(?: ?{_DASH} ?| )?(\d{{3,4}})|(BB|VG)(\d{{4,5}})|NRU ?68){_B_AFTER}", re.I | re.U)},
    {"cls": "distinct", "shape": "full", "hint": "GH", "upper": True, "notPrefixed": True, "soft": True, "re": re.compile(rf"{_B_BEFORE}([ABCEGNUVWX][A-Z]){_DASH}(\d{{3,4}})(?:{_DASH}\d{{4}})?{_B_AFTER}", re.U)},
    {"cls": "distinct", "shape": "full", "hint": "BN", "upper": True, "notPrefixed": True, "spaced": ("BN",), "soft": True, "re": re.compile(rf"{_B_BEFORE}(B[A-U]|K[A-D]|P[A-E]|T[A-H])( ?\d{{4}}){_B_AFTER}", re.U)},
    {"cls": "distinct", "shape": "full", "hint": "KZ", "upper": True, "soft": True, "re": re.compile(rf"{_B_BEFORE}[A-Z]\d{{2}}[A-Z]\d[A-Z]\d{_B_AFTER}", re.U)},
    {"cls": "distinct", "shape": "full", "hint": "IR", "soft": True, "re": re.compile(rf"{_D_BEFORE}[13-9]{{5}}{_DASH}\d{{5}}{_D_AFTER}", re.U)},
    {"cls": "distinct", "shape": "full", "hint": "KY", "re": re.compile(rf"{_B_BEFORE}KY\d{_DASH}\d{{4}}{_B_AFTER}", re.I | re.U)},
    {"cls": "distinct", "shape": "full", "hint": "LC", "re": re.compile(rf"{_B_BEFORE}LC\d{{2}} ?\d{{3}}{_B_AFTER}", re.I | re.U)},
    {"cls": "distinct", "shape": "full", "hint": "MS", "re": re.compile(rf"{_B_BEFORE}MSR ?1[1-3]\d0{_B_AFTER}", re.I | re.U)},
    {"cls": "distinct", "shape": "extended", "kind": "zip+4", "re": re.compile(rf"{_D_BEFORE}\d{{5}}{_DASH}\d{{4}}{_D_AFTER}", re.U)},
    {"cls": "distinct", "shape": "full", "re": re.compile(rf"{_D_BEFORE}(?:\d{{2}}{_DASH}\d{{3}}|\d{{3}}{_DASH}\d{{4}}|\d{{4}}{_DASH}\d{{3}}|\d{{5}}{_DASH}\d{{3}}){_D_AFTER}", re.U)},
    {"cls": "distinct", "shape": "full", "re": re.compile(r"(?<!\d)(?<!\d-)\d{3} \d{2}(?![ -]?\d)", re.U)},
    {"cls": "distinct", "shape": "digits", "cedex": True, "re": re.compile(rf"{_D_BEFORE}\d{{5,9}}{_D_AFTER}", re.U)},
    {"cls": "short", "shape": "digits", "re": re.compile(rf"{_D_BEFORE}\d{{3,4}}{_D_AFTER}", re.U)},
    {"cls": "partial", "shape": "partial", "re": re.compile(rf"{_B_BEFORE}([A-Z]{{1,3}})(\d[A-Z\d]?|\d{{2}})?(?: (\d{{1,2}}|[A-Z]{{2}}))?{_B_AFTER}", re.I | re.U)},
]

_CEDEX_AFTER_RE = re.compile(r"^((?:[\s,]+[^\W\d_'\u2019-]+){0,3}?)[\s,]*(cedex)(?:[\s]*(\d{1,2}))?(?![^\W_])", re.I | re.U)
_PREFIX_BEFORE_RE = re.compile(rf"(^|[\s,;(\u00B7|/])([A-Za-z]{{1,3}})(\s*{_DASH}\s*|\s+)$", re.U)
_REGION_BEFORE_RE = re.compile(r"(^|[\s,;(\u00B7|/])([A-Z]{2,3})(\s+)$", re.U)
_TOKEN_RE = re.compile(r'[^\s,;:/()\[\]{}"\u201C\u201D\u201E\u00AB\u00BB!?\u00B7|]+', re.U)


def _place_text(value):
    s = unicodedata.normalize("NFKD", str(value or "")).lower().replace("ß", "ss")
    s = "".join(c for c in s if not unicodedata.combining(c))
    return [p for p in re.split(r"[^\w]+", s) if p]


def _partial_kind(text):
    s = spelled(text)
    if s in _MT_SET:
        return "mt-locality"
    m = re.match(r"^([A-Z]{2}) ?(\d{2}|[A-Z]{2})$", s)
    if m and m.group(1) in _BM_AREAS:
        return "bm"
    if re.match(r"^(?:D6W|[AC-FHKNPRTV-Y]\d{2})$", s):
        return "ie-routing-key"
    if re.match(r"^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPR-TV-Z]$", s):
        return "ca-fsa"
    m = re.match(r"^([A-Z]{1,2})\d[A-Z\d]?( \d)?$", s)
    if m and m.group(1) in _GB_AREAS:
        return "gb-sector" if m.group(2) else "gb-district"
    return ""


def _region_countries(abbr, code):
    out = []
    n = normalise(code)
    if abbr in _US_STATES and plausible(code, "US"):
        out.append("US")
    if abbr in _AU_STATES and re.match(r"^\d{3,4}$", n):
        num = int(n)
        if any(lo <= num <= hi for lo, hi in _AU_STATES[abbr]):
            out.append("AU")
    if abbr in _CA_PROVINCES and plausible(code, "CA") and n and n[0] in _CA_PROVINCES[abbr]:
        out.append("CA")
    return out


def _blank(text, ranges):
    chars = list(text)
    for s, e in ranges:
        for idx in range(max(0, s), min(len(chars), e)):
            chars[idx] = " "
    return "".join(chars)


def _prefixed_reading(text, at, letters):
    lst = _PREFIXES.get(str(letters).upper(), [])
    if not lst:
        return False
    m = re.match(r"^[\dA-Za-z -]{1,12}", text[at:])
    tail = m.group(0) if m else ""
    for n in range(len(tail), 0, -1):
        piece = tail[:n].strip()
        if piece and any(plausible(piece, cc) for cc in lst):
            return True
    return False


def _tokens(text):
    return [{"start": m.start(), "end": m.end(), "text": m.group(0)} for m in _TOKEN_RE.finditer(text)]


def parse(raw):
    """Extract a postcode and country hint from free text (e.g. 'D-80331 München', 'Sydney NSW 2000')."""
    text = unicodedata.normalize("NFKC", str(raw or "")).strip()[:80]
    result = {
        "raw": text, "code": "", "codes": [], "hints": [], "countryHint": "",
        "hintSource": "", "placeWords": [], "weak": False, "shape": "", "kind": "", "rest": text,
    }
    if not text:
        return result

    found = []
    for prio, det in enumerate(_DETECTORS):
        pos = 0
        while pos <= len(text):
            m = det["re"].search(text, pos)
            if not m:
                break
            start, end, match_raw = m.start(), m.end(), m.group(0)
            pos = start + 1
            if not match_raw:
                continue
            hit = {
                "start": start, "end": end, "raw": match_raw, "cls": det["cls"],
                "shape": det["shape"], "kind": det.get("kind", ""), "prio": prio,
                "spans": [], "hints": [], "hintSource": "", "code": "",
                "nlLower": False, "nlWord": False, "lower": False,
                "prefixSpan": None, "regionSpan": None, "countrySpan": None,
            }
            if det.get("gb") and m.group(1) and m.group(1).upper() not in _GB_AREAS:
                continue
            if det.get("mt") and m.group(1).upper() not in _MT_SET:
                continue
            if det.get("nl"):
                letters = m.group(1)
                if letters.upper() in ("SA", "SD", "SS"):
                    continue
                hit["nlLower"] = letters != letters.upper()
                hit["nlWord"] = letters != letters.upper() and letters != letters.lower()
            if det.get("upper") and match_raw != match_raw.upper():
                continue
            if det.get("spaced") and re.match(r"^\s", m.group(2)) and m.group(1) not in det["spaced"]:
                continue
            if det.get("notPrefixed") and _prefixed_reading(text, start + match_raw.find(m.group(2), len(m.group(1))), m.group(1)):
                continue
            if det.get("hint"):
                if not plausible(match_raw, det["hint"]):
                    continue
                hit["code"] = spelled(match_raw)
                hit["hints"] = [det["hint"]]
                hit["hintSource"] = "format"
            if det.get("glued"):
                letters = m.group(1) or m.group(3)
                digits = m.group(2) if m.group(1) else m.group(4)
                if letters:
                    cc_map = {"AD": "AD", "HT": "HT", "LV": "LV", "MD": "MD", "AZ": "AZ", "AI": "AI", "L": "LU", "BB": "BB", "VG": "VG"}
                    cc = cc_map[letters.upper()]
                    if not plausible(digits, cc):
                        continue
                    hit["code"] = digits
                    hit["hints"] = [cc]
                else:
                    hit["code"] = "NRU68"
                    hit["hints"] = ["NR"]
                hit["hintSource"] = "format"
            if det["cls"] == "partial":
                kind = _partial_kind(match_raw)
                if not kind and " " in match_raw:
                    first_part = match_raw.split(" ")[0]
                    kind = _partial_kind(first_part)
                    if kind:
                        hit["raw"] = first_part
                        hit["end"] = start + len(first_part)
                if not kind:
                    continue
                hit["kind"] = kind
                hit["lower"] = hit["raw"] != hit["raw"].upper()
                if kind == "bm":
                    hit["shape"] = "full"
                    hit["kind"] = ""
            if det.get("cedex") and re.match(r"^\d{5}$", match_raw):
                after = _CEDEX_AFTER_RE.match(text[end:])
                if after:
                    c_rel = re.search(r"cedex", after.group(0)[len(after.group(1)):], re.I).start()
                    c_start = end + len(after.group(1)) + c_rel
                    c_end = end + len(after.group(0))
                    hit["code"] = f"{match_raw} CEDEX{f' {after.group(3)}' if after.group(3) else ''}"
                    hit["shape"] = "extended"
                    hit["kind"] = "cedex"
                    hit["spans"].append((c_start, c_end, "cedex"))
            found.append(hit)

    found.sort(key=lambda h: (-(h["end"] - h["start"]), h["prio"], h["start"]))
    taken = []
    hits = []
    for hit in found:
        ranges = [(hit["start"], hit["end"])] + [(s, e) for s, e, _ in hit["spans"]]
        if any(s < te and e > ts for s, e in ranges for ts, te in taken):
            continue
        taken.extend(ranges)
        hits.append(hit)
    hits.sort(key=lambda h: h["start"])

    for hit in hits:
        hit["code"] = hit["code"] or spelled(hit["raw"])
        before = _PREFIX_BEFORE_RE.search(text[:hit["start"]])
        if before and not hit["hints"]:
            prefix = before.group(2)
            has_dash = bool(re.search(_DASH, before.group(3)))
            p_start = hit["start"] - len(before.group(2)) - len(before.group(3))
            pre_chunk = re.sub(r".*[,;(\u00B7|/]", "", text[:p_start], flags=re.S)
            if has_dash or (prefix == prefix.upper() and re.match(r"^[\s,;(\u00B7|/]*$", pre_chunk)):
                lst = [cc for cc in _PREFIXES.get(prefix.upper(), []) if plausible(hit["code"], cc)]
                if lst:
                    hit["hints"] = lst
                    hit["hintSource"] = (
                        "format"
                        if all(_STORED_PREFIX.get(cc) and normalise(_STORED_PREFIX[cc]) == prefix.upper() for cc in lst)
                        else "prefix"
                    )
                    hit["prefixSpan"] = (p_start, hit["start"], "prefix")
        if not hit["hints"]:
            reg = _REGION_BEFORE_RE.search(text[:hit["start"]])
            if reg:
                lst = _region_countries(reg.group(2), hit["code"])
                if len(lst) == 1:
                    r_end = hit["start"] - len(reg.group(3))
                    hit["hints"] = lst
                    hit["hintSource"] = "country-word"
                    hit["regionSpan"] = (r_end - len(reg.group(2)), r_end, "country")

    def _with_prefix(h):
        sp = [(h["start"], h["end"])]
        if h["prefixSpan"]:
            sp.append((h["prefixSpan"][0], h["prefixSpan"][1]))
        if h["regionSpan"]:
            sp.append((h["regionSpan"][0], h["regionSpan"][1]))
        sp.extend((s, e) for s, e, _ in h["spans"])
        return sp

    all_hit_ranges = [r for h in hits for r in _with_prefix(h)]
    free_for_country = _blank(text, all_hit_ranges)
    free_words = [t for t in _tokens(free_for_country) if any(ch.isalpha() for ch in t["text"])]

    def _country_word_for(h):
        left_bound = h["prefixSpan"][0] if h["prefixSpan"] else (h["regionSpan"][0] if h["regionSpan"] else h["start"])
        left = [t for t in free_words if t["end"] <= left_bound][-4:]
        right = [t for t in free_words if t["start"] >= h["end"] and not any(t["start"] < e and t["end"] > s for s, e, _ in h["spans"])][:4]
        best = None
        for is_left, side in ((True, left), (False, right)):
            for length in range(min(4, len(side)), 0, -1):
                for idx in range(len(side) - length + 1):
                    run = side[idx:idx + length]
                    joined = " ".join(t["text"] for t in run)
                    sl = _slim(joined)
                    if len(sl) < 4 and joined != joined.upper():
                        continue
                    if idx > 0 and side[idx - 1]["text"].lower() in _CONNECTORS:
                        continue
                    cc = country_code(joined)
                    if not cc or not plausible(h["code"], cc):
                        continue
                    if h["hints"] and not any(family_of(x) == family_of(cc) for x in h["hints"]):
                        continue
                    dist = (len(side) - (idx + length)) if is_left else idx
                    if len(sl) <= 3 and dist > 0:
                        continue
                    if not best or length > best["len"] or (length == best["len"] and dist < best["dist"]):
                        best = {"cc": cc, "len": length, "dist": dist, "start": run[0]["start"], "end": run[-1]["end"]}
        return best

    chosen = []
    weaks = []
    for hit in hits:
        cw = _country_word_for(hit)
        if cw:
            hit["countrySpan"] = (cw["start"], cw["end"], "country")
            if not hit["hints"]:
                hit["hints"] = [cw["cc"]]
                hit["hintSource"] = "country-word"
        extra = [(hit["countrySpan"][0], hit["countrySpan"][1])] if hit["countrySpan"] else []
        alone = bool(re.match(r"^[\s,;.\u00B7|/]*$", _blank(text, _with_prefix(hit) + extra)))
        short_area = hit["cls"] == "partial" and not hit["hints"] and bool(re.match(r"^[A-Z]\d$", normalise(hit["raw"])))
        if (hit["cls"] == "distinct" and not hit["nlLower"]) or ((alone or hit["hints"]) and not hit["nlWord"] and not short_area):
            chosen.append(hit)
            continue
        if hit["nlLower"]:
            hit["cls"] = "short"
            hit["raw"] = hit["raw"][:4]
            hit["code"] = hit["raw"]
            hit["end"] = hit["start"] + 4
            hit["shape"] = "digits"
            hit["kind"] = ""
            weaks.append(hit)
        elif hit["cls"] == "short" or (hit["cls"] == "partial" and not hit["lower"]):
            weaks.append(hit)

    for hit in chosen:
        if hit["hints"]:
            continue
        fams = {family_of(cc) for cc in _FORMATS if form_of(hit["code"], cc, strict=True)}
        if len(fams) == 1 and hit["cls"] != "short" and hit["shape"] != "digits":
            hit["hints"] = sorted(fams)
            hit["hintSource"] = "format"

    edge_weak = next(
        (h for h in weaks if re.match(r"^[\s\W]*$", text[:h["start"]]) or re.match(r"^[\s\W]*$", text[h["end"]:])),
        None,
    )
    main = chosen[-1] if chosen else (edge_weak or (weaks[0] if weaks else None))
    if not main:
        return result

    result["weak"] = not bool(chosen)
    result["code"] = main["code"]
    seen_codes = []
    for h in chosen:
        if h["code"] not in seen_codes:
            seen_codes.append(h["code"])
    result["codes"] = seen_codes
    result["hints"] = list(main["hints"])
    result["countryHint"] = result["hints"][0] if len(result["hints"]) == 1 else ""
    result["hintSource"] = main["hintSource"] if result["hints"] else ""
    result["shape"] = "extended" if main["shape"] == "digits" and main["kind"] else main["shape"]
    result["kind"] = main["kind"] or (_partial_kind(main["raw"]) if main["cls"] == "partial" else "")

    spans = []
    for h in ([main] if result["weak"] else chosen):
        spans.append((h["start"], h["end"], "code"))
        if h["prefixSpan"]:
            spans.append(h["prefixSpan"])
        if h["regionSpan"]:
            spans.append(h["regionSpan"])
        if h["countrySpan"]:
            spans.append(h["countrySpan"])
        spans.extend(h["spans"])

    drop_code = not result["weak"]
    used_ranges = [(s, e) for s, e, tp in spans if tp != "code" or drop_code]
    free_after = _blank(text, used_ranges)
    code_starts = [s for s, _, tp in spans if tp == "code"]
    kept = []
    for tok in _tokens(free_after):
        touching = any(cs >= tok["end"] and re.match(rf"^[\s{_DASH}]*$", text[tok["end"]:cs]) for cs in code_starts)
        if drop_code and touching and (_slim(tok["text"]) in _POSTAL_LABELS or re.match(r"^[A-Za-z]$", tok["text"])):
            continue
        kept.append(tok["text"])
    result["rest"] = " ".join(kept)

    place = []
    for tok in _tokens(_blank(text, [(s, e) for s, e, _ in spans])):
        for w in _place_text(tok["text"]):
            if len(w) > 1 and not w.isdigit() and w not in _STOP and w not in place:
                place.append(w)
    result["placeWords"] = place
    return result


def _format_match(row):
    p = precision_of(row.get("precision", ""))
    out = {
        "country": row["country"],
        "code": row["code"],
        "place": row.get("place", ""),
        "region": row.get("region", ""),
        "district": row.get("district", ""),
        "lat": row.get("lat"),
        "lng": row.get("lng"),
        "approximate": True,
        "accuracy": row.get("accuracy", 0),
        "precision": row.get("precision", "postcode-area"),
        "source": row.get("source", ""),
        "countryName": country_name(row["country"]),
        "precisionNote": p.get("note", ""),
    }
    if is_bulk_recipient(row):
        out["bulkRecipient"] = True
    return out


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
            self._rows = list(_get_bundled_rows())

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
                if r_norm and r_norm in candidate_keys:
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
            if is_military_mail(r):
                continue
            prec = precision_of(r.get("precision", ""))
            if prec.get("point") is False:
                continue
            try:
                r_lat = float(r["lat"])
                r_lng = float(r["lng"])
            except (ValueError, TypeError):
                continue
            if not (math.isfinite(r_lat) and math.isfinite(r_lng) and -90 <= r_lat <= 90 and -180 <= r_lng <= 180):
                continue
            dist = distance_km(la, lo, r_lat, r_lng)
            if dist <= radius:
                candidates.append((dist, r))

        if not candidates:
            return {"status": "not_found", "country": cc, "matches": []}

        # German bulk recipients and rank-0 special/former rows yield to any real place in the radius.
        # Postcode-bearing rows take priority over city-only centroids.
        places = [
            (d, r) for d, r in candidates
            if not is_bulk_recipient(r) and precision_of(r.get("precision", "")).get("rank", 0) > 0
        ]
        with_code = [(d, r) for d, r in places if r.get("code")]
        ranked = sorted(with_code if with_code else (places if places else candidates), key=lambda item: item[0])
        # Mirror Node's 2 km inner settlement check so central urban postcodes are not displaced by outer centroids
        near_2km = [(d, r) for d, r in ranked if d <= 2.0]
        if radius > 2.0 and near_2km:
            ranked = near_2km
        best_dist, best_row = ranked[0]

        # An unplaced German row (accuracy 0) yields to a located German row within 1 km (or 1.5x distance).
        if best_row.get("country") == "DE" and not int(best_row.get("accuracy") or 0):
            for d, r in ranked:
                if r.get("country") == "DE" and int(r.get("accuracy") or 0) > 0 and d <= max(1.0, best_dist * 1.5):
                    best_dist, best_row = d, r
                    break

        m = _format_match(best_row)
        m["km"] = round(best_dist, 3)
        return {"status": "ok", "country": cc, "matches": [m]}

    def search_place(self, place_query, country="", limit=25):
        """Search cities/localities by place name across all 252 countries (including territories without postcodes)."""
        q = str(place_query or "").strip()
        if country:
            cc = country_code(country)
            if not cc:
                return {"status": "country_unknown", "query": q, "country": "", "matches": []}
            fam = family(cc)
        else:
            cc = ""
            fam = []
        if not q and not cc:
            return {"status": "invalid_query", "query": "", "country": "", "matches": []}

        cap = max(1, min(100, int(limit)))
        q_low = q.lower()
        if self._is_sqlite:
            sql_countries = list(fam)
            if any(c in ("GG", "JE", "IM") for c in sql_countries) and "GB" not in sql_countries:
                sql_countries.append("GB")
            params = []
            if q:
                sql = "SELECT * FROM postal WHERE lower(place) LIKE ?"
                params.append(f"%{q_low}%")
                if sql_countries:
                    sql += f" AND country IN ({','.join('?' for _ in sql_countries)})"
                    params.extend(sql_countries)
            else:
                sql = f"SELECT * FROM postal WHERE country IN ({','.join('?' for _ in sql_countries)})"
                params.extend(sql_countries)
            sql += " ORDER BY (code = '') ASC, accuracy DESC, place LIMIT ?"
            params.append(cap * 2)
            rows = [_crown_country(dict(r)) for r in self._conn.execute(sql, params).fetchall()]
            if fam:
                rows = [r for r in rows if r["country"] in fam]
        else:
            rows = []
            for r in self._rows:
                row = _crown_country(r)
                if fam and row["country"] not in fam:
                    continue
                if not q or q_low in str(row.get("place", "")).lower():
                    rows.append(row)
            rows.sort(key=lambda r: (0 if r.get("code") else 1, -int(r.get("accuracy") or 0), r.get("place", "")))

        rows = [r for r in rows if not is_military_mail(r)][:cap]
        no_postal = bool(cc and cc in NO_POSTAL_SYSTEM)
        out = {
            "status": "ok" if rows else "not_found",
            "query": q,
            "country": cc,
            "hasPostalCodes": not no_postal,
            "matches": [_format_match(r) for r in rows],
        }
        if no_postal:
            out["note"] = f"{country_name(cc)} ({cc}) officially uses no national postal code system; returning locality centres."
        return out

    def countries(self):
        """List all 252 countries with system, parent, and stored row count."""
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
                "hasPostalCodes": system != "none",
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
