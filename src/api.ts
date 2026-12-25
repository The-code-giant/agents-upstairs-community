import { restoreBrowser } from "./app/browserSignIn";
export async function api(path: string, options: RequestInit = {}) {
  if (!path.startsWith("/api/")) throw Error("Invalid path");
  const headers = new Headers(options.headers);
  const key = sessionStorage.getItem("owner");
  if (key) headers.set("Authorization", "Bearer " + key);
  const send = () => fetch(path, { ...options, headers, redirect: "error" });
  let res = await send();
  // The local auth gate rejected this request before dispatch. Retry once.
  if (
    res.status === 401 &&
    res.headers.get("X-Office-Locked") === "1" &&
    ((sessionStorage.getItem("owner") &&
      key !== sessionStorage.getItem("owner")) ||
      (await restoreBrowser()))
  ) {
    headers.set("Authorization", "Bearer " + sessionStorage.getItem("owner"));
    res = await send();
  }
  if (res.status === 401) {
    sessionStorage.removeItem("owner");
    window.dispatchEvent(
      new CustomEvent("locked", {
        detail: res.headers.get("X-CompanyOS-Mode") === "paired-sample",
      }),
    );
  }
  return res;
}
