# VulBank

Android Java/XML dùng Firebase Authentication để đăng nhập, Firestore để đọc dữ liệu và Express để thực hiện nghiệp vụ. Express gọi Face Verification Service để đối chiếu ảnh và dùng Supabase Storage riêng tư để lưu ảnh eKYC đã đăng ký. Bản này dành cho lần triển khai đầu sau refactor với tài khoản tạo mới.

| Thành phần | Thư mục |
| --- | --- |
| Ứng dụng Android | [mobile](mobile) |
| API Express và logic ghi sổ | [services/vulbank-api](services/vulbank-api) |
| Face Verification Service | [services/face-verification-service](services/face-verification-service) |
| Firestore rules và indexes | [firebase](firebase) |

## Luồng nghiệp vụ

- Nhân viên nhập thông tin, tải ảnh mặt trước CCCD, đối chiếu thông tin với CCCD gốc và chụp khách tại quầy. Sau khi nhân viên xác nhận đã kiểm tra CCCD, Express lưu ảnh chụp tại quầy làm mẫu eKYC và tạo hồ sơ cùng tài khoản ngân hàng.
- Khách vào **Hồ sơ → Thiết lập hoặc đổi PIN giao dịch** và xác nhận mật khẩu để đặt PIN sáu chữ số. Sau khi xem lại giao dịch và nhập đúng PIN, app hiển thị và tự điền System OTP. Khách nhấn **Xác nhận**. Khoản dưới **5.000.000 VND** có thể ghi sổ ngay. Từ đúng **5.000.000 VND**, app yêu cầu thực hiện các hành động ngẫu nhiên trước camera sau khi backend xác nhận OTP. Mã OTP và bước xác minh khuôn mặt có thời hạn riêng, mỗi bước tối đa 5 phút. Nếu đóng phiên trước khi xác nhận mã, khách có thể bắt đầu lại để lấy mã mới.
- Bật **Đăng nhập sinh trắc học** trong Hồ sơ. Android BiometricPrompt xác thực cục bộ bằng sinh trắc học mạnh và dùng khóa riêng trong Android Keystore để ký thử thách. Express kiểm tra chữ ký P-256 rồi cấp Firebase custom token.
- Đổi số trong Hồ sơ bằng thử thách camera gắn với số mới. Sau khi xác minh thành công, Express cập nhật Firebase Auth, hồ sơ và chỉ mục tra cứu theo số điện thoại. Nếu mất kết nối lúc đồng bộ, xác minh lại với cùng số mới để hoàn tất.
- Khi không thể xác minh khuôn mặt, khách mở **Hồ sơ → Yêu cầu đổi số điện thoại**, nhập số mới và lý do, có thể đính kèm ảnh CCCD. Trong **Danh sách khách hàng → Yêu cầu đổi số**, nhân viên đối chiếu ảnh eKYC với ảnh đính kèm và kiểm tra danh tính cùng CCCD gốc tại quầy trước khi duyệt. Nếu từ chối, nhân viên ghi lý do. Nếu đồng bộ bị gián đoạn, yêu cầu ở trạng thái **Đang cập nhật** để nhân viên tiếp tục. Khi hoàn tất, hệ thống thu hồi phiên cũ, thông báo trong ứng dụng và lưu nhật ký xử lý. Ảnh CCCD dùng kho ảnh riêng tư hiện có.
- **Quên mật khẩu** dùng email để tìm tài khoản, rồi thực hiện thử thách camera. Express cấp quyền đặt mật khẩu trong 5 phút và dùng một lần. App đặt mật khẩu trực tiếp. Sau đó khách đăng nhập lại bằng mật khẩu mới.
- Ba nhóm luồng trên dùng chung Active Liveness và đối chiếu eKYC. Server chọn ba hành động từ quay trái, quay phải, cúi cằm và ngẩng cằm. Service kiểm tra thứ tự, sự liên tục của khuôn mặt và dấu hiệu giả mạo, rồi tự chọn khung hình đạt chất lượng từ lượt vừa quay. Mỗi phiên có tối đa ba lượt, mỗi lượt có thử thách riêng và dùng một lần.
- Các chức năng tài chính kiểm tra vai trò, quyền sở hữu, trạng thái tài khoản, số dư và hạn mức tương ứng. Khi một thao tác yêu cầu Face Verification mà hồ sơ thiếu ảnh đăng ký, app hướng dẫn khách liên hệ nhân viên để bổ sung mẫu.
- VNPay tạo lệnh thanh toán sau khi giao dịch đã qua các bước xác thực tương ứng. IPN có chữ ký hợp lệ mới ghi có. URL quay lại app để kiểm tra trạng thái. Các giao dịch tại quầy, thanh toán khoản vay, tiện ích và chuyển khoản dùng chung quy trình xác thực và logic ghi sổ.

