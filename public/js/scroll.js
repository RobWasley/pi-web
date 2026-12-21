// Chat scroll behaviour: "am I at the bottom" tracking, auto-scroll that
// doesn't yank a scrolled-up user, and the floating ↓ button.
import { $, messagesEl } from "./dom.js";

export const scroll = { atBottom: true };
export const chatEl = () => messagesEl.parentElement; // #chat is the scroll container

export function scrollDown(force = false) {
  const chat = chatEl();
  if (!force && !scroll.atBottom) return; // don't yank the user back if they scrolled up
  chat.scrollTop = chat.scrollHeight;
}

export function updateScrollUI() {
  const chat = chatEl();
  scroll.atBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 80;
  $("#scroll-bottom").classList.toggle("hidden", scroll.atBottom);
}

export function forceBottom() {
  requestAnimationFrame(() => {
    const chat = chatEl();
    chat.scrollTop = chat.scrollHeight;
    updateScrollUI();
  });
}
