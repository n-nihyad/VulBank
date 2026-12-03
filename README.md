# VulBank

VulBank là ứng dụng ngân hàng Android viết bằng Java/XML. Khách hàng dùng ứng dụng để quản lý tài khoản, chuyển tiền, xem lịch sử và thanh toán tiện ích. Nhân viên dùng ứng dụng để mở hồ sơ tại quầy, xử lý yêu cầu của khách và theo dõi giao dịch. Android đăng nhập bằng Firebase Auth, đọc dữ liệu theo Firestore Rules và gửi yêu cầu nghiệp vụ qua Express. Express kiểm tra quyền, xác thực giao dịch và ghi sổ trên Firestore.

| Thành phần | Thư mục | Kết nối |
| --- | --- | --- |
| Android | [mobile](mobile) | Firebase Authentication, Firestore và Express qua HTTPS |
| Express | [services/vulbank-api](services/vulbank-api) | Firebase Admin, Supabase Storage và Face Verification Service |
| Face Verification Service | [services/face-verification-service](services/face-verification-service) | FastAPI, InsightFace `buffalo_sc` và mô hình chống giả mạo `anti-spoof-mn3` |
| Firestore | [firebase](firebase) | Rules, indexes và cấu hình emulator dùng cho kiểm thử |

## Tích hợp thật, sandbox và mock

| Loại | Phạm vi |
| --- | --- |
| Tích hợp thật | Firebase Auth quản lý danh tính, Firestore lưu hồ sơ và sổ giao dịch, Supabase Storage lưu ảnh riêng tư. Face Service chạy mô hình xác minh trên dữ liệu ảnh do Express chuyển tiếp. |
| Tích hợp thật theo cấu hình | Resend gửi thông tin đăng nhập ban đầu khi mở hồ sơ tại quầy. Geoapify cung cấp bản đồ/chỉ đường. Chatbot dùng Gemini khi bật và xử lý ý định cục bộ khi tắt. |
| Sandbox | Nạp tiền qua VNPay Sandbox. IPN có chữ ký hợp lệ mới ghi có. Trang return hướng dẫn khách quay lại ứng dụng để kiểm tra trạng thái. |
| Mock nghiệp vụ | Chuyển sang tài khoản MB/VCB demo, điện, nước, nạp điện thoại, chuyến bay, rạp phim, khách sạn và mua sắm. Danh mục và kết quả nằm trong Firestore thử nghiệm. Express ghi sổ trên số dư demo. |
| Dữ liệu mẫu độc lập | Internet là bộ mã và kết quả mock tham chiếu. Android và Express hiện chưa có chức năng thanh toán Internet. |

## Luồng nghiệp vụ

- Nhân viên đối chiếu CCCD gốc tại quầy, tải ảnh mặt trước CCCD và chụp khách. Express lưu ảnh chụp làm mẫu eKYC trong bucket riêng tư rồi tạo hồ sơ và tài khoản. Thông tin đăng nhập ban đầu được gửi qua Resend.
- Khách xác nhận mật khẩu để đặt PIN sáu chữ số trong Hồ sơ. Khi thanh toán, nhập PIN và xác nhận System OTP trong app. Từ **5.000.000 VND**, giao dịch cần thêm Active Liveness và đối chiếu eKYC. OTP và bước xác minh khuôn mặt có thời hạn riêng, tối đa 5 phút cho mỗi bước.
- Đăng nhập sinh trắc học dùng BiometricPrompt và khóa Android Keystore. Quên mật khẩu và đổi số trực tiếp dùng Active Liveness với mẫu ảnh đã đăng ký. Khi cần đổi số tại quầy, khách gửi yêu cầu và nhân viên đối chiếu danh tính trước khi quyết định. Hệ thống thu hồi phiên cũ khi đổi số hoàn tất.
- Giao dịch kiểm tra quyền sở hữu, trạng thái tài khoản, số dư và hạn mức. Nạp/rút tiền mặt bắt đầu từ chứng từ do nhân viên ghi nhận, sau đó khách xác nhận trong app. Chuyển khoản, trả khoản vay và mua tiện ích cùng dùng quy trình xác thực và ghi sổ.

## Dữ liệu demo

[Dữ liệu tổng hợp](services/vulbank-api/data/firestore-manual-data.json) chứa thông tin Firebase Auth, hồ sơ, số dư, lịch sử và kết quả mong đợi. Các file `*.commit.json` là payload Firestore REST cùng bộ dữ liệu. Số dư bên dưới là số dư tài khoản thanh toán sau khi ghi nhận lịch sử mẫu.

| Vai trò | Email Firebase Auth | Tài khoản thanh toán | Số dư (VND) |
| --- | --- | --- | ---: |
| Nhân viên | `nv@vb.test` | — | — |
| Khách Nguyễn Minh An | `kh1@vb.test` | `8100000001` | 30.000.000 |
| Khách Trần Hoài Bình | `kh2@vb.test` | `8100000002` | 12.500.000 |
| Khách Lê Ngọc Chi | `kh3@vb.test` | `8100000003` | 5.000.000 |
| Khách Phạm Quốc Dũng | `kh4@vb.test` | `8100000004` | 650.000 |
| Khách Võ Thanh Hà | `kh5@vb.test` | `8100000005` | 0 |

Quản trị viên đặt mật khẩu khi tạo người dùng trong Firebase Auth thử nghiệm. Mỗi khách tự đặt PIN trong Hồ sơ. Email miền `.test` dùng làm định danh đăng nhập. Các ca mở hồ sơ có gửi email cần một địa chỉ thử nghiệm nhận được thư.

### Mã hóa đơn và nạp điện thoại

