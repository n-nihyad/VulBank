function searchName(value) {
  return String(value || "").normalize("NFD").replace(/\p{Diacritic}/gu, "")
    .replace(/[đĐ]/g, "d").toLowerCase().trim().replace(/\s+/g, " ");
}
module.exports = { searchName };
