const express = require("express");
const Role = require("../models/Role");
const User = require("../models/User");
const Permission = require("../models/Permission");
const { authenticate, requirePermission } = require("../middleware/auth");
const { loadRole } = require("../middleware/load");
const { missingPermissions } = require("../utils/rbac");
const { audit } = require("../utils/audit");
const {
    fail,
    detail,
    notAllowedFields,
    parsePaging,
    parseSort,
    escapeRegex,
    pageMeta,
    roleView,
    userView,
    sendWithETag,
} = require("../utils/http");

const router = express.Router();
router.use(authenticate);

// Số người dùng (chưa bị xóa) đang mang role
const roleTarget = (r) => ({ type: "role", id: r._id, label: r.code });
const countUsers = (roleId) => User.countDocuments({ roles: roleId, status: { $ne: "deleted" } });

// Kiểm tra mảng mã quyền: đúng kiểu và tồn tại trong danh mục
async function checkPermissionList(perms) {
    if (!Array.isArray(perms) || !perms.every((p) => typeof p === "string"))
        return {
            status: 400,
            code: "VALIDATION_ERROR",
            message: "Dữ liệu đầu vào không hợp lệ.",
            details: [detail("permissions", "INVALID_TYPE", "permissions phải là mảng mã quyền.")],
        };
    const known = new Set((await Permission.find({ code: { $in: perms } })).map((p) => p.code));
    const unknown = [...new Set(perms.filter((p) => !known.has(p)))];
    if (unknown.length)
        return {
            status: 400,
            code: "PERMISSION_NOT_FOUND",
            message: `Quyền không tồn tại: ${unknown.join(", ")}.`,
            details: unknown.map((p) => detail("permissions", "NOT_FOUND", `Quyền '${p}' không tồn tại.`)),
        };
    return null;
}

const escalationError = (res, missing) =>
    fail(res, 403, "PRIVILEGE_ESCALATION", `Bạn không thể cấp hoặc thu hồi quyền mà bạn không có: ${missing.join(", ")}.`);

// R1. GET /roles – danh sách vai trò
router.get("/", requirePermission("roles:read"), async (req, res) => {
    const q = req.query;
    const details = [];
    const { page, limit } = parsePaging(q, details);
    const sort = parseSort(q.sort || "name", ["name", "code", "createdAt"], details);
    if (q.q !== undefined && String(q.q).trim().length < 1)
        details.push(detail("q", "TOO_SHORT", "Từ khóa tìm kiếm không được để trống."));
    if (details.length) return fail(res, 400, "INVALID_QUERY_PARAMETER", "Tham số truy vấn không hợp lệ.", details);

    const filter = {};
    if (q.q) {
        const re = { $regex: escapeRegex(String(q.q).trim()), $options: "i" };
        filter.$or = [{ name: re }, { code: re }];
    }

    const [roles, totalItems] = await Promise.all([
        Role.find(filter)
            .sort({ ...sort, _id: 1 })
            .skip((page - 1) * limit)
            .limit(limit),
        Role.countDocuments(filter),
    ]);
    const counts = await Promise.all(roles.map((r) => countUsers(r._id)));
    res.json({ data: roles.map((r, i) => roleView(r, counts[i])), meta: pageMeta(page, limit, totalItems) });
});

// R2. POST /roles – tạo vai trò (không bao giờ tạo được vai trò hệ thống)
router.post("/", requirePermission("roles:create"), async (req, res) => {
    const body = req.body || {};
    const details = notAllowedFields(body, ["code", "name", "description", "permissions"]);
    const draft = new Role({ code: body.code, name: body.name, description: body.description ?? null, permissions: [] });
    details.push(
        ...Object.values(draft.validateSync()?.errors || {}).map((e) =>
            detail(e.path, e.kind === "required" ? "REQUIRED" : "INVALID_VALUE", e.message)
        )
    );
    if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

    const perms = [...new Set(body.permissions ?? [])];
    const permError = await checkPermissionList(body.permissions ?? []);
    if (permError) return fail(res, permError.status, permError.code, permError.message, permError.details);

    // Chống leo thang: chỉ được cấp cho vai trò những quyền mình có
    const missing = missingPermissions(perms, req.permissions);
    if (missing.length) return escalationError(res, missing);

    if (await Role.exists({ code: draft.code }))
        return fail(res, 409, "ROLE_CODE_EXISTS", "Mã vai trò đã tồn tại.", [detail("code", "DUPLICATE", "Mã vai trò đã tồn tại.")]);

    draft.permissions = perms;
    const role = await draft.save();
    await audit(req, "role.create", roleTarget(role), { permissions: role.permissions });
    res.status(201).location(`${req.baseUrl}/${role._id}`).json(roleView(role, 0));
});

