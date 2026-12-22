import { SUPABASE_HOST } from '../scripts/lib/csp-policy.mjs';
import { assetByStem, assetPath } from '../scripts/lib/current-assets.mjs';
import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

function contrastRatio(foreground, background) {
  const luminance = (color) => {
    const channels = color.match(/[\d.]+/g).slice(0, 3).map((value) => Number(value) / 255);
    const linear = channels.map((value) => value <= 0.04045
      ? value / 12.92
      : ((value + 0.055) / 1.055) ** 2.4);
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const lighter = Math.max(luminance(foreground), luminance(background));
  const darker = Math.min(luminance(foreground), luminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

for (const path of ["/account.html", "/login.html", "/driver-profiles.html", "/faq.html", "/about.html", "/product-hub.html", "/pilot-guide.html", "/pilot-leads.html", "/", "/features.html", "/how-it-works.html", "/install.html", "/fleet-pricing.html", "/pilot-signup.html", "/fleet-dashboard.html", "/fleet-display.html", "/fleet-onboarding.html", "/accept-invite.html", "/session-history.html", "/privacy.html", "/safety.html"]) {
  test(`important public page ${path} loads without script errors`, async ({ page }) => {
    const pageErrors = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    const response = await page.goto(path, { waitUntil: "domcontentloaded" });
    expect(response?.ok(), `${path} should load`).toBeTruthy();
    expect(await page.locator("h1").count(), `${path} should have one h1`).toBe(1);
    const robots = await page.locator('meta[name="robots"]').evaluateAll(elements => elements[0]?.content || '');
    if (path !== '/login.html' && !robots?.includes('noindex')) {
      expect(await page.locator('link[rel="canonical"]').count(), `${path} should have a canonical URL`).toBe(1);
    }
    expect(pageErrors).toEqual([]);
  });
}

test("homepage external assets preserve theme and mobile navigation controls", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => document.documentElement.style.setProperty("scroll-behavior", "auto", "important"));

  expect(await page.locator(`link[href="/${assetByStem('homepage.css')}"]`).count()).toBe(1);
  expect(await page.locator('link[rel="preload"][href="/homepage-journey-cinematic-v1-640.avif"][type="image/avif"]').count()).toBe(1);
  expect(await page.locator('link[href="/homepage.css"]').count()).toBe(0);
  expect(await page.locator(`script[src="/${assetByStem('homepage.js')}"]`).count()).toBe(1);
  await page.locator(".skip-link").focus();
  await expect(page.locator(".skip-link")).toBeFocused();
  await expect(page.locator("body")).toHaveCSS("font-family", /Inter/);
  await expect(page.locator("#safetyJourney")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Request a 30-day free trial." })).toBeVisible();
  await expect(page.locator("#safetyJourney")).toHaveAttribute("aria-describedby", "journeyBoundary");
  await expect(page.locator(".journey-topline")).toContainText("Interactive product demo");
  await expect(page.locator("#journeyStep0")).toContainText("Camera off");
  await page.locator("#journeyMotion").click();
  await expect(page.locator("#journeyMotion")).toHaveText("Play motion");
  await expect(page.locator("#journeyMotion")).toHaveAttribute("aria-pressed", "true");
  expect(await page.locator(".phone-wrap").count()).toBe(0);
  expect(await page.locator(".car-shell").count()).toBe(0);
  expect(await page.locator(".journey-frame").count()).toBe(4);
  await page.locator('[data-journey-step="3"]').click();
  await expect(page.locator("#safetyJourney")).toHaveAttribute("data-stage", "3");
  await expect(page.locator("#journeyStep3")).toContainText("An alert creates time to act");
  await expect(page.locator("#journeyStep3")).toContainText("Pull over safely");
  await expect(page.locator("#journeyBoundary")).toContainText("cannot make it safe to continue driving while tired");
  await expect(page.locator(".safe-stop")).toHaveCSS("opacity", "1");
  await expect(page.locator(".journey-frame-alert")).toHaveCSS("opacity", "1");
  await expect(page.locator(".journey-frame-enter")).toHaveCSS("opacity", "0");
  await expect(page.locator(".journey-scene")).toHaveCSS("overflow", "hidden");
  expect(await page.locator(".journey-copy").evaluate((element) => Number(getComputedStyle(element).zIndex))).toBeGreaterThan(0);

  await page.evaluate(async () => {
    window.scrollTo(0, 0);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    window.scrollBy(0, 400);
  });
  await expect(page.locator("#siteNav")).toHaveClass(/nav-hidden/);
  await expect.poll(() => page.locator("#siteNav").evaluate((element) => element.getBoundingClientRect().bottom)).toBeLessThanOrEqual(1);
  await expect(page.locator("#scrollTop")).not.toHaveClass(/visible/);
  await page.evaluate(() => window.scrollBy(0, -200));
  await expect(page.locator("#siteNav")).not.toHaveClass(/nav-hidden/);

  const initialTheme = await page.locator("html").getAttribute("data-theme");
  await page.locator("#themeToggle").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", initialTheme === "light" ? "dark" : "light");

  await expect(page.locator("#menuBtn")).toHaveAttribute("aria-expanded", "false");
  await page.locator("#menuBtn").click();
  await expect(page.locator("#mobileMenu")).toHaveClass(/open/);
  await expect(page.locator("#mobileMenu")).toHaveAttribute("aria-hidden", "false");
  await expect(page.locator("#menuBtn")).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(page.locator("#mobileMenu")).not.toHaveClass(/open/);
  await expect(page.locator("#mobileMenu")).toHaveAttribute("aria-hidden", "true");
  await expect(page.locator("#menuBtn")).toBeFocused();

  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await page.locator(".disclaimer > .disclaimer-content").count()).toBe(1);
  expect(await page.locator(".disclaimer > .driver-groups").count()).toBe(1);
  await expect(page.locator(".disclaimer")).toHaveCSS("display", "grid");
  await expect(page.locator(".driver-groups-grid")).toHaveCSS("display", "grid");
  expect(await page.locator(".driver-groups-grid").evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(" ").length)).toBe(2);

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.locator(".disclaimer")).toHaveCSS("display", "flex");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
});

test("public information pages share accessible mobile navigation", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/about.html", "/faq.html", "/features.html", "/how-it-works.html", "/install.html"]) {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    const sharedStyle = page.locator(`link[rel="stylesheet"][href="${assetPath('public-page.css')}"]`);
    await expect(sharedStyle).toHaveCount(1);
    await expect.poll(() => sharedStyle.evaluate(link => link.sheet?.cssRules.length ?? 0)).toBeGreaterThan(0);
    const navigation = page.getByRole('navigation');
    await expect(navigation).toHaveCount(1);
    await expect(navigation).toHaveCSS('position', 'fixed');
    // The retained mobile glass style sizes the nav around a 44px control,
    // 8px vertical padding and 1px borders, overriding the base 72px rule.
    await expect(navigation).toHaveCSS('height', '62px');
    await expect(page.locator(`script[src="/${assetByStem('public-page.js')}"]`)).toHaveCount(1);
    const skipLink = page.getByRole("link", { name: "Skip to main content" });
    await skipLink.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#main-content"), `${path} should focus its main content`).toBeFocused();
    await expect(page.locator("#menuBtn")).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#mobileMenu")).toHaveAttribute("aria-hidden", "true");
    await page.locator("#menuBtn").click();
    await expect(page.locator("#menuBtn")).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#mobileMenu")).toHaveAttribute("aria-hidden", "false");
    await page.keyboard.press("Escape");
    await expect(page.locator("#menuBtn")).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#mobileMenu")).toHaveAttribute("aria-hidden", "true");
    await expect(page.locator("#menuBtn")).toBeFocused();
  }
});