Seed điện và nước áp dụng cho **kỳ 2026-12 theo UTC+7**. Khi sang kỳ khác, API tính ID hóa đơn từ kỳ hiện tại. Các mã `VBPAID...` cần bản ghi tương ứng của kỳ mới để giữ trạng thái đã trả tiền.

| Dịch vụ · nhà cung cấp | Đầu vào | Kết quả trong app/API hiện tại |
| --- | --- | --- |
| Điện · EVN TP.HCM (`EVNHCMC`) | `VBDEMO01E` / `VBPAID01E` | Còn nợ 370.000 VND và có thể thanh toán / hóa đơn đã trả bị từ chối thanh toán lại. |
| Nước · SAWACO (`SAWACO`) | `VBDEMO01W` / `VBPAID01W` | Còn nợ 190.000 VND và có thể thanh toán / hóa đơn đã trả bị từ chối thanh toán lại. |
| Điện và nước · cùng nhà cung cấp ở trên | `VBDEMO05E` / `VBDEMO05W`, nguồn `8100000005` | Có báo giá, bước thanh toán báo số dư không đủ. |
| Điện và nước · cùng nhà cung cấp ở trên | `VBUNKNOWNE` / `VBUNKNOWNW` | Mã hợp lệ chưa có bản ghi được API tạo hóa đơn mock và trả báo giá. Mã `@` bị từ chối do sai định dạng. |
| Điện thoại · Viettel (`VIETTEL`) | `0900000102`, 100.000 VND | Báo giá hợp lệ. Có thể nạp từ `8100000001`. Nguồn `8100000005` báo số dư không đủ. |
| Điện thoại · Viettel (`VIETTEL`) | `09012` hoặc mệnh giá 12.345 VND | API từ chối số sai định dạng hoặc mệnh giá ngoài danh mục. API vẫn báo giá cho số đúng định dạng chưa có trong seed. |
| Điện thoại · Viettel (`VIETTEL`) | `0900000102`, 50.000 VND | Ca đã nạp nằm trong lịch sử của `kh2@vb.test`. Mỗi đơn nạp là một lần mua riêng. |

Internet chỉ có dữ liệu tham chiếu trong `scenarios.utilities.internet`.

| Nhà cung cấp mock | Mã | Trạng thái mô phỏng |
| --- | --- | --- |
| VNPT | `VBDEMO01I` | Còn nợ 220.000 VND, thanh toán thành công. |
| FPT Telecom | `VBPAID01I` | Đã trả 250.000 VND, từ chối thanh toán lại. |
| Viettel | `VBUNKNOWNI` | Không tìm thấy hóa đơn. |
| VNPT | `VBFAIL01I` | Còn nợ 240.000 VND, thanh toán thất bại vì thiếu tiền. |

### Ảnh eKYC tham chiếu

[Ảnh chân dung tổng hợp](services/vulbank-api/data/ekyc-reference-demo.png) dùng cho ca đọc ảnh riêng tư của nhân viên trong môi trường thử nghiệm. Để bật ca này, tải PNG lên bucket riêng tư tại đường dẫn trong `referenceImage.storagePath`, rồi điền giá trị đó vào `users/{uid}.ekycReferencePhotoPath` của tài khoản ghi trong `referenceImage`. Giữ `ekycStatus: pending` cho hồ sơ seed. Ca Active Liveness thành công cần ảnh chụp người thử nghiệm khi nhân viên tạo hồ sơ mới tại quầy.

## Kiểm thử

| Phạm vi | Lệnh |
| --- | --- |
| Express | Từ `services/vulbank-api/`, chạy `npm ci`, `npm run lint`, `npm run build` và `npm test`. |
| Firebase và Express | Sau khi cài dependencies của API, chạy `npm ci` và `npm run test:rules` trong `firebase/`. Bộ kiểm thử dùng Firebase Auth/Firestore Emulator với `demo-vulbank`, adapter lưu ảnh trong bộ nhớ và Face Service giả lập. |
| Face Service | Từ `services/face-verification-service/`, cài `python -m pip install -r requirements-dev.txt` rồi chạy `python -m pytest -q`. Dockerfile đóng gói hai mô hình dùng khi chạy dịch vụ. |
| Android | Từ `mobile/`, chạy `.\gradlew.bat :app:assembleDebug :app:testDebugUnitTest :app:lintDebug`. Dùng `.\gradlew.bat :app:connectedDebugAndroidTest` khi có emulator hoặc thiết bị. |

Trên Render, đặt Root Directory lần lượt là `services/vulbank-api` và `services/face-verification-service` cho hai dịch vụ. Dùng `/health` làm health check, đặt `PORT=8000` cho Face Service khi chạy Docker và dùng URL HTTPS của Face Service cho Express. Chạy `npm run preflight` để kiểm tra bộ cấu hình triển khai đầy đủ, gồm Face Service/Supabase qua HTTPS, VNPay Sandbox và Geoapify. VNPay cần IPN `/api/payments/vnpay/ipn` và return URL `/api/payments/vnpay/return` trên host Express.

## Đề bài đồ án

Tài liệu này tách đề bài thành hai phần: **(A) Source code** và **(B) Báo cáo tài liệu**, kèm phần **(C) Sản phẩm bàn giao chung**.

---

### PHẦN A – SOURCE CODE

#### A1. Yêu cầu kỹ thuật cho source code

| # | Yêu cầu |
|---|---------|
| 1 | Phát triển **ứng dụng Android** đáp ứng toàn bộ yêu cầu nghiệp vụ bên dưới. |
| 2 | **Lưu toàn bộ dữ liệu trong database**. Có thể dùng SQLite trên thiết bị, nhưng **ưu tiên database trên cloud** (ví dụ Google Firebase). |
| 3 | **Triển khai (deploy) lên Google Play Store** để người dùng bất kỳ có thể tải về, cài đặt và sử dụng. |

#### A2. Các chức năng cần lập trình

