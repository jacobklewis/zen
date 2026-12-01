let renderer: Promise<typeof import("mermaid")["default"]> | undefined;
let nextId = 0;

function getRenderer() {
  return renderer ??= import("mermaid").then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      theme: "neutral",
      fontFamily: "Arial, sans-serif",
      htmlLabels: false,
      secure: ["secure", "securityLevel", "startOnLoad", "maxTextSize", "maxEdges", "suppressErrorRendering", "htmlLabels"],
    });
    return mermaid;
  }).catch((error) => { renderer = undefined; throw error; });
}

export function isMermaid(language: unknown): boolean {
  return String(language ?? "").trim().toLowerCase() === "mermaid";
}

export function mermaidError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 800);
}

/** Render once to a self-contained image, shared by the editor and HTML export. */
export async function renderMermaid(source: string): Promise<string> {
  if (!source.trim()) throw new Error("Enter Mermaid source to preview a diagram.");
  const mermaid = await getRenderer();
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = "position:fixed;left:-100000px;top:0;width:1200px;visibility:hidden;font:16px Arial,sans-serif";
  document.body.append(host);
  try {
    const { svg } = await mermaid.render(`zen-mermaid-${++nextId}`, source, host);
    const image = new DOMParser().parseFromString(svg, "image/svg+xml");
    const root = image.documentElement;
    if (root.localName !== "svg" || image.querySelector("parsererror")) {
      throw new Error("Mermaid did not produce a valid diagram.");
    }
    // Explicit dimensions preserve the SVG's aspect ratio inside an <img>.
    const bounds = root.getAttribute("viewBox")?.split(/[ ,]+/).map(Number);
    if (bounds?.length === 4 && bounds.every(Number.isFinite) && bounds[2] > 0 && bounds[3] > 0) {
      root.setAttribute("width", String(bounds[2]));
      root.setAttribute("height", String(bounds[3]));
    }
    root.style.backgroundColor = "#fff";
    const bytes = new TextEncoder().encode(new XMLSerializer().serializeToString(root));
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    // SVG images isolate any diagram markup from the editor/reader document.
    return `data:image/svg+xml;base64,${btoa(binary)}`;
  } finally {
    host.remove();
  }
}

/** Crepe clones preview elements, so use a placeholder ID to discard stale work. */
export function mermaidPreview(
  language: string,
  source: string,
  applyPreview: (value: null | string | HTMLElement) => void,
): HTMLElement | null {
  if (!isMermaid(language)) return null;
  const placeholder = document.createElement("div");
  placeholder.id = `mermaid-preview-${++nextId}`;
  placeholder.className = "mermaid-preview";
  placeholder.setAttribute("role", "status");
  placeholder.textContent = "Rendering diagram…";
  // Debounce typing, and skip work for replaced blocks or unmounted editors.
  window.setTimeout(async () => {
    if (!document.getElementById(placeholder.id)) return;
    const result = document.createElement("div");
    result.className = "mermaid-preview";
    try {
      const image = document.createElement("img");
      image.src = await renderMermaid(source);
      image.alt = "Mermaid diagram";
      result.append(image);
    } catch (error) {
      const message = document.createElement("p");
      message.className = "mermaid-error";
      message.setAttribute("role", "status");
      message.textContent = `Unable to render Mermaid diagram. ${mermaidError(error)}`;
      const code = document.createElement("pre");
      code.textContent = source;
      result.append(message, code);
    }
    if (document.getElementById(placeholder.id)) applyPreview(result);
  }, 200);
  return placeholder;
}
