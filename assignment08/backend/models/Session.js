const mongoose = require("mongoose");

// [Mở rộng] Phiên đăng nhập phía server. Mỗi lần đăng nhập tạo 1 phiên:
// - access token mang sid = _id của phiên -> đăng xuất (thu hồi phiên) có hiệu lực ngay với access token;
// - refresh token chỉ lưu dạng băm SHA-256, được xoay vòng (rotate) mỗi lần dùng.
const sessionSchema = new mongoose.Schema(
    {
        user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        refreshTokenHash: { type: String, required: true, unique: true },
        previousTokenHash: { type: String, default: null, index: true }, // refresh token vừa bị thay -> phát hiện dùng lại
        expiresAt: { type: Date, required: true },
        revokedAt: { type: Date, default: null },
        revokedReason: { type: String, default: null }, // logout | logout-all | password-changed | token-reuse
        userAgent: { type: String, default: null },
        ip: { type: String, default: null },
        lastUsedAt: { type: Date, default: Date.now },
    },
    { timestamps: true }
);

// MongoDB tự xóa phiên khi quá hạn (TTL index)
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

sessionSchema.methods.isActive = function () {
    return !this.revokedAt && this.expiresAt > new Date();
};

module.exports = mongoose.model("Session", sessionSchema);
