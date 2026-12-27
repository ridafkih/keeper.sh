import type { HostContext } from "./host-bridge";

const FONT_STYLE_ELEMENT_ID = "host-fonts";

const applyHostFonts = (fonts: string): void => {
  const existing = document.querySelector(`#${FONT_STYLE_ELEMENT_ID}`);
  if (existing) {
    existing.textContent = fonts;
    return;
  }
  const style = document.createElement("style");
  style.id = FONT_STYLE_ELEMENT_ID;
  style.textContent = fonts;
  document.head.append(style);
};

const applyHostContext = (context: HostContext): void => {
  const root = document.documentElement;
  if (context.theme) {
    root.style.colorScheme = context.theme;
  }
  for (const [name, value] of Object.entries(context.styles?.variables ?? {})) {
    if (value) {
      root.style.setProperty(name, value);
    }
  }
  if (context.styles?.css?.fonts) {
    applyHostFonts(context.styles.css.fonts);
  }
};

export { applyHostContext };
