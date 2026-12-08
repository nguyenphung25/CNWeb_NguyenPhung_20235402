const AuditLog = require("../models/AuditLog");

// [Mở rộng] Ghi một dòng nhật ký. Lỗi khi ghi nhật ký chỉ log phía server, KHÔNG làm hỏng request chính.
// target: { type, id, label }; actor mặc định là người đang đăng nhập (req.user)
async function audit(req, action, target = {}, details = null, actor = null) {
    try {
        const who = actor || req.user;
        await AuditLog.create({
            actor: { id: who?._id || null, email: who?.email || null },
            action,
            target: { type: target.type || null, id: target.id ? String(target.id) : null, label: target.label || null },
            details,
            ip: req.ip || null,
        });
    } catch (err) {
        console.error("Audit log error:", err.message);
    }
}

module.exports = { audit };
