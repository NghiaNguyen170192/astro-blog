// Included only on posts with a ```mermaid block. Mermaid is imported dynamically,
// so Vite puts it in its own chunk and posts without diagrams never download it.
const blocks = [...document.querySelectorAll<HTMLElement>("pre > code.language-mermaid")];

if (blocks.length) {
  const { default: mermaid } = await import("mermaid");
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  mermaid.initialize({ startOnLoad: false, theme: dark ? "dark" : "default", securityLevel: "strict" });
  for (const [i, code] of blocks.entries()) {
    const { svg } = await mermaid.render(`mermaid-${i}`, code.textContent ?? "");
    const figure = document.createElement("figure");
    figure.className = "mermaid-diagram";
    figure.innerHTML = svg;
    code.parentElement!.replaceWith(figure);
  }
}
