// [Mở rộng] Giới hạn số lần đăng nhập sai theo email (lưu trong bộ nhớ tiến trình).
// Sai quá MAX_ATTEMPTS lần trong WINDOW_MS -> khóa tạm email đó LOCK_MS, mọi lần thử trong thời gian này trả 429.
// Không giới hạn theo IP: nhiều sinh viên dùng chung IP của trường, chặn theo IP sẽ chặn nhầm người khác.
const MAX_ATTEMPTS = Number(process.env.LOGIN_MAX_ATTEMPTS || 5);
const WINDOW_MS = Number(process.env.LOGIN_WINDOW_SECONDS || 900) * 1000;
const LOCK_MS = Number(process.env.LOGIN_LOCK_SECONDS || 900) * 1000;

const attempts = new Map(); // key -> { count, firstAt, blockedUntil }

const keyOf = (email) => String(email || "").trim().toLowerCase();

// Số giây còn bị chặn (0 = không bị chặn)
function retryAfter(email) {
    const entry = attempts.get(keyOf(email));
    if (!entry || !entry.blockedUntil) return 0;
    const ms = entry.blockedUntil - Date.now();
    if (ms <= 0) {
        attempts.delete(keyOf(email));
        return 0;
    }
    return Math.ceil(ms / 1000);
}

// Ghi nhận 1 lần sai; trả về số giây bị chặn nếu lần này vượt ngưỡng
function recordFailure(email) {
    const key = keyOf(email);
    const now = Date.now();
    let entry = attempts.get(key);
    if (!entry || now - entry.firstAt > WINDOW_MS) entry = { count: 0, firstAt: now, blockedUntil: 0 };
    entry.count += 1;
    if (entry.count >= MAX_ATTEMPTS) entry.blockedUntil = now + LOCK_MS;
    attempts.set(key, entry);
    return entry.blockedUntil ? Math.ceil(LOCK_MS / 1000) : 0;
}

const reset = (email) => attempts.delete(keyOf(email));

// Dọn các bản ghi cũ để Map không phình mãi
setInterval(() => {
    const now = Date.now();
    for (const [k, e] of attempts) if (now - e.firstAt > WINDOW_MS && (!e.blockedUntil || e.blockedUntil < now)) attempts.delete(k);
}, 60 * 1000).unref();

module.exports = { retryAfter, recordFailure, reset, MAX_ATTEMPTS };