test("product, safety, privacy, and fleet pages offer a keyboard shortcut to main content", async ({ page }) => {
  for (const path of ["/product-hub.html", "/safety.html", "/privacy.html", "/fleet-pricing.html", "/fleet-dashboard.html"]) {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    const skipLink = page.getByRole("link", { name: "Skip to main content" });
    await skipLink.focus();
    await expect(skipLink).toBeFocused();
    await expect(skipLink).toHaveAttribute("href", "#main-content");
    await page.keyboard.press("Enter");
    await expect(page.locator("#main-content"), `${path} should focus its main content`).toBeFocused();
  }

  for (const path of ["/product-hub.html", "/safety.html", "/privacy.html", "/fleet-pricing.html", "/fleet-dashboard.html", "/driver-profiles.html", "/pilot-signup.html", "/session-history.html"]) {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    await expect(page.locator(`script[src="/${assetByStem('static-page.js')}"]`)).toHaveCount(1);
  }
});

test("driver app and local history expose accessible main content and controls", async ({ page }) => {
  for (const path of ["/app.html", "/session-history.html"]) {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    const skipLink = page.getByRole("link", { name: "Skip to main content" });
    await skipLink.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#main-content"), `${path} should focus its main content`).toBeFocused();
  }

  await page.goto("/app.html", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { level: 1, name: "Driver monitoring" })).toBeVisible();
  await expect(page.getByRole("slider", { name: /Night Alert Brightness/ })).toBeVisible();
});

test("privacy page explains local history, recovery, sharing, and separate cloud deletion", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/privacy.html", { waitUntil: "domcontentloaded" });

  await expect(page.getByRole("navigation", { name: "Privacy and data controls" })).toBeVisible();
  await expect(page.locator("#local-history")).toContainText("Local History, Recovery & Sharing");
  await expect(page.locator("#data")).toContainText("checkpoint about every 15 seconds");
  await expect(page.locator("#data")).toContainText("excludes driver and cloud IDs");
  await expect(page.locator("#data")).toContainText("does not remove separately synced account or fleet records");
  await expect(page.getByRole("link", { name: "Open browser Session History" })).toHaveAttribute("href", "/session-history.html");
  await expect(page.getByRole("link", { name: "Open Account Settings" })).toHaveAttribute("href", "/account.html");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("fleet dashboard keeps mobile navigation and controls touch friendly", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/fleet-dashboard.html", { waitUntil: "domcontentloaded" });

  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(page.locator(".top")).toHaveCSS("position", "relative");
  expect(await page.locator(".actions").evaluate(element => getComputedStyle(element).gridTemplateColumns.split(" ").length)).toBe(2);
  expect(await page.locator(".actions .btn").first().evaluate(element => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  expect(await page.locator("#driverSearch").evaluate(element => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  await expect(page.locator(".section-title").first()).toHaveCSS("flex-direction", "column");
});

test("fleet TV display keeps signed-out and shared-screen states privacy safe", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/fleet-display.html", { waitUntil: "domcontentloaded" });

  await expect(page.getByRole("heading", { level: 1, name: "Fleet operations" })).toBeVisible();
  await expect(page.locator(".privacy-boundary")).toContainText("Driver names, vehicles, locations, individual scores, personal media, and raw events are not shown");
  await expect(page.locator("#emptyTitle")).toHaveText("Fleet owner sign-in required");
  await expect(page.locator("#displayContent")).toBeHidden();
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login.html");
  await expect(page.getByRole("link", { name: "Exit TV display" })).toHaveAttribute("href", "/fleet-dashboard.html");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1920);
});

test("forgot password stays on the login surface and opens reset mode", async ({ page }) => {
  await page.goto("/login.html", { waitUntil: "domcontentloaded" });
  await page.locator("#forgotPasswordBtn").click();

  await expect(page).toHaveURL(/\/login\.html\?mode=reset$/);
  await expect(page.locator("#authHeading")).toHaveText("Reset your password");
  await expect(page.locator("#passwordField")).toHaveClass(/hidden/);
  await expect(page.locator("#backToSignInBtn")).toHaveAttribute("href", "/login.html");
});

test("recovery links that land on the homepage hand off to Account Setup", async ({ page }) => {
  await page.goto("/#access_token=fake-token&refresh_token=fake-refresh&type=recovery&expires_in=3600", { waitUntil: "domcontentloaded" });

  await expect.poll(() => new URL(page.url()).pathname).toBe("/account.html");
  expect(new URL(page.url()).searchParams.get("recovery")).toBe("1");
});

test("passkey failures remain visible beside the passkey button", async ({ page }) => {
  await page.goto("/login.html", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    document.getElementById("passkeySignInBtn").disabled = true;
    window.OcculertPasskeys = {
      ...window.OcculertPasskeys,
      isSupported: () => true,
      message: () => "No new Occulert passkey is enrolled. Sign in normally and add one from Account Setup.",
    };
    window.OcculertAuth.signInPasskey = async () => { throw new Error("not enrolled"); };
    initPasskeySignIn();
  });

  await expect(page.locator("#passkeySignInBtn")).toBeEnabled();
  await page.locator("#passkeySignInBtn").click();
  await expect(page.locator("#passkeyStatus")).toBeVisible();
  await expect(page.locator("#passkeyStatus")).toContainText("No new Occulert passkey is enrolled");
  expect(await page.locator("#passkeyStatus").evaluate((element) => Boolean(element.compareDocumentPosition(document.querySelector("#authForm")) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
});

test("sign-in continuation and account switching preserve keyboard focus", async ({ page }) => {
  await page.goto("/login.html", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    let user = null;
    window.OcculertBackend.getFleet = async () => ({ ok: false, status: 404, body: { error: "fleet_not_found" } });
    window.OcculertAuth.signInEmail = async (email) => {
      user = { id: "focus-driver", email };
      window.OcculertBackend.adoptSession({access_token:"focus-access",refresh_token:"focus-refresh",expires_at:Date.now()/1000+3600,user});
      return { uid: user.id, role: "driver", email, authenticated: true };
    };
    window.OcculertAuth.signOut = async () => { user = null; window.OcculertBackend.signOut(); };
  });

  await page.locator("#email").fill("focus@example.com");
  await page.locator("#password").fill("password");
  await page.locator("#submitBtn").click();
  await expect(page.locator("#authCard")).toBeHidden();
  await expect(page.locator("#profileStateLabel")).toBeFocused();

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.locator("#authCard")).toBeVisible();
  await expect(page.locator("#email")).toBeFocused();
});

test("the passkey SDK loads through the resilient pinned loader", async ({ page }) => {
  await page.goto("/login.html", { waitUntil: "domcontentloaded" });

  await expect.poll(() => page.evaluate(() => window.OcculertSupabaseLoader?.state().ready)).toBe(true);
  expect(await page.evaluate(() => window.OcculertSupabaseLoader.sources[0])).toBe("/vendor/supabase-2.112.3.js");
  expect(await page.evaluate(() => typeof window.supabase?.createClient)).toBe("function");
  const sdkResources = await page.evaluate(() => performance.getEntriesByType("resource").map((entry) => entry.name).filter((name) => name.includes("supabase")));
  expect(sdkResources.some((name) => new URL(name).pathname === "/vendor/supabase-2.112.3.js")).toBe(true);
  expect(sdkResources.some((name) => name.startsWith("https://cdn.jsdelivr.net/"))).toBe(false);
});

test("saved local setup is not mislabeled as a signed-in profile", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("occulert-profile", JSON.stringify({
      role: "driver",
      email: "saved-local@example.com",
      authenticated: false,
    }));
  });
  await page.goto("/login.html", { waitUntil: "domcontentloaded" });

  await expect(page.locator("#profileStateLabel")).toHaveText("Account status");
  await expect(page.locator("#profileBox")).toContainText("Not signed in");
  await expect(page.locator("#profileBox")).not.toContainText("saved-local@example.com");
  await expect(page.locator("#profileActions")).not.toContainText("Sign Out");
  await expect(page.locator("#email")).toHaveValue("");
});

