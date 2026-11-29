// Request body checks (wiki/API.md: Note, Security). Each failure throws HttpError.

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export const bad = (message: string) => new HttpError(400, "bad_request", message);
const MiB = 1024 * 1024;

export const isObj = (v: unknown): v is Record<string, any> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export const isPosInt = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1;

/** `o` must be an object with every `required` key, and no keys beyond `required` and `optional`. */
export function shape(o: unknown, where: string, required: string[], optional: string[] = []): Record<string, any> {
  if (!isObj(o)) throw bad(`${where} must be an object.`);
  for (const k of required) if (!(k in o)) throw bad(`${where} is missing ${k}.`);
  for (const k of Object.keys(o)) if (!required.includes(k) && !optional.includes(k)) throw bad(`${where} has an unknown field ${k}.`);
  return o;
}

/** Diagram source: non-blank string up to 1 MiB, `\r\n` turned into `\n`. */
export function checkSource(v: unknown): string {
  if (typeof v !== "string") throw bad("source must be a string.");
  if (Buffer.byteLength(v) > MiB) throw new HttpError(413, "too_large", "source is over 1 MiB.");
  if (!v.trim()) throw bad("source must not be empty.");
  return v.replace(/\r\n/g, "\n");
}

/** Trimmed title of 1..200 characters. */
export function checkTitle(v: unknown): string {
  if (typeof v !== "string") throw bad("title must be a string.");
  const t = v.trim();
  if (!t || t.length > 200) throw bad("title must be 1 to 200 characters.");
  return t;
}

const NOTE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const TYPES = ["pen", "arrow", "rect", "ellipse", "text"];
const COLORS = ["red", "yellow", "green", "blue", "white"];
const KINDS = ["node", "container", "edge"];
const NOTE_KEYS = ["id", "type", "color", "text", "geometry", "from", "pointsTo", "covers", "nearest", "selected", "rev", "collapsed", "created"];
const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);

function checkRef(r: unknown, where: string, nullable: boolean) {
  if (r === null && nullable) return;
  const o = shape(r, where, ["kind", "id", "label"]);
  if (!KINDS.includes(o.kind)) throw bad(`${where}.kind must be node, container or edge.`);
  if (typeof o.id !== "string" || typeof o.label !== "string") throw bad(`${where}.id and .label must be strings.`);
}

function checkGeometry(g: unknown, type: string, where: string) {
  if (type === "pen" || type === "arrow") {
    const o = shape(g, where, ["points"]);
    const pts = o.points;
    const ok =
      Array.isArray(pts) &&
      (type === "arrow" ? pts.length === 2 : pts.length >= 2) &&
      pts.every((p) => Array.isArray(p) && p.length === 2 && num(p[0]) && num(p[1]));
    if (!ok) throw bad(`${where}.points must be ${type === "arrow" ? "exactly 2" : "2 or more"} [x, y] number pairs.`);
  } else {
    const keys = type === "text" ? ["x", "y"] : ["x", "y", "w", "h"];
    const o = shape(g, where, keys);
    if (!keys.every((k) => num(o[k]))) throw bad(`${where} must have numbers ${keys.join(", ")}.`);
  }
}

/** Checks presence and type of every field; the daemon does not recompute covers/nearest. */
export function checkNotes(list: unknown): any[] {
  if (!Array.isArray(list)) throw bad("notes must be an array.");
  const ids = new Set<string>();
  list.forEach((n, i) => {
    const w = `notes[${i}]`;
    const o = shape(n, w, NOTE_KEYS, ["deleted"]);
    if (typeof o.id !== "string" || !NOTE_ID.test(o.id)) throw bad(`${w}.id must match ^[A-Za-z0-9_-]{1,64}$.`);
    if (ids.has(o.id)) throw bad(`${w}.id ${o.id} is not unique.`);
    ids.add(o.id);
    if (!TYPES.includes(o.type)) throw bad(`${w}.type must be one of ${TYPES.join(", ")}.`);
    if (!COLORS.includes(o.color)) throw bad(`${w}.color must be one of ${COLORS.join(", ")}.`);
    if (typeof o.text !== "string") throw bad(`${w}.text must be a string.`);
    checkGeometry(o.geometry, o.type, `${w}.geometry`);
    checkRef(o.from, `${w}.from`, true);
    checkRef(o.pointsTo, `${w}.pointsTo`, true);
    if (!Array.isArray(o.covers)) throw bad(`${w}.covers must be an array.`);
    o.covers.forEach((r: unknown, j: number) => checkRef(r, `${w}.covers[${j}]`, false));
    checkRef(o.nearest, `${w}.nearest`, true);
    if (typeof o.selected !== "boolean") throw bad(`${w}.selected must be a boolean.`);
    if (!isPosInt(o.rev)) throw bad(`${w}.rev must be a positive integer.`);
    if (!Array.isArray(o.collapsed) || !o.collapsed.every((c: unknown) => typeof c === "string"))
      throw bad(`${w}.collapsed must be an array of strings.`);
    if (typeof o.created !== "string" || Number.isNaN(Date.parse(o.created))) throw bad(`${w}.created must be a time.`);
    if ("deleted" in o && !isPosInt(o.deleted)) throw bad(`${w}.deleted must be a positive integer.`);
  });
  return list;
}