## Cấu hình và chạy

### Firebase và Supabase

1. Bật Firebase Authentication Email/Password và Firestore trong project. Tạo tài khoản nhân viên trong Firebase Auth và tạo `users/{uid}` tương ứng với `role: "officer"`, `fullName`, `email` và `disabled: false`.
2. Từ thư mục `firebase/`, chạy `npm ci`, sau đó chạy `npx firebase deploy --only firestore:rules,firestore:indexes --project PROJECT_ID` với ID dự án đích. Tạo khách qua luồng tại quầy. Dùng dữ liệu danh mục, đối tác hoặc chi nhánh demo trong `services/vulbank-api/data/` nếu cần dữ liệu cho các chức năng đó.
3. Trong Supabase, tạo bucket `ekyc` ở chế độ riêng tư và giới hạn JPEG/PNG, tối đa 5 MiB mỗi ảnh. Cấp khóa server cho Express. Ảnh khách chụp tại quầy là mẫu eKYC được lưu. Các khung hình thử thách chỉ được xử lý trong từng yêu cầu.

### Face Verification Service

Chạy từ `services/face-verification-service/`. Sao chép `.env.example` thành `.env`, đặt API key ngẫu nhiên từ 32 ký tự và cấu hình ngưỡng cho bộ ảnh thử.

```powershell
docker build -t vulbank-face-verification .
docker run --rm -p 127.0.0.1:8000:8000 --env-file .env vulbank-face-verification
```

Docker đóng gói `buffalo_sc` và mô hình chống giả mạo `anti-spoof-mn3`. Trên Render, đặt `PORT=8000` và `FACE_MODEL_NAME=buffalo_sc` hoặc dùng mặc định trong image. Kiểm tra `GET /health` khi hai model đã nạp. Khi host API và dịch vụ khuôn mặt ở các máy khác nhau, cung cấp URL HTTPS cho Express. Phát hành Android, Express và Face Service cùng phiên bản trước khi mở lại các luồng xác minh khuôn mặt. Nếu nâng cấp từ bản chỉ dùng ảnh đơn, APK cũ cần cập nhật. Xem [hướng dẫn Face Verification Service](services/face-verification-service/README.md).

### Express

Trong `services/vulbank-api/`, dùng Node.js từ 24.12.0 đến trước 25 và sao chép [cấu hình mẫu](services/vulbank-api/.env.example) thành `.env`.

| Biến | Giá trị |
| --- | --- |
| `FIREBASE_PROJECT_ID`, `FIREBASE_SERVICE_ACCOUNT_JSON` | ID và credential Firebase Admin của môi trường đích |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_EKYC_BUCKET` | URL, khóa server và bucket riêng tư |
| `FACE_VERIFICATION_URL`, `FACE_SERVICE_API_KEY` | URL gốc của Face Verification Service. Khóa trùng với `FACE_API_KEY` phía FastAPI |
| `RESEND_API_KEY`, `ONBOARDING_EMAIL_FROM` | Khóa Resend và địa chỉ gửi email cấp tài khoản |
| `TRANSACTION_AUTH_SECRET` | Bí mật ổn định ít nhất 32 ký tự để bảo vệ PIN và OTP |
| `VNPAY_ENABLED`, `VNPAY_TMN_CODE`, `VNPAY_HASH_SECRET`, `VNPAY_RETURN_URL` | Cấu hình merchant sandbox. Đặt `VNPAY_ENV=sandbox` |
| `ENFORCE_APP_CHECK`, `TRUST_PROXY_HOPS` | App Check phải đồng bộ với APK. Số reverse proxy tin cậy theo cấu hình host |
| `ROUTES_ENABLED`, `GEOAPIFY_API_KEY` | Bật chỉ đường đi bộ đến chi nhánh và đặt khóa Geoapify phía máy chủ |
| `CHATBOT_AI_ENABLED`, `GEMINI_API_KEY`, `GEMINI_MODEL` | Tùy chọn dùng Gemini. Khi tắt, chatbot dùng xử lý ý định cục bộ |

```powershell
npm ci
npm run build
npm start
```

Chạy `npm run preflight` để kiểm tra cấu hình triển khai đầy đủ. Lệnh yêu cầu URL HTTPS cho Supabase và Face Verification Service, cấu hình VNPay sandbox và chỉ đường qua Geoapify. Lệnh chỉ kiểm tra cấu hình.

Trên Render, đặt Root Directory là `services/vulbank-api` nếu repository chứa toàn bộ source. Dùng `npm ci` để build, `npm start` để chạy và `/health` cho health check. Đăng ký `https://API_HOST/api/payments/vnpay/ipn` trong cấu hình merchant VNPay sandbox. URL return là `https://API_HOST/api/payments/vnpay/return`.