test("expired browser auth is revalidated before signed-in controls appear", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("occulert-auth", JSON.stringify({
      access_token: "expired-access-token",
      expires_at: 1,
      user: { id: "stale-user", email: "stale@example.com" },
    }));
    localStorage.setItem("occulert-profile", JSON.stringify({
      role: "driver",
      email: "stale@example.com",
      authenticated: true,
    }));
  });

  await page.goto("/login.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#profileStateLabel")).toHaveText("Account status");
  await expect(page.locator("#profileBox")).toContainText("Not signed in");
  await expect(page.locator("#profileBox")).not.toContainText("stale@example.com");
  await expect(page.locator("#profileActions")).not.toContainText("Sign Out");
  expect(await page.evaluate(() => localStorage.getItem("occulert-auth"))).toBeNull();

  await page.goto("/fleet-dashboard.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#cloudStatus")).toContainText("Not signed in");
  await expect(page.locator("#fleetPlanBadge")).toHaveText("evaluation workspace");
  await expect(page.locator("#fleetPrimaryNav")).toHaveText("Sign In");
  await expect(page.locator("#fleetPrimaryNav")).toHaveAttribute("href", "/login.html");
});

test("login shows server-verified fleet ownership instead of the saved driver role", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("occulert-auth", JSON.stringify({
      access_token: "manager-token",
      refresh_token: "manager-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "manager-1", email: "manager@example.com" },
    }));
    localStorage.setItem("occulert-profile", JSON.stringify({
      role: "driver",
      email: "manager@example.com",
      authenticated: true,
    }));
  });
  await page.route("**/api/fleets", async (route) => {
    expect(route.request().method()).toBe("GET");
    expect(route.request().headers().authorization).toBe("Bearer manager-token");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, fleet: { id: "fleet-1", company_name: "Testing123", plan: "trial" } }),
    });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/login.html", { waitUntil: "domcontentloaded" });

  await expect(page.locator("#profileStateLabel")).toHaveText("Signed-in account");
  await expect(page.locator("#profileBox")).toContainText("Fleet Manager");
  await expect(page.locator("#profileBox")).toContainText("Verified owner of Testing123");
  await expect(page.locator("#profileBox")).not.toContainText("Manager invitation required");
  await expect(page.locator("#authCard")).toBeHidden();
  await expect(page.locator("#profileActions")).toContainText("Account");
  await expect(page.locator("#profileActions")).toContainText("Fleet setup");
  await expect(page.locator("#profileActions")).toContainText("Sign out");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("account separates server-verified fleet access from the saved local app role", async ({ page }) => {
  const fleetName = "X".repeat(160);
  await page.addInitScript(() => {
    localStorage.setItem("occulert-auth", JSON.stringify({
      access_token: "manager-token",
      refresh_token: "manager-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "manager-1", email: "manager@example.com" },
    }));
    localStorage.setItem("occulert-profile", JSON.stringify({
      role: "driver",
      email: "manager@example.com",
      authenticated: true,
    }));
  });
  await page.route("**/api/fleets", async (route) => {
    expect(route.request().method()).toBe("GET");
    expect(route.request().headers().authorization).toBe("Bearer manager-token");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, fleet: { id: "fleet-1", company_name: fleetName, plan: "trial" } }),
    });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/account.html", { waitUntil: "domcontentloaded" });

  await expect(page.locator("#profileBox")).toContainText("Verified roleFleet Manager");
  await expect(page.locator("#profileBox")).toContainText(`Verified owner of ${fleetName}`);
  await expect(page.locator("#profileBox")).toContainText("Local app roleDriver");
  await expect(page.locator("#continueBtn")).toHaveText("Open Fleet Dashboard");
  await expect(page.locator("#continueBtn")).toHaveAttribute("href", "/fleet-dashboard.html");
  await expect(page.locator('label', { hasText: "Local app role" })).toBeVisible();
  const accountTop = await page.locator(".account-access").evaluate((element) => element.getBoundingClientRect().top);
  const settingsTop = await page.locator(".account-settings").evaluate((element) => element.getBoundingClientRect().top);
  expect(accountTop).toBeLessThan(settingsTop);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.setViewportSize({ width: 1200, height: 900 });
  const desktopAccess = await page.locator(".account-access").boundingBox();
  const desktopSettings = await page.locator(".account-settings").boundingBox();
  expect(desktopAccess.x).toBeLessThan(desktopSettings.x);
  await page.getByRole("button", { name: "Sign Out" }).focus();
  await page.keyboard.press("Tab");
  await expect(page.locator("#name")).toBeFocused();
});