##### 1. Phân quyền người dùng (User profiles)
- Hai loại người dùng: **khách hàng** và **nhân viên ngân hàng**, mỗi loại có **giao diện và quyền hạn riêng**.
- Nhân viên ngân hàng:
  - Tạo tài khoản cho khách hàng.
  - Sửa dữ liệu khách hàng theo yêu cầu của khách.
- Khách hàng:
  - Xem thông tin ngân hàng của mình và chỉnh sửa thông tin.

##### 2. Bảo mật (Security)
- Màn hình **đăng nhập**.
- **eKYC** để định danh khách hàng:
  - Nhân viên hỗ trợ khách cung cấp thông tin định danh bằng **dữ liệu sinh trắc học** (ví dụ quét khuôn mặt, tải ảnh lên hệ thống).
  - Ảnh khuôn mặt dùng để **xác thực khi thực hiện giao dịch giá trị lớn**.
- **Xác thực hai yếu tố (2FA)**: mọi giao dịch phải qua OTP (mật khẩu dùng một lần) mới được lưu vào hệ thống.

##### 3. Quản lý tài khoản (Account management)
Ba loại tài khoản: **thanh toán (checking)**, **tiết kiệm (saving)**, **thế chấp/vay (mortgage)**. Mỗi loại có **giao diện hiển thị riêng**.
- Xem **số dư** tài khoản checking và saving.
- Xem **lãi suất** và **lợi nhuận mỗi tháng** của tài khoản tiết kiệm.
- Nhân viên ngân hàng có thể **chỉnh lãi suất** theo chính sách ngân hàng.
- Xem **số tiền phải trả mỗi tháng hoặc mỗi hai tuần** của tài khoản mortgage.
- Xem **lịch sử giao dịch** của tài khoản.
- **Nạp tiền (deposit)** và **rút tiền (withdraw)**.

##### 4. Quản lý giao dịch (Transaction management)
- Thực hiện giao dịch theo yêu cầu bảo mật ở mục 2 (OTP, eKYC với giao dịch lớn).
- Hệ thống **kiểm tra tính hợp lệ** của giao dịch trước khi lưu vào database.
- **Chuyển tiền** cùng ngân hàng và **liên ngân hàng**.
- **Tích hợp cổng thanh toán** như VNPay hoặc Stripe.

##### 5. Tiện ích (Utilities)
- Thanh toán **hóa đơn điện, nước**.
- **Nạp tiền điện thoại**.
- **Mua vé máy bay, vé xem phim, đặt phòng khách sạn**, hoặc thanh toán sản phẩm trên sàn thương mại điện tử.

##### 6. Điều hướng (Navigation)
- **Định vị** vị trí người dùng.
- Hiển thị người dùng trên **bản đồ** cùng **các chi nhánh/phòng giao dịch gần đó**.
- **Gợi ý thông minh đường đi bộ ngắn nhất** đến chi nhánh gần nhất.

##### 7. Chatbot AI
- Tích hợp **chatbot thông minh** để người dùng hỏi đáp trên màn hình chat.
- Chatbot trả lời kèm **liên kết đến chức năng** tương ứng: nạp tiền điện thoại, thanh toán hóa đơn hàng tháng, xem giao dịch trong tháng và các hoạt động tài chính khác.

---

### PHẦN B – BÁO CÁO TÀI LIỆU

#### B1. Yêu cầu chung
Nhóm phải nộp **báo cáo dự án** gồm ba phần chính dưới đây.

#### B2. Nội dung báo cáo

##### 1. Phân tích và Thiết kế (Analysis and Design)
- Giải thích các **nguyên tắc, mẫu thiết kế (pattern) và thực hành phát triển phần mềm** đã áp dụng.
- Bao gồm đầy đủ các sơ đồ:
  - **Class diagram** (sơ đồ lớp)
  - **ERD** – sơ đồ thực thể quan hệ của database
  - **Use case diagram**
  - **Sơ đồ giải pháp** cho các thành phần (component) và **thiết kế hạ tầng** (infrastructure), nếu có

##### 2. Triển khai (Implementation)
- Giải thích **cấu trúc code** của dự án.
- Nêu các **công nghệ đã sử dụng**.

##### 3. Giao diện người dùng (User Interface)
- Trình bày **tất cả chức năng** của ứng dụng (kèm ảnh chụp màn hình minh họa).

#### B3. Gợi ý ánh xạ yêu cầu nghiệp vụ → nội dung báo cáo

| Yêu cầu nghiệp vụ | Nên thể hiện trong báo cáo |
|---|---|
| 1. Phân quyền người dùng | Use case của Customer / Officer; class diagram User, Customer, Officer |
| 2. Bảo mật (eKYC, 2FA) | Sơ đồ luồng đăng nhập, luồng OTP, luồng xác thực khuôn mặt |
| 3. Quản lý tài khoản | ERD các bảng Account (checking, saving, mortgage), Transaction; class diagram |
| 4. Giao dịch | Sơ đồ tuần tự (sequence) giao dịch, quy tắc kiểm tra hợp lệ, tích hợp VNPay/Stripe |
| 5. Tiện ích | Use case thanh toán hóa đơn, nạp điện thoại, mua vé/đặt phòng |
| 6. Điều hướng | Sơ đồ thành phần: Maps/Location API, thuật toán đường đi ngắn nhất |
| 7. Chatbot AI | Kiến trúc chatbot, luồng hỏi đáp và điều hướng đến chức năng |
| Hạ tầng | Sơ đồ triển khai: app Android ↔ Firebase/cloud ↔ dịch vụ bên thứ ba |

---

### PHẦN C – SẢN PHẨM BÀN GIAO CHUNG

