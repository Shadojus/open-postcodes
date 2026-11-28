// Type declarations for @shadojus/open-postcodes.

export type PostalSystem = 'own' | 'shared' | 'none';
export type Status = 'ok' | 'not_found' | 'no_point' | 'unavailable' | 'invalid_query' | 'country_unknown';

export interface PrecisionKind { rank: number; note: string; point?: false }
export interface Format {
  system: PostalSystem;
  parent?: string;
  stored?: string;
  full: RegExp[];
  partial: Array<[kind: string, re: RegExp]>;
  extended: Array<[kind: string, re: RegExp]>;
}
export interface Key { key: string; match: 'exact' | 'stored-prefix' | 'fallback'; kind: string; to: string }
export interface Validation {
  input: string; country: string; valid: boolean; plausible: boolean;
  system: PostalSystem | 'unknown'; parent: string; form: string;
  normalized: string; spelled: string; keys: Key[];
  reason: '' | 'partial-code' | 'pattern-mismatch' | 'no-postal-system' | 'unknown-country' | 'empty';
}
export interface ParseResult {
  raw: string; code: string; codes: string[]; hints: string[]; countryHint: string;
  hintSource: '' | 'prefix' | 'format' | 'country-word'; placeWords: string[];
  weak: boolean; soft: boolean; liveReady: boolean; shape: string; kind: string;
  spans: Array<[start: number, end: number, type: 'code' | 'prefix' | 'country' | 'cedex']>; rest: string;
}
export interface Country { code: string; name: string; aliases: string[] }

export interface Row {
  country: string; code: string; place: string; region?: string; district?: string;
  lat: number | null; lng: number | null; accuracy?: number; precision?: string; source: string;
}
export interface Match {
  code: string; place: string; office?: string; zone?: string; recipient?: string;
  district: string; region: string; country: string; countryName: string;
  lat: number | null; lng: number | null; approximate: true;
  precision: string; precisionRank: number; precisionNote?: string;
  accuracy: number; source: string; bulkRecipient?: true;
  km?: number; matchedKey?: string; match?: string;
  fallback?: { from: string; to: string; kind: string } | null;
}
export interface SearchResult { status: Status; query: string; country: string; matches: Match[]; truncated: boolean; coverage: unknown }
export interface LocateResult { status: Status; query: string; country: string; points: Match[]; noPoint: Match[]; records: number; truncated: boolean }
export interface NearestResult { status: Status; country: string; matches: Match[]; coverage: unknown }
export interface CountryStatus { country: string; name: string; rows: number; coverage: string; postalSystem: PostalSystem | ''; postalParent: string }
export interface CountryEntry extends Country { system: PostalSystem; parent: string; rows: number; coverage: string }
export interface Source {
  id: string; name?: string; attribution?: string; license?: string; licenseUrl?: string;
  shareAlike?: boolean; url?: string; dataDate?: string; retrievedAt?: string; rowids?: [number, number];
}
export interface ShareAlikeGroup { slug: string; license: string; licenseUrl: string; ids: string[]; sources: Source[] }

export interface PostcodeDirectory {
  search(code: string, options?: { country?: string; limit?: number | string }): SearchResult;
  locate(code: string, options?: { country?: string; limit?: number }): LocateResult;
  nearest(lat: number | string, lng: number | string, options?: { country?: string; maxKm?: number | string }): NearestResult;
  coverage(country?: string): any;
  status(country: string): CountryStatus;
  countries(): CountryEntry[];
  exportRows(sourceIds: string[], each: (row: Row) => void): number;
  shareAlikeCsv(slug?: string): { slug: string; license: string; rows: number; body: string } | null;
  shareAlikeGroups(): ShareAlikeGroup[];
  sources(): Source[];
  mode(): 'seed' | 'sqlite';
  signature(): string;
  close(): void;
}

export declare const VERSION: string;
export declare const DATA_DIR: string;
export declare const SEED_FILE: string;
export declare const SOURCES_FILE: string;
export declare const DEFAULT_DB: string;
export declare const SCHEMA_VERSION: 2;
export declare const POSTCODE_SCHEMA: string;
export declare const POSTCODE_MAX_LENGTH: number;
export declare const CSV_COLUMNS: readonly string[];
export declare const CROWN_DEPENDENCIES: Readonly<{ GY: 'GG'; JE: 'JE'; IM: 'IM' }>;

export declare const COUNTRIES: readonly Country[];
export declare function countryCode(value: string): string;
export declare function countryName(value: string): string;

export declare const FORMATS: Readonly<Record<string, Format>>;
export declare const NO_POSTAL_SYSTEM: readonly string[];
export declare const POSTAL_PARENT: Readonly<Record<string, string>>;
export declare const STORED_PREFIX: Readonly<Record<string, string>>;
export declare const PRECISION: Readonly<Record<string, PrecisionKind>>;
export declare const NO_POINT_PRECISION: readonly string[];
export declare function precisionOf(value: string): PrecisionKind;
export declare function validate(code: string, country: string): Validation;
export declare function parse(raw: string, options?: { countryOf?: (text: string) => string }): ParseResult;
export declare function parseRaw(raw: string, options?: { countryOf?: (text: string) => string }): ParseResult;
export declare function normalise(code: string): string;
export declare function spelled(code: string): string;
export declare function normalisePostcode(code: string): string;
export declare function postcodeInput(value: string): string | null;
export declare function keysFor(code: string, country: string): Key[];
export declare function plausible(code: string, country: string): boolean;
export declare function family(country: string): string[];
export declare function parentOf(country: string): string;
export declare function countriesFor(code: string): string[];

export declare function distanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number;
export declare function isMilitaryMail(row: Partial<Row>): boolean;
export declare function isBulkRecipient(row: Partial<Row>): boolean;
export declare function crownCountry<T extends Partial<Row>>(row: T): T;
export declare function rowHasPoint(row: Partial<Row>): boolean;
export declare function placeName(row: Partial<Row>): string;
export declare function toMatch(row: Row): Match;
export declare function isShareAlike(source: Source): boolean;
export declare function licenceSlug(license: string): string;
export declare function shareAlikeGroups(sources: Source[]): ShareAlikeGroup[];
export declare function shareAlikeNotice(group: ShareAlikeGroup, builtAt?: string): string[];
export declare function csvCell(value: unknown, column?: string): string;
export declare function readSources(file?: string): Source[];
export declare function readSeed(file?: string): { version: number; builtAt: string; mode: string; note: string; rows: Row[] };

export declare function createPostcodeDirectory(options?: { file?: string; seed?: string; sources?: string; seedOnly?: boolean }): PostcodeDirectory;
export declare function directory(): PostcodeDirectory;
export declare function lookup(code: string, options?: { country?: string; limit?: number }): SearchResult;
export declare function locate(code: string, options?: { country?: string }): LocateResult;
export declare function nearest(lat: number, lng: number, options?: { country?: string; maxKm?: number }): NearestResult;

/** The browser-safe grammar module (also importable as "@shadojus/open-postcodes/grammar"). */
export declare const grammar: Readonly<Record<string, any>>;
export declare function insertRows(db: unknown, rows: Row[]): { spans: Record<string, [number, number]>; counts: Record<string, unknown> };
export declare function buildManifest(options: { counts: Record<string, unknown>; spans: Record<string, [number, number]>; sources: Source[]; builtAt?: string; mode?: string; note?: string }): any;
export declare function postcodeTableSql(name: string): string;