test("signed-out mobile fleet dashboard keeps navigation and recovery actions visible", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/fleet-dashboard.html", { waitUntil: "domcontentloaded" });

  await expect(page.locator("#cloudStatus")).toContainText("Not signed in");
  await expect(page.locator('.actions[aria-label="Fleet navigation"]')).toBeVisible();
  await expect(page.locator('.actions[aria-label="Fleet navigation"] a', { hasText: "Home" })).toBeVisible();
  await expect(page.locator('.actions[aria-label="Fleet navigation"] a', { hasText: "Driver App" })).toBeVisible();
  await expect(page.locator('.actions[aria-label="Fleet navigation"] a', { hasText: "Sign In" })).toBeVisible();
  await expect(page.locator('.actions[aria-label="Fleet navigation"] a:visible')).toHaveCount(3);
  await expect(page.locator("#accountNav")).toBeHidden();
  await expect(page.locator("#signedOutActions")).toBeVisible();
  await expect(page.locator("#signedOutActions")).toContainText("Back home");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("light semantic messages stay readable and mobile content cards avoid backdrop blur", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/fleet-dashboard.html", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));

  const fleetMessageColors = await page.locator(".privacy-note, #cloudStatus").evaluateAll((elements) => (
    elements.map((element) => {
      const style = getComputedStyle(element);
      return { foreground: style.color, background: style.backgroundColor };
    })
  ));
  for (const colors of fleetMessageColors) {
    expect(contrastRatio(colors.foreground, colors.background)).toBeGreaterThanOrEqual(4.5);
  }

  await page.goto("/account.html", { waitUntil: "domcontentloaded" });
  const accountErrorColors = await page.locator("#status").evaluate((element) => {
    document.documentElement.setAttribute("data-theme", "light");
    element.className = "status show bad";
    const style = getComputedStyle(element);
    return { foreground: style.color, background: style.backgroundColor };
  });
  expect(contrastRatio(accountErrorColors.foreground, accountErrorColors.background)).toBeGreaterThanOrEqual(4.5);

  await page.goto("/features.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".feature").first()).toHaveCSS("backdrop-filter", "none");
});

test("portal primary actions retain readable normal and hover contrast", async ({ page }) => {
  await page.goto("/login.html", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
  const primary = page.locator("#submitBtn");

  const colors = async () => primary.evaluate((element) => {
    const style = getComputedStyle(element);
    return { foreground: style.color, background: style.backgroundColor };
  });

  const normal = await colors();
  expect(contrastRatio(normal.foreground, normal.background)).toBeGreaterThanOrEqual(4.5);
  await primary.hover();
  const hovered = await colors();
  expect(contrastRatio(hovered.foreground, hovered.background)).toBeGreaterThanOrEqual(4.5);
});

test("fleet navigation stays focused and action text does not overlap", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.addInitScript(() => {
    localStorage.setItem("occulert-live-session", JSON.stringify({
      name: "Local Driver",
      driverId: "local-driver",
      status: "SAFE",
      safetyScore: 100,
      lastUpdate: new Date().toISOString(),
    }));
  });
  await page.goto("/fleet-dashboard.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#cloudStatus")).toContainText("Not signed in");

  const navigation = page.locator('.actions[aria-label="Fleet navigation"] a:visible');
  await expect(navigation).toHaveCount(3);
  expect(await navigation.allTextContents()).toEqual(["Home", "Driver App", "Sign In"]);
  await expect(page.locator("#actionQueue .ops-row")).toHaveCount(2);

  const layout = await page.locator("#actionQueue .ops-row").evaluateAll((rows) => rows.map((row) => {
    const label = row.querySelector("span").getBoundingClientRect();
    const value = row.querySelector("strong").getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    return {
      labelBottom: label.bottom,
      valueTop: value.top,
      valueLeft: value.left,
      valueRight: value.right,
      rowLeft: bounds.left,
      rowRight: bounds.right,
    };
  }));
  expect(layout.every((row) => row.valueTop >= row.labelBottom && row.valueLeft >= row.rowLeft && row.valueRight <= row.rowRight + 1)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
});

test("fleet filtering preserves input focus and updates only the visible roster", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/fleet-dashboard.html", { waitUntil: "domcontentloaded" });
  await page.locator(".dashboard-tools").getByText("Dashboard tools", { exact: true }).click();
  await page.locator(".dashboard-tools").getByRole("button", { name: "Load Demo Data" }).click();
  await expect(page.locator(".driver")).toHaveCount(3);
  await page.waitForTimeout(300);
  await expect(page.locator(".driver")).toHaveCount(3);

  const search = page.locator("#driverSearch");
  await search.fill("Mina");
  await expect(search).toBeFocused();
  await expect(page.locator(".driver")).toHaveCount(1);
  await expect(page.locator(".driver")).toContainText("Mina S.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("driver app external assets preserve layout and monitoring behavior", async ({ page }) => {
  await page.goto("/app.html", { waitUntil: "domcontentloaded" });

  expect(await page.locator(`link[href="/${assetByStem('driver-app.css')}"]`).count()).toBe(1);
  expect(await page.locator(`script[src="/${assetByStem('driver-app.js')}"]`).count()).toBe(1);
  expect(await page.locator(`script#driver-startup-guard[src="/${assetByStem('driver-startup-guard.js')}"]`).count()).toBe(1);
  expect(await page.locator('script:not([src])').count()).toBe(0);
  await expect(page.locator("body")).toHaveCSS("font-family", /Inter/);
  await expect(page.locator(".top")).toHaveCSS("min-height", "74px");
  await expect(page.locator(".app")).toHaveCSS("display", "grid");
});

test("camera permission recovery is platform specific and actionable", async ({ page }) => {
  await page.goto("/app.html", { waitUntil: "domcontentloaded" });

  const guidance = await page.evaluate(() => ({
    ios: cameraRecoveryGuidance(
      { name: "NotAllowedError" },
      { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", platform: "iPhone", maxTouchPoints: 5 },
    ),
    android: cameraRecoveryGuidance(
      { name: "NotAllowedError" },
      { userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9)", platform: "Linux armv8l", maxTouchPoints: 5 },
    ),
    busy: cameraRecoveryGuidance(
      { name: "NotReadableError" },
      { userAgent: "Mozilla/5.0", platform: "MacIntel", maxTouchPoints: 0 },
    ),
    detector: cameraRecoveryGuidance(
      { name: "DetectionRuntimeError" },
      { userAgent: "Mozilla/5.0", platform: "MacIntel", maxTouchPoints: 0 },
    ),
  }));

  expect(guidance.ios.title).toBe("Camera Access Blocked");
  expect(guidance.ios.hint).toContain("Page Menu");
  expect(guidance.ios.hint).toContain("Website Settings → Camera → Allow");
  expect(guidance.android.title).toBe("Camera Access Blocked");
  expect(guidance.android.hint).toContain("Permissions → Camera → Allow");
  expect(guidance.busy.title).toBe("Camera Is Busy");
  expect(guidance.busy.hint).toContain("other app or browser tab");
  expect(guidance.detector.title).toBe("AI Monitoring Unavailable");
  expect(guidance.detector.hint).toContain("Monitoring remains off");
});

test("driver startup self-test verifies WebAssembly and the pinned model graph", async ({ page }) => {
  let graphRequests = 0;
  await page.route("**/vendor/mediapipe/face-mesh-0.4.1633559619-occulert.1/face_mesh.binarypb", async (route) => {
    graphRequests += 1;
    await route.fulfill({ status: 200, contentType: "application/octet-stream", body: "model-graph-fixture" });
  });
  const response = await page.goto("/app.html", { waitUntil: "domcontentloaded" });
  const contentSecurityPolicy = response?.headers()["content-security-policy"] || "";
  expect(contentSecurityPolicy).not.toContain("'unsafe-eval'");
  expect(contentSecurityPolicy).not.toContain("https://cdn.jsdelivr.net");
  expect(contentSecurityPolicy).toContain("'wasm-unsafe-eval'");
  expect(await page.evaluate(() => verifyDetectionRuntime())).toBe(true);
  expect(graphRequests).toBe(1);
  expect(await page.evaluate(() => FACE_MESH_SCRIPT_URL)).toContain("/vendor/mediapipe/face-mesh-0.4.1633559619-occulert.1/face_mesh.js");
  const probe = await page.evaluate(async () => {
    faceMesh = { send: async ({ image }) => onResults({ multiFaceLandmarks: image === video ? [] : null }) };
    await verifyFirstInference();
    return { failures: consecutiveInferenceFailures, lastResult: lastDetectionResultAt };
  });
  expect(probe.failures).toBe(0);
  expect(probe.lastResult).toBeGreaterThan(0);
});

test("parked alert check does not create a detection event and sensitivity is unambiguous", async ({ page }) => {
  await page.goto("/app.html", { waitUntil: "domcontentloaded" });
  expect(await page.locator('[data-sensitivity="low"]').count()).toBe(1);
  expect(await page.locator('[data-sensitivity="medium"]').count()).toBe(1);
  expect(await page.locator('[data-sensitivity="high"]').count()).toBe(1);
  expect(await page.locator('input[oninput*="setSensitivity"]').count()).toBe(0);

  await page.evaluate(() => demoAlert());
  await expect(page.locator("#alertScreen")).toHaveClass(/show/);
  await expect(page.locator("#alertCheckResult")).toContainText("Test sent to this device");
  await expect(page.getByRole("heading", { level: 1, name: "Driver monitoring" })).toBeVisible();
  await expect(page.locator("#alerts")).toHaveText("0");
  const firstAlertLogs = await page.evaluate(() => _sessionLog.filter((entry) => entry.type === "alert").length);
  expect(firstAlertLogs).toBe(0);

  await page.locator('[data-sensitivity="high"]').click();
  expect(await page.evaluate(() => localStorage.getItem("occulert-sensitivity"))).toBe("high");
  expect(await page.evaluate(() => eyeClosedThreshold)).toBeCloseTo(0.21, 5);
});

test("driver monitoring stops instead of appearing active after foreground loss", async ({ page }) => {
  await page.goto("/app.html", { waitUntil: "domcontentloaded" });
  await page.evaluate(async () => {
    running = true;
    sessionStart = Date.now();
    await handleVisibilityChange(true);
  });
  expect(await page.evaluate(() => running)).toBe(false);
  await expect(page.locator("#overlayText")).toContainText("Supplemental prototype only");
  await expect(page.locator("#overlayHint")).toContainText("Foreground required");
});

test("driver startup stays camera-free when foreground is lost during model loading", async ({ page }) => {
  await page.goto("/app.html", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    window.__cameraRequests = 0;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          window.__cameraRequests += 1;
          return { getTracks: () => [{ stop: () => {} }] };
        },
      },
    });
    initModel = () => new Promise((resolve) => { window.__releaseModelLoad = resolve; });
    void start();
  });
  await expect.poll(() => page.evaluate(() => starting)).toBe(true);
  await page.evaluate(() => handleVisibilityChange(true));
  await page.evaluate(() => window.__releaseModelLoad());
  await expect.poll(() => page.evaluate(() => starting)).toBe(false);
  expect(await page.evaluate(() => window.__cameraRequests)).toBe(0);
  expect(await page.evaluate(() => running)).toBe(false);
  await expect(page.locator("#overlayTitle")).toHaveText("Monitoring Paused");
});