| Sản phẩm | Thuộc phần |
|---|---|
| Ứng dụng Android hoàn chỉnh, **đã đưa lên Google Play Store** | Source code (A) |
| Database (SQLite hoặc cloud như Firebase) | Source code (A) |
| **Báo cáo dự án** (Phân tích & Thiết kế, Triển khai, Giao diện) | Báo cáo (B) |
| **Video demo** giới thiệu toàn bộ tính năng nổi bật của ứng dụng | Bàn giao chung |

---

#### Checklist nhanh

**Source code**
- [ ] Đăng nhập, phân quyền Customer / Officer
- [ ] eKYC (quét mặt, lưu ảnh, xác thực giao dịch lớn)
- [ ] OTP 2FA cho mọi giao dịch
- [ ] 3 loại tài khoản: checking, saving, mortgage (mỗi loại một giao diện)
- [ ] Nạp / rút tiền, lịch sử giao dịch
- [ ] Officer chỉnh lãi suất, tạo tài khoản và sửa dữ liệu khách hàng
- [ ] Chuyển tiền cùng ngân hàng và liên ngân hàng
- [ ] Tích hợp VNPay / Stripe
- [ ] Tiện ích: hóa đơn điện nước, nạp điện thoại, vé / khách sạn / thương mại điện tử
- [ ] Bản đồ, chi nhánh gần nhất, đường đi bộ ngắn nhất
- [ ] Chatbot AI kèm liên kết chức năng
- [ ] Database (ưu tiên Firebase)
- [ ] Đưa app lên Google Play Store

**Báo cáo và bàn giao**
- [ ] Class diagram, ERD, use case, sơ đồ thành phần / hạ tầng
- [ ] Giải thích nguyên tắc, pattern, practice đã áp dụng
- [ ] Mô tả cấu trúc code và công nghệ sử dụng
- [ ] Trình bày giao diện toàn bộ chức năng
- [ ] Video demo

## Rubric chấm điểm

> Mức 3 của rubric (0.75–1.0 điểm) = "rõ ràng, đầy đủ, đúng, hoạt động ổn định, đẹp mắt, chuyên nghiệp".
> Mục tiêu: tick hết tất cả ô bên dưới. Giả định đề tài là ứng dụng ngân hàng/ví điện tử (có tài khoản, giao dịch, tiện ích, chatbot). Nếu đề tài khác, đổi tên nghiệp vụ cho phù hợp.

#### Bảng tổng quan điểm

| # | Tiêu chí | Điểm | Nằm ở | Mục tiêu |
|---|----------|------|-------|----------|
| 1 | Architecture | 1.0 | Báo cáo | 1.0 |
| 2a | Class diagrams | 1.0 | Báo cáo (+ khớp code) | 1.0 |
| 2b | UI | 1.0 | Source code + Demo | 1.0 |
| 2c | Database design | 1.0 | Báo cáo (+ khớp code) | 1.0 |
| 3a | User profiles | 1.0 | Source code | 1.0 |
| 3b | Security requirements | 1.0 | Source code | 1.0 |
| 3c | Account management | 0.5 | Source code | 0.5 |
| 3d | Transaction management | 1.0 | Source code | 1.0 |
| 3e | Utilities | 0.5 | Source code | 0.5 |
| 3f | Navigation | 0.5 | Source code | 0.5 |
| 3g | Chatbot | 0.5 | Source code | 0.5 |
| 6 | Hình thức báo cáo, demo | 1.0 | Báo cáo + Demo | 1.0 |
| | **Tổng** | **10.0** | | **10.0** |

---

### PHẦN A. SOURCE CODE (tối đa 6.0 điểm trực tiếp, và là bằng chứng cho Class/DB/UI)

> Nguyên tắc chung: chạy được từ đầu đến cuối, không crash, không "làm cho có". Mỗi chức năng phải xử lý cả trường hợp lỗi (nhập sai, thiếu tiền, mất mạng, hết phiên).

#### A0. Yêu cầu chung cho repo

- [ ] Repo Git sạch, có lịch sử commit rõ ràng, nhiều thành viên đều có commit (nếu làm nhóm).
- [ ] `README.md` hướng dẫn cài đặt và chạy trong dưới 10 phút (yêu cầu, lệnh build, lệnh chạy, tài khoản test).
- [ ] Có file seed/dữ liệu mẫu và tài khoản demo sẵn (ví dụ `user1/…`, `admin/…`).
- [ ] Cấu hình qua biến môi trường / file `.env.example`, **không** commit mật khẩu hay API key thật.
- [ ] Cấu trúc thư mục rõ ràng theo kiến trúc đã chọn (ví dụ `controller / service / repository / model / dto`).
- [ ] Code có đặt tên nhất quán, không code chết, không `console.log`/debug thừa.
- [ ] Build một lệnh, chạy một lệnh. Đã test trên máy sạch.

#### A1. UI (1.0 điểm), mức 3: "đẹp mắt, chuyên nghiệp"

- [ ] Có design system nhỏ: bảng màu, font, spacing, nút, input, card thống nhất toàn app.
- [ ] Layout responsive (điện thoại + máy tính nếu là web), không vỡ khi đổi kích thước.
- [ ] Có đủ trạng thái giao diện: loading, rỗng (empty state), lỗi, thành công.
- [ ] Form có validate ngay tại chỗ, thông báo lỗi dễ hiểu bằng tiếng Việt.
- [ ] Có xác nhận trước hành động quan trọng (chuyển tiền, xóa, đăng xuất).
- [ ] Số tiền, ngày giờ định dạng đúng chuẩn Việt Nam (`1.000.000 ₫`, `dd/MM/yyyy`).
- [ ] Icon, hình ảnh chất lượng cao, không vỡ nét; có logo và màn hình splash/đăng nhập đẹp.
- [ ] Hỗ trợ cơ bản về accessibility: độ tương phản, cỡ chữ đủ lớn, nút bấm đủ to.
- [ ] Không có màn hình "lorem ipsum", nút chết, hay trang chưa hoàn thiện.

