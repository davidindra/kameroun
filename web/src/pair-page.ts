/**
 * The page that a scanned QR code opens (/pair#k=...&r=...). It pairs this device with the
 * device that shows the QR code.
 */
import { t } from "./i18n";
import { otherRole, pairAsGuest, parsePairingLink } from "./pairing";
import { getSettings } from "./store";
import { defaultName, safetyCodeBlock, type PageContext } from "./ui";
import { h } from "./util";

export async function pairPage(root: HTMLElement, ctx: PageContext) {
  const link = parsePairingLink(location.href);
  // Remove the secret from the address bar and from the browser history at once.
  history.replaceState(null, "", "/pair");

  const box = h("div", { class: "stack center" });
  root.append(h("main", { class: "page pair-page" }, h("div", { class: "logo" }, h("img", { src: "/icon.svg", alt: "", width: 36, height: 36 }), "Kameroun"), box));

  if (!link) {
    box.append(
      h("h2", {}, t("This pairing link is not valid")),
      h("p", {}, t("Scan the QR code again. A QR code is valid for 10 minutes.")),
      h("button", { class: "btn primary", onclick: () => ctx.navigate("/") }, t("Go to the start page")),
    );
    return;
  }

  const myRole = otherRole(link.hostRole);
  const settings = await getSettings();
  const name = (myRole === "camera" ? settings.cameraName : settings.monitorName) || defaultName(myRole);
  const status = h("p", {}, myRole === "monitor" ? t("Connecting to the camera…") : t("Connecting to the monitor…"));
  box.append(h("div", { class: "spinner" }), status);

  const abort = new AbortController();
  ctx.cleanup(() => abort.abort());
  try {
    const pair = await pairAsGuest(link.secret, link.hostRole, name, abort.signal);
    box.replaceChildren(
      h("div", { class: "big-check" }, "✓"),
      h("h2", { "data-testid": "paired" }, pair.peerName ? t("Paired with {0}", pair.peerName) : t("Paired")),
      safetyCodeBlock(pair),
      h(
        "button",
        { class: "btn primary", "data-testid": "continue", onclick: () => ctx.navigate(myRole === "monitor" ? "/monitor" : "/camera") },
        myRole === "monitor" ? t("Show the camera") : t("Start the camera"),
      ),
    );
  } catch (e) {
    if ((e as Error).name === "AbortError") return;
    box.replaceChildren(
      h("h2", {}, t("The pairing failed")),
      h("p", {}, t("The other device did not answer. Make sure that it still shows the QR code, and scan the code again.")),
      h("button", { class: "btn primary", onclick: () => ctx.navigate("/") }, t("Go to the start page")),
    );
  }
}
