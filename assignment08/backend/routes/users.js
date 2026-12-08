const express = require("express");
const bcrypt = require("bcryptjs");
const User = require("../models/User");
const Role = require("../models/Role");
const Permission = require("../models/Permission");
const { authenticate, requirePermission } = require("../middleware/auth");
const { loadUser, loadRole } = require("../middleware/load");
const { missingPermissions, isLastSuperAdmin } = require("../utils/rbac");
const { audit } = require("../utils/audit");
const {
    fail,
    detail,
    notAllowedFields,
    isObjectId,
    parsePaging,
    parseSort,
    escapeRegex,
    pageMeta,
    userView,
    roleSummary,
    sendWithETag,
    PASSWORD_RE,
} = require("../utils/http");

const router = express.Router();
router.use(authenticate); // mọi endpoint dưới đây đều cần đăng nhập

const USER_STATUSES = ["active", "locked"];
const sameId = (a, b) => String(a) === String(b);
const userTarget = (u) => ({ type: "user", id: u._id, label: u.email });

// Chuyển lỗi validate của Mongoose thành details[]
const schemaDetails = (doc) =>
    Object.values(doc.validateSync()?.errors || {}).map((e) =>
        detail(e.path, e.kind === "required" ? "REQUIRED" : "INVALID_VALUE", e.message)
    );

