// Only the packaged application's two entry points may invoke native features.
// Re-read the live backend and window identities on each call, including after recovery.
function isAppPage(url, base, pet = false) {
  if (!base) return false;
  try {
    const page = new URL(url);
    return page.protocol === "http:" && page.origin === new URL(base).origin &&
      !page.username && !page.password && ["/", "/index.html"].includes(page.pathname) &&
      (page.searchParams.get("mode") === "pet") === pet;
  } catch {
    return false;
  }
}

function ownsPage(contents, win, base, pet = false) {
  try {
    return Boolean(contents && win && !win.isDestroyed() && contents === win.webContents &&
      !contents.isDestroyed() && isAppPage(contents.getURL(), base, pet));
  } catch {
    return false;
  }
}

function trustedSender(event, win, base, pet = false) {
  try {
    const frame = event.senderFrame;
    return Boolean(frame && ownsPage(event.sender, win, base, pet) &&
      frame === event.sender.mainFrame && isAppPage(frame.url, base, pet));
  } catch {
    return false;
  }
}

function allowPermission(win, base, contents, permission, details, origin) {
  if (!["notifications", "clipboard-read", "clipboard-sanitized-write"].includes(permission) ||
      details?.isMainFrame !== true || !ownsPage(contents, win, base)) return false;
  try {
    if (origin !== undefined && new URL(origin).origin !== new URL(base).origin) return false;
    if (!isAppPage(details.requestingUrl, base)) return false;
    return permission !== "clipboard-read" || win.isFocused();
  } catch {
    return false;
  }
}

function externalLink(url, base) {
  try {
    const target = new URL(url);
    if (!["https:", "http:"].includes(target.protocol) || target.username || target.password ||
        (base && target.origin === new URL(base).origin)) return null;
    return target.href;
  } catch {
    return null;
  }
}

module.exports = { isAppPage, ownsPage, trustedSender, allowPermission, externalLink };