#### A2. User profiles (1.0 điểm)

- [ ] Đăng ký tài khoản với validate (email/SĐT hợp lệ, không trùng, mật khẩu đủ mạnh).
- [ ] Xem hồ sơ cá nhân: họ tên, email, SĐT, ngày sinh, địa chỉ, ảnh đại diện.
- [ ] Sửa hồ sơ, lưu vào DB và cập nhật ngay trên giao diện.
- [ ] Upload / đổi ảnh đại diện (giới hạn dung lượng, định dạng).
- [ ] Phân vai trò rõ ràng (ít nhất User và Admin), mỗi vai trò thấy đúng màn hình và quyền của mình.
- [ ] Cài đặt cá nhân (ngôn ngữ, thông báo, giao diện sáng/tối nếu có).
- [ ] Admin xem/khóa/mở khóa người dùng (nếu đề tài có admin).

#### A3. Security requirements (1.0 điểm)

- [ ] Mật khẩu băm bằng bcrypt/argon2 (không lưu plain text, không MD5/SHA1 trơn).
- [ ] Xác thực bằng JWT/session an toàn, có thời hạn hết hạn + refresh token (hoặc session timeout).
- [ ] Phân quyền (authorization) kiểm tra ở **server** cho mọi API, không chỉ ẩn nút ở giao diện.
- [ ] Chống truy cập chéo: user A không xem/sửa được dữ liệu của user B (IDOR).
- [ ] Chống SQL Injection (dùng prepared statement/ORM), XSS (escape output), CSRF (nếu dùng cookie).
- [ ] Validate và sanitize input ở cả client lẫn server.
- [ ] Xác thực bước hai cho giao dịch nhạy cảm: OTP hoặc mã PIN giao dịch.
- [ ] Giới hạn đăng nhập sai (khóa tạm sau N lần) và rate limiting cho API nhạy cảm.
- [ ] Dùng HTTPS (hoặc nêu rõ cách bật khi triển khai); cấu hình CORS đúng.
- [ ] Ghi log bảo mật/audit (đăng nhập, đổi mật khẩu, giao dịch), không ghi dữ liệu nhạy cảm vào log.
- [ ] Không lộ thông tin nhạy cảm trong response/lỗi (stack trace, password hash).
- [ ] Có chức năng đổi mật khẩu, quên mật khẩu, đăng xuất, vô hiệu hóa token khi đăng xuất.

#### A4. Account management (0.5 điểm)

- [ ] Xem danh sách tài khoản/ví của mình, số dư hiện tại, trạng thái.
- [ ] Mở tài khoản mới (tiết kiệm/thanh toán...) hoặc thêm thẻ/nguồn tiền (tùy đề tài).
- [ ] Xem chi tiết tài khoản: số tài khoản, loại, ngày mở, hạn mức.
- [ ] Đóng/khóa/mở khóa tài khoản đúng quy tắc (số dư = 0, xác nhận).
- [ ] Đặt tài khoản mặc định, đặt tên gợi nhớ.
- [ ] Cập nhật hạn mức giao dịch (nếu có).

#### A5. Transaction management (1.0 điểm)

- [ ] Nạp tiền / rút tiền / chuyển tiền nội bộ hoạt động đúng nghiệp vụ.
- [ ] Kiểm tra: đủ số dư, số tiền > 0, hạn mức/ngày, tài khoản nhận tồn tại, không tự chuyển cho chính mình.
- [ ] **Giao dịch có tính nguyên tử (ACID):** dùng database transaction, lỗi giữa chừng thì rollback, không "mất tiền".
- [ ] Chống trùng giao dịch (idempotency key / chặn bấm 2 lần).
- [ ] Xử lý xung đột đồng thời (locking / optimistic lock) khi 2 giao dịch cùng lúc trên một tài khoản.
- [ ] Lịch sử giao dịch: phân trang, lọc theo ngày/loại/trạng thái, tìm kiếm.
- [ ] Chi tiết giao dịch: mã giao dịch, thời gian, trạng thái (thành công/thất bại/đang xử lý), nội dung.
- [ ] Biên lai/chứng từ giao dịch (xem hoặc xuất PDF/ảnh) sau khi chuyển.
- [ ] Thông báo (in-app/email/SMS giả lập) khi có giao dịch.
- [ ] Có unit test hoặc test thủ công được ghi lại cho các luồng giao dịch chính và ca lỗi.

#### A6. Utilities (0.5 điểm)

Chọn ít nhất 3–4 tiện ích và làm trọn vẹn (mỗi cái chạy được, lưu lịch sử):

- [ ] Thanh toán hóa đơn (điện, nước, internet) hoặc nạp tiền điện thoại.
- [ ] Mã QR: tạo mã nhận tiền và quét để chuyển.
- [ ] Danh bạ người thụ hưởng (lưu, sửa, xóa người nhận hay chuyển).
- [ ] Tỷ giá / lãi suất / máy tính khoản vay.
- [ ] Đặt lịch chuyển tiền định kỳ hoặc nhắc hóa đơn.
- [ ] Thống kê chi tiêu bằng biểu đồ theo tháng/danh mục.
- [ ] Tìm chi nhánh/ATM gần nhất (kết hợp với Navigation).

#### A7. Navigation (0.5 điểm)

- [ ] Menu/tab bar/sidebar nhất quán, luôn biết mình đang ở đâu (highlight mục hiện tại).
- [ ] Có nút quay lại, breadcrumb hoặc back stack hoạt động đúng.
- [ ] Mọi chức năng truy cập được trong tối đa 2–3 lần bấm từ màn hình chính.
- [ ] Route được bảo vệ: chưa đăng nhập thì chuyển về trang đăng nhập; sai quyền thì báo 403.
- [ ] Trang 404/lỗi thân thiện; deep link/refresh trang không mất ngữ cảnh.
- [ ] Màn hình chính (dashboard) tổng hợp số dư, giao dịch gần đây, lối tắt tới chức năng chính.
- [ ] Nếu có bản đồ: tìm đường/chỉ đường đến chi nhánh hoạt động đúng.

