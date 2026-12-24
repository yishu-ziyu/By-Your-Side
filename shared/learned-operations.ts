import { isRecord as isJsonObject } from "./record.js";
import { isWebDemonstration, type WebDemonstration } from "./demonstrated-skill.js";

export type JsonObject = Record<string, unknown>;
export type JsonSchema = Record<string, unknown>;

export interface LearnedOperationStats {
  successes: number;
  failures: number;
  lastUsedAt?: number;
  lastFailure?: string;
}

interface LearnedOperationBase {
  format: 1;
  id: string;
  site: string;
  name: string;
  purpose: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  sourceRunId: string;
  createdAt: number;
  lastVerifiedAt: number;
  stats: LearnedOperationStats;
}

export type LearnedOperation = LearnedOperationBase & (
  | { effect: "read"; code: string }
  | { effect: "demonstrated"; demonstration: WebDemonstration }
);

export interface LearnedOperationFile {
  format: 1;
  operations: LearnedOperation[];
}

export interface LearnedOperationCandidate {
  name: string;
  purpose: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  code: string;
  exampleInput: JsonObject;
  validationInput: JsonObject;
  validationExpect: "observed" | "empty";
}

export interface LearnedOperationSuccess {
  status: "observed" | "empty";
  operationId: string;
  data: unknown;
  sourceUrl: string;
  appliedInput: JsonObject;
  steps: number;
  images?: Array<{ type: "image"; data: string; mimeType: string }>;
}

export interface LearnedOperationFailure {
  status: "unavailable" | "invalid_input" | "invalid_output" | "site_mismatch";
  operationId: string;
  reason: string;
  steps: number;
  repairStep?: number;
}

export type LearnedOperationResult = LearnedOperationSuccess | LearnedOperationFailure;

export { isJsonObject };

export function operationOrigin(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;

    return parsed.origin.length <= 300 ? parsed.origin : null;
  } catch {
    return null;
  }
}

const SCHEMA_TEXT_KEYS = new Set(["description", "title", "$comment"]);
const SCHEMA_TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);
const SCHEMA_BOUNDS = new Set(["minItems", "maxItems", "minLength", "maxLength", "minimum", "maximum", "minProperties", "maxProperties"]);
const INPUT_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const MAX_SCHEMA_CHARS = 16_384;
const MAX_SCHEMA_DEPTH = 8;

function isSchemaNode(value: unknown, depth: number): boolean {
  if (!isJsonObject(value) || depth > MAX_SCHEMA_DEPTH) return false;

  return Object.entries(value).every(([key, child]) => {
    if (key === "type") return typeof child === "string" ? SCHEMA_TYPES.has(child) : Array.isArray(child) && child.length > 0 && child.every(item => typeof item === "string" && SCHEMA_TYPES.has(item));
    if (key === "properties") return isJsonObject(child) && Object.entries(child).every(([name, schema]) => INPUT_NAME.test(name) && isSchemaNode(schema, depth + 1));
    if (key === "required") return Array.isArray(child) && child.every(name => typeof name === "string" && INPUT_NAME.test(name));
    if (key === "additionalProperties") return typeof child === "boolean" || isSchemaNode(child, depth + 1);
    if (key === "items") return isSchemaNode(child, depth + 1);
    if (key === "anyOf") return Array.isArray(child) && child.length > 0 && child.length <= 8 && child.every(item => isSchemaNode(item, depth + 1));
    if (SCHEMA_BOUNDS.has(key)) return typeof child === "number" && Number.isFinite(child);

    return false;
  });
}

export function isJsonSchema(value: unknown, input = false): value is JsonSchema {
  if (!isJsonObject(value) || JSON.stringify(value).length > MAX_SCHEMA_CHARS || !isSchemaNode(value, 0)) return false;
  if (!input) return true;

  if (value.type !== "object" || value.additionalProperties !== false) return false;
  if (value.properties !== undefined && !isJsonObject(value.properties)) return false;
  if (isJsonObject(value.properties) && Object.keys(value.properties).some(key => !INPUT_NAME.test(key))) return false;
  if (value.required !== undefined && (!Array.isArray(value.required) || value.required.some(key => typeof key !== "string" || !INPUT_NAME.test(key)))) return false;

  return true;
}

export function sanitizeOperationSchema(schema: JsonSchema): JsonSchema {
  const sanitize = (value: unknown): unknown => Array.isArray(value)
    ? value.map(sanitize)
    : isJsonObject(value)
      ? Object.fromEntries(Object.entries(value).filter(([key]) => !SCHEMA_TEXT_KEYS.has(key)).map(([key, child]) => [key, key === "properties" && isJsonObject(child)
        ? Object.fromEntries(Object.entries(child).map(([field, fieldSchema]) => [field, sanitize(fieldSchema)]))
        : sanitize(child)]))
      : value;
  const result = sanitize(schema);
  if (!isJsonObject(result)) throw new Error("Schema root must be an object");

  return result;
}

