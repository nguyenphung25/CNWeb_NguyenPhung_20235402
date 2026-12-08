const crypto = require("crypto");
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const Session = require("../models/Session");
const { authenticate } = require("../middleware/auth");
const limiter = require("../utils/loginLimiter");
const { audit } = require("../utils/audit");
const { fail, detail, notAllowedFields, userView, sendWithETag, PASSWORD_RE } = require("../utils/http");

const router = express.Router();
const ACCESS_TTL = Number(process.env.ACCESS_TOKEN_TTL || 3600);
const REFRESH_TTL = Number(process.env.REFRESH_TOKEN_TTL || 7 * 24 * 3600); // 7 ngày

// Refresh token: chuỗi ngẫu nhiên 256 bit; CSDL chỉ lưu bản băm SHA-256
const newRefreshToken = () => crypto.randomBytes(32).toString("base64url");
const hashToken = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");

// Ký access token (chỉ chứa sub + sid, KHÔNG chứa quyền – BR-07) và trả cặp token
function sendTokens(res, user, session, refreshToken) {
    const accessToken = jwt.sign({ sub: String(user._id), sid: String(session._id) }, process.env.JWT_SECRET, {
        expiresIn: ACCESS_TTL,
    });
    res.set("Cache-Control", "no-store");
    res.json({ tokenType: "Bearer", accessToken, expiresIn: ACCESS_TTL, refreshToken, refreshExpiresIn: REFRESH_TTL });
}

function tooManyAttempts(res, seconds) {
    res.set("Retry-After", String(seconds));
    return fail(
        res,
        429,
        "TOO_MANY_LOGIN_ATTEMPTS",
        `Đăng nhập sai quá ${limiter.MAX_ATTEMPTS} lần. Vui lòng thử lại sau ${Math.ceil(seconds / 60)} phút.`
    );
}

// A1. POST /auth/tokens – đăng nhập (grantType=password) hoặc làm mới token (grantType=refresh_token)
router.post("/auth/tokens", async (req, res) => {
    const { grantType } = req.body || {};
    if (grantType === "refresh_token") return refreshGrant(req, res);

    const { email, password } = req.body || {};
    const details = [];
    if (grantType !== "password")
        details.push(detail("grantType", "UNSUPPORTED", "grantType phải là 'password' hoặc 'refresh_token'."));
    if (!email) details.push(detail("email", "REQUIRED", "Thiếu email."));
    if (!password) details.push(detail("password", "REQUIRED", "Thiếu mật khẩu."));
    if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

    // [Mở rộng] Email đang bị chặn tạm vì sai quá nhiều lần -> 429, KHÔNG kiểm tra mật khẩu
    const blocked = limiter.retryAfter(email);
    if (blocked) return tooManyAttempts(res, blocked);

    // Tài khoản deleted coi như không tồn tại (BR-08)
    const user = await User.findOne({
        email: String(email).trim().toLowerCase(),
        status: { $ne: "deleted" },
    }).select("+passwordHash");

    // Sai email hay sai mật khẩu đều trả CÙNG một thông điệp (không lộ email nào đã tồn tại)
    const ok = user && (await bcrypt.compare(String(password), user.passwordHash));
    if (!ok) {
        limiter.recordFailure(email);
        await audit(req, "auth.login_failed", { type: "user", label: String(email).trim().toLowerCase() }, null, user);
        return fail(res, 401, "INVALID_CREDENTIALS", "Email hoặc mật khẩu không đúng.");
    }
    limiter.reset(email);

    // Đúng mật khẩu nhưng tài khoản bị khóa -> 403 (đã xác thực được danh tính nhưng không được phép)
    if (user.status === "locked") {
        return fail(res, 403, "ACCOUNT_LOCKED", "Tài khoản đã bị khóa. Vui lòng liên hệ quản trị viên.");
    }

    user.lastLoginAt = new Date();
    await user.save();

    // [Mở rộng] Mỗi lần đăng nhập tạo một phiên phía server giữ refresh token
    const refreshToken = newRefreshToken();
    const session = await Session.create({
        user: user._id,
        refreshTokenHash: hashToken(refreshToken),
        expiresAt: new Date(Date.now() + REFRESH_TTL * 1000),
        userAgent: req.get("User-Agent") || null,
        ip: req.ip || null,
    });
    await audit(req, "auth.login", { type: "session", id: session._id }, null, user);
    sendTokens(res, user, session, refreshToken);
});