#### A8. Chatbot (0.5 điểm)

- [ ] Giao diện chat tích hợp trong app (bong bóng chat, lịch sử, trạng thái "đang trả lời").
- [ ] Trả lời được các câu hỏi thường gặp (FAQ) về sản phẩm, phí, hướng dẫn sử dụng.
- [ ] Hiểu và thực hiện/hướng dẫn tác vụ trong app (xem số dư, tra cứu giao dịch gần nhất, mở màn hình chuyển tiền).
- [ ] Dùng LLM/API (hoặc intent + rule) và có fallback khi không hiểu ("tôi chưa hiểu, bạn có thể...").
- [ ] Có giới hạn an toàn: không tiết lộ dữ liệu người khác, không thực hiện giao dịch tiền mà không xác nhận.
- [ ] Lưu ngữ cảnh hội thoại cơ bản; có nút chuyển sang hỗ trợ viên/liên hệ (tùy chọn).
- [ ] Quay sẵn ít nhất 5 câu hỏi demo chạy chắc chắn.

#### A9. Kiểm tra cuối trước khi nộp code

- [ ] Clone repo mới, làm theo README, chạy thành công trên máy khác.
- [ ] Đi hết một vòng: đăng ký → đăng nhập → sửa hồ sơ → xem tài khoản → chuyển tiền → xem lịch sử → tiện ích → chatbot → đăng xuất.
- [ ] Thử các ca lỗi: sai mật khẩu, hết tiền, nhập số âm, token hết hạn, mất kết nối.
- [ ] Không còn lỗi console, cảnh báo nghiêm trọng, hoặc TODO dang dở.
- [ ] Database dump/migration khớp với sơ đồ trong báo cáo.

---

### PHẦN B. BÁO CÁO, THUYẾT TRÌNH, DEMO (tối đa 4.0 điểm trực tiếp)

#### B1. Architecture (1.0 điểm), mức 3: "rõ ràng, đầy đủ"

- [ ] Sơ đồ kiến trúc tổng thể (client – server – database – dịch vụ ngoài như chatbot/SMS/email/maps).
- [ ] Nêu rõ mô hình/kiểu kiến trúc (ví dụ: MVC, Layered, Client–Server REST, Microservices, Clean Architecture).
- [ ] Bảng công nghệ: frontend, backend, database, xác thực, chatbot, công cụ build/triển khai, kèm phiên bản.
- [ ] **Giải thích lý do chọn** từng công nghệ/kiến trúc: ưu điểm, phù hợp với đề tài, so sánh ngắn với ít nhất 1 phương án thay thế.
- [ ] Mô tả luồng dữ liệu cho 1–2 kịch bản chính (ví dụ đăng nhập, chuyển tiền) bằng sơ đồ tuần tự (sequence diagram).
- [ ] Sơ đồ triển khai (deployment): chạy ở đâu, cổng nào, cách cấu hình.
- [ ] Nêu cách đáp ứng yêu cầi phi chức năng: bảo mật, hiệu năng, khả năng mở rộng, bảo trì.
- [ ] Hình vẽ rõ nét, có chú thích, nhãn đọc được khi in.

#### B2. Class diagrams (1.0 điểm), mức 3: "đúng, đầy đủ, đủ quan hệ"

- [ ] Bao phủ **tất cả** lớp chính: User, Profile, Role, Account, Transaction, Beneficiary, Notification, Utility/Bill, ChatMessage, AuditLog...
- [ ] Mỗi lớp có đủ thuộc tính (kiểu dữ liệu, visibility) và phương thức chính.
- [ ] Đúng ký hiệu UML: association, aggregation, composition, inheritance, dependency, interface/abstract.
- [ ] Ghi **multiplicity** (1, 0..*, 1..*) và tên/hướng quan hệ.
- [ ] Có thêm lớp tầng service/controller/repository nếu kiến trúc dùng (diagram thứ hai).
- [ ] Tên lớp/thuộc tính **khớp 100% với source code** và với bảng CSDL.
- [ ] Chia diagram theo module nếu quá lớn; kèm bảng mô tả ngắn từng lớp.
- [ ] Vẽ bằng công cụ chuẩn (draw.io, StarUML, PlantUML, Lucidchart), xuất ảnh độ phân giải cao.

#### B3. Database design (1.0 điểm), mức 3: "đúng đủ, mô tả đầy đủ bảng và quan hệ"

- [ ] Sơ đồ ERD đầy đủ, đúng ký hiệu (khóa chính, khóa ngoại, quan hệ 1–1, 1–N, N–N).
- [ ] **Từ điển dữ liệu** cho từng bảng: tên cột, kiểu dữ liệu, độ dài, khóa, NOT NULL, UNIQUE, DEFAULT, mô tả ý nghĩa.
- [ ] Mô tả quan hệ giữa các bảng bằng lời (bảng nào tham chiếu bảng nào, tại sao).
- [ ] Chuẩn hóa tối thiểu 3NF và nêu 1–2 điểm phi chuẩn hóa có chủ đích (nếu có) cùng lý do.
- [ ] Ràng buộc toàn vẹn: FK, CHECK (số dư ≥ 0, số tiền > 0), UNIQUE (email, số tài khoản).
- [ ] Chỉ mục (index) cho cột hay truy vấn; ghi chú lý do.
- [ ] Kiểu tiền tệ dùng `DECIMAL`/số nguyên nhỏ nhất, không dùng `FLOAT`.
- [ ] Nêu cách lưu dữ liệu nhạy cảm (mật khẩu băm, mã hóa PIN/số thẻ).
- [ ] Script tạo bảng + dữ liệu mẫu đính kèm; khớp với sơ đồ.

