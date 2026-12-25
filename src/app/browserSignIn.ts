// Keys are origin-scoped. Only a non-exportable signing handle and a public
// registration identifier survive closing the tab.
type Enrollment = { id: string; key: CryptoKey };
function storage(value?: Enrollment | null) {
  return new Promise<Enrollment | undefined>((resolve, reject) => {
    const request = indexedDB.open("agents-upstairs-browser", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("login");
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(Error("Browser storage blocked"));
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(
        "login",
        value === undefined ? "readonly" : "readwrite",
      );
      const store = tx.objectStore("login");
      const read = value === undefined ? store.get("device") : undefined;
      tx.oncomplete = () => {
        db.close();
        resolve(read?.result);
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error);
      };
      if (value === null) store.delete("device");
      else if (value) store.put(value, "device");
    };
  });
}
const encode = (b: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(b)));
async function post(path: string, body: object, token?: string) {
  const res = await fetch("/api/" + path, {
    method: "POST",
    redirect: "error",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    if (path === "sign-out" && res.status === 401) return res;
    if (
      path === "browser/challenge" &&
      res.status === 403 &&
      body &&
      "id" in body
    ) {
      const current = await storage();
      if (current && current.id === body.id) await storage(null);
    }
    throw Error("Sign-in unavailable");
  }
  return res;
}
export async function browserRegisterStatus(): Promise<{
  available: boolean;
  needsSetup: boolean;
}> {
  const data = await (await post("browser/register", { check: true })).json();
  return {
    available: data?.available === true,
    needsSetup: data?.needsSetup === true,
  };
}
export async function canRegister() {
  return (await browserRegisterStatus()).available;
}
export async function unlock(password: string, remember: boolean, file?: File) {
  if (file && (!remember || file.name !== "remember-browser" || file.size !== 43)) throw Error("file");
  const keys = remember
    ? await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["sign", "verify"],
      )
    : undefined;
  const spki = keys
    ? encode(await crypto.subtle.exportKey("spki", keys.publicKey))
    : undefined;
  const { session, device } = await (
    file ? await post("browser/register", { proof: await file.text(), spki })
         : await post("unlock", { password, spki })
  ).json();
  if (keys) {
    try {
      if (!device) throw Error();
      await storage({ id: device, key: keys.privateKey });
    } catch {
      await post("sign-out", {}, session);
      throw Error("storage");
    }
  }
  sessionStorage.setItem("owner", session);
}
let inFlight: Promise<boolean> | undefined;
let epoch = 0;
async function restore(at: number) {
  const device = await storage();
  if (!device) return false;
  const { id, key } = device;
  const { nonce } = await (await post("browser/challenge", { id })).json();
  const data = new TextEncoder().encode(
    JSON.stringify(["Agents Upstairs sign-in", location.origin, id, nonce]),
  );
  const signature = encode(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, data),
  );
  const { session } = await (
    await post("browser/renew", { id, nonce, signature })
  ).json();
  if (epoch !== at) return false;
  sessionStorage.setItem("owner", session);
  return true;
}
export function restoreBrowser() {
  return (inFlight ??= restore(epoch)
    .catch(() => false)
    .finally(() => {
      inFlight = undefined;
    }));
}
function lockTab() {
  epoch++;
  sessionStorage.removeItem("owner");
  window.dispatchEvent(new CustomEvent("locked"));
}
const channel =
  typeof BroadcastChannel !== "undefined" && typeof window !== "undefined"
    ? new BroadcastChannel("agents-upstairs-lock")
    : null;
if (channel) channel.onmessage = lockTab;
export async function signOut() {
  const token = sessionStorage.getItem("owner");
  if (!token) throw Error();
  // Refresh an expired session before revocation. This also covers a tab
  // opened with a pairing key while this browser was already remembered.
  const remembered = await storage().catch(() => undefined);
  if (remembered) {
    const refreshed = await restoreBrowser();
    if (!refreshed && (await storage()))
      throw Error("Reconnect to forget this browser");
    if (
      refreshed &&
      !(await post("sign-out", {}, sessionStorage.getItem("owner")!)).ok
    )
      throw Error("Reconnect to forget this browser");
  }
  await post("sign-out", {}, token);
  await storage(null).catch(() => {});
  channel?.postMessage("lock");
  lockTab();
}
