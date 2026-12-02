const providers = (ids, names) => ids.map((id, i) => ({ id, nameVi: names[i], nameEn: names[i] }));
const cities = providers(["SGN", "HAN", "DAD"], ["TP. Hồ Chí Minh", "Hà Nội", "Đà Nẵng"]);
const catalog = {
  electricity: { providers: providers(["EVNHCMC", "EVNHANOI", "EVNCPC"], ["EVN TP.HCM · Demo", "EVN Hà Nội · Demo", "EVN miền Trung · Demo"]), baseAmount: 360000 },
  water: { providers: providers(["SAWACO", "HAWACOM", "DAWACO"], ["SAWACO · Demo", "HAWACOM · Demo", "DAWACO · Demo"]), baseAmount: 185000 },
  phone_topup: { providers: providers(["VIETTEL", "VINAPHONE", "MOBIFONE"], ["Viettel · Demo", "VinaPhone · Demo", "MobiFone · Demo"]), denominations: [10000, 20000, 50000, 100000, 200000, 500000] },
  flight: { cities, cabins: providers(["ECONOMY", "BUSINESS"], ["Phổ thông", "Thương gia"]), items: [
    { id: "VB101", nameVi: "Chuyến VB101 · 09:00", nameEn: "Flight VB101 · 09:00", price: 1250000 },
    { id: "VB102", nameVi: "Chuyến VB102 · 14:30", nameEn: "Flight VB102 · 14:30", price: 1490000 },
    { id: "VB103", nameVi: "Chuyến VB103 · 19:15", nameEn: "Flight VB103 · 19:15", price: 1690000 },
  ] },
  movie: { movies: providers(["MOVIE1", "MOVIE2", "MOVIE3"], ["Hành trình xanh", "Ngày mai rực rỡ", "Thành phố về đêm"]),
    providers: providers(["CINEMA1", "CINEMA2", "CINEMA3"], ["Vul Cinema Quận 1", "Vul Cinema Thủ Đức", "Vul Cinema Hà Nội"]),
    items: [{ id: "SHOW1400", nameVi: "Suất 14:00", nameEn: "14:00 show", price: 85000 },
      { id: "SHOW1730", nameVi: "Suất 17:30", nameEn: "17:30 show", price: 95000 },
      { id: "SHOW2000", nameVi: "Suất 20:00", nameEn: "20:00 show", price: 110000 }] },
  hotel: { cities, rooms: providers(["STANDARD", "DELUXE"], ["Tiêu chuẩn", "Cao cấp"]),
    items: [{ id: "HOTEL1", nameVi: "Vul Garden Hotel", nameEn: "Vul Garden Hotel", price: 650000 },
      { id: "HOTEL2", nameVi: "Vul Riverside Hotel", nameEn: "Vul Riverside Hotel", price: 850000 },
      { id: "HOTEL3", nameVi: "Vul City Hotel", nameEn: "Vul City Hotel", price: 1100000 }] },
  ecommerce: { categories: providers(["DAILY", "TECH", "GIFT"], ["Đời sống", "Công nghệ", "Quà tặng"]),
    items: [{ id: "PRODUCT1", nameVi: "Túi vải VulBank", nameEn: "VulBank tote bag", price: 249000, remaining: 100 },
      { id: "PRODUCT2", nameVi: "Bình nước VulBank", nameEn: "VulBank water bottle", price: 149000, remaining: 100 },
      { id: "PRODUCT3", nameVi: "Bộ quà tặng VulBank", nameEn: "VulBank gift set", price: 399000, remaining: 100 }] },
};
const banks = [{ id: "MB", name: "MB Bank · Demo", accountNumber: "9704220001", recipientName: "NGUYEN VAN DEMO" },
  { id: "VCB", name: "Vietcombank · Demo", accountNumber: "9704360002", recipientName: "TRAN THI DEMO" }];
module.exports = function demoCatalog({ db, FieldValue }) {
  async function ensure() {
    const marker = db.collection("demoSettings").doc("partners-v1");
    await db.runTransaction(async (tx) => {
      if ((await tx.get(marker)).exists) return;
      for (const [service, data] of Object.entries(catalog)) tx.create(db.collection("serviceCatalog").doc(service), {
        ...data, service, version: 1, environment: "demo", active: true,
      });
      for (const bank of banks) tx.create(db.collection("demoBankRecipients").doc(`${bank.id}_${bank.accountNumber}`), {
        ...bank, status: "active", balance: 0, environment: "demo",
      });
      tx.create(marker, { initializedAt: FieldValue.serverTimestamp(), environment: "demo" });
    });
  }
  return { ensure, services: Object.keys(catalog), banks };
};