// U1. GET /users – danh sách (tìm kiếm, lọc, sắp xếp, phân trang)
router.get("/", requirePermission("users:read"), async (req, res) => {
    const q = req.query;
    const details = [];
    const { page, limit } = parsePaging(q, details);
    const sort = parseSort(q.sort || "-createdAt", ["fullName", "email", "createdAt", "lastLoginAt"], details);
    if (q.status !== undefined && !USER_STATUSES.includes(q.status))
        details.push(detail("status", "INVALID_VALUE", "status phải là active hoặc locked."));
    if (q.roleId !== undefined && !isObjectId(q.roleId))
        details.push(detail("roleId", "INVALID_VALUE", "roleId phải là ObjectId hợp lệ."));
    if (q.q !== undefined && String(q.q).trim().length < 2)
        details.push(detail("q", "TOO_SHORT", "Từ khóa tìm kiếm phải có ít nhất 2 ký tự."));
    if (details.length) return fail(res, 400, "INVALID_QUERY_PARAMETER", "Tham số truy vấn không hợp lệ.", details);

    const filter = { status: q.status || { $ne: "deleted" } };
    if (q.roleId) filter.roles = q.roleId; // mảng roles chứa phần tử roleId
    if (q.q) {
        const re = { $regex: escapeRegex(String(q.q).trim()), $options: "i" };
        filter.$or = [{ fullName: re }, { email: re }];
    }

    const [items, totalItems] = await Promise.all([
        User.find(filter)
            .sort({ ...sort, _id: 1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .populate("roles"),
        User.countDocuments(filter),
    ]);
    res.json({ data: items.map(userView), meta: pageMeta(page, limit, totalItems) });
});

// U2. POST /users – tạo người dùng
router.post("/", requirePermission("users:create"), async (req, res) => {
    const body = req.body || {};

    // 1. Allow-list + kiểm tra mật khẩu, roleIds, các trường theo schema
    const details = notAllowedFields(body, ["email", "fullName", "phone", "password", "roleIds"]);
    if (!body.password) details.push(detail("password", "REQUIRED", "Mật khẩu không được để trống."));
    else if (typeof body.password !== "string" || !PASSWORD_RE.test(body.password))
        details.push(
            detail("password", "WEAK_PASSWORD", "Mật khẩu tối thiểu 8 ký tự, có chữ hoa, chữ số và ký tự đặc biệt.")
        );
    if (body.roleIds !== undefined && (!Array.isArray(body.roleIds) || !body.roleIds.every(isObjectId)))
        details.push(detail("roleIds", "INVALID_VALUE", "roleIds phải là mảng ObjectId hợp lệ."));

    const draft = new User({ email: body.email, fullName: body.fullName, phone: body.phone || null, passwordHash: "-" });
    details.push(...schemaDetails(draft));
    if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

    // 2. Vai trò: có roleIds -> cần roles:assign, mọi role phải tồn tại, không vượt quyền người gọi
    let roles;
    const roleIds = [...new Set((body.roleIds || []).map(String))];
    if (roleIds.length) {
        if (!req.permissions.has("roles:assign"))
            return fail(res, 403, "FORBIDDEN", "Gán role khi tạo người dùng cần quyền roles:assign.");
        roles = await Role.find({ _id: { $in: roleIds } });
        if (roles.length !== roleIds.length) return fail(res, 400, "ROLE_NOT_FOUND", "Có role không tồn tại trong roleIds.");
        const missing = missingPermissions(
            roles.flatMap((r) => r.permissions),
            req.permissions
        );
        if (missing.length)
            return fail(res, 403, "PRIVILEGE_ESCALATION", `Không thể gán vai trò có quyền bạn không có: ${missing.join(", ")}.`);
    } else {
        roles = await Role.find({ code: "member" }); // mặc định: vai trò member
    }

    // 3. Email trùng (kể cả tài khoản đã xóa mềm) -> 409; unique index là lưới an toàn
    if (await User.exists({ email: draft.email }))
        return fail(res, 409, "EMAIL_ALREADY_EXISTS", "Email đã được sử dụng.", [
            detail("email", "DUPLICATE", "Email đã được sử dụng."),
        ]);

    // 4. Tạo
    draft.passwordHash = await bcrypt.hash(body.password, 10);
    draft.roles = roles.map((r) => r._id);
    const user = await draft.save();
    await user.populate("roles");
    await audit(req, "user.create", userTarget(user), { roles: user.roles.map((r) => r.code) });
    res.status(201).location(`${req.baseUrl}/${user._id}`).json(userView(user));
});

// U3. GET /users/:userId – chi tiết
router.get("/:userId", requirePermission("users:read"), loadUser, (req, res) => sendWithETag(req, res, userView(req.target)));

// U4. PATCH /users/:userId – cập nhật một phần, khóa/mở khóa
router.patch("/:userId", requirePermission("users:update"), loadUser, async (req, res) => {
    const body = req.body || {};
    const user = req.target;

    const details = notAllowedFields(body, ["fullName", "phone", "email", "status"]);
    if ("status" in body && !USER_STATUSES.includes(body.status))
        details.push(detail("status", "INVALID_VALUE", "status phải là active hoặc locked."));
    if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

    // Khóa tài khoản: không tự khóa mình (BR-03), không khóa super-admin active cuối cùng (BR-04)
    if (body.status === "locked" && user.status !== "locked") {
        if (sameId(user._id, req.user._id))
            return fail(res, 403, "SELF_ACTION_FORBIDDEN", "Bạn không thể tự khóa tài khoản của chính mình.");
        if (await isLastSuperAdmin(user))
            return fail(res, 409, "LAST_SUPER_ADMIN", "Không thể khóa super-admin đang hoạt động cuối cùng.");
    }

    // Chỉ gán những trường có trong body (trường không gửi giữ nguyên)
    for (const k of ["fullName", "phone", "email", "status"]) if (k in body) user[k] = body[k];
    if (user.phone === "") user.phone = null;

    // Đổi sang email đã tồn tại -> 409
    if (user.isModified("email") && (await User.exists({ email: user.email, _id: { $ne: user._id } })))
        return fail(res, 409, "EMAIL_ALREADY_EXISTS", "Email đã được sử dụng.", [
            detail("email", "DUPLICATE", "Email đã được sử dụng."),
        ]);

    const changed = user.modifiedPaths();
    const statusChange = user.isModified("status") ? user.status : null;
    await user.save(); // save() chạy lại validator của schema; lỗi -> 400 ở error handler
    if (changed.length) {
        const action = statusChange === "locked" ? "user.lock" : statusChange === "active" ? "user.unlock" : "user.update";
        await audit(req, action, userTarget(user), { fields: changed });
    }
    res.json(userView(user));
});

// U5. DELETE /users/:userId – xóa mềm
router.delete("/:userId", requirePermission("users:delete"), loadUser, async (req, res) => {
    const user = req.target;
    if (sameId(user._id, req.user._id))
        return fail(res, 403, "SELF_ACTION_FORBIDDEN", "Bạn không thể tự xóa tài khoản của chính mình.");
    if (await isLastSuperAdmin(user))
        return fail(res, 409, "LAST_SUPER_ADMIN", "Không thể xóa super-admin đang hoạt động cuối cùng.");

    user.status = "deleted";
    await user.save();
    await audit(req, "user.delete", userTarget(user));
    res.status(204).end();
});

// UR1. GET /users/:userId/roles – vai trò của người dùng
router.get("/:userId/roles", requirePermission("users:read"), loadUser, (req, res) => {
    const roles = req.target.roles.filter((r) => r && r.code).map(roleSummary);
    res.json({ data: roles, meta: { totalItems: roles.length } });
});

// UR2. PUT /users/:userId/roles/:roleId – gán vai trò (idempotent)
router.put("/:userId/roles/:roleId", requirePermission("roles:assign"), loadUser, loadRole, async (req, res) => {
    const missing = missingPermissions(req.role.permissions, req.permissions);
    if (missing.length)
        return fail(res, 403, "PRIVILEGE_ESCALATION", `Không thể gán role '${req.role.code}' vì bạn không có quyền: ${missing.join(", ")}.`);

    const { modifiedCount } = await User.updateOne({ _id: req.target._id }, { $addToSet: { roles: req.role._id } }); // không tạo bản trùng
    if (modifiedCount) await audit(req, "user.role_assign", userTarget(req.target), { role: req.role.code });
    res.status(204).end();
});

// UR3. DELETE /users/:userId/roles/:roleId – gỡ vai trò (idempotent)
router.delete("/:userId/roles/:roleId", requirePermission("roles:assign"), loadUser, loadRole, async (req, res) => {
    if (sameId(req.target._id, req.user._id))
        return fail(res, 403, "SELF_ACTION_FORBIDDEN", "Bạn không thể tự gỡ vai trò của chính mình.");

    const missing = missingPermissions(req.role.permissions, req.permissions);
    if (missing.length)
        return fail(res, 403, "PRIVILEGE_ESCALATION", `Không thể gỡ role '${req.role.code}' vì bạn không có quyền: ${missing.join(", ")}.`);

    if (await isLastSuperAdmin(req.target, req.role._id))
        return fail(res, 409, "LAST_SUPER_ADMIN", "Không thể gỡ vai trò super-admin của super-admin đang hoạt động cuối cùng.");

    const { modifiedCount } = await User.updateOne({ _id: req.target._id }, { $pull: { roles: req.role._id } });
    if (modifiedCount) await audit(req, "user.role_remove", userTarget(req.target), { role: req.role.code });
    res.status(204).end();
});

// [Mở rộng] GET /users/:userId/permissions – quyền hiệu lực của người dùng và NGUỒN GỐC (vai trò nào cấp)
router.get("/:userId/permissions", requirePermission("users:read", "roles:read"), loadUser, async (req, res) => {
    const roles = req.target.roles.filter((r) => r && r.code);
    const grantedBy = new Map(); // mã quyền -> các vai trò cấp quyền đó
    for (const r of roles) for (const p of r.permissions) grantedBy.set(p, [...(grantedBy.get(p) || []), roleSummary(r)]);

    const perms = await Permission.find({ code: { $in: [...grantedBy.keys()] } }).sort({ resource: 1, code: 1 });
    const data = perms.map((p) => ({
        code: p.code,
        resource: p.resource,
        action: p.action,
        description: p.description,
        grantedBy: grantedBy.get(p.code),
    }));
    res.json({ data, meta: { totalItems: data.length } });
});

module.exports = router;
