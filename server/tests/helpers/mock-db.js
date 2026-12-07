const crypto = require("crypto");

function getPath(obj, pathStr) {
  const parts = String(pathStr).split(".");
  let cur = [obj];
  for (const part of parts) {
    const next = [];
    for (const item of cur) {
      if (item == null) continue;
      if (Array.isArray(item)) {
        for (const el of item) {
          if (el && typeof el === "object" && part in el) next.push(el[part]);
        }
      } else if (typeof item === "object" && part in item) {
        next.push(item[part]);
      }
    }
    cur = next;
  }
  return cur;
}

function matchValue(vals, cond) {
  if (cond && typeof cond === "object" && !Array.isArray(cond) && !(cond instanceof RegExp) && !(cond instanceof Date)) {
    const ops = Object.keys(cond);
    if (ops.some((k) => k.startsWith("$"))) {
      for (const op of ops) {
        const arg = cond[op];
        if (op === "$ne") {
          if (vals.length === 0 && arg === null) return false;
          if (vals.some((v) => v === arg)) return false;
        } else if (op === "$in") {
          if (!vals.some((v) => (Array.isArray(v) ? v.some((x) => arg.includes(x)) : arg.includes(v)))) return false;
        } else if (op === "$nin") {
          if (vals.some((v) => (Array.isArray(v) ? v.some((x) => arg.includes(x)) : arg.includes(v)))) return false;
        } else if (op === "$all") {
          const flat = new Set(vals.flatMap((v) => (Array.isArray(v) ? v : [v])));
          if (!arg.every((x) => flat.has(x))) return false;
        } else if (op === "$gt") {
          if (!vals.some((v) => v != null && v > arg)) return false;
        } else if (op === "$gte") {
          if (!vals.some((v) => v != null && v >= arg)) return false;
        } else if (op === "$lt") {
          if (!vals.some((v) => v != null && v < arg)) return false;
        } else if (op === "$lte") {
          if (!vals.some((v) => v != null && v <= arg)) return false;
        } else if (op === "$type") {
          if (arg === "number" && !vals.some((v) => typeof v === "number")) return false;
        } else if (op === "$exists") {
          const exists = vals.length > 0;
          if (Boolean(arg) !== exists) return false;
        } else if (op === "$regex") {
          const flags = cond.$options || "";
          const re = arg instanceof RegExp ? arg : new RegExp(String(arg), flags);
          if (!vals.some((v) => re.test(String(v || "")))) return false;
        } else if (op === "$options") {
          continue;
        }
      }
      return true;
    }
  }
  if (cond === null) {
    return vals.length === 0 || vals.some((v) => v == null);
  }
  return vals.some((v) => (Array.isArray(v) ? v.includes(cond) : v === cond));
}

function matches(doc, filter = {}) {
  for (const [k, v] of Object.entries(filter)) {
    if (k === "$and") {
      if (!v.every((sub) => matches(doc, sub))) return false;
      continue;
    }
    if (k === "$or") {
      if (!v.some((sub) => matches(doc, sub))) return false;
      continue;
    }
    const vals = getPath(doc, k);
    if (!matchValue(vals, v)) return false;
  }
  return true;
}

function setNested(obj, pathStr, val) {
  const parts = String(pathStr).split(".");
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur[parts[i]] || typeof cur[parts[i]] !== "object") cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = val;
}

function unsetNested(obj, pathStr) {
  const parts = String(pathStr).split(".");
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur || typeof cur !== "object") return;
    cur = cur[parts[i]];
  }
  if (cur && typeof cur === "object") delete cur[parts[parts.length - 1]];
}

function applyUpdate(doc, update, isInsert = false) {
  const out = structuredClone(doc);
  if (update.$set) {
    for (const [k, v] of Object.entries(update.$set)) {
      if (k.includes(".")) setNested(out, k, structuredClone(v));
      else out[k] = structuredClone(v);
    }
  }
  if (update.$unset) {
    for (const k of Object.keys(update.$unset)) {
      if (k.includes(".")) unsetNested(out, k);
      else delete out[k];
    }
  }
  if (update.$setOnInsert && isInsert) {
    for (const [k, v] of Object.entries(update.$setOnInsert)) {
      if (out[k] === undefined) out[k] = structuredClone(v);
    }
  }
  if (update.$inc) {
    for (const [k, v] of Object.entries(update.$inc)) {
      out[k] = Number(out[k] || 0) + Number(v);
    }
  }
  if (update.$push) {
    for (const [k, v] of Object.entries(update.$push)) {
      if (!Array.isArray(out[k])) out[k] = [];
      if (v && typeof v === "object" && Array.isArray(v.$each)) {
        for (const item of v.$each) out[k].push(structuredClone(item));
        if (typeof v.$slice === "number" && v.$slice < 0) {
          out[k] = out[k].slice(v.$slice);
        }
      } else {
        out[k].push(structuredClone(v));
      }
    }
  }
  return out;
}

