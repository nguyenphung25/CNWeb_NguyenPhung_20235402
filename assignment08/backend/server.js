require("dotenv").config();
const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const { fail, detail } = require("./utils/http");

const app = express();
// Sau reverse proxy của host (Render): đọc IP thật của client từ X-Forwarded-For (dùng cho nhật ký thao tác)
app.set("trust proxy", Number(process.env.TRUST_PROXY || 0));
// Tắt ETag tự động của Express: ETag chỉ dùng ở những endpoint chọn lọc (utils/http.js – sendWithETag)
app.set("etag", false);

// CORS: chỉ cho phép các origin trong danh sách trắng (KHÔNG dùng cors() mở cho mọi origin)
const allowed = (process.env.CORS_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
app.use(
    cors({
        origin: (origin, cb) => cb(null, !origin || allowed.includes(origin)),
        methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
        allowedHeaders: ["Authorization", "Content-Type", "If-None-Match"],
        exposedHeaders: ["Location", "ETag", "Retry-After"],
    })
);
app.use(express.json({ limit: "100kb" }));

// Routes
app.use("/api/v1", require("./routes/auth")); // /auth/tokens, /me
app.use("/api/v1/users", require("./routes/users"));
app.use("/api/v1/roles", require("./routes/roles"));
app.use("/api/v1/permissions", require("./routes/permissions"));
app.use("/api/v1/audit-logs", require("./routes/auditLogs"));

// 404 cho endpoint không tồn tại
app.use((req, res) => fail(res, 404, "ENDPOINT_NOT_FOUND", `Không có endpoint ${req.method} ${req.path}.`));

// Mã lỗi 409 tương ứng với từng unique index
const DUPLICATE_ERRORS = {
    email: { code: "EMAIL_ALREADY_EXISTS", message: "Email đã tồn tại." },
    code: { code: "ROLE_CODE_EXISTS", message: "Mã vai trò đã tồn tại." },
};

// Error handler chung
app.use((err, req, res, next) => {
    if (err.type === "entity.parse.failed") return fail(res, 400, "MALFORMED_JSON", "Body không phải JSON hợp lệ.");

    if (err.name === "ValidationError") {
        const details = Object.values(err.errors).map((e) =>
            detail(e.path, e.kind === "required" ? "REQUIRED" : "INVALID_VALUE", e.message)
        );
        return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);
    }

    if (err.code === 11000) {
        // Xác định trường bị trùng từ keyPattern (vd { email: 1 }) -> mã lỗi nghiệp vụ tương ứng
        const field = Object.keys(err.keyPattern || err.keyValue || {})[0];
        const dup = DUPLICATE_ERRORS[field];
        if (dup) return fail(res, 409, dup.code, dup.message, [detail(field, "DUPLICATE", dup.message)]);
        return fail(res, 409, "CONFLICT", "Dữ liệu bị trùng.");
    }

    console.error(err); // chi tiết chỉ ghi log phía server
    fail(res, 500, "INTERNAL_ERROR", "Đã có lỗi phía server. Vui lòng thử lại sau.");
});

const PORT = Number(process.env.PORT || 3001);

(async () => {
    try {
        await mongoose.connect(process.env.MONGODB_URI);
        console.log("Connected to MongoDB");
        app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
    } catch (err) {
        console.error("MongoDB Error:", err.message);
        process.exit(1);
    }
})();
