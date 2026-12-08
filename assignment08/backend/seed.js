require("dotenv").config();
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const Permission = require("./models/Permission");
const Role = require("./models/Role");
const User = require("./models/User");
const Session = require("./models/Session");
const AuditLog = require("./models/AuditLog");

// ---------- 1. Danh mục quyền (cố định) ----------
const PERMISSIONS = [
    ["users:read", "Xem danh sách và chi tiết người dùng"],
    ["users:create", "Tạo người dùng"],
    ["users:update", "Sửa thông tin, khóa/mở khóa người dùng"],
    ["users:delete", "Xóa người dùng"],
    ["roles:read", "Xem role và quyền của role"],
    ["roles:create", "Tạo role"],
    ["roles:update", "Sửa role, thay bộ quyền của role"],
    ["roles:delete", "Xóa role"],
    ["roles:assign", "Gán / gỡ role cho người dùng"],
    ["permissions:read", "Xem danh mục quyền"],
].map(([code, description]) => ({
    code,
    resource: code.split(":")[0],
    action: code.split(":")[1],
    description,
}));

// ---------- 2. Vai trò: 4 vai trò hệ thống (ma trận mục II.1.5) + vai trò tự tạo ----------
const ROLES = [
    {
        code: "super-admin",
        name: "Quản trị viên tối cao",
        description: "Toàn quyền hệ thống",
        isSystem: true,
        permissions: PERMISSIONS.map((p) => p.code),
    },
    {
        code: "user-manager",
        name: "Quản lý người dùng",
        description: "Quản lý tài khoản và gán vai trò",
        isSystem: true,
        permissions: ["users:read", "users:create", "users:update", "roles:read", "roles:assign", "permissions:read"],
    },
    {
        code: "auditor",
        name: "Kiểm toán viên",
        description: "Chỉ xem người dùng, vai trò và quyền",
        isSystem: true,
        permissions: ["users:read", "roles:read", "permissions:read"],
    },
    {
        code: "member",
        name: "Thành viên",
        description: "Vai trò mặc định, không có quyền quản trị",
        isSystem: true,
        permissions: [],
    },
    // Vai trò tự tạo (không phải hệ thống)
    {
        code: "tro-giang",
        name: "Trợ giảng",
        description: "Hỗ trợ xem danh sách người dùng",
        isSystem: false,
        permissions: ["users:read", "roles:read"],
    },
];

// ---------- 3. Người dùng ----------
// TODO: thay toàn bộ dữ liệu trong <...> bằng thông tin THẬT (mục 1.11 "Dữ liệu tối thiểu")
const USERS = [
    // Bản thân: vị trí đầu tiên, super-admin
    { email: "phung.ntg235402@sis.hust.edu.vn", fullName: "Nguyễn Trần Gia Phụng", phone: null, password: "Admin@2026", roles: ["super-admin"] },

    // Thành viên nhóm BTL 14: ít nhất 1 user-manager, 1 auditor
    { email: "lam.tt235359@sis.hust.edu.vn", fullName: "Trịnh Thiên Lam", password: "Member@2026", roles: ["user-manager"] },
    { email: "duong.vt235315@sis.hust.edu.vn", fullName: "Vũ Thuỳ Dương", password: "Member@2026", roles: ["auditor"] },
    { email: "hai.dt235320@sis.hust.edu.vn", fullName: "Đoàn Thanh Hải", password: "Member@2026", roles: ["user-manager"] },
    { email: "tuyen.pn235455@sis.hust.edu.vn", fullName: "Phạm Ngọc Tuyên", password: "Member@2026", roles: ["tro-giang"] },

    // Các bạn ngồi xung quanh: member
    { email: "nhung.lh235393@sis.hust.edu.vn", fullName: "Lê Hồng Nhung", password: "Member@2026", roles: ["member"] },
    { email: "huyen.hth235346@sis.hust.edu.vn", fullName: "Hoàng Thị Hà Huyền", password: "Member@2026", roles: ["member"] },
    { email: "huong.nt235343@sis.hust.edu.vn", fullName: "Nguyễn Thanh Hương", password: "Member@2026", roles: ["member"] },

    // 4 tài khoản riêng cho giảng viên (không dùng mật khẩu cá nhân)
    { email: "gv.admin@it4409.vn", fullName: "Giảng viên Super Admin", password: "GvAdmin@2026", roles: ["super-admin"] },
    { email: "gv.manager@it4409.vn", fullName: "Giảng viên User Manager", password: "GvManager@2026", roles: ["user-manager"] },
    { email: "gv.auditor@it4409.vn", fullName: "Giảng viên Auditor", password: "GvAuditor@2026", roles: ["auditor"] },
    { email: "gv.member@it4409.vn", fullName: "Giảng viên Member", password: "GvMember@2026", roles: ["member"] },
];

(async () => {
    try {
        if (USERS.some((u) => /[<>]/.test(u.email + u.fullName))) {
            console.warn("⚠  seed.js vẫn còn dữ liệu mẫu <...>: hãy thay bằng họ tên, email thật trước khi nộp.");
        }

        await mongoose.connect(process.env.MONGODB_URI);
        await Promise.all([
            Permission.deleteMany({}),
            Role.deleteMany({}),
            User.deleteMany({}),
            Session.deleteMany({}), // [Mở rộng] phiên đăng nhập
            AuditLog.deleteMany({}), // [Mở rộng] nhật ký thao tác
        ]);
        await Promise.all([Permission.init(), Role.init(), User.init(), Session.init(), AuditLog.init()]); // tạo index

        await Permission.insertMany(PERMISSIONS);
        const roles = await Role.insertMany(ROLES);
        const roleId = Object.fromEntries(roles.map((r) => [r.code, r._id]));

        // Danh sách mặc định sắp xếp -createdAt (mới nhất lên đầu), nên tạo theo thứ tự NGƯỢC
        // để người đứng đầu mảng USERS (bản thân) có createdAt mới nhất và hiển thị đầu tiên.
        for (const u of [...USERS].reverse()) {
            await User.create({
                email: u.email,
                fullName: u.fullName,
                phone: u.phone ?? null,
                passwordHash: await bcrypt.hash(u.password, 10),
                roles: u.roles.map((code) => roleId[code]),
            });
        }

        console.log(`Đã tạo ${PERMISSIONS.length} quyền, ${roles.length} role, ${USERS.length} người dùng.`);
    } catch (err) {
        console.error("Seed lỗi:", err.message);
        process.exitCode = 1;
    } finally {
        await mongoose.disconnect();
    }
})();
