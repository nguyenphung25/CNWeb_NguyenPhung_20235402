# IT4409 Ex3 – Fullstack RBAC

Ứng dụng quản lý người dùng và phân quyền theo vai trò (RBAC).

- **Backend:** Node.js, Express 5, MongoDB Atlas (Mongoose 9), JWT, bcryptjs – thư mục [`backend/`](backend/)
- **Frontend:** React 18 (CDN) + Axios, một file [`frontend/index.html`](frontend/index.html)
- **Kiểm thử:** Postman collection T01–T24 + mở rộng T25–T33 – [`postman/IT4409-RBAC.postman_collection.json`](postman/IT4409-RBAC.postman_collection.json)

## Chạy ở máy local

```bash
cd backend
npm install
cp .env.example .env      # điền MONGODB_URI, JWT_SECRET
node seed.js              # xóa và tạo lại dữ liệu mẫu (10 quyền, 5 vai trò, người dùng)
npm run dev               # http://localhost:3001/api/v1
```

Frontend: mở `frontend/index.html` bằng VS Code **Live Server** (`http://127.0.0.1:5500`).
Không mở bằng `file://` (origin `null` bị CORS chặn).

## Biến môi trường (backend)

| Tên | Mục đích |
|---|---|
| `PORT` | Cổng HTTP (Render tự cấp) |
| `MONGODB_URI` | Chuỗi kết nối MongoDB Atlas, database `it4409_rbac` |
| `JWT_SECRET` | Khóa ký access token (chuỗi ngẫu nhiên dài, khác nhau giữa local và host) |
| `ACCESS_TOKEN_TTL` | Thời hạn token (giây), mặc định 3600 |
| `CORS_ORIGINS` | Danh sách origin Frontend được phép, phân cách bằng dấu phẩy |
| `REFRESH_TOKEN_TTL` | *(mở rộng)* Thời hạn refresh token (giây), mặc định 604800 (7 ngày) |
| `LOGIN_MAX_ATTEMPTS`, `LOGIN_WINDOW_SECONDS`, `LOGIN_LOCK_SECONDS` | *(mở rộng)* Sai mật khẩu 5 lần / 900 s → chặn email đó 900 s (429) |
| `TRUST_PROXY` | *(mở rộng)* Số reverse proxy phía trước (Render: `1`) để ghi đúng IP vào nhật ký |

## Phần mở rộng

| Endpoint | Quyền | Mô tả |
|---|---|---|
| `POST /auth/tokens` `{ grantType: "refresh_token", refreshToken }` | công khai | Đổi refresh token lấy cặp token mới; refresh token được **xoay vòng**, dùng lại token cũ → thu hồi cả phiên (`401 REFRESH_TOKEN_REUSED`) |
| `DELETE /auth/tokens` (`?scope=all`) | đã đăng nhập | Đăng xuất phía server: thu hồi phiên hiện tại (hoặc mọi phiên); access token của phiên bị thu hồi trả `401 SESSION_REVOKED` ngay |
| `POST /auth/tokens` sai mật khẩu | – | Sai 5 lần trong 15 phút → `429 TOO_MANY_LOGIN_ATTEMPTS` kèm header `Retry-After` |
| `PATCH /me` | đã đăng nhập | Tự sửa `fullName`, `phone` (không đổi được email, trạng thái, vai trò) |
| `PUT /me/password` | đã đăng nhập | Đổi mật khẩu (cần mật khẩu hiện tại), đăng xuất mọi phiên khác; `204` |
| `GET /users/:userId/permissions` | `users:read` + `roles:read` | Quyền hiệu lực của người dùng và vai trò cấp từng quyền (`grantedBy`) |
| `GET /roles/:roleId/users` | `roles:read` + `users:read` | Người dùng đang mang vai trò, có phân trang |
| `GET /permissions`, `/me`, `/users/:id`, `/roles/:id`, `/roles/:id/permissions` | như cũ | Trả `ETag` + `Cache-Control: private, no-cache`; gửi `If-None-Match` trùng → `304 Not Modified` |
| `GET /audit-logs` | `users:read` + `roles:read` | Nhật ký thao tác (đăng nhập, đăng xuất, CRUD người dùng/vai trò, gán/gỡ vai trò…), lọc `action`, `actorId`, `targetId`, `from`, `to`, phân trang |

Access token chứa `sub` và `sid` (id phiên), không chứa quyền: quyền vẫn tra lại từ CSDL ở mỗi request.
Bộ đếm đăng nhập sai nằm trong bộ nhớ tiến trình (reset khi server khởi động lại).

## Triển khai

1. **Backend (Render):** New → Web Service → chọn repo, *Root Directory* `assignment08/backend`,
   *Build Command* `npm ci`, *Start Command* `node server.js`; nhập các biến môi trường ở trên
   (hoặc dùng Blueprint [`render.yaml`](render.yaml)).
2. **MongoDB Atlas:** Network Access cho phép `0.0.0.0/0` (IP của Render thay đổi).
3. **Frontend (Netlify/Vercel/GitHub Pages):** publish thư mục `assignment08/frontend/` (hoặc dùng GitHub Pages của repo: `https://nguyenphung25.github.io/CNWeb_NguyenPhung_20235402/assignment08/frontend/`);
   sửa `PROD_API_BASE` trong `index.html` thành `https://<backend-domain>/api/v1`.
4. Thêm origin của Frontend online vào `CORS_ORIGINS` trên Render.

## Kiểm thử Postman

Import collection, đổi biến `baseUrl` thành Backend online, chạy **Collection Runner** cho toàn bộ collection.
Thư mục `00 Chuẩn bị` đăng nhập 4 tài khoản giảng viên và tạo dữ liệu test; thư mục `Mở rộng (cộng điểm)` chứa T25–T33; `99 Dọn dữ liệu test` xóa dữ liệu đã tạo.
