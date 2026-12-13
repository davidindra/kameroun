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

  const choice = (role: "camera" | "monitor", title: string, text: string, path: string, testid: string) =>
    h(
      "button",
      { class: `choice choice-${role}`, onclick: () => ctx.navigate(path), "data-testid": testid },
      h("span", { class: "choice-art" }, svg(role === "camera" ? icons.camera : icons.monitor)),
      h("span", { class: "choice-title" }, title),
      h("span", { class: "choice-text" }, text),
      h("span", { class: "choice-go", "aria-hidden": "true" }, svg(icons.arrow)),
    );

  const step = (n: number, icon: string, title: string, text: string) =>
    h(
      "li",
      { class: "step" },
      h("span", { class: "step-icon" }, svg(icon), h("span", { class: "step-n" }, String(n))),
      h("span", { class: "step-body" }, h("strong", {}, title), h("span", {}, text)),
    );

  const feature = (icon: string, title: string, text: string) =>
    h("li", { class: "feature" }, h("span", { class: "feature-icon" }, svg(icon)), h("strong", {}, title), h("span", {}, text));
  const tip = (icon: string, text: string) => h("li", {}, h("span", { class: "tip-icon" }, svg(icon)), h("span", {}, text));

  const hero = h("div", { class: "hero-art", "aria-hidden": "true" });
  hero.innerHTML = HERO_SVG;

  root.append(
    h(
      "main",
      { class: "landing" },
      h("header", { class: "landing-head" }, h("div", { class: "logo" }, h("img", { src: "/icon.svg", alt: "", width: 36, height: 36 }), "Kameroun"), langSwitch),
      h(
        "section",
        { class: "hero" },
        hero,
        h("h2", {}, t("A baby monitor from two phones")),
        h("p", { class: "lead" }, t("One phone watches the baby, the other one shows it to you.")),
      ),
      resume,
      h(
        "section",
        { class: "choices" },
        choice("camera", t("Make this device a Kameroun"), t("It stays next to the baby."), "/camera", "make-camera"),
        choice("monitor", t("Connect to a Kameroun"), t("You watch and listen on it."), "/monitor", "connect-monitor"),
      ),
      h(
        "section",
        { class: "how" },
        h("h3", {}, t("How it works")),
        h(
          "ol",
          { class: "steps" },
          step(1, icons.camera, t("Camera"), t("Start Kameroun on the phone next to the baby.")),
          step(2, icons.scan, t("Pairing"), t("Scan its QR code with the phone of the parent.")),
          step(3, icons.check, t("Done"), t("Next time the phones connect automatically.")),
        ),
      ),
      h(
        "ul",
        { class: "features" },
        feature(icons.lock, t("Encrypted"), t("End to end. The server cannot see or hear anything.")),
        feature(icons.qr, t("No account"), t("No registration, no password.")),
        feature(icons.moon, t("Made for the night"), t("Black screen, torch, sound meter.")),
        feature(icons.headphones, t("Nothing is recorded"), t("The video and the sound are not kept.")),
      ),
      h(
        "details",
        { class: "more-info" },
        h(
          "summary",
          {},
          h("span", { class: "tip-icon" }, svg(icons.info)),
          h("span", { class: "more-title" }, t("Tips and security")),
          h("span", { class: "chevron" }, svg(icons.chevron)),
        ),
        h(
          "ul",
          {},
          tip(icons.lock, t("The video and the sound go directly between your devices, encrypted. If a direct connection is not possible, the server forwards them, but it cannot see or hear them.")),
          tip(icons.qr, t("No registration, no e-mail and no password. The key of the connection is only in the QR code and on your devices.")),
          tip(icons.plug, t("Connect the camera phone to a charger.")),
          tip(icons.screenOn, t("Keep Kameroun open on the camera phone. A browser cannot use the camera when the screen is off, thus Kameroun keeps the screen on and can make it black.")),
          tip(icons.plus, t("Add Kameroun to the home screen: then it opens like an app.")),
        ),
      ),
    ),
  );
}

/**
 * The picture at the top: the camera phone with the baby, an encrypted connection, and the
 * phone of the parent with the video and the sound. Only shapes, thus no text to translate.
 */
const HERO_SVG = `
<svg viewBox="0 0 360 170" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="hg-screen" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2a3550"/><stop offset="1" stop-color="#1a2130"/>
    </linearGradient>
  </defs>
  <!-- the camera phone -->
  <g transform="translate(30 18)">
    <rect width="78" height="136" rx="14" fill="#0c1018" stroke="#3a4766" stroke-width="2"/>
    <rect x="7" y="16" width="64" height="104" rx="6" fill="url(#hg-screen)"/>
    <circle cx="39" cy="8" r="3.5" fill="#3a4766"/>
    <g transform="translate(39 64)">
      <circle r="22" fill="#ffd9b3"/>
      <path d="M-22 -2a22 22 0 0 1 44 0z" fill="#ffb454"/>
      <circle cx="0" cy="-24" r="4" fill="#ffb454"/>
      <path d="M-11 4q4 3 8 0M3 4q4 3 8 0" stroke="#6b4a2b" stroke-width="2" fill="none" stroke-linecap="round"/>
      <path d="M-4 13q4 2 8 0" stroke="#d98b6b" stroke-width="2" fill="none" stroke-linecap="round"/>
    </g>
    <circle cx="61" cy="26" r="4" fill="#f87171" class="hero-rec"/>
  </g>
  <!-- the encrypted connection -->
  <path d="M120 86 C 160 40, 200 40, 240 86" fill="none" stroke="#ffb454" stroke-width="3" stroke-linecap="round" stroke-dasharray="2 10" class="hero-flow"/>
  <g transform="translate(180 50)">
    <circle r="17" fill="#10141f" stroke="#ffb454" stroke-width="2"/>
    <rect x="-7" y="-3" width="14" height="11" rx="2" fill="#ffb454"/>
    <path d="M-4.5 -3v-3.5a4.5 4.5 0 0 1 9 0v3.5" fill="none" stroke="#ffb454" stroke-width="2"/>
  </g>
  <!-- the phone of the parent -->
  <g transform="translate(252 18)">
    <rect width="78" height="136" rx="14" fill="#0c1018" stroke="#3a4766" stroke-width="2"/>
    <rect x="7" y="16" width="64" height="104" rx="6" fill="#000"/>
    <rect x="7" y="38" width="64" height="40" fill="url(#hg-screen)"/>
    <g transform="translate(39 58) scale(0.55)">
      <circle r="22" fill="#ffd9b3"/>
      <path d="M-22 -2a22 22 0 0 1 44 0z" fill="#ffb454"/>
      <path d="M-11 4q4 3 8 0M3 4q4 3 8 0" stroke="#6b4a2b" stroke-width="2.5" fill="none" stroke-linecap="round"/>
    </g>
    <g fill="#4ade80" class="hero-bars">
      <rect x="22" y="92" width="4" height="10" rx="2"/><rect x="29" y="88" width="4" height="18" rx="2"/>
      <rect x="36" y="84" width="4" height="26" rx="2"/><rect x="43" y="89" width="4" height="16" rx="2"/>
      <rect x="50" y="93" width="4" height="8" rx="2"/>
    </g>
  </g>
</svg>`;