function projectDoc(doc, proj) {
  if (!doc) return null;
  if (!proj) return structuredClone(doc);
  const copy = structuredClone(doc);
  const includes = Object.entries(proj).filter(([, v]) => v === 1).map(([k]) => k);
  const excludes = Object.entries(proj).filter(([, v]) => v === 0).map(([k]) => k);
  if (includes.length) {
    const out = {};
    if (proj._id !== 0 && copy._id !== undefined) out._id = copy._id;
    for (const k of includes) {
      if (copy[k] !== undefined) out[k] = copy[k];
    }
    return out;
  }
  for (const k of excludes) delete copy[k];
  return copy;
}

class MockCursor {
  constructor(docs, projection) {
    this._docs = docs;
    this._projection = projection;
    this._sort = null;
    this._limit = null;
  }
  sort(spec) {
    this._sort = spec;
    return this;
  }
  skip(n) {
    this._skip = Number(n || 0);
    return this;
  }
  limit(n) {
    this._limit = n;
    return this;
  }
  async toArray() {
    let arr = this._docs.map((d) => structuredClone(d));
    if (this._sort) {
      const entries = Object.entries(this._sort);
      arr.sort((a, b) => {
        for (const [k, dir] of entries) {
          const av = a[k];
          const bv = b[k];
          if (av === bv) continue;
          if (av == null) return 1;
          if (bv == null) return -1;
          if (av < bv) return dir < 0 ? 1 : -1;
          if (av > bv) return dir < 0 ? -1 : 1;
        }
        return 0;
      });
    }
    if (this._skip) arr = arr.slice(this._skip);
    if (this._limit != null) arr = arr.slice(0, this._limit);
    return arr.map((d) => projectDoc(d, this._projection));
  }
}

class MockCollection {
  constructor(name, db) {
    this.name = name;
    this._db = db;
    this.docs = [];
    this.indexes = [];
  }

  _checkUnique(candidate, ignoreIdx = -1) {
    for (const idx of this.indexes) {
      if (!idx.opts?.unique) continue;
      const fields = Object.keys(idx.key);
      if (idx.opts.sparse && fields.some((f) => candidate[f] == null)) continue;
      for (let i = 0; i < this.docs.length; i++) {
        if (i === ignoreIdx) continue;
        const other = this.docs[i];
        if (idx.opts.sparse && fields.some((f) => other[f] == null)) continue;
        if (fields.every((f) => other[f] === candidate[f])) {
          const err = new Error(`E11000 duplicate key error in ${this.name}`);
          err.code = 11000;
          throw err;
        }
      }
    }
  }

  async createIndex(key, opts = {}) {
    this.indexes.push({ key, opts });
    return `${Object.keys(key).join("_")}_idx`;
  }

  find(filter = {}, opts = {}) {
    const matched = this.docs.filter((d) => matches(d, filter));
    return new MockCursor(matched, opts.projection);
  }

  async findOne(filter = {}, opts = {}) {
    let matched = this.docs.filter((d) => matches(d, filter));
    if (opts.sort) {
      matched = await new MockCursor(matched, null).sort(opts.sort).toArray();
    }
    if (!matched.length) return null;
    return projectDoc(matched[0], opts.projection);
  }

  async countDocuments(filter = {}) {
    return this.docs.filter((d) => matches(d, filter)).length;
  }

  async insertOne(doc) {
    const copy = { _id: crypto.randomUUID(), ...structuredClone(doc) };
    this._checkUnique(copy);
    this.docs.push(copy);
    return { insertedId: copy._id, acknowledged: true };
  }

