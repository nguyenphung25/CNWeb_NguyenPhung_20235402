# IT4409 Ex3 – Fullstack RBAC

Ứng dụng quản lý người dùng và phân quyền theo vai trò (RBAC).

- **Backend:** Node.js, Express 5, MongoDB Atlas (Mongoose 9), JWT, bcryptjs – thư mục [`backend/`](backend/)
- **Frontend:** React 18 (CDN) + Axios, một file [`frontend/index.html`](frontend/index.html)
- **Kiểm thử:** Postman collection T01–T24 – [`postman/IT4409-RBAC.postman_collection.json`](postman/IT4409-RBAC.postman_collection.json)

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
Thư mục `00 Chuẩn bị` đăng nhập 4 tài khoản giảng viên và tạo dữ liệu test; `99 Dọn dữ liệu test` xóa dữ liệu đã tạo.
