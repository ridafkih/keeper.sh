import type { ComponentChildren } from "preact";

interface ViewMessageProps {
  tone?: "neutral" | "danger";
  children: ComponentChildren;
}

const ViewMessage = ({ tone = "neutral", children }: ViewMessageProps) => {
  if (tone === "danger") {
    return <p class="p-4 text-danger">{children}</p>;
  }
  return <p class="p-4 text-ink-muted">{children}</p>;
};

export { ViewMessage };