test("opted-in driver sessions use authenticated cloud APIs without sending GPS by default", async ({ page }) => {
  const apiCalls = [];
  await page.addInitScript(() => {
    localStorage.setItem("occulert-auth", JSON.stringify({
      access_token: "test-access-token",
      refresh_token: "test-refresh-token",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "user-1", email: "driver@example.com" },
    }));
  });
  await page.route("**/api/public-config", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ ok: true, supabase: { configured: true, url: `https://${SUPABASE_HOST}`, anonKey: "public-test-key" } }),
  }));
  await page.route("**/api/sessions", async (route) => {
    const request = route.request();
    apiCalls.push({ method: request.method(), headers: request.headers(), body: request.postDataJSON() });
    const session = request.method() === "POST" ? { id: "session-1" } : { id: "session-1", ended_at: new Date().toISOString() };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, session }) });
  });
  await page.route("**/api/events", async (route) => {
    const request = route.request();
    apiCalls.push({ method: request.method(), headers: request.headers(), body: request.postDataJSON() });
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, event: { id: "event-1" } }) });
  });

  await page.goto("/app.html", { waitUntil: "domcontentloaded" });
  await page.locator("#cloudConsent").check();
  await page.evaluate(() => initCloud());
  await expect(page.locator("#sync")).toHaveText("ON");
  await page.evaluate(async () => {
    backendSessionPromise = beginBackendSession();
    await backendSessionPromise;
    queueBackendEvent("drowsy");
    const backendState = detachBackendSession();
    await finishBackendSession(
      { avgFatigue: 25, maxFatigue: 60, safetyScore: 72, alerts: 1, headNods: 0 },
      backendState,
    );
  });

  expect(apiCalls.map((call) => call.method)).toEqual(["POST", "POST", "PATCH"]);
  expect(apiCalls.every((call) => call.headers.authorization === "Bearer test-access-token")).toBe(true);
  expect(apiCalls[1].body.type).toBe("drowsy");
  expect(apiCalls[1].body.latitude).toBeUndefined();
  expect(apiCalls[1].body.longitude).toBeUndefined();
});

test("pilot request controls use an accessible form", async ({ page }) => {
  const response = await page.goto("/pilot-signup.html", { waitUntil: "domcontentloaded" });
  expect(response?.headers()["content-security-policy"]).toContain("default-src 'self'");
  expect(await page.locator("form#pilotForm").count()).toBe(1);
  await expect(page.getByLabel("Name")).toHaveAttribute("required", "");
  await expect(page.getByLabel("Company")).toHaveAttribute("required", "");
  await expect(page.getByLabel("Email")).toHaveAttribute("required", "");
  await expect(page.getByLabel("Interested plan")).toHaveValue("conversation");
  await expect(page.locator("#fleet")).toHaveValue("");
  await expect(page.locator("#pilotForm")).not.toContainText("Desired start");
});

test("fleet request validation identifies and focuses the field needing attention", async ({ page }) => {
  await page.goto("/pilot-signup.html", { waitUntil: "domcontentloaded" });

  await page.locator("#saveBtn").click();
  await expect(page.locator("#name")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#name")).toBeFocused();
  await expect(page.locator("#error")).toContainText("Enter your name");

  await page.locator("#name").fill("Fleet Owner");
  await expect(page.locator("#name")).not.toHaveAttribute("aria-invalid", "true");
  await page.locator("#saveBtn").click();
  await expect(page.locator("#company")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#company")).toBeFocused();
  await expect(page.locator("#error")).toContainText("Enter your company name");

  await page.locator("#company").fill("Safe Transit");
  await page.locator("#email").fill("not-an-email");
  await page.locator("#saveBtn").click();
  await expect(page.locator("#email")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#email")).toBeFocused();
  await expect(page.locator("#error")).toContainText("Enter a valid email address");
});

test("fleet dashboard paid-rollout path reuses the protected lead form with clear intent", async ({ page }) => {
  let submittedLead = null;
  await page.route("**/api/pilot-leads", async (route) => {
    submittedLead = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, stored: true }) });
  });
  await page.goto("/pilot-signup.html?interest=paid-rollout&plan=starter", { waitUntil: "domcontentloaded" });

  await expect(page.locator(".brand")).toHaveText("Occulert Fleet Rollout");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Discuss a paid fleet rollout");
  await expect(page.locator(".steps")).toContainText("1. Send a request");
  await expect(page.locator(".steps")).toContainText("3. Start after agreement");
  await expect(page.locator("#formIntro")).toContainText("does not start a subscription");
  await expect(page.locator("form h2")).toHaveText("Request a rollout conversation");
  await expect(page.getByLabel("Interested plan")).toHaveValue("starter");
  await expect(page.locator('#plan option[value="free-trial"]')).toBeDisabled();
  await expect(page.locator('#plan option[value="conversation"]')).toBeDisabled();
  await expect(page.locator("#message")).toHaveValue("");
  await expect(page.locator("#saveBtn")).toHaveText("Request Rollout Conversation");
  await page.getByLabel("Interested plan").selectOption("growth");
  await page.getByLabel("Name").fill("Fleet Owner");
  await page.getByLabel("Company").fill("Safe Transit");
  await page.getByLabel("Email").fill("owner@example.com");
  await page.locator("#saveBtn").click();
  await expect(page.locator("#success")).toContainText("No subscription has started");
  await expect(page.locator("#nextSteps")).toBeVisible();
  expect(submittedLead).toMatchObject({ interest: "paid_rollout", plan: "growth" });
  // The server times the form from this, not the device's possibly wrong clock.
  expect(Number.isSafeInteger(submittedLead.elapsedMs) && submittedLead.elapsedMs >= 0).toBe(true);
  expect(submittedLead.timeline).toBeUndefined();
  expect(submittedLead.goal).toBeUndefined();
});

test("fleet lead form rejects contradictory interest and plan URLs", async ({ page }) => {
  for (const path of [
    "/pilot-signup.html?interest=paid-rollout&plan=free-trial",
    "/pilot-signup.html?interest=free-trial&plan=starter",
  ]) {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    await expect(page.getByLabel("Interested plan")).toHaveValue("conversation");
    await expect(page.locator("#saveBtn")).toHaveText("Send Fleet Request");
    await expect(page.locator(".brand")).not.toHaveText("Occulert Fleet Rollout");
    await expect(page.locator(".brand")).not.toHaveText("Occulert Free Fleet Trial");
  }
});

test("affordable fleet plans preserve a card-free trial handoff", async ({ page }) => {
  await page.goto("/fleet-pricing.html", { waitUntil: "domcontentloaded" });

  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Start small. Review the cost together.");
  await expect(page.getByText("$0", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("$9", { exact: true })).toBeVisible();
  await expect(page.getByText("$25", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Fleet plan comparison" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Fleet plan comparison" })).not.toContainText("Priority email");
  const trialLink = page.locator(".pilot-card").getByRole("link", { name: "Request free trial", exact: true });
  await expect(trialLink).toHaveAttribute("href", "/pilot-signup.html?interest=free-trial&plan=free-trial");
  await trialLink.click();

  await expect(page.locator(".brand")).toHaveText("Occulert Free Fleet Trial");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Request a free Occulert fleet trial");
  await expect(page.getByLabel("Interested plan")).toHaveValue("free-trial");
  await expect(page.locator('#plan option[value="conversation"]')).toBeDisabled();
  await expect(page.locator('#plan option[value="starter"]')).toBeDisabled();
  await expect(page.locator('#plan option[value="growth"]')).toBeDisabled();
  await expect(page.locator('#plan option[value="custom"]')).toBeDisabled();
  await expect(page.locator("#saveBtn")).toHaveText("Send Trial Request");
  await expect(page.getByText(/no credit card and no automatic renewal/i)).toBeVisible();
});

test("monthly plan anchor clears the sticky fleet navigation", async ({ page }) => {
  for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/fleet-pricing.html", { waitUntil: "domcontentloaded" });
    await page.getByRole("link", { name: "Compare Monthly Plans" }).click();

    const position = await page.locator("#monthly-plans").evaluate((section) => ({
      sectionTop: section.getBoundingClientRect().top,
      navigationBottom: document.querySelector(".top")?.getBoundingClientRect().bottom ?? 0,
    }));
    expect(position.sectionTop).toBeGreaterThan(position.navigationBottom);
    await expect(page.getByRole("heading", { name: "Discuss a plan that fits your roster." })).toBeVisible();
  }
});

