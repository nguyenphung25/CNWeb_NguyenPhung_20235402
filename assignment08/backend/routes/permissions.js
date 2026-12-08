const express = require("express");
const Permission = require("../models/Permission");
const { authenticate, requirePermission } = require("../middleware/auth");
const { fail, detail, sendWithETag } = require("../utils/http");

const router = express.Router();
router.use(authenticate);

// P1. GET /permissions – danh mục quyền (chỉ đọc), lọc ?resource=
router.get("/", requirePermission("permissions:read"), async (req, res) => {
    const { resource } = req.query;
    if (resource !== undefined && (typeof resource !== "string" || !resource.trim()))
        return fail(res, 400, "INVALID_QUERY_PARAMETER", "Tham số truy vấn không hợp lệ.", [
            detail("resource", "INVALID_VALUE", "resource phải là chuỗi không rỗng, ví dụ users."),
        ]);

    const filter = resource ? { resource: resource.trim() } : {};
    const perms = await Permission.find(filter).sort({ resource: 1, code: 1 });
    const data = perms.map((p) => ({ code: p.code, resource: p.resource, action: p.action, description: p.description }));
    // [Mở rộng] Danh mục quyền gần như không đổi -> ETag giúp trả 304 (không gửi lại body) khi client đã có bản mới nhất
    sendWithETag(req, res, { data, meta: { totalItems: data.length } });
});

module.exports = router;
