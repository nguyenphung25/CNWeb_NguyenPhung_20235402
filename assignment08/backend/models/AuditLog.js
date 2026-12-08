const mongoose = require("mongoose");

// [Mở rộng] Nhật ký thao tác: ai, làm gì, trên đối tượng nào, lúc nào, từ IP nào
const auditLogSchema = new mongoose.Schema(
    {
        actor: {
            id: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null }, // null: chưa đăng nhập (vd. đăng nhập sai)
            email: { type: String, default: null },
        },
        action: { type: String, required: true, index: true }, // vd. user.create, role.permissions.replace
        target: {
            type: { type: String, default: null }, // user | role | session
            id: { type: String, default: null },
            label: { type: String, default: null }, // email người dùng / mã vai trò tại thời điểm ghi
        },
        details: { type: mongoose.Schema.Types.Mixed, default: null },
        ip: { type: String, default: null },
    },
    { timestamps: { createdAt: true, updatedAt: false } }
);

auditLogSchema.index({ "actor.id": 1, createdAt: -1 });
// TTL: tự xóa sau 180 ngày; index này cũng phục vụ sắp xếp theo thời gian
auditLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 180 * 24 * 3600 });

module.exports = mongoose.model("AuditLog", auditLogSchema);