test("driver invitation tokens leave the URL immediately and stay in session storage", async ({ page }) => {
  const token = "a".repeat(43);
  await page.goto(`/accept-invite.html#token=${token}`, { waitUntil: "domcontentloaded" });
  expect(page.url()).toMatch(/\/accept-invite\.html$/);
  expect(await page.evaluate(() => sessionStorage.getItem("occulert-invite-token"))).toBe(token);
  expect(await page.evaluate(() => localStorage.getItem("occulert-invite-token"))).toBeNull();
});

test("driver invitations can resend a missing signup confirmation", async ({ page }) => {
  let resendUrl = "";
  let resendBody = null;
  await page.route("**/api/public-config", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ ok: true, supabase: { configured: true, url: `https://${SUPABASE_HOST}`, anonKey: "public-key" } }),
  }));
  await page.route("**/auth/v1/signup**", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ user: { id: "pending-user", email: "driver@example.com" } }),
  }));
  await page.route("**/auth/v1/resend**", async (route) => {
    resendUrl = route.request().url();
    resendBody = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });

  await page.goto(`/accept-invite.html#token=${"b".repeat(43)}`, { waitUntil: "domcontentloaded" });
  await page.getByLabel("Driver name").fill("Test Driver");
  await page.getByLabel("Vehicle or route").fill("Van 12");
  await page.getByLabel("Invited email").fill("driver@example.com");
  await page.getByLabel("Password").fill("password123");
  await page.getByRole("button", { name: "Create Account" }).click();

  await expect(page.locator("#result")).toContainText("Confirmation required");
  await expect(page.getByRole("button", { name: "Resend Confirmation" })).toBeVisible();
  await page.getByRole("button", { name: "Resend Confirmation" }).click();

  expect(resendUrl).toContain("/auth/v1/resend?redirect_to=");
  expect(resendBody).toEqual({ type: "signup", email: "driver@example.com" });
  await expect(page.locator("#result")).toContainText("a new confirmation message is on the way");
});

test("returning unconfirmed drivers can recover from invitation sign-in", async ({ page }) => {
  let resendBody = null;
  await page.route("**/api/public-config", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ ok: true, supabase: { configured: true, url: `https://${SUPABASE_HOST}`, anonKey: "public-key" } }),
  }));
  await page.route("**/auth/v1/token**", (route) => route.fulfill({
    status: 400,
    contentType: "application/json",
    body: JSON.stringify({ error_code: "email_not_confirmed", message: "Email not confirmed" }),
  }));
  await page.route("**/auth/v1/resend**", async (route) => {
    resendBody = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });

  await page.goto(`/accept-invite.html#token=${"c".repeat(43)}`, { waitUntil: "domcontentloaded" });
  await page.getByLabel("Driver name").fill("Returning Driver");
  await page.getByLabel("Vehicle or route").fill("Van 12");
  await page.getByLabel("Invited email").fill("driver@example.com");
  await page.getByLabel("Password").fill("password123");
  await page.getByRole("button", { name: "Sign In and Accept" }).click();

  await expect(page.locator("#result")).toContainText("Confirm your email");
  await expect(page.getByRole("button", { name: "Resend Confirmation" })).toBeVisible();
  await page.getByRole("button", { name: "Resend Confirmation" }).click();

  expect(resendBody).toEqual({ type: "signup", email: "driver@example.com" });
  await expect(page.locator("#result")).toContainText("a new confirmation message is on the way");
});

test("verified fleet managers can create a server-owned fleet from onboarding", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("occulert-auth", JSON.stringify({
      access_token: "manager-token",
      refresh_token: "manager-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "manager-1", email: "manager@example.com" },
    }));
  });
  await page.route("**/api/fleets", async (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ ok: false, error: "fleet_not_found" }) });
      return;
    }
    expect(request.headers().authorization).toBe("Bearer manager-token");
    expect(request.postDataJSON()).toEqual({ company_name: "Safe Transit" });
    await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ ok: true, fleet: { id: "fleet-1", company_name: "Safe Transit", plan: "trial" } }) });
  });
  await page.route("**/api/fleet-invitations", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ ok: true, invitations: [] }),
  }));

  await page.goto("/fleet-onboarding.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#createCard")).toBeVisible();
  await page.locator("#companyName").fill("Safe Transit");
  await page.getByRole("button", { name: "Create Fleet" }).click();
  await expect(page.locator("#fleetName")).toHaveText("Invite drivers to Safe Transit");
  await expect(page.locator("#inviteCard")).toBeVisible();
});

test("fleet managers can email invitations and replace pending one-time links", async ({ page }) => {
  const invitationPosts = [];
  await page.addInitScript(() => {
    localStorage.setItem("occulert-auth", JSON.stringify({
      access_token: "manager-token",
      refresh_token: "manager-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "manager-1", email: "manager@example.com" },
    }));
  });
  await page.route("**/api/fleets", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ ok: true, fleet: { id: "fleet-1", company_name: "Safe Transit", plan: "trial" } }),
  }));
  await page.route("**/api/fleet-invitations", async (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          fleet: { id: "fleet-1" },
          invitations: [{
            id: "11111111-1111-4111-8111-111111111111",
            email: "pending@example.com",
            created_at: new Date(Date.now() - 120000).toISOString(),
            expires_at: new Date(Date.now() + 86400000).toISOString(),
            accepted_at: null,
            revoked_at: null,
          }],
        }),
      });
      return;
    }
    const body = request.postDataJSON();
    invitationPosts.push(body);
    const renewed = Boolean(body.replace_invitation_id);
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        invitation: {
          id: renewed ? "22222222-2222-4222-8222-222222222222" : "33333333-3333-4333-8333-333333333333",
          email: renewed ? "pending@example.com" : body.email,
          expires_at: new Date(Date.now() + 86400000).toISOString(),
          accept_path: `/accept-invite.html#token=${renewed ? "r".repeat(43) : "n".repeat(43)}`,
        },
      }),
    });
  });

  await page.goto("/fleet-onboarding.html", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("button", { name: "Replace invitation link for pending@example.com" })).toBeVisible();
  await page.getByRole("button", { name: "Replace invitation link for pending@example.com" }).click();
  await expect(page.locator("#inviteStatus")).toContainText("Choose Email link to review and send a draft");
  await expect(page.locator("#inviteLink")).toHaveValue(new RegExp("r{43}$"));
  await expect(page.locator("#emailInvite")).toHaveAttribute("href", /^mailto:pending%40example\.com/);
  expect(invitationPosts[0]).toEqual({ replace_invitation_id: "11111111-1111-4111-8111-111111111111" });

  await page.locator("#driverEmail").fill("new-driver@example.com");
  await page.getByRole("button", { name: "Create invitation" }).click();
  await expect(page.locator("#inviteStatus")).toContainText("Choose Email link to review and send a draft");
  await expect(page.locator("#inviteLink")).toHaveValue(new RegExp("n{43}$"));
  await expect(page.locator("#emailInvite")).toHaveAttribute("href", /^mailto:new-driver%40example\.com/);
  expect(invitationPosts[1]).toEqual({ email: "new-driver@example.com" });
});

