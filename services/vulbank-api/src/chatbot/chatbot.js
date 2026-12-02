function normalizeLanguage(language) {
  if (typeof language !== "string" || language.length > 35) return null;
  const code = language.trim().toLowerCase().split(/[-_]/, 1)[0];
  return code === "vi" || code === "en" ? code : null;
}

function detectLanguage(message) {
  const original = message.normalize("NFC");
  if (/[àáạảãăằắặẳẵâầấậẩẫèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/iu.test(original)) return "vi";
  const words = original.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (/\b(?:xin chao|chao ban|ban oi|chuyen khoan|chuyen tien|thanh toan|nap tien|dat ve|mua ve|dat phong|dat cho|don hang|mua sam|xem phim|khach san|hoa don|dien thoai|tai khoan|so du|tiet kiem|chi nhanh|lai suat|lich su|giao dich|ngan hang|han muc|mat khau|bao mat|dang nhap|dang ky|ho tro|bao nhieu|lam sao|co the|co ai|o day|la gi|cam on)\b/u.test(words)
    || /\b(?:toi|minh|tui|giup|muon|khong|duoc|chua|nhe|phim|chuyen|nap|ko)\b/u.test(words)) return "vi";
  if (/\b(?:i|me|my|can|could|would|please|help|what|where|when|why|how|show|open|find|book|pay|tell|thanks|hello|hi|yes|no|good|greetings|balance|account|transfer|transaction|history|bill|water|electricity|phone|flight|movie|cinema|hotel|shopping|saving|mortgage|loan)\b/u.test(words)) return "en";
  return null;
}

function resolveLanguage(message, preferredLanguage, aiLanguage) {
  return normalizeLanguage(aiLanguage) || detectLanguage(message) || normalizeLanguage(preferredLanguage) || "vi";
}

function classify(message, { language, forceLanguage = false } = {}) {
  const text = message.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d");
  const has = (...terms) => terms.some((term) => text.includes(term));
  const vi = (forceLanguage ? normalizeLanguage(language) || "vi" : resolveLanguage(message, language)) === "vi";
  const answer = (intent, en, vn, deepLink) => ({ intent, response: vi ? vn : en, deepLink });
  if (has("withdraw", "rut tien", "nap tien mat", "cash deposit", "counter", "tai quay")) return answer("cash_counter",
    "Visit a branch for a receipt. In Counter transactions, review it, enter your PIN and confirm the System OTP. From 5,000,000 VND, verify your face after OTP.",
    "Đến chi nhánh để nhân viên lập chứng từ. Mở Giao dịch tại quầy, kiểm tra, nhập PIN và xác nhận System OTP. Từ 5 triệu đồng, xác minh khuôn mặt sau OTP.", "vulbank://counter");
  if (has("fee", "phi giao dich", "phi chuyen", "bieu phi")) return answer("fees",
    "Review the amount and any displayed fees before confirmation. Bank staff can explain the fee policy for your account.",
    "Vui lòng kiểm tra số tiền và phí được hiển thị trước khi xác nhận. Nhân viên có thể hỗ trợ tra cứu biểu phí áp dụng cho tài khoản.", "vulbank://accounts");
  if (has("interest", "lai suat", "loi nhuan", "tien lai")) return answer("saving_interest",
    "Open a saving account to see its annual interest rate and estimated monthly profit: balance × annual rate / 100 / 12.",
    "Mở tài khoản tiết kiệm để xem lãi suất năm và lợi nhuận tháng dự tính: số dư × lãi suất năm / 100 / 12.", "vulbank://accounts");
  if (has("repay", "loan payment", "tra no", "tra khoan vay")) return answer("loan_payment",
    "Open your loan account to see the next installment and due date. Choose Repay, enter your PIN and confirm the System OTP.",
    "Mở tài khoản vay để xem kỳ trả và ngày đến hạn. Chọn Trả nợ, nhập PIN và xác nhận System OTP.", "vulbank://accounts");
  if (has("password", "mat khau", "security", "bao mat", "otp", "ekyc")) return answer("security",
    "Manage your password, transaction PIN and biometric login in Profile. Keep your password and verification codes private. If you lose your phone, contact bank staff to lock access.",
    "Quản lý mật khẩu, PIN giao dịch và đăng nhập sinh trắc học trong Hồ sơ. Giữ kín mật khẩu và mã xác nhận. Nếu mất điện thoại, hãy liên hệ nhân viên để khóa truy cập.", "vulbank://profile");
  if (has("profile", "ho so", "doi so dien thoai", "change phone")) return answer("profile",
    "In Profile, enter the new phone number and capture a face photo. Your number updates after verification succeeds.",
    "Trong Hồ sơ, nhập số điện thoại mới rồi chụp ảnh khuôn mặt. Số điện thoại cập nhật sau khi xác minh thành công.", "vulbank://profile");
  if (has("top up", "top-up", "topup", "phone", "dien thoai", "nap tien di dong")) {
    return answer("phone_topup", "Open mobile top-up. Choose an account and confirm with OTP.",
      "Mở nạp điện thoại. Chọn tài khoản và xác nhận bằng OTP.", "vulbank://utilities/pay?service=phone_topup");
  }
  if (has("electricity", "tien dien", "hoa don dien")) return answer("electricity",
    "Open electricity payments and enter your customer code.", "Mở thanh toán tiền điện và nhập mã khách hàng.", "vulbank://utilities/pay?service=electricity");
  if (has("water", "tien nuoc", "hoa don nuoc")) return answer("water",
    "Open water payments and enter your customer code.", "Mở thanh toán tiền nước và nhập mã khách hàng.", "vulbank://utilities/pay?service=water");
  for (const [terms, service, vn] of [
    [["flight", "may bay"], "flight", "vé máy bay"], [["movie", "cinema", "xem phim"], "movie", "vé xem phim"],
    [["hotel", "khach san"], "hotel", "khách sạn"], [["shopping", "e-commerce", "mua sam"], "ecommerce", "mua sắm"],
  ]) if (has(...terms)) return answer(service, `Open ${service} purchases. Enter the booking or order code.`,
    `Mở thanh toán ${vn}. Nhập mã đặt chỗ hoặc đơn hàng.`, `vulbank://utilities/pay?service=${service}`);
  if (has("branch", "chi nhanh", "ngan hang gan", "duong di")) return answer("branch_locator",
    "Open the map and use your location to find a walking route to a nearby branch.",
    "Mở bản đồ và dùng vị trí của bạn để tìm đường đi bộ đến chi nhánh gần nhất.", "vulbank://branches");
  if (has("transfer", "chuyen tien", "chuyen khoan")) return answer("transfer", "Open a bank transfer. Review the recipient and amount before OTP.",
    "Mở chuyển khoản. Kiểm tra người nhận và số tiền trước khi nhập OTP.", "vulbank://transfer");
  if (has("this month", "thang nay", "monthly transactions", "monthly history", "of the month", "thang hien tai")) return answer("monthly_transactions",
    "Open the last six months of transactions, grouped by month. Enter a month in the search bar to find its entries.",
    "Mở lịch sử giao dịch trong 6 tháng gần nhất, được nhóm theo tháng. Nhập tháng cần xem vào ô tìm kiếm để tra cứu.", "vulbank://accounts/history?currentMonth=true");
  if (has("transaction", "history", "giao dich", "lich su")) return answer("transaction_history",
    "Open the last six months of transactions. Search by reference, account, description or amount and select an entry for its receipt.",
    "Mở lịch sử giao dịch trong 6 tháng gần nhất. Tìm theo mã giao dịch, tài khoản, nội dung hoặc số tiền và chọn giao dịch để xem chi tiết.", "vulbank://accounts/history?currentMonth=false");
  if (has("bill", "hoa don")) return answer("pay_bill", "Open bill payments. Choose electricity or water.",
    "Mở thanh toán hóa đơn và chọn điện hoặc nước.", "vulbank://utilities/pay?service=electricity");
  if (has("balance", "account", "so du", "tai khoan", "lai suat", "tiet kiem", "mortgage")) return answer("account_balance",
    "Open your checking, saving and mortgage accounts. Saving profit is an estimate, not a credited payment.",
    "Mở tài khoản thanh toán, tiết kiệm và vay. Lãi tiết kiệm hiển thị là ước tính.", "vulbank://accounts");
  return answer("general", "I can help with accounts, transaction history, transfers, bills, mobile top-ups, bookings and nearby branches. What would you like to do?",
    "Tôi có thể hỗ trợ tài khoản, lịch sử giao dịch, chuyển tiền, hóa đơn, nạp điện thoại, đặt vé và chi nhánh. Bạn muốn thực hiện tác vụ nào?", null);
}
module.exports = { classify, resolveLanguage };
