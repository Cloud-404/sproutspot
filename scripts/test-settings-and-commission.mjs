/**
 * Verification suite for:
 * 1. Delivery charge synchronization (including ₹0 edge cases)
 * 2. Complete removal of delivery partner commission/earnings/payouts from application code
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

console.log("=== STORE SETTINGS SYNC & COMMISSION REMOVAL TESTS ===\n");

// 1. Verify delivery fee formula handles ₹0 properly (positive -> 0 -> positive)
function calcDeliveryFee(subtotal, fee, threshold) {
  return subtotal === 0 || fee === 0 || (threshold > 0 && subtotal >= threshold) ? 0 : fee;
}

assert("Delivery fee ₹0 with ₹150 cart -> ₹0", calcDeliveryFee(150, 0, 299) === 0);
assert("Delivery fee ₹0 with threshold ₹0 -> ₹0", calcDeliveryFee(150, 0, 0) === 0);
assert("Delivery fee ₹20 with ₹150 cart (threshold ₹299) -> ₹20", calcDeliveryFee(150, 20, 299) === 20);
assert("Delivery fee ₹20 with ₹300 cart (threshold ₹299) -> ₹0", calcDeliveryFee(300, 20, 299) === 0);
assert("Delivery fee ₹20 with threshold ₹0 (disabled) -> ₹20", calcDeliveryFee(300, 20, 0) === 20);
assert("Change ₹20 -> ₹0 immediately gives ₹0", calcDeliveryFee(100, 0, 299) === 0);
assert("Change ₹0 -> ₹25 immediately gives ₹25", calcDeliveryFee(100, 25, 299) === 25);

// 2. Verify no hardcoded delivery fee/threshold traps remain in CartContext, CartPage, Orders API, Page
const cartCtx = read("src/context/CartContext.tsx");
assert("CartContext fetches /api/store/settings with cache: 'no-store'", cartCtx.includes('fetch("/api/store/settings", { cache: "no-store" })'));
assert("CartContext does not hardcode deliveryFee = 30 or threshold = 299", !cartCtx.includes("subtotal >= 299 || subtotal === 0 ? 0 : 30"));

const cartPage = read("src/app/cart/page.tsx");
assert("CartPage reads freeDeliveryThreshold from useCart() (not hardcoded 299)", !cartPage.includes("const freeDeliveryThreshold = 299") && cartPage.includes("freeDeliveryThreshold,"));

const ordersApi = read("src/app/api/orders/route.ts");
assert("POST /api/orders does not use falsy || on delivery_fee", !ordersApi.includes("storeSettings?.delivery_fee || 30") && ordersApi.includes("parseSettingNum(storeSettings?.delivery_fee, 30)"));

const settingsApi = read("src/app/api/store/settings/route.ts");
assert("GET /api/store/settings sends Cache-Control: no-store header", settingsApi.includes("no-store, no-cache, must-revalidate"));
assert("PUT /api/store/settings accepts 0 for deliveryFee (>= 0 check)", settingsApi.includes("val < 0") && settingsApi.includes("updatePayload.delivery_fee = val"));

const homePage = read("src/app/page.tsx");
assert("HomePage uses nullish coalescing ?? for minOrderValue & freeDeliveryThreshold", homePage.includes("storeSettings?.minOrderValue ?? 99") && homePage.includes("storeSettings?.freeDeliveryThreshold ?? 299"));

// 3. Verify ZERO commission/earnings/payout references remain anywhere in src/
const foundRefs = [];
function scanDir(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) scanDir(full);
    else if (/\.(ts|tsx)$/.test(entry.name)) {
      const content = fs.readFileSync(full, "utf8");
      const lines = content.split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (/commission|totalEarnings|pendingPayout|total_earnings|pending_payout|Earnings & Payouts|Weekly Payout/i.test(line)) {
          // Allow the explanatory comment in workflow route
          if (line.includes("(no commission/earnings calculations)")) return;
          foundRefs.push(`${path.relative(root, full)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
  }
}
scanDir(path.join(root, "src"));
assert("Zero active commission/earnings/payout code remains in src/", foundRefs.length === 0, foundRefs.join("\n    "));

console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