test("authenticated fleet dashboards never fall back to unrelated local driver data", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("occulert-auth", JSON.stringify({
      access_token: "manager-token",
      refresh_token: "manager-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "manager-1", email: "manager@example.com" },
    }));
    localStorage.setItem("occulert-live-session", JSON.stringify({
      name: "Unrelated Local Driver",
      driverId: "local-driver",
      status: "ALERT",
      alerts: 99,
      lastUpdate: new Date().toISOString(),
    }));
  });
  await page.route("**/api/fleet-summary*", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      ok: true,
      fleet: { id: "fleet-1", company_name: "Safe Transit", plan: "trial" },
      drivers: [],
      sessions: [],
    }),
  }));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/fleet-dashboard.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#cloudStatus")).toContainText("Protected connection active");
  await expect(page.locator("#fleetPrimaryNav")).toHaveText("Fleet setup");
  await expect(page.locator("#fleetPrimaryNav")).toHaveAttribute("href", "/fleet-onboarding.html");
  await expect(page.locator("#accountNav")).toBeVisible();
  await expect(page.locator("#driverAppNav")).toBeHidden();
  await expect(page.locator("#kpiDrivers")).toHaveText("0");
  await expect(page.getByText("Unrelated Local Driver")).toHaveCount(0);
  await expect(page.locator("#rosterManageLink")).toHaveAttribute("href", "/fleet-onboarding.html");
  await page.locator("#driverSearch").focus();
  await page.keyboard.press("Tab");
  await expect(page.locator("#riskFilter")).toBeFocused();
  const driverStatusTop = await page.locator(".main").evaluate((element) => element.getBoundingClientRect().top);
  const summaryMetricsTop = await page.locator(".dashboard-kpis").evaluate((element) => element.getBoundingClientRect().top);
  expect(driverStatusTop).toBeLessThan(summaryMetricsTop);
  expect(await page.locator(".dashboard-kpis").evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(" ").length)).toBe(2);
});

test("fleet dashboard clears protected data when auth changes in another tab", async ({ page }) => {
  let summaryRequests = 0;
  await page.addInitScript(() => {
    localStorage.setItem("occulert-auth", JSON.stringify({
      access_token: "owner-a-token",
      refresh_token: "owner-a-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "owner-a", email: "owner-a@example.com" },
    }));
  });
  await page.route("**/api/fleet-summary*", (route) => {
    summaryRequests += 1;
    if (summaryRequests === 1) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          fleet: { id: "fleet-a", company_name: "Owner A Transit", plan: "trial" },
          drivers: [{ id: "driver-a", name: "Owner A Driver", active: true, vehicle_id: "Van A" }],
          sessions: [],
        }),
      });
    }
    return route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: "cloud_unavailable" }),
    });
  });

  await page.goto("/fleet-dashboard.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".driver .name").filter({ hasText: "Owner A Driver" })).toBeVisible();
  await expect(page.locator("#actionQueue")).toContainText("Owner A Driver");
  const accountSwitchPage = await page.context().newPage();
  await accountSwitchPage.goto("/", { waitUntil: "domcontentloaded" });
  await accountSwitchPage.evaluate(() => {
    localStorage.setItem("occulert-auth", JSON.stringify({
      access_token: "owner-b-token",
      refresh_token: "owner-b-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "owner-b", email: "owner-b@example.com" },
    }));
  });

  await expect(page.locator("#cloudStatus")).toContainText("temporarily unavailable");
  await expect(page.getByText("Owner A Driver")).toHaveCount(0);
  await expect(page.locator("#kpiDrivers")).toHaveText("0");
  expect(summaryRequests).toBe(2);
  await accountSwitchPage.close();
});

test("fleet dashboard does not turn missing or inactive telemetry into active safety scores", async ({ page }) => {
  const now = new Date().toISOString();
  await page.addInitScript(() => {
    localStorage.setItem("occulert-auth", JSON.stringify({
      access_token: "manager-token",
      refresh_token: "manager-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "manager-1", email: "manager@example.com" },
    }));
  });
  await page.route("**/api/fleet-summary*", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      ok: true,
      fleet: { id: "fleet-1", company_name: "Safe Transit", plan: "trial" },
      drivers: [
        { id: "driver-no-session", name: "No Session", active: true, vehicle_id: "Van 1" },
        { id: "driver-inactive", name: "Inactive Driver", active: false, vehicle_id: "Van 2" },
        { id: "driver-measured", name: "Measured Driver", active: true, vehicle_id: "Van 3" },
      ],
      sessions: [
        { id: "session-inactive", driver_id: "driver-inactive", started_at: now, ended_at: now, safety_score: 91 },
        { id: "session-measured", driver_id: "driver-measured", started_at: now, ended_at: null, safety_score: 64, max_fatigue: 58, alert_count: 1 },
      ],
      events: [],
      telemetry_trust: "unverified_client_report",
      privacy: { includes_location: false, includes_personal_media: false, includes_raw_motion: false },
    }),
  }));

  await page.goto("/fleet-dashboard.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#cloudStatus")).toContainText("Protected connection active");
  await expect(page.locator("#kpiDrivers")).toHaveText("2");
  await expect(page.locator("#kpiDriversSub")).toHaveText("recorded profiles; availability unknown");
  await expect(page.locator("#kpiScore")).toHaveText("64");
  await expect(page.locator("#kpiScoreSub")).toHaveText("1 below 70 · Detector source incompletely recorded");
  await expect(page.locator("#valueCoverage")).toHaveText("50%");
  await expect(page.locator("#valueCoverageSub")).toHaveText("1 of 2 active drivers reporting");

  const noSession = page.locator(".driver").filter({ hasText: "No Session" });
  await expect(noSession).toContainText("NO DATA");
  await expect(noSession).toContainText("No recorded session metrics");
  await expect(noSession).toContainText("--");

  const inactive = page.locator(".driver").filter({ hasText: "Inactive Driver" });
  await expect(inactive).toContainText("INACTIVE");
  await expect(page.locator("#coverageSummary")).toContainText("GPS data");
  await expect(page.locator("#coverageSummary")).toContainText("Excluded");
  await expect(page.locator("#map")).toContainText("GPS is not included");
  await expect(page.locator('#riskFilter option[value="gps"]')).toBeDisabled();
  await expect(page.locator('#riskFilter option[value="nogps"]')).toBeDisabled();

  const copyButton = noSession.getByRole("button", { name: "Copy" });
  await copyButton.focus();
  const unchangedRefreshKeptNode = await copyButton.evaluate((element) => {
    window.refreshDashboardIfNeeded();
    return element.isConnected && document.activeElement === element;
  });
  expect(unchangedRefreshKeptNode).toBe(true);

  await page.evaluate(() => {
    cloudRows[0] = { ...cloudRows[0], route: "Updated Van 1" };
    window.refreshDashboardIfNeeded();
  });
  await expect(noSession.getByRole("button", { name: "Copy" })).toBeFocused();
});

