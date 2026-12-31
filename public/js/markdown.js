// Markdown rendering: marked + vendored highlight.js, image-path linkification,
// and per-code-block copy buttons. `marked`/`DOMPurify`/`hljs` are globals loaded by
// index.html before this module runs.
import { el, svgIcon, copyText } from "./dom.js";

export function initMarkdown() {
  marked.setOptions({ breaks: true, gfm: true });
  // broken image paths hide themselves (error events don't bubble: capture)
  document.addEventListener("error", (e) => { if (e.target.matches?.("img.inline-img")) e.target.style.display = "none"; }, true);
}

// Replies can quote anything, including hostile web pages, and this page can run
// commands: nothing from a reply reaches the DOM without going through here. ids
// and names are dropped so a reply can't stand in for the app's own elements.
const PURIFY = { FORBID_TAGS: ["style", "form", "button", "textarea", "select", "iframe", "svg", "math"], FORBID_ATTR: ["id", "name", "style"], ALLOW_DATA_ATTR: false };
export function safeHtml(html) { return DOMPurify.sanitize(html, PURIFY); }

// Turn absolute image paths in text into inline thumbnails (ComfyUI output,
// uploads, etc.). Unknown/broken paths hide themselves via onerror.
export function linkifyImagePaths(html) {
  return html.replace(
    /(^|[^\w"'=])(\/(?:mnt|home|tmp|var)\/[^\s<>"']+\.(?:png|jpe?g|webp|gif))/gi,
    (_m, pre, p) => {
      const enc = encodeURIComponent(p);
      return `${pre}<a href="/img?path=${enc}" target="_blank" rel="noopener"><img class="inline-img" src="/img?path=${enc}" loading="lazy"></a>`;
    },
  );
}

export function renderMarkdown(target, text) {
  target.innerHTML = safeHtml(linkifyImagePaths(marked.parse(text || "")));
  // Chat links open in a new tab — navigating away loses the chat view.
  target.querySelectorAll("a[href]").forEach((a) => {
    a.target = "_blank";
    a.rel = "noopener noreferrer";
  });
  highlightCode(target);
}

// Syntax-highlight fenced code blocks (hljs vendored from the pi SDK) and hang
// a copy button on each (absolutely positioned — no layout shift).
export function highlightCode(target) {
  target.querySelectorAll("pre").forEach((pre) => {
    if (pre.querySelector(".copy-code")) return;
    const btn = el("button", "copy-code");
    btn.title = "Copy code";
    btn.appendChild(svgIcon("copy"));
    btn.onclick = async () => {
      const code = pre.querySelector("code");
      if (await copyText(code ? code.textContent : pre.textContent)) {
        btn.textContent = "";
        btn.appendChild(svgIcon("check"));
        setTimeout(() => { btn.textContent = ""; btn.appendChild(svgIcon("copy")); }, 1200);
      }
    };
    pre.appendChild(btn);
  });
  if (typeof hljs === "undefined") return;
  // Nodes already carrying .hljs are skipped, so re-renders stay cheap.
  target.querySelectorAll("pre code:not(.hljs)").forEach((c) => {
    try { hljs.highlightElement(c); } catch { /* non-fatal */ }
  });
}