#### B4. Phần UI trong báo cáo (chứng minh cho tiêu chí UI)

- [ ] Ảnh chụp **tất cả** màn hình chính, có đánh số và mô tả chức năng.
- [ ] Sơ đồ luồng màn hình (screen flow/wireframe) thể hiện cách điều hướng.
- [ ] Nêu nguyên tắc thiết kế: màu sắc, font, bố cục, tính nhất quán.
- [ ] Ảnh chụp có độ phân giải tốt, không lộ dữ liệu cá nhân thật.

#### B5. Mô tả tính năng trong báo cáo (chứng minh cho nhóm Features)

- [ ] Mỗi nhóm tính năng (User profiles, Security, Account, Transaction, Utilities, Navigation, Chatbot) có một mục riêng: mô tả, luồng xử lý, ảnh minh họa, quy tắc nghiệp vụ.
- [ ] Mục Security nêu cụ thể biện pháp đã làm (băm mật khẩu, JWT, OTP, chống tấn công) và cách kiểm chứng.
- [ ] Mục Transaction nêu cơ chế rollback/idempotency/khóa đồng thời.
- [ ] Bảng truy vết yêu cầu → chức năng → màn hình → API → bảng CSDL.
- [ ] Bảng kết quả kiểm thử: ca kiểm thử, dữ liệu vào, kết quả mong đợi, kết quả thực tế, đạt/không đạt.
- [ ] Mục "Hạn chế và hướng phát triển" trung thực, ngắn gọn.

#### B6. Hình thức báo cáo (1.0 điểm), mức 3: "gọn gàng, chặt chẽ, không lỗi chính tả, TLTK đầy đủ"

- [ ] **Dùng đúng mẫu báo cáo của Khoa** (bìa, lề, font, cỡ chữ, giãn dòng, đánh số trang đúng quy định).
- [ ] Có **mục lục (chỉ mục) tự động**, danh mục hình, danh mục bảng, danh mục từ viết tắt.
- [ ] Đánh số chương/mục/hình/bảng nhất quán; mọi hình/bảng đều có chú thích và được nhắc đến trong nội dung.
- [ ] Soát chính tả và ngữ pháp ít nhất 2 lượt (công cụ + người đọc chéo); thống nhất thuật ngữ.
- [ ] Có Lời cam kết/Lời cảm ơn, Tóm tắt, Mở đầu, Kết luận theo mẫu Khoa (nếu mẫu yêu cầu).
- [ ] **Tài liệu tham khảo đầy đủ**, theo một chuẩn trích dẫn thống nhất (IEEE/APA), trích dẫn trong bài khớp với danh mục.
- [ ] Phân công công việc từng thành viên (nếu làm nhóm).
- [ ] Xuất PDF kiểm tra lại: không vỡ trang, hình không bị mất, mục lục đúng số trang.
- [ ] Nộp đúng định dạng, tên file, thời hạn, kênh nộp theo yêu cầu giảng viên.

#### B7. Demo và thuyết trình (nằm trong tiêu chí "Hình thức báo cáo, demo")

**Chuẩn bị**
- [ ] Slide ngắn gọn (khoảng 12–18 slide): vấn đề → kiến trúc → thiết kế (class/DB) → demo → kết quả → hạn chế/hướng phát triển.
- [ ] Kịch bản demo từng bước viết sẵn, có thời gian từng đoạn, phân công người nói/người thao tác.
- [ ] Dữ liệu demo và tài khoản test chuẩn bị sẵn, đã reset trạng thái trước giờ demo.
- [ ] **Video demo dự phòng** (quay sẵn) phòng khi mất mạng hoặc lỗi.
- [ ] Chạy thử (rehearsal) ít nhất 2 lần, bấm giờ đúng thời lượng quy định.
- [ ] Máy, cáp, mạng, phiên bản chạy đều kiểm tra sớm; tắt thông báo; font to, dễ nhìn.

**Luồng demo gợi ý**
1. [ ] Đăng ký/đăng nhập, thể hiện bảo mật (sai mật khẩu, OTP).
2. [ ] Hồ sơ người dùng: xem và sửa.
3. [ ] Quản lý tài khoản.
4. [ ] Chuyển tiền thành công, rồi một ca lỗi (thiếu tiền) và cho thấy dữ liệu vẫn nhất quán.
5. [ ] Lịch sử giao dịch, biên lai.
6. [ ] Tiện ích (QR/hóa đơn/biểu đồ) và Navigation (bản đồ nếu có).
7. [ ] Chatbot trả lời + thực hiện một tác vụ.
8. [ ] Đăng nhập tài khoản Admin (nếu có) để cho thấy phân quyền.

**Trả lời câu hỏi**
- [ ] Chuẩn bị trước các câu hỏi dễ bị hỏi: vì sao chọn công nghệ này, bảo mật thế nào, xử lý đồng thời ra sao, vì sao thiết kế bảng như vậy, hạn chế là gì.
- [ ] Mọi thành viên đều hiểu toàn bộ hệ thống, không chỉ phần mình làm.
- [ ] Nói tự tin, đúng thời gian, thống nhất thuật ngữ với báo cáo.

---

### PHẦN C. CÁC LỖI HAY MẤT ĐIỂM (đọc trước khi nộp)