function validImplementation(value: Record<string, unknown>): boolean {
  if (value.effect === "read") return typeof value.code === "string" && value.code.trim().length > 0 && value.code.length <= 64_000;

  return value.effect === "demonstrated" && isWebDemonstration(value.demonstration) && value.demonstration.site === value.site;
}

export function isLearnedOperation(value: unknown): value is LearnedOperation {
  if (!isJsonObject(value) || !isJsonObject(value.stats)) return false;

  const stats = value.stats;

  return value.format === 1
    && typeof value.id === "string" && /^[a-f0-9-]{36}$/.test(value.id)
    && typeof value.site === "string" && operationOrigin(value.site) === value.site
    && typeof value.name === "string" && value.name.trim().length > 0 && value.name.length <= 80
    && typeof value.purpose === "string" && value.purpose.trim().length > 0 && value.purpose.length <= 240
    && isJsonSchema(value.inputSchema, true)
    && isJsonSchema(value.outputSchema)
    && validImplementation(value)
    && typeof value.sourceRunId === "string" && value.sourceRunId.length > 0 && value.sourceRunId.length <= 96
    && typeof value.createdAt === "number" && Number.isFinite(value.createdAt)
    && typeof value.lastVerifiedAt === "number" && Number.isFinite(value.lastVerifiedAt)
    && Number.isInteger(stats.successes) && Number(stats.successes) >= 0
    && Number.isInteger(stats.failures) && Number(stats.failures) >= 0
    && (stats.lastUsedAt === undefined || (typeof stats.lastUsedAt === "number" && Number.isFinite(stats.lastUsedAt)))
    && (stats.lastFailure === undefined || (typeof stats.lastFailure === "string" && stats.lastFailure.length <= 80));
}

export function isLearnedOperationFile(value: unknown): value is LearnedOperationFile {
  if (!isJsonObject(value) || value.format !== 1 || !Array.isArray(value.operations) || value.operations.length > 100) return false;
  if (!value.operations.every(isLearnedOperation)) return false;

  return new Set(value.operations.map(operation => operation.id)).size === value.operations.length;
}

const typeOf = (value: unknown) => value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

// WHY: schemas here only ever use the keywords isSchemaNode allows, so these lines cover them in full; a validation library added 266 KB to every script that imports this file, including the ones loaded into every web page.
export function schemaMatches(schema: JsonSchema, value: unknown): boolean {
  const { type, properties = {}, required = [], additionalProperties = true, items, anyOf } = schema as {
    type?: string | string[]; properties?: Record<string, JsonSchema>; required?: string[]; additionalProperties?: boolean | JsonSchema; items?: JsonSchema; anyOf?: JsonSchema[];
  };
  const kind = typeOf(value);
  const within = (size: number, low: string, high: string) => !(size < Number(schema[low])) && !(size > Number(schema[high]));

  if (type !== undefined && ![type].flat().some(name => name === kind || (name === "integer" && Number.isInteger(value)))) return false;
  if (anyOf && !anyOf.some(option => schemaMatches(option, value))) return false;
  if (typeof value === "number") return within(value, "minimum", "maximum");
  if (typeof value === "string") return within([...value].length, "minLength", "maxLength");
  if (Array.isArray(value)) return within(value.length, "minItems", "maxItems") && (!items || value.every(item => schemaMatches(items, item)));
  if (!isJsonObject(value)) return true;

  return within(Object.keys(value).length, "minProperties", "maxProperties") && required.every(name => Object.hasOwn(value, name)) && Object.entries(value).every(([name, child]) => {
    const rule = Object.hasOwn(properties, name) ? properties[name]! : additionalProperties;

    return typeof rule === "boolean" ? rule : schemaMatches(rule, child);
  });
}

export function isOperationSuccessValue(value: unknown): value is Omit<LearnedOperationSuccess, "operationId" | "steps" | "images"> {
  return isJsonObject(value)
    && (value.status === "observed" || value.status === "empty")
    && "data" in value
    && typeof value.sourceUrl === "string" && value.sourceUrl.length > 0 && value.sourceUrl.length <= 8192
    && isJsonObject(value.appliedInput);
}

export function isLearnedOperationResult(value: unknown): value is LearnedOperationResult {
  if (!isJsonObject(value) || typeof value.operationId !== "string" || !/^[a-f0-9-]{36}$/.test(value.operationId)
    || !Number.isInteger(value.steps) || Number(value.steps) < 0) return false;
  if (value.status === "observed" || value.status === "empty") return isOperationSuccessValue(value);
  return ["unavailable", "invalid_input", "invalid_output", "site_mismatch"].includes(String(value.status))
    && typeof value.reason === "string" && value.reason.length <= 600
    && (value.repairStep === undefined || Number.isSafeInteger(value.repairStep) && Number(value.repairStep) >= 0 && Number(value.repairStep) < 24);
}