// [Mở rộng] grantType=refresh_token: đổi refresh token lấy cặp token mới (xoay vòng refresh token)
async function refreshGrant(req, res) {
    const body = req.body || {};
    const details = notAllowedFields(body, ["grantType", "refreshToken"]);
    if (typeof body.refreshToken !== "string" || !body.refreshToken)
        details.push(detail("refreshToken", "REQUIRED", "Thiếu refreshToken."));
    if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

    const oldHash = hashToken(body.refreshToken);
    const refreshToken = newRefreshToken();

    // Xoay vòng NGUYÊN TỬ: chỉ một request đổi được một refresh token (chống dùng song song)
    const session = await Session.findOneAndUpdate(
        { refreshTokenHash: oldHash, revokedAt: null, expiresAt: { $gt: new Date() } },
        {
            refreshTokenHash: hashToken(refreshToken),
            previousTokenHash: oldHash,
            expiresAt: new Date(Date.now() + REFRESH_TTL * 1000),
            lastUsedAt: new Date(),
        },
        { returnDocument: "after" }
    );

    if (!session) {
        // Refresh token CŨ (đã bị thay) được dùng lại -> nghi bị đánh cắp: thu hồi cả phiên
        const reused = await Session.findOneAndUpdate(
            { previousTokenHash: oldHash, revokedAt: null },
            { revokedAt: new Date(), revokedReason: "token-reuse" }
        );
        if (reused) {
            await audit(req, "auth.refresh_reuse", { type: "session", id: reused._id }, null, { _id: reused.user });
            return fail(res, 401, "REFRESH_TOKEN_REUSED", "Refresh token đã được sử dụng. Phiên đăng nhập đã bị thu hồi.");
        }
        return fail(res, 401, "INVALID_REFRESH_TOKEN", "Refresh token không hợp lệ hoặc đã hết hạn.");
    }

    const user = await User.findById(session.user);
    if (!user || user.status === "deleted") {
        await Session.updateOne({ _id: session._id }, { revokedAt: new Date(), revokedReason: "user-deleted" });
        return fail(res, 401, "INVALID_REFRESH_TOKEN", "Refresh token không hợp lệ hoặc đã hết hạn.");
    }
    if (user.status === "locked")
        return fail(res, 403, "ACCOUNT_LOCKED", "Tài khoản đã bị khóa. Vui lòng liên hệ quản trị viên.");

    sendTokens(res, user, session, refreshToken);
}

// [Mở rộng] DELETE /auth/tokens – đăng xuất phía server (thu hồi phiên hiện tại; ?scope=all: mọi phiên)
router.delete("/auth/tokens", authenticate, async (req, res) => {
    const { scope } = req.query;
    if (scope !== undefined && scope !== "all")
        return fail(res, 400, "INVALID_QUERY_PARAMETER", "Tham số truy vấn không hợp lệ.", [
            detail("scope", "INVALID_VALUE", "scope chỉ nhận giá trị all."),
        ]);

    const filter = scope === "all" ? { user: req.user._id, revokedAt: null } : { _id: req.authSession._id };
    const { modifiedCount } = await Session.updateMany(filter, {
        revokedAt: new Date(),
        revokedReason: scope === "all" ? "logout-all" : "logout",
    });
    await audit(req, "auth.logout", { type: "session", id: req.authSession._id }, { scope: scope || "current", sessions: modifiedCount });
    res.status(204).end();
});

// Hồ sơ của tôi + quyền hiệu lực
const meView = (req) => ({ ...userView(req.user), permissions: [...req.permissions].sort() });

// M1. GET /me – hồ sơ + vai trò + quyền hiệu lực của tôi ([Mở rộng] kèm ETag, hỗ trợ 304)
router.get("/me", authenticate, (req, res) => sendWithETag(req, res, meView(req)));

// [Mở rộng] PATCH /me – tự sửa họ tên, số điện thoại (không tự đổi email, trạng thái, vai trò)
router.patch("/me", authenticate, async (req, res) => {
    const body = req.body || {};
    const details = notAllowedFields(body, ["fullName", "phone"]);
    if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

    const user = req.user;
    for (const k of ["fullName", "phone"]) if (k in body) user[k] = body[k];
    if (user.phone === "") user.phone = null;
    const changed = user.modifiedPaths();

    await user.save(); // validator của schema; lỗi -> 400 ở error handler
    if (changed.length) await audit(req, "me.update", { type: "user", id: user._id, label: user.email }, { fields: changed });
    res.json(meView(req));
});

// [Mở rộng] PUT /me/password – đổi mật khẩu (cần mật khẩu hiện tại), đăng xuất mọi phiên khác
router.put("/me/password", authenticate, async (req, res) => {
    const body = req.body || {};
    const details = notAllowedFields(body, ["currentPassword", "newPassword"]);
    if (!body.currentPassword) details.push(detail("currentPassword", "REQUIRED", "Thiếu mật khẩu hiện tại."));
    if (!body.newPassword) details.push(detail("newPassword", "REQUIRED", "Thiếu mật khẩu mới."));
    else if (typeof body.newPassword !== "string" || !PASSWORD_RE.test(body.newPassword))
        details.push(detail("newPassword", "WEAK_PASSWORD", "Mật khẩu tối thiểu 8 ký tự, có chữ hoa, chữ số và ký tự đặc biệt."));
    else if (body.newPassword === body.currentPassword)
        details.push(detail("newPassword", "SAME_AS_CURRENT", "Mật khẩu mới phải khác mật khẩu hiện tại."));
    if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

    // Dùng chung bộ đếm với đăng nhập: chống dò mật khẩu bằng một access token bị lộ
    const blocked = limiter.retryAfter(req.user.email);
    if (blocked) return tooManyAttempts(res, blocked);

    const user = await User.findById(req.user._id).select("+passwordHash");
    if (!(await bcrypt.compare(String(body.currentPassword), user.passwordHash))) {
        limiter.recordFailure(req.user.email);
        return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", [
            detail("currentPassword", "INCORRECT", "Mật khẩu hiện tại không đúng."),
        ]);
    }
    limiter.reset(req.user.email);

    user.passwordHash = await bcrypt.hash(body.newPassword, 10);
    await user.save();
    // Thu hồi mọi phiên KHÁC phiên hiện tại (thiết bị khác phải đăng nhập lại bằng mật khẩu mới)
    const { modifiedCount } = await Session.updateMany(
        { user: user._id, revokedAt: null, _id: { $ne: req.authSession._id } },
        { revokedAt: new Date(), revokedReason: "password-changed" }
    );
    await audit(req, "me.password_change", { type: "user", id: user._id, label: user.email }, { revokedSessions: modifiedCount });
    res.status(204).end();
});

module.exports = router;
