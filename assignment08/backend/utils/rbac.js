const Role = require("../models/Role");
const User = require("../models/User");

// Những quyền trong danh sách mà người gọi KHÔNG có (dùng chống leo thang đặc quyền – BR-02)
const missingPermissions = (codes, myPermissions) => [...new Set(codes)].filter((c) => !myPermissions.has(c));

// user có phải super-admin active cuối cùng không (BR-04).
// Nếu truyền removingRoleId: chỉ trả true khi vai trò sắp bị gỡ chính là super-admin.
async function isLastSuperAdmin(user, removingRoleId) {
    if (user.status !== "active") return false; // user không active thì không được tính
    const sa = await Role.findOne({ code: "super-admin" });
    if (!sa) return false;
    if (removingRoleId && String(removingRoleId) !== String(sa._id)) return false;
    if (!user.roles.some((r) => String(r._id || r) === String(sa._id))) return false;
    const others = await User.countDocuments({ _id: { $ne: user._id }, status: "active", roles: sa._id });
    return others === 0;
}

module.exports = { missingPermissions, isLastSuperAdmin };