  async updateOne(filter, update, opts = {}) {
    const idx = this.docs.findIndex((d) => matches(d, filter));
    if (idx === -1) {
      if (!opts.upsert) return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
      const base = {};
      for (const [k, v] of Object.entries(filter)) {
        if (!k.startsWith("$") && (typeof v !== "object" || v === null)) base[k] = v;
      }
      const inserted = { _id: crypto.randomUUID(), ...applyUpdate(base, update, true) };
      this._checkUnique(inserted);
      this.docs.push(inserted);
      return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: inserted._id };
    }
    const updated = applyUpdate(this.docs[idx], update, false);
    this._checkUnique(updated, idx);
    this.docs[idx] = updated;
    return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
  }

  async replaceOne(filter, replacement, opts = {}) {
    const idx = this.docs.findIndex((d) => matches(d, filter));
    const clean = structuredClone(replacement);
    delete clean._id;
    if (idx === -1) {
      if (!opts.upsert) return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
      const inserted = { _id: crypto.randomUUID(), ...clean };
      this._checkUnique(inserted);
      this.docs.push(inserted);
      return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: inserted._id };
    }
    const nextDoc = { _id: this.docs[idx]._id, ...clean };
    this._checkUnique(nextDoc, idx);
    this.docs[idx] = nextDoc;
    return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
  }

  async updateMany(filter, update) {
    let modified = 0;
    for (let i = 0; i < this.docs.length; i++) {
      if (matches(this.docs[i], filter)) {
        this.docs[i] = applyUpdate(this.docs[i], update, false);
        modified += 1;
      }
    }
    return { matchedCount: modified, modifiedCount: modified };
  }

  async findOneAndUpdate(filter, update, opts = {}) {
    const idx = this.docs.findIndex((d) => matches(d, filter));
    if (idx === -1) return null;
    const before = structuredClone(this.docs[idx]);
    const updated = applyUpdate(before, update, false);
    this._checkUnique(updated, idx);
    this.docs[idx] = updated;
    const ret = opts.returnDocument === "after" ? updated : before;
    return projectDoc(ret, opts.projection);
  }

  async deleteOne(filter) {
    const idx = this.docs.findIndex((d) => matches(d, filter));
    if (idx === -1) return { deletedCount: 0 };
    this.docs.splice(idx, 1);
    return { deletedCount: 1 };
  }

  async deleteMany(filter) {
    const before = this.docs.length;
    this.docs = this.docs.filter((d) => !matches(d, filter));
    return { deletedCount: before - this.docs.length };
  }

  aggregate(pipeline) {
    return {
      toArray: async () => {
        let rows = this.docs.map((d) => structuredClone(d));
        for (const stage of pipeline) {
          if (stage.$match) {
            rows = rows.filter((d) => matches(d, stage.$match));
          } else if (stage.$group) {
            const groups = new Map();
            const idField = String(stage.$group._id || "").replace(/^\$/, "");
            for (const r of rows) {
              const key = idField ? r[idField] : null;
              if (!groups.has(key)) groups.set(key, { _id: key, n: 0 });
              const g = groups.get(key);
              if (stage.$group.n?.$sum === 1) g.n += 1;
            }
            rows = Array.from(groups.values());
          }
        }
        return rows;
      },
    };
  }
}

class MockDb {
  constructor() {
    this._cols = new Map();
    this._txQueue = Promise.resolve();
  }

  collection(name) {
    if (!this._cols.has(name)) {
      this._cols.set(name, new MockCollection(name, this));
    }
    return this._cols.get(name);
  }

  listCollections() {
    return {
      toArray: async () => Array.from(this._cols.keys()).map((name) => ({ name })),
    };
  }

  async createCollection(name) {
    return this.collection(name);
  }

  async command(cmd) {
    if (cmd.ping) return { ok: 1 };
    if (cmd.hello) return { ok: 1, setName: "mock-rs" };
    return { ok: 1 };
  }

  _snapshot() {
    const snap = new Map();
    for (const [name, col] of this._cols.entries()) {
      snap.set(name, structuredClone(col.docs));
    }
    return snap;
  }

  _restore(snap) {
    for (const [name, col] of this._cols.entries()) {
      col.docs = snap.has(name) ? structuredClone(snap.get(name)) : [];
    }
  }
}

class MockClient {
  constructor(db) {
    this._db = db;
  }

  db() {
    return this._db;
  }

  startSession() {
    const db = this._db;
    return {
      async withTransaction(fn) {
        const run = async () => {
          const snap = db._snapshot();
          try {
            return await fn();
          } catch (err) {
            db._restore(snap);
            throw err;
          }
        };
        // Serialize transactions cleanly like MongoDB document/snapshot write locks
        const next = db._txQueue.then(run, run);
        db._txQueue = next.catch(() => {});
        return next;
      },
      async endSession() {},
    };
  }
}

async function createMockState() {
  const { ensureCollectionsAndIndexes } = require("../../db");
  const { seedDatabase } = require("../../migrations/seed");
  const db = new MockDb();
  const client = new MockClient(db);
  await ensureCollectionsAndIndexes(db);
  await seedDatabase(db);
  return {
    client,
    db,
    dbName: "aaharnest_test_mock",
    supportsTransactions: true,
    connected: true,
    async ping() {
      return true;
    },
    async close() {},
  };
}

module.exports = {
  MockDb,
  MockClient,
  createMockState,
};
