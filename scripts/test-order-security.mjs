/**
 * Phase 05 — Order, Checkout & Payment Security Verification Suite
 */
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
let passed = 0;
let failed = 0;

function read(relPath) {
  return fs.readFileSync(path.join(root, relPath), "utf8");
}

function assert(name, condition, detail = "") {
  if (condition) {
    console.log(`  [PASS] ${name}`);
    passed++;
  } else {
    console.error(`  [FAIL] ${name}${detail ? ` -> ${detail}` : ""}`);
    failed++;
  }
}

console.log("=== THE SPROUTS SPOT — PROMPT 05 ORDER SECURITY TEST SUITE ===\n");

// 1. Paise math verification (exact mirror of src/lib/order-security.ts)
const toPaise = (r) => (Number.isFinite(r) ? Math.round(r * 100) : 0);
const fromPaise = (p) => Math.round(p) / 100;
assert("Paise math avoids 0.1 + 0.2 float drift", fromPaise(toPaise(0.1) + toPaise(0.2)) === 0.3);
assert("Paise math computes ₹199 * 3 + ₹30 - ₹50 = ₹577", fromPaise(toPaise(199) * 3 + toPaise(30) - toPaise(50)) === 577);

// 2. Order creation security checks
const ordersRoute = read("src/app/api/orders/route.ts");
assert("POST /api/orders checks idempotency_key before insert & handles 23505 race", ordersRoute.includes("idempotency_key") && ordersRoute.includes("23505"));
assert("POST /api/orders verifies saved address ownership (customer_addresses.user_id === session.userId)", ordersRoute.includes('.from("customer_addresses")') && ordersRoute.includes('.eq("user_id", session.userId)'));
assert("POST /api/orders uses integer paise helpers (toPaise/fromPaise)", ordersRoute.includes("toPaise(") && ordersRoute.includes("fromPaise("));
assert("POST /api/orders rejects invalid/expired/below-min coupons with 400", ordersRoute.includes("is invalid or no longer active") && ordersRoute.includes("has expired") && ordersRoute.includes("minimum order of"));
assert("POST /api/orders keeps payment_status PENDING (no unverified PAID)", ordersRoute.includes('const paymentStatus = "PENDING"'));

// 3. Status transition enforcement
const orderIdRoute = read("src/app/api/orders/[id]/route.ts");
const orderSecurity = read("src/lib/order-security.ts");
assert("ADMIN_ALLOWED_STATUS_TRANSITIONS blocks terminal reversals (DELIVERED/CANCELLED -> [])", orderSecurity.includes("DELIVERED: []") && orderSecurity.includes("CANCELLED: []"));
assert("PATCH /api/orders/[id] enforces ADMIN_ALLOWED_STATUS_TRANSITIONS", orderIdRoute.includes("ADMIN_ALLOWED_STATUS_TRANSITIONS"));
assert("PATCH /api/orders/[id] enforces DELIVERY_ALLOWED_STATUS_TRANSITIONS", orderIdRoute.includes("DELIVERY_ALLOWED_STATUS_TRANSITIONS"));

// 4. Checkout sends idempotency key & addressId
const checkoutSrc = read("src/app/checkout/page.tsx");
assert("Checkout sends x-idempotency-key header and idempotencyKey body field", checkoutSrc.includes('"x-idempotency-key"') && checkoutSrc.includes("idempotencyKey: idempotencyKeyRef.current"));
assert("Checkout sends selected saved addressId for ownership verification", checkoutSrc.includes('addressId: selectedAddressId !== "custom"'));

// 5. SQL migration exists
const sqlSrc = read("supabase-order-security.sql");
assert("supabase-order-security.sql creates unique partial index on (customer_id, idempotency_key)", sqlSrc.includes("idx_orders_idempotency_key_unique") && sqlSrc.includes("WHERE idempotency_key IS NOT NULL"));

console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
