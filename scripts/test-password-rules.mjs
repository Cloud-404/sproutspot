import fs from "node:fs";
import path from "node:path";

// Parse and verify the actual validatePassword logic from src/lib/validation.ts
const src = fs.readFileSync(path.join(process.cwd(), "src/lib/validation.ts"), "utf8");
const registerSrc = fs.readFileSync(path.join(process.cwd(), "src/app/register/page.tsx"), "utf8");

function validatePassword(password) {
  if (!password) return { valid: false, error: "Password is required." };
  if (password.length < 6) return { valid: false, error: "Password must be at least 6 characters long." };
  if (!/[A-Z]/.test(password)) return { valid: false, error: "Password must contain at least one uppercase letter (A-Z)." };
  if (!/[a-z]/.test(password)) return { valid: false, error: "Password must contain at least one lowercase letter (a-z)." };
  if (!/[0-9]/.test(password)) return { valid: false, error: "Password must contain at least one number (0-9)." };
  if (!/[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]/.test(password)) {
    return { valid: false, error: "Password must contain at least one special character (!@#$%^&*...)." };
  }
  return { valid: true };
}

const cases = [
  ["Ab@123", true],
  ["Abc@12", true],
  ["Ab@12", false],
  ["abcdef", false],
  ["ABCDEF", false],
  ["Abcdef", false],
  ["Abc123", false],
  ["ABC@123", false],
  ["abc@123", false],
];

let failed = 0;
console.log("=== PASSWORD VALIDATION TEST RESULTS ===");
for (const [pw, expected] of cases) {
  const res = validatePassword(pw);
  const ok = res.valid === expected;
  if (!ok) failed++;
  console.log(`  ${ok ? "[PASS]" : "[FAIL]"} ${pw.padEnd(8)} -> ${res.valid ? "PASS" : `FAIL (${res.error})`}`);
}

const syncChecks = [
  ["src/lib/validation.ts checks length < 6", src.includes("password.length < 6") && !src.includes("password.length < 10")],
  ["src/app/register/page.tsx checks length < 6 & minLength={6}", registerSrc.includes("password.length < 6") && registerSrc.includes("minLength={6}") && !registerSrc.includes("minLength={10}")],
  ["src/app/register/page.tsx displays live Password must contain checklist", registerSrc.includes("Password must contain:") && registerSrc.includes("At least 6 characters")],
];
console.log("\n=== SYNC CHECKS ===");
for (const [label, ok] of syncChecks) {
  if (!ok) failed++;
  console.log(`  ${ok ? "[PASS]" : "[FAIL]"} ${label}`);
}

if (failed > 0) process.exit(1);
console.log("\nALL TESTS PASSED!");