### Android

Đặt `google-services.json` của ứng dụng `com.vulbank.app` ở `mobile/app/`. Dùng JDK 21 và Android SDK Platform 37. Sao chép `mobile/local.properties.example` thành `mobile/local.properties`, đặt `sdk.dir` theo máy và `backend.baseUrl` thành URL gốc HTTPS của Express. Đặt `maps.geoapifyApiKey` nếu cần hiển thị bản đồ. Khóa bản đồ được đóng gói trong APK và nên dùng khóa riêng cho Android. Nếu bật App Check, dùng `-PenforceAppCheck=true` và đăng ký Play Integrity cho bản phát hành hoặc debug token cho bản debug.

```powershell
cd mobile
.\gradlew.bat :app:assembleDebug
```

APK debug được tạo tại `mobile/app/build/outputs/apk/debug/app-debug.apk`. Để build bản phát hành bằng `:app:bundleRelease` hoặc `:app:assembleRelease`, đặt các biến môi trường `VULBANK_KEYSTORE_FILE`, `VULBANK_KEYSTORE_PASSWORD`, `VULBANK_KEY_ALIAS` và `VULBANK_KEY_PASSWORD`.

Để chạy luồng demo, dùng tài khoản nhân viên tạo hai khách mới, nạp vào tài khoản nguồn qua chứng từ quầy hoặc VNPay sandbox, rồi kiểm tra hai mức giao dịch. Với BiometricPrompt, dùng thiết bị có sinh trắc học mạnh đã đăng ký.

## Kiểm thử

| Phạm vi | Lệnh và thư mục |
| --- | --- |
| Backend | `npm run lint`, `npm run build`, `npm test` trong `services/vulbank-api/` |
| Firebase + Express | Cài dependencies của API trước bằng `npm ci` trong `services/vulbank-api/`. Sau đó chạy `npm ci` và `npm run test:rules` trong `firebase/`. Dùng Auth và Firestore Emulator với project `demo-vulbank` |
| Face Service | `python -m pip install -r requirements-dev.txt` rồi `python -m pytest -q` trong `services/face-verification-service/` |
| Android | `.\gradlew.bat :app:assembleDebug :app:testDebugUnitTest :app:lintDebug` trong `mobile/`. Chạy thêm `.\gradlew.bat :app:connectedDebugAndroidTest` khi có emulator hoặc thiết bị kết nối |


### Kết quả kiểm thử đã ghi nhận

| Phạm vi | Kết quả |
| --- | --- |
| Express | Build và ESLint đạt. **107/107** bài test đạt, gồm hai mốc 4.999.999 và 5.000.000 VND, thử thách liveness dùng một lần, giới hạn ba lượt, dữ liệu đã gửi và callback VNPay lặp. |
| Express + Firebase Emulator | Tạo hai khách mới qua HTTP, kiểm tra quyền Firestore và xác nhận hai mức giao dịch. IPN ký bằng khóa thử nghiệm ghi có đúng một lần. Đổi số cập nhật Auth, Firestore và chỉ mục. Chữ ký P-256 cấp Firebase custom token đổi được thành phiên. Quyền đặt lại mật khẩu dùng một lần và mật khẩu mới đăng nhập được. Tích hợp dùng adapter lưu ảnh trong bộ nhớ và dịch vụ Face giả lập. |
| Face Verification Service | **26/26** bài test đạt. Kiểm thử tích hợp Docker nạp `buffalo_sc` và `anti-spoof-mn3` rồi từ chối ba lượt gửi chuỗi 43 khung hình tĩnh trong container giới hạn 0,1 CPU và 512 MiB. Xem [số đo tài nguyên](services/face-verification-service/README.md#docker-and-render). |
| Android | Build APK debug và biên dịch Java release đạt. **33/33** unit test và **12/12** instrumentation test đạt trên Pixel 8 AVD. Lint có **0 lỗi, 409 cảnh báo**. Kiểm tra OTP chỉ chuyển bước sau khi khách xác nhận. |

Kiểm thử trên môi trường đích còn cần một thiết bị đã đăng ký sinh trắc học mạnh để xác nhận BiometricPrompt, cấu hình Supabase và thông tin merchant để chạy một phiên VNPay sandbox từ Android đến IPN. Các ca đối chiếu trong Docker dùng ảnh mẫu.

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
