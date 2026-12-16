// Included only on posts with a ```mermaid block. Mermaid is imported dynamically,
// so Vite puts it in its own chunk and posts without diagrams never download it.
// Diagrams follow the site theme and redraw when the theme toggle flips it.
const blocks = [...document.querySelectorAll<HTMLElement>("pre > code.language-mermaid")];

if (blocks.length) {
  const { default: mermaid } = await import("mermaid");
  const figures = blocks.map((code) => {
    const figure = document.createElement("figure");
    figure.className = "mermaid-diagram";
    figure.dataset.source = code.textContent ?? "";
    code.parentElement!.replaceWith(figure);
    return figure;
  });

  let run = 0;
  const draw = async () => {
    const id = ++run;
    const dark = document.documentElement.dataset.theme === "dark";
    mermaid.initialize({ startOnLoad: false, theme: dark ? "dark" : "default", securityLevel: "strict" });
    for (const [i, figure] of figures.entries()) {
      try {
        const { svg } = await mermaid.render(`mermaid-${id}-${i}`, figure.dataset.source!);
        if (id !== run) return; // a newer redraw started
        figure.innerHTML = svg;
      } catch {
        // Show the diagram's source rather than nothing.
        const pre = document.createElement("pre");
        pre.textContent = figure.dataset.source!;
        figure.replaceChildren(pre);
      }
    }
  };

  await draw();
  window.addEventListener("themechange", () => void draw());
}
