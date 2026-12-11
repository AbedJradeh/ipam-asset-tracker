-- 004_login_hardening: the address of the last successful sign-in. A locked account still accepts password
-- attempts from that address, so an attacker who knows a username cannot lock its owner out (lockout DoS).
ALTER TABLE users ADD COLUMN last_login_ip inet;
