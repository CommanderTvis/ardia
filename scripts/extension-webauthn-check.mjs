import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { launch, session } from "./lib/instance.mjs";

function writeExtension(dir) {
  mkdirSync(dir);
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({
    manifest_version: 3,
    name: "Extension WebAuthn check",
    version: "1.0",
    background: { service_worker: "background.js" },
  }));
  writeFileSync(join(dir, "background.js"), `
    chrome.runtime.onInstalled.addListener(() => chrome.windows.create({
      type: "popup", url: chrome.runtime.getURL("passkey-check.html"), width: 400, height: 460, focused: true
    }));
  `);
  writeFileSync(join(dir, "passkey-check.html"), "<!doctype html><title>Extension WebAuthn check</title>");
}

async function roundTrip() {
  const bytes = size => crypto.getRandomValues(new Uint8Array(size));
  const same = (expected, actual) => actual?.byteLength === expected.length &&
    expected.every((value, index) => value === actual[index]);
  const available = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  const user = { id: bytes(64), name: "Wallet", displayName: "Wallet" };
  const credential = await navigator.credentials.create({
    publicKey: {
      challenge: bytes(32),
      rp: { name: "Wallet" },
      user,
      pubKeyCredParams: [-7, -257].map(alg => ({ type: "public-key", alg })),
      authenticatorSelection: { requireResidentKey: true, userVerification: "preferred" },
      attestation: "none",
      timeout: 60000,
    },
  });
  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge: bytes(32),
      allowCredentials: [{ type: "public-key", id: credential.rawId }],
      userVerification: "required",
      timeout: 60000,
    },
  });
  const rpHash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(location.origin));
  const authData = new Uint8Array(assertion.response.authenticatorData);
  return {
    available,
    extensionRp: same(new Uint8Array(rpHash), authData.subarray(0, 32)),
    verified: Boolean(authData[32] & 4),
    credential: credential.id === assertion.id,
    userHandle: same(user.id, new Uint8Array(assertion.response.userHandle)),
  };
}

async function check(appPath, root) {
  const extension = join(root, "extension");
  writeExtension(extension);
  const app = await launch(appPath, {
    data: join(root, "data"),
    onboarded: true,
    session: session({ tabs: [{ id: "t1", url: "about:blank" }] }),
    args: ["--use-mock-keychain", "--disable-features=MediaRouter,DisableLoadExtensionCommandLineSwitch",
      "--load-extension=" + extension],
  });
  try {
    const page = await app.page(t => /^chrome-extension:\/\/[a-p]{32}\/passkey-check\.html$/.test(t.url));
    try {
      await page.send("WebAuthn.enable");
      await page.send("WebAuthn.addVirtualAuthenticator", {
        options: {
          protocol: "ctap2", transport: "internal", hasResidentKey: true,
          hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
        },
      });
      const result = await page.eval(`(${roundTrip})()`, { userGesture: true, timeout: 20000 });
      assert.deepEqual(result, {
        available: true, extensionRp: true, verified: true, credential: true, userHandle: true,
      });
      console.log("Extension WebAuthn with a virtual platform authenticator passed", result);
    } finally {
      page.close();
    }
  } finally {
    await app.quit();
  }
}

if (process.platform !== "darwin" || process.argv.length !== 3) {
  throw new Error("Usage on macOS: node scripts/extension-webauthn-check.mjs /path/to/Ardia.app");
}
const root = mkdtempSync(join(homedir(), "ac-rp-"));
try {
  await check(process.argv[2], root);
} finally {
  rmSync(root, { recursive: true, force: true });
}
