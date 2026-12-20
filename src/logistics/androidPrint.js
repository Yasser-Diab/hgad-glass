import { Capacitor, registerPlugin } from "@capacitor/core";

const printer = registerPlugin("GlassPrint");

export function nativeGlassPrint(html, name = "Y.D Glass", size = {}) {
  if (Capacitor.getPlatform() !== "android" || !Capacitor.isPluginAvailable("GlassPrint")) return null;
  return printer.open({ html, name, widthMm: size.widthMm, heightMm: size.heightMm });
}
