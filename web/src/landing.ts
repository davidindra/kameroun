/** The start page: it explains Kameroun and lets the user select the role of the device. */
import { lang, setLanguage, t } from "./i18n";
import { icons } from "./icons";
import { getSettings, listPairs } from "./store";
import type { PageContext } from "./ui";
import { h, svg } from "./util";

export async function landingPage(root: HTMLElement, ctx: PageContext) {
  const settings = await getSettings();
  const pairs = await listPairs();
  const cameras = pairs.filter((p) => p.role === "monitor").length;
  const monitors = pairs.filter((p) => p.role === "camera").length;

  const langSwitch = h(
    "div",
    { class: "lang" },
    ...(["cs", "en"] as const).map((l) =>
      h("button", { class: l === lang ? "active" : "", onclick: () => { setLanguage(l); ctx.navigate(location.pathname); } }, l.toUpperCase()),
    ),
  );

  const resume =
    settings.lastMode && (settings.lastMode === "camera" ? monitors : cameras) > 0
      ? h(
          "button",
          { class: "resume", onclick: () => ctx.navigate(`/${settings.lastMode}`) },
          svg(settings.lastMode === "camera" ? icons.camera : icons.monitor),
          h("span", {}, settings.lastMode === "camera" ? t("Continue as the camera") : t("Continue to the monitor")),
        )
      : null;

  const choice = (icon: string, title: string, text: string, path: string, testid: string) =>
    h(
      "button",
      { class: "choice", onclick: () => ctx.navigate(path), "data-testid": testid },
      svg(icon),
      h("span", { class: "choice-title" }, title),
      h("span", { class: "choice-text" }, text),
    );

  const feature = (icon: string, title: string, text: string) =>
    h("div", { class: "feature" }, svg(icon), h("div", {}, h("h3", {}, title), h("p", {}, text)));

  root.append(
    h(
      "main",
      { class: "landing" },
      h("header", { class: "landing-head" }, h("div", { class: "logo" }, h("img", { src: "/icon.svg", alt: "", width: 36, height: 36 }), "Kameroun"), langSwitch),
      h(
        "section",
        { class: "hero" },
        h("h2", {}, t("A baby monitor from the phones you already have")),
        h("p", { class: "lead" }, t("Put one phone next to your baby. On a second phone or a computer, you see and hear your baby, and you can talk to your baby.")),
      ),
      resume,
      h(
        "section",
        { class: "choices" },
        choice(icons.camera, t("Make this device a Kameroun"), t("This device stays next to the baby and is the camera."), "/camera", "make-camera"),
        choice(icons.monitor, t("Connect to a Kameroun"), t("This device shows the video and plays the sound."), "/monitor", "connect-monitor"),
      ),
      h(
        "section",
        { class: "steps" },
        h("h2", {}, t("How it works")),
        h(
          "ol",
          {},
          h("li", {}, t("On the phone next to the baby, select \"Make this device a Kameroun\". The phone shows a QR code.")),
          h("li", {}, t("Scan the QR code with the second phone. On a computer, select \"Connect to a Kameroun\" and scan its QR code with the camera phone.")),
          h("li", {}, t("That is all. The devices remember each other and connect automatically the next time.")),
        ),
      ),
      h(
        "section",
        { class: "features" },
        feature(icons.lock, t("End-to-end encryption"), t("The video and the sound go directly between your devices, encrypted. If a direct connection is not possible, a relay server forwards them, but it cannot see or hear them.")),
        feature(icons.qr, t("No account"), t("No registration, no e-mail and no password. The key of the connection is only in the QR code and on your devices.")),
        feature(icons.moon, t("Made for the night"), t("A dark screen, push to talk, a sound meter and the torch of the camera phone, which you can switch on from the monitor.")),
      ),
      h(
        "section",
        { class: "tips" },
        h("h2", {}, t("Tips")),
        h(
          "ul",
          {},
          h("li", {}, t("Connect the camera phone to a charger.")),
          h("li", {}, t("Keep Kameroun open on the camera phone. A browser cannot use the camera when the screen is off, thus Kameroun keeps the screen on and can make it black.")),
          h("li", {}, t("Add Kameroun to the home screen: then it opens like an app.")),
        ),
      ),
      h("footer", { class: "foot muted small" }, t("Kameroun does not record or keep the video or the sound.")),
    ),
  );
}
