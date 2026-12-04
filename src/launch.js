// Saltcorn uses server-rendered links and POST/redirect/GET forms. Keep the
// active Dopame window and its private backend alive across those requests.
export async function launch() {
  const loaded = new Set();
  function report(error) {
    const message = document.createElement("p");
    message.setAttribute("role", "alert");
    message.textContent = error.message;
    document.body.prepend(message);
  }
  async function navigate(url, options = {}, mode = "pushState") {
    const response = await fetch(url, {
      ...options, headers: {Accept: "text/html", "x-dopame-document": "upstream"},
      cache: "no-store",
    });
    if (!response.headers.get("content-type")?.includes("text/html"))
      throw Error("Expected a page, received HTTP " + response.status);
    const target = new URL(response.url || url, location.href);
    history[mode](null, "", target.pathname + target.search + (new URL(url, location.href)).hash);
    const page = new DOMParser().parseFromString(await response.text(), "text/html");
    const scripts = [...page.querySelectorAll("script")].map(script => {
      const marker = page.createComment("script");
      script.replaceWith(marker);
      return [script, marker];
    });
    for (const attr of page.documentElement.attributes)
      document.documentElement.setAttribute(attr.name, attr.value);
    document.documentElement.replaceChildren(page.head, page.body);
    for (const [script, marker] of scripts) {
      const node = document.createElement("script");
      for (const attr of script.attributes) node.setAttribute(attr.name, attr.value);
      node.textContent = script.textContent;
      if (node.src && loaded.has(node.src)) continue;
      const executable = !node.type || /^(module|(text|application)\/(java|ecma)script)$/i.test(node.type);
      const wait = executable && !node.noModule && (node.src || node.type === "module")
        ? new Promise((resolve, reject) => {
            node.onload = resolve;
            node.onerror = () => reject(Error("Failed to load " + (node.src || "module")));
          }) : null;
      if (node.src && executable) node.async = false;
      marker.replaceWith(node);
      if (wait) await wait;
      if (node.src) loaded.add(node.src);
    }
    document.dispatchEvent(new Event("DOMContentLoaded", {bubbles:true}));
    window.dispatchEvent(new Event("load"));
    window.scrollTo(0, 0);
  }
  function sendForm(form, submitter) {
    const target = new URL(submitter?.getAttribute("formaction") || form.action, location.href);
    const method = (submitter?.getAttribute("formmethod") || form.method || "get").toUpperCase();
    const fields = new FormData(form);
    if (submitter?.name) fields.append(submitter.name, submitter.value);
    if (method === "GET") {
      target.search = new URLSearchParams(fields).toString();
      return navigate(target.href);
    }
    const body = form.enctype === "multipart/form-data" ? fields : new URLSearchParams(fields);
    return navigate(target.href, {method, body});
  }
  window.addEventListener("submit", event => {
    if (event.defaultPrevented || !event.target?.action) return;
    const form = event.target;
    if (new URL(form.action).origin !== location.origin || (form.target && form.target !== "_self")) return;
    event.preventDefault();
    sendForm(form, event.submitter).catch(report);
  });
  window.addEventListener("click", event => {
    if (event.defaultPrevented || event.button > 0 || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const anchor = event.target.closest?.("a[href]");
    if (!anchor || anchor.hasAttribute("download") || (anchor.target && anchor.target !== "_self")) return;
    const url = new URL(anchor.href, location.href);
    if (url.origin !== location.origin || (url.hash && url.pathname === location.pathname)) return;
    event.preventDefault();
    navigate(url.href).catch(report);
  });
  window.addEventListener("popstate", () => navigate(location.href, {}, "replaceState").catch(report));
  try {
    while (true) {
      const state = await (await fetch("/_dopame/ready", {cache:"no-store"})).json();
      document.querySelector('[role="status"]').textContent = state.status;
      if (state.failure) return;
      if (state.ready) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    await navigate(location.href, {}, "replaceState");
  } catch (error) { report(error); }
}
