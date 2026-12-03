class TestTimestamp {
  constructor(ms) { this.ms = ms; }
  toMillis() { return this.ms; }
  static fromMillis(ms) { return new TestTimestamp(ms); }
}
function clone(value) {
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof TestTimestamp) return new TestTimestamp(value.ms);
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clone(v)]));
  return value;
}
class MemoryStore {
  constructor(records = {}) { this.records = clone(records); this.sequence = 0; this.queue = Promise.resolve(); }
  snapshot(path) {
    const data = clone(this.records[path]);
    const id = path.split("/").at(-1);
    return { id, ref: { id, path }, exists: !!data, data: () => data, get: (field) => data && data[field] };
  }
  query(name, filters = [], ordering = [], maximum = Infinity) {
    const store = this;
    const query = { isQuery: true, name, filters, ordering, maximum,
      where(field, operator, value) { return store.query(name, [...filters, { field, operator, value }], ordering, maximum); },
      orderBy(field, direction = "asc") { return store.query(name, filters, [...ordering, { field, direction }], maximum); },
      limit(value) { return store.query(name, filters, ordering, value); },
      async get() { return store.querySnapshot(query); },
    };
    return query;
  }
  querySnapshot(query) {
    const comparable = (value) => value instanceof TestTimestamp ? value.toMillis() : value;
    let docs = Object.keys(this.records).filter((path) => path.startsWith(`${query.name}/`)
      && path.slice(query.name.length + 1).indexOf("/") === -1).map((path) => this.snapshot(path));
    for (const { field, operator, value } of query.filters) docs = docs.filter((doc) => {
      const actual = comparable(doc.get(field)), expected = comparable(value);
      if (operator === "==") return actual === expected;
      if (operator === "in") return value.includes(actual);
      if (operator === ">") return actual > expected;
      if (operator === ">=") return actual >= expected;
      if (operator === "<") return actual < expected;
      if (operator === "<=") return actual <= expected;
      throw new Error(`Unsupported test query ${operator}`);
    });
    docs.sort((a, b) => {
      for (const { field, direction } of query.ordering) {
        const av = comparable(a.get(field)), bv = comparable(b.get(field));
        if (av !== bv) return (av < bv ? -1 : 1) * (direction === "desc" ? -1 : 1);
      }
      return a.id.localeCompare(b.id);
    });
    docs = docs.slice(0, query.maximum);
    return { docs, size: docs.length, empty: docs.length === 0 };
  }
  collection(name) {
    return { ...this.query(name), doc: (id = `generated-${++this.sequence}`) => {
      const path = `${name}/${id}`;
      return {
        id, path, get: async () => this.snapshot(path),
        update: async (data) => { if (!this.records[path]) throw new Error("Not found"); Object.assign(this.records[path], clone(data)); },
        set: async (data) => { this.records[path] = clone(data); },
      };
    } };
  }
  async runTransaction(callback) {
    const task = this.queue.then(async () => {
      const writes = [];
      const transaction = {
        get: async (ref) => { if (writes.length) throw new Error("Reads must precede writes"); return ref.isQuery ? this.querySnapshot(ref) : this.snapshot(ref.path); },
        create: (ref, data) => writes.push({ action: "create", ref, data }),
        set: (ref, data, options) => writes.push({ action: options?.merge ? "merge" : "set", ref, data }),
        update: (ref, data) => writes.push({ action: "update", ref, data }),
        delete: (ref) => writes.push({ action: "delete", ref }),
      };
      const result = await callback(transaction);
      const updated = clone(this.records);
      for (const { action, ref, data } of writes) {
        if (action === "delete") { delete updated[ref.path]; continue; }
        if (action === "create" && updated[ref.path]) throw new Error("Already exists");
        if (action === "update" && !updated[ref.path]) throw new Error("Not found");
        updated[ref.path] = ["update", "merge"].includes(action) ? { ...updated[ref.path], ...clone(data) } : clone(data);
      }
      this.records = updated;
      return result;
    });
    this.queue = task.catch(() => {});
    return task;
  }
}
module.exports = { MemoryStore, TestTimestamp };