test("fleet dashboard turns recent protected history into an actionable pilot report", async ({ page }) => {
  const now = Date.now();
  const isoDaysAgo = (days) => new Date(now - days * 86_400_000).toISOString();
  await page.addInitScript(() => {
    localStorage.setItem("occulert-auth", JSON.stringify({
      access_token: "manager-token",
      refresh_token: "manager-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "manager-1", email: "manager@example.com" },
    }));
  });
  await page.route("**/api/fleet-summary*", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      ok: true,
      fleet: { id: "fleet-1", company_name: "Safe Transit", plan: "trial" },
      drivers: [
        { id: "driver-1", name: "Alex Driver", active: true, vehicle_id: "Van 1" },
        { id: "driver-2", name: '=WEBSERVICE("https://example.invalid")', active: true, vehicle_id: "Van 2" },
        { id: "driver-3", name: "No Recent Session", active: true, vehicle_id: "Van 3" },
      ],
      sessions: [
        { id: "session-1", driver_id: "driver-1", started_at: isoDaysAgo(2), ended_at: isoDaysAgo(2), safety_score: 60, alert_count: 1, head_nod_count: 2 },
        { id: "session-2", driver_id: "driver-2", started_at: isoDaysAgo(3), ended_at: isoDaysAgo(3), safety_score: 90, alert_count: 0, head_nod_count: 0 },
        { id: "session-3", driver_id: "driver-1", started_at: isoDaysAgo(10), ended_at: isoDaysAgo(10), safety_score: 80, alert_count: 0, head_nod_count: 0 },
        { id: "session-4", driver_id: "driver-3", started_at: isoDaysAgo(40), ended_at: isoDaysAgo(40), safety_score: 95, alert_count: 0, head_nod_count: 0 },
      ],
      events: [],
      telemetry_trust: "unverified_client_report",
      privacy: { includes_location: false, includes_personal_media: false, includes_raw_motion: false },
    }),
  }));

  await page.goto("/fleet-dashboard.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#cloudStatus")).toContainText("Protected connection active");
  await expect(page.locator("#fleetPlanBadge")).toHaveText("trial workspace");
  await expect(page.locator("#valueSessions")).toHaveText("3");
  await expect(page.locator("#valueCoverage")).toHaveText("67%");
  await expect(page.locator("#valueReview")).toHaveText("1");
  await expect(page.locator("#valueScore")).toHaveText("77");
  await expect(page.locator(".value-metric:has(#valueScore) .label")).toHaveText("Average reported safety score");
  await expect(page.locator("#pilotValueStory")).toContainText("3 sessions across 2 drivers");
  await expect(page.locator("#pilotLaunchBadge")).toHaveText(/Earliest loaded session: 40 days ago/);
  await expect(page.locator("#launchFleetStep")).toHaveAttribute("data-state", "complete");
  await expect(page.locator("#launchDriversStatus")).toHaveText("3 of 5 active drivers");
  await expect(page.locator("#launchSessionStatus")).toHaveText("4 protected sessions recorded");
  await expect(page.locator("#launchDisplayStatus")).toHaveText("Privacy-safe display available");
  await expect(page.locator("#launchReviewStatus")).toHaveText("Oldest loaded session is at least 30 days old · use agreed review dates");
  await expect(page.locator("#launchReviewStep")).toHaveAttribute("data-state", "available");

  const alexAction = page.locator("#actionQueue .ops-row").filter({ hasText: "Alex Driver" });
  await expect(alexAction).toContainText("Watch follow-up");
  await alexAction.getByRole("button", { name: "Open driver" }).click();
  await expect(page.locator("#driverSearch")).toHaveValue("Alex Driver");
  await expect(page.locator('.driver[data-driver-key="driver-1"]')).toBeFocused();

  await page.locator("#pilotRange").selectOption("7");
  await expect(page.locator("#valueSessions")).toHaveText("2");
  await expect(page.locator("#valueScore")).toHaveText("75");

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download protected session CSV" }).click();
  const download = await downloadPromise;
  const csv = await readFile(await download.path(), "utf8");
  expect(csv).toContain("unverified_client_report");
  expect(csv).toContain("Alex Driver");
  expect(csv).toContain("'=WEBSERVICE");
  expect(csv).not.toMatch(/latitude|longitude|GPS|personal media|raw motion/i);
  await expect(page.getByRole("link", { name: "View affordable plans" })).toHaveAttribute("href", "/fleet-pricing.html");
  await expect(page.getByRole("link", { name: "Request free trial" })).toHaveAttribute("href", "/pilot-signup.html?interest=free-trial&plan=free-trial");
});

test("protected fleet history shows scoped events and exports formula-safe rows without coordinates", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("occulert-auth", JSON.stringify({
      access_token: "manager-token",
      refresh_token: "manager-refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "manager-1", email: "manager@example.com" },
    }));
    localStorage.setItem("occulert-session-history", JSON.stringify([{
      id: "local-session",
      name: "Unrelated Local History",
      safetyScore: 1,
    }]));
  });
  let eventRequests = 0;
  await page.route("**/api/fleet-summary*", (route) => {
    const includeEvents = !route.request().url().includes("include_events=0");
    if (includeEvents) eventRequests += 1;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
      ok: true,
      fleet: { id: "fleet-1", company_name: "Safe Transit", plan: "trial" },
      drivers: [{ id: "driver-1", name: "Alex Driver", active: true, vehicle_id: "Van 12" }],
      sessions: [{
        id: "11111111-1111-4111-8111-111111111111",
        driver_id: "driver-1",
        started_at: "2026-08-01T16:00:00.000Z",
        ended_at: "2026-08-01T16:30:00.000Z",
        average_fatigue: 24,
        max_fatigue: 61,
        safety_score: 76,
        alert_count: 1,
        head_nod_count: 2,
        device: '=WEBSERVICE("https://example.invalid")',
      }],
      events: includeEvents ? [{
        id: "event-1",
        session_id: "11111111-1111-4111-8111-111111111111",
        type: "drowsy",
        fatigue_score: 61,
        confidence: 88,
        created_at: "2026-08-01T16:12:00.000Z",
        latitude: 37.7749,
        longitude: -122.4194,
      }] : [],
      events_included: includeEvents,
      telemetry_trust: "unverified_client_report",
      privacy: { includes_location: false, includes_personal_media: false, includes_raw_motion: false },
      }),
    });
  });

  await page.goto("/fleet-dashboard.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#cloudStatus")).toContainText("Protected connection active");
  await expect(page.locator(".history-details")).not.toHaveAttribute("open", "");
  await expect(page.locator("#sessionHistory")).toBeEmpty();
  await page.locator(".history-details summary").click();
  await expect(page.locator("#sessionHistory")).toContainText("Alex Driver");
  await expect(page.locator("#sessionHistory")).toContainText("drowsy");
  await expect(page.locator("#sessionHistory")).toContainText("Client-reported telemetry");
  await expect(page.getByText("Unrelated Local History")).toHaveCount(0);
  await expect(page.locator("#sessionHistory")).not.toContainText("37.7749");
  await expect(page.locator("#sessionHistory")).not.toContainText("-122.4194");
  expect(eventRequests).toBe(1);
  await page.locator(".history-details summary").click();
  await page.locator(".history-details summary").click();
  await expect(page.locator("#sessionHistory")).toContainText("drowsy");
  expect(eventRequests).toBe(1);

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export Session CSV" }).click();
  const download = await downloadPromise;
  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();
  const csv = await readFile(downloadPath, "utf8");
  expect(csv).toContain("Alex Driver");
  expect(csv).toContain("'=WEBSERVICE");
  expect(csv).not.toMatch(/latitude|longitude|37\.7749|-122\.4194/i);
});

test('phone hero keeps two main actions and one row of secondary links', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');
  const hero = page.locator('.hero');
  await expect(hero.locator('h1')).toHaveText('Eye-closure alerts on your phone.');
  await expect(hero.locator('p').first()).toContainText('Try it while parked.');
  await expect(hero.locator('p').first()).toContainText('Monitoring stops when Occulert leaves the screen');
  await expect(hero.locator('.btns a')).toHaveText(['Launch Driver App', 'Fleet Dashboard']);
  await expect(hero.locator('.btns a').first()).toHaveAttribute('href', '/app.html');
  await expect(hero.locator('.btns a').last()).toHaveAttribute('href', '/fleet-dashboard.html');
  const links = hero.locator('.availability-links a');
  await expect(links).toHaveCount(3);
  const centers = await links.evaluateAll(items => items.map(item => {
    const box = item.getBoundingClientRect();
    return box.y + box.height / 2;
  }));
  expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(1);
  for (const link of await links.all()) {
    await expect(link).toHaveCSS('text-decoration-line', 'underline');
    expect((await link.boundingBox()).height).toBeGreaterThanOrEqual(44);
  }
});

test('home keeps the foreground warning and both destinations when switching languages', async ({ page }) => {
  await page.goto('/');
  const hero = page.locator('.hero');
  await page.evaluate(() => window.OcculertLang.setLang('es'));
  await expect(hero.locator('p strong[data-i18n="stats_label2"]')).toContainText('La supervisión se detiene');
  await expect(hero.locator('.btns a')).toHaveText(['Abrir App de Conductor', 'Panel de Flota']);
  await page.evaluate(() => window.OcculertLang.setLang('en'));
  await expect(hero.locator('h1')).toHaveText('Eye-closure alerts on your phone.');
  await expect(hero.locator('.btns a')).toHaveText(['Launch Driver App', 'Fleet Dashboard']);
});