- Sơ đồ class / ERD **không khớp** với code và DB thực tế.
- Giải thích "dùng công nghệ X" nhưng **không nêu lý do**.
- Chức năng chỉ có giao diện, bấm vào không chạy hoặc dữ liệu giả cứng.
- Phân quyền chỉ ẩn nút ở giao diện, API vẫn mở.
- Chuyển tiền không dùng transaction, lỗi giữa chừng làm lệch số dư.
- Báo cáo **không theo mẫu Khoa**, thiếu mục lục, sai chính tả, thiếu tài liệu tham khảo.
- Demo phụ thuộc mạng, không có video dự phòng.
- Lộ khóa API/mật khẩu trong repo.

---

## Chạy local

Express và Face Service có thể chạy trên máy phát triển. `npm start` dùng Firebase cloud và Android gọi Express qua HTTPS. Firebase Emulator dùng qua `npm run test:rules`. Các lệnh bên dưới dùng PowerShell, Node.js từ 24.12 đến trước 25, JDK 21, nền tảng Android SDK 37 và Docker.

### 1. Chuẩn bị Firebase và Express

1. Tạo dự án Firebase thử nghiệm riêng, bật Authentication Email/Password và Firestore. Trong `firebase/`, chạy `npm ci`, `npx firebase login` rồi `npx firebase deploy --only firestore:rules,firestore:indexes --project PROJECT_ID`, thay `PROJECT_ID` bằng ID dự án thử nghiệm.
2. Trong `services/vulbank-api/`, chạy `npm ci` và sao chép [`.env.example`](services/vulbank-api/.env.example) thành `.env`. Đặt `FIREBASE_PROJECT_ID`, `FIREBASE_SERVICE_ACCOUNT_JSON` cùng dự án thử nghiệm và tạo `TRANSACTION_AUTH_SECRET` ổn định, từ 32 ký tự. Giữ các giá trị bí mật trong `.env` trên máy.
3. Tạo sáu người dùng Auth bằng Firebase Admin SDK, truyền `uid`, `email`, `displayName` từ `authentication` (`displayName` lấy từ `fullName`). Với khách, dùng thêm `phoneNumber` từ `collections.users[uid].phone`. Đặt mật khẩu thử nghiệm riêng vào trường `password`. Nếu Auth đã có tài khoản, xác nhận UID/email trước khi nhập Firestore. [Firebase Admin SDK](https://firebase.google.com/docs/auth/admin/manage-users)
4. Trong bản payload dùng để nhập, thay `projects/vulbank/` bằng `projects/PROJECT_ID/`. Gửi bốn file theo thứ tự `01-base.commit.json`, `02-services.commit.json`, `03-scenarios.commit.json`, `04-history.commit.json` vào `POST /v1/projects/PROJECT_ID/databases/(default)/documents:commit` bằng tài khoản quản trị dự án thử nghiệm. Mỗi commit chỉ tạo tài liệu mới và thất bại toàn nhóm nếu có ID trùng. [Firestore REST](https://firebase.google.com/docs/firestore/reference/rest/v1/projects.databases.documents/commit)

### 2. Khởi động Face Service và Express

Từ `services/face-verification-service/`, sao chép `.env.example` thành `.env` và đặt `FACE_API_KEY` ngẫu nhiên từ 32 ký tự. Các ngưỡng có sẵn là cấu hình khởi đầu cho bộ ảnh thử.

```powershell
docker build -t vulbank-face-verification .
docker run --rm -p 127.0.0.1:8000:8000 --env-file .env vulbank-face-verification
```

Trong `.env` của Express, đặt `FACE_VERIFICATION_URL=http://127.0.0.1:8000` và `FACE_SERVICE_API_KEY` cùng giá trị với `FACE_API_KEY`. Với eKYC và ảnh riêng tư, tạo bucket Supabase chế độ private, cho phép JPEG/PNG và giới hạn 5 MiB. Đặt `SUPABASE_URL`, `SUPABASE_SECRET_KEY` và `SUPABASE_EKYC_BUCKET`. Điền `RESEND_API_KEY` và `ONBOARDING_EMAIL_FROM` nếu thử mở mới hồ sơ tại quầy. VNPay, Geoapify, Gemini và App Check dùng các biến tùy chọn trong cấu hình mẫu.

Từ `services/vulbank-api/`, chạy các lệnh dưới đây. Cổng Express mặc định là 3000.

```powershell
npm run build
npm start
```

Trong terminal khác, kiểm tra hai tiến trình trước khi mở Android.

```powershell
Invoke-RestMethod http://127.0.0.1:8000/health
Invoke-RestMethod http://127.0.0.1:3000/health
```

### 3. Build và mở Android

1. Dùng thư mục `mobile/` trong bản source đầy đủ. Git hiện bỏ qua `mobile/`. Thêm `google-services.json` cho ứng dụng `com.vulbank.app` từ đúng dự án Firebase thử nghiệm vào `mobile/app/`.
2. Sao chép `mobile/local.properties.example` thành `mobile/local.properties`. Đặt `sdk.dir` theo máy và `backend.baseUrl` thành URL gốc HTTPS của reverse proxy trỏ tới Express local hoặc host Express thử nghiệm. Chứng chỉ HTTPS phải được Android tin cậy. Nếu bật App Check, build với `-PenforceAppCheck=true` và đăng ký debug token hoặc Play Integrity theo loại bản build.
3. Từ `mobile/`, build APK rồi cài lên emulator hoặc thiết bị kết nối. BiometricPrompt cần thiết bị hỗ trợ và có sinh trắc học mạnh đã đăng ký.

```powershell
.\gradlew.bat :app:assembleDebug
adb install -r app\build\outputs\apk\debug\app-debug.apk
```

Bản phát hành dùng `:app:bundleRelease` hoặc `:app:assembleRelease`. Cấu hình `VULBANK_KEYSTORE_FILE`, `VULBANK_KEYSTORE_PASSWORD`, `VULBANK_KEY_ALIAS` và `VULBANK_KEY_PASSWORD` trên máy build.
