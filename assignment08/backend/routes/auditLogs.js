const express = require("express");
const AuditLog = require("../models/AuditLog");
const { authenticate, requirePermission } = require("../middleware/auth");
const { fail, detail, isObjectId, parsePaging, pageMeta } = require("../utils/http");

const router = express.Router();
router.use(authenticate);

// [Mở rộng] GET /audit-logs – nhật ký thao tác, mới nhất trước.
// Không thêm quyền mới vào danh mục cố định của đề: yêu cầu đồng thời users:read và roles:read
// (super-admin, user-manager, auditor có; member không có).
// Lọc: ?action=user.create hoặc ?action=user. (tiền tố), ?actorId=, ?targetId=, ?from=, ?to= (ISO 8601)
router.get("/", requirePermission("users:read", "roles:read"), async (req, res) => {
    const q = req.query;
    const details = [];
    const { page, limit } = parsePaging(q, details);
    if (q.action !== undefined && !/^[a-z_]+(\.[a-z_]*)?$/.test(String(q.action)))
        details.push(detail("action", "INVALID_VALUE", "action có dạng user.create hoặc tiền tố user."));
    if (q.actorId !== undefined && !isObjectId(q.actorId))
        details.push(detail("actorId", "INVALID_VALUE", "actorId phải là ObjectId hợp lệ."));
    const from = q.from !== undefined ? new Date(q.from) : null;
    const to = q.to !== undefined ? new Date(q.to) : null;
    if (from && isNaN(from)) details.push(detail("from", "INVALID_VALUE", "from phải là thời điểm ISO 8601."));
    if (to && isNaN(to)) details.push(detail("to", "INVALID_VALUE", "to phải là thời điểm ISO 8601."));
    if (details.length) return fail(res, 400, "INVALID_QUERY_PARAMETER", "Tham số truy vấn không hợp lệ.", details);

    const filter = {};
    if (q.action) filter.action = q.action.endsWith(".") ? { $regex: `^${q.action.replace(".", "\\.")}` } : q.action;
    if (q.actorId) filter["actor.id"] = q.actorId;
    if (q.targetId) filter["target.id"] = String(q.targetId);
    if (from || to) filter.createdAt = { ...(from && { $gte: from }), ...(to && { $lte: to }) };

    const [items, totalItems] = await Promise.all([
        AuditLog.find(filter)
            .sort({ createdAt: -1, _id: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .lean(),
        AuditLog.countDocuments(filter),
    ]);
    const data = items.map((l) => ({
        id: String(l._id),
        action: l.action,
        actor: { id: l.actor?.id ? String(l.actor.id) : null, email: l.actor?.email || null },
        target: l.target,
        details: l.details,
        ip: l.ip,
        createdAt: l.createdAt,
    }));
    res.json({ data, meta: pageMeta(page, limit, totalItems) });
});

module.exports = router;