// R3. GET /roles/:roleId – chi tiết
router.get("/:roleId", requirePermission("roles:read"), loadRole, async (req, res) => {
    sendWithETag(req, res, roleView(req.role, await countUsers(req.role._id)));
});

// R4. PATCH /roles/:roleId – chỉ sửa name, description
router.patch("/:roleId", requirePermission("roles:update"), loadRole, async (req, res) => {
    const body = req.body || {};
    const details = notAllowedFields(body, ["name", "description"]);
    if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

    const role = req.role;
    for (const k of ["name", "description"]) if (k in body) role[k] = body[k];
    const changed = role.modifiedPaths();
    await role.save();
    if (changed.length) await audit(req, "role.update", roleTarget(role), { fields: changed });
    res.json(roleView(role, await countUsers(role._id)));
});

// R5. DELETE /roles/:roleId – xóa vai trò
router.delete("/:roleId", requirePermission("roles:delete"), loadRole, async (req, res) => {
    const role = req.role;
    if (role.isSystem) return fail(res, 409, "SYSTEM_ROLE_PROTECTED", "Không thể xóa vai trò hệ thống.");
    const inUse = await countUsers(role._id);
    if (inUse > 0)
        return fail(res, 409, "ROLE_IN_USE", `Vai trò đang được gán cho ${inUse} người dùng, hãy gỡ trước khi xóa.`);

    await role.deleteOne();
    await User.updateMany({ roles: role._id }, { $pull: { roles: role._id } }); // dọn tham chiếu ở user đã xóa mềm
    await audit(req, "role.delete", roleTarget(role));
    res.status(204).end();
});

// RP1. GET /roles/:roleId/permissions – quyền của vai trò
router.get("/:roleId/permissions", requirePermission("roles:read"), loadRole, async (req, res) => {
    const perms = await Permission.find({ code: { $in: req.role.permissions } }).sort({ resource: 1, code: 1 });
    const data = perms.map((p) => ({ code: p.code, resource: p.resource, action: p.action, description: p.description }));
    sendWithETag(req, res, { data, meta: { totalItems: data.length } });
});

// RP2. PUT /roles/:roleId/permissions – thay toàn bộ bộ quyền
router.put("/:roleId/permissions", requirePermission("roles:update"), loadRole, async (req, res) => {
    const body = req.body || {};
    const details = notAllowedFields(body, ["permissions"]);
    if (!("permissions" in body)) details.push(detail("permissions", "REQUIRED", "Thiếu danh sách permissions."));
    if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

    const permError = await checkPermissionList(body.permissions);
    if (permError) return fail(res, permError.status, permError.code, permError.message, permError.details);

    const role = req.role;
    if (role.isSystem) return fail(res, 409, "SYSTEM_ROLE_PROTECTED", "Không thể thay đổi bộ quyền của vai trò hệ thống.");

    // Chống leo thang trên phần THAY ĐỔI: quyền thêm vào và quyền bị bớt đi đều phải là quyền mình có
    const next = [...new Set(body.permissions)];
    const added = next.filter((p) => !role.permissions.includes(p));
    const removed = role.permissions.filter((p) => !next.includes(p));
    const missing = missingPermissions([...added, ...removed], req.permissions);
    if (missing.length) return escalationError(res, missing);

    role.permissions = next;
    await role.save();
    if (added.length || removed.length) await audit(req, "role.permissions_replace", roleTarget(role), { added, removed });
    res.json(roleView(role, await countUsers(role._id)));
});

// [Mở rộng] GET /roles/:roleId/users – người dùng (chưa xóa) đang mang vai trò, có phân trang
router.get("/:roleId/users", requirePermission("roles:read", "users:read"), loadRole, async (req, res) => {
    const details = [];
    const { page, limit } = parsePaging(req.query, details);
    if (req.query.status !== undefined && !["active", "locked"].includes(req.query.status))
        details.push(detail("status", "INVALID_VALUE", "status phải là active hoặc locked."));
    if (details.length) return fail(res, 400, "INVALID_QUERY_PARAMETER", "Tham số truy vấn không hợp lệ.", details);

    const filter = { roles: req.role._id, status: req.query.status || { $ne: "deleted" } };
    const [items, totalItems] = await Promise.all([
        User.find(filter)
            .sort({ createdAt: -1, _id: 1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .populate("roles"),
        User.countDocuments(filter),
    ]);
    res.json({ data: items.map(userView), meta: pageMeta(page, limit, totalItems) });
});

module.exports = router;
