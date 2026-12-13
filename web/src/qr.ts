/** Shows and reads QR codes. */
import QRCode from "qrcode";

/** Makes an SVG image of a QR code. */
export async function qrSvg(text: string): Promise<string> {
  return QRCode.toString(text, { type: "svg", margin: 2, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } });
}

interface Detector {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}

/**
 * Reads a QR code with the camera. It uses the BarcodeDetector of the browser if it is
 * available (Chrome on Android), else the jsQR library.
 */
export async function scanQr(video: HTMLVideoElement, accept: (text: string) => boolean, signal: AbortSignal): Promise<string> {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false,
  });
  try {
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    await video.play();

    const Ctor = (globalThis as unknown as { BarcodeDetector?: new (o: object) => Detector }).BarcodeDetector;
    let detector: Detector | null = null;
    if (Ctor) {
      try {
        detector = new Ctor({ formats: ["qr_code"] });
      } catch {
        detector = null;
      }
    }
    const jsQR = detector ? null : (await import("jsqr")).default;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;

    while (!signal.aborted) {
      await new Promise((r) => setTimeout(r, 120));
      if (video.readyState < 2 || !video.videoWidth) continue;
      let values: string[] = [];
      if (detector) {
        values = (await detector.detect(video).catch(() => [])).map((d) => d.rawValue);
      } else if (jsQR) {
        // Make the image smaller: it is faster and the QR code is large.
        const scale = Math.min(1, 640 / video.videoWidth);
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" });
        if (code) values = [code.data];
      }
      const hit = values.find(accept);
      if (hit) return hit;
    }
    throw new DOMException("aborted", "AbortError");
  } finally {
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  }
}
