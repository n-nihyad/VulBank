const crypto = require("node:crypto");
const ApiError = require("../shared/api-error");
const { requireAuth, requireText, requireRole } = require("../shared/validation");
const { normalizePhoneNumber } = require("../shared/phone-number");
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const failure = (message) => new ApiError("failed-precondition", message);
const day = (time) => new Date(time + 7 * 3600_000).toISOString().slice(0, 10);

module.exports = function services({ db, FieldValue, Timestamp, catalog, now = Date.now }) {
  async function customer(request) { const uid = requireAuth(request); await requireRole(db, uid, "customer"); return uid; }
  async function getCatalog(service) {
    if (!catalog.services.includes(service)) throw new ApiError("invalid-argument", "Unknown service.");
    await catalog.ensure();
    const doc = await db.collection("serviceCatalog").doc(service).get();
    if (!doc.exists || !doc.get("active")) throw failure("This service is unavailable.");
    return doc.data();
  }
  function index(values, name, choices, fallback = 0) {
    const value = values[name] === undefined ? fallback : Number(values[name]);
    if (!Number.isInteger(value) || value < 0 || value >= choices.length) throw new ApiError("invalid-argument", `Invalid ${name}.`);
    values[name] = String(value);
    return value;
  }
  function date(values, key) {
    const value = Number(values[key]);
    if (!Number.isSafeInteger(value) || day(value) < day(now()) || value > now() + 181 * 86400_000) {
      throw new ApiError("invalid-argument", "Choose a valid date within the next 180 days.");
    }
    return day(value);
  }
  function publicOrder(id, data) {
    return { orderId: id, reference: data.reference, service: data.service, amount: data.amount,
      unitPrice: data.unitPrice, quantity: data.quantity, values: data.values, option: data.option,
      customerCode: data.customerCode, customerName: data.customerName, bookingCode: data.bookingCode || null,
      status: data.status === "quoted" && data.expiresAt.toMillis() <= now() ? "expired" : data.status,
      transactionId: data.transactionId || null, expiresAtMillis: data.expiresAt.toMillis(), environment: "demo" };
  }
  function makeInventory(service, item, values, cat, quantity) {
    const base = { service, itemId: item.id, units: quantity };
    const key = (parts) => hash([service, item.id, ...parts].join(":"));
    if (service === "movie") return [{ ...base, key: key([values.show_date, values.provider, values.movie]),
      capacity: 12, seats: values.seats.split(/\s*,\s*/) }];
    if (service === "flight") return [{ ...base, key: key([values.departure, values.from, values.to, values.cabin]), capacity: 50 }];
    if (service === "hotel") {
      const rows = [];
      for (let at = Date.parse(values.checkin); at < Date.parse(values.checkout); at += 86400_000) {
        rows.push({ ...base, units: 1, key: key([day(at), values.room, values.city]), capacity: 10 });
      }
      return rows;
    }
    return [{ ...base, key: key(["stock"]), capacity: cat.items.find((row) => row.id === item.id).remaining }];
  }
  async function readInventory(tx, allocations) {
    const rows = [];
    for (const allocation of allocations || []) {
      const ref = db.collection("bookingInventory").doc(allocation.key);
      const snapshot = await (tx ? tx.get(ref) : ref.get());
      const sold = snapshot.exists ? snapshot.get("sold") || 0 : 0;
      const seats = snapshot.exists ? snapshot.get("seats") || [] : [];
      if (sold + allocation.units > allocation.capacity
        || allocation.seats && allocation.seats.some((seat) => seats.includes(seat))) {
        throw failure("This option is no longer available. Choose another option.");
      }
      rows.push({ ref, allocation, sold, seats });
    }
    return rows;
  }
  return {
    readInventory, publicOrder,
    actions: {
      async getServiceAvailability(request) {
        await customer(request);
        const { service } = request.data, cat = await getCatalog(service);
        if (service !== "movie") return { unavailableSeats: [], environment: "demo" };
        const values = { ...(request.data.values || {}) };
        index(values, "movie", cat.movies); index(values, "provider", cat.providers);
        values.show_date = date(values, "show_date"); values.seats = "A1";
        const item = cat.items[index({ option: request.data.option }, "option", cat.items)];
        const inventory = makeInventory(service, item, values, cat, 1)[0];
        const row = await db.collection("bookingInventory").doc(inventory.key).get();
        return { unavailableSeats: row.exists ? row.get("seats") || [] : [], environment: "demo" };
      },
      async getUtilityCatalog(request) {
        await customer(request);
        return getCatalog(requireText(request.data.service, "service", 30));
      },
      async quoteServiceOrder(request) {
        const uid = await customer(request);
        const data = request.data || {};
        const service = requireText(data.service, "service", 30), cat = await getCatalog(service);
        if (data.catalogVersion !== cat.version) throw failure("Service catalog changed. Reload this screen.");
        if (!data.values || typeof data.values !== "object" || Array.isArray(data.values)) throw new ApiError("invalid-argument", "Service details are required.");
        const values = {};
        for (const [key, value] of Object.entries(data.values)) {
          if (!/^[a-z_]{1,30}$/.test(key) || typeof value !== "string" || value.length > 300) throw new ApiError("invalid-argument", "Invalid service detail.");
          values[key] = value.trim();
        }
        const requestId = requireText(data.requestId, "request ID", 80);
        if (!/^[a-zA-Z0-9-]{16,80}$/.test(requestId)) throw new ApiError("invalid-argument", "Invalid request ID.");
        let amount, unitPrice, quantity = 1, option = 0, invoiceId = null, item = null;
        let customerCode = "", invoice = null;
        const profile = await db.collection("users").doc(uid).get();
        if (["electricity", "water", "phone_topup"].includes(service)) {
          const provider = cat.providers[index(values, "provider", cat.providers)];
          values.providerId = provider.id;
          if (service === "phone_topup") {
            customerCode = normalizePhoneNumber(values.phone);
            amount = Number(data.amount);
            if (!customerCode || !cat.denominations.includes(amount)) throw new ApiError("invalid-argument", "Choose a valid phone number and denomination.");
            values.phone = customerCode;
          } else {
            customerCode = requireText(values.code, "customer code", 40).toUpperCase();
            if (!/^[a-zA-Z0-9_.-]{2,40}$/.test(customerCode)) throw new ApiError("invalid-argument", "Invalid customer code.");
            const period = day(now()).slice(0, 7);
            values.code = customerCode;
            invoiceId = hash(`${service}:${provider.id}:${customerCode}:${period}`);
            const invoiceSnapshot = await db.collection("utilityInvoices").doc(invoiceId).get();
            invoice = invoiceSnapshot.exists ? invoiceSnapshot.data() : { uid, service, providerId: provider.id,
              customerCode, period, amount: cat.baseAmount + parseInt(invoiceId.slice(0, 2), 16) % 5 * 10000,
              customerName: profile.get("fullName"), status: "unpaid", environment: "demo" };
            if (invoice.status !== "unpaid") throw failure("This bill has already been paid.");
            amount = invoice.amount;
          }
          unitPrice = amount;
        } else {
          option = index({ option: data.option }, "option", cat.items);
          item = cat.items[option]; unitPrice = item.price;
          values.name = requireText(values.name, "contact name", 100);
          const phone = normalizePhoneNumber(values.contact_phone);
          if (!phone) throw new ApiError("invalid-argument", "Enter a valid contact phone.");
          values.contact_phone = phone;
          if (service === "ecommerce") {
            values.address = requireText(values.address, "delivery address", 200);
            index(values, "category", cat.categories);
            quantity = index(values, "quantity", [1, 2, 3, 4, 5]) + 1;
          } else {
            values.email = requireText(values.email, "contact email", 254);
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) throw new ApiError("invalid-argument", "Invalid contact email.");
          }
          if (service === "flight") {
            const from = index(values, "from", cat.cities), to = index(values, "to", cat.cities, 1);
            if (from === to) throw new ApiError("invalid-argument", "Choose two different cities.");
            index(values, "cabin", cat.cabins); values.departure = date(values, "departure");
            quantity = index(values, "count", [1, 2, 3, 4]) + 1;
            if (Number(values.cabin) === 1) unitPrice *= 2;
          } else if (service === "movie") {
            index(values, "movie", cat.movies); index(values, "provider", cat.providers);
            values.show_date = date(values, "show_date");
            const seats = requireText(values.seats, "seats", 40).split(/\s*,\s*/);
            if (seats.length > 4 || new Set(seats).size !== seats.length || seats.some((seat) => !/^[ABC][1-4]$/.test(seat))) {
              throw new ApiError("invalid-argument", "Choose one to four different seats.");
            }
            values.seats = seats.join(", "); quantity = seats.length;
          } else if (service === "hotel") {
            index(values, "city", cat.cities); index(values, "room", cat.rooms);
            index(values, "guests", [1, 2, 3, 4], 1);
            values.checkin = date(values, "checkin"); values.checkout = date(values, "checkout");
            quantity = (Date.parse(values.checkout) - Date.parse(values.checkin)) / 86400_000;
            if (!Number.isInteger(quantity) || quantity < 1 || quantity > 30) throw new ApiError("invalid-argument", "Choose a stay of one to thirty nights.");
            if (Number(values.room) === 1) unitPrice += 200000;
          }
          amount = unitPrice * quantity;
        }
        if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 50_000_000) throw new ApiError("out-of-range", "Invalid order total.");
        const inventory = item ? makeInventory(service, item, values, cat, quantity) : [];
        const id = hash(`${uid}:${requestId}`), ref = db.collection("serviceOrders").doc(id);
        const requestHash = hash(JSON.stringify({ service, values: Object.fromEntries(Object.entries(values).sort()), amount, option }));
        return db.runTransaction(async (tx) => {
          const existing = await tx.get(ref);
          if (existing.exists) {
            if (existing.get("requestHash") !== requestHash) throw new ApiError("already-exists", "This request ID was used for a different order.");
            return publicOrder(id, existing.data());
          }
          let createInvoice = false, invoiceCustomerName = invoice?.customerName;
          if (invoiceId) {
            const current = await tx.get(db.collection("utilityInvoices").doc(invoiceId));
            if (current.exists && current.get("status") !== "unpaid") throw failure("This bill has already been paid.");
            if (current.exists && current.get("amount") !== amount) throw failure("Bill amount changed. Look up the bill again.");
            createInvoice = !current.exists;
            if (current.exists) invoiceCustomerName = current.get("customerName");
          }
          await readInventory(tx, inventory);
          const order = { uid, service, amount, unitPrice, quantity, option, values, invoiceId, inventory,
            customerCode, customerName: invoiceCustomerName || profile.get("fullName") || "", catalogVersion: cat.version,
            status: "quoted", reference: `VB-${id.slice(0, 12).toUpperCase()}`, requestHash,
            expiresAt: Timestamp.fromMillis(now() + 30 * 60_000), createdAt: FieldValue.serverTimestamp(), environment: "demo" };
          if (createInvoice) tx.create(db.collection("utilityInvoices").doc(invoiceId), invoice);
          tx.create(ref, order);
          return publicOrder(id, order);
        });
      },
      async getServiceOrder(request) {
        const uid = requireAuth(request), id = requireText(request.data.orderId, "order ID", 64);
        if (!/^[a-f0-9]{64}$/.test(id)) throw new ApiError("invalid-argument", "Invalid order ID.");
        const order = await db.collection("serviceOrders").doc(id).get();
        if (!order.exists) throw new ApiError("not-found", "Order not found.");
        if (order.get("uid") !== uid) await requireRole(db, uid, "officer");
        return publicOrder(id, order.data());
      },
    },
  };
};
